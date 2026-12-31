"""Finding a project's recordings and music again after they were moved or renamed (Locate).

The files are only looked at: nothing here opens an original for writing, moves it, renames it or copies it. A match is
the same recording by its facts (length, picture size, frame rate, codec, sound and filming time, against what was read
when it was added), so everything made from it (its preview, sync, color, cuts and clips) stays.
"""
from __future__ import annotations

import json
import os
import unicodedata
from collections.abc import Iterable, Iterator
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import timezone
from pathlib import Path
from typing import Literal

from boothsync.analysis import beats, stems
from boothsync.analysis.store import analysis_path
from boothsync.media import waveform
from boothsync.media.ffmpeg import FFmpegError
from boothsync.media.gopro import main_file, parse_gopro_name
from boothsync.media.sphere import files_of
from boothsync.media.probe import probe_file
from boothsync.project.models import AnalysisOverrides, MediaInfo, Project, Recording
from boothsync.project.store import _atomic_write
from boothsync.project.sync_state import pending_result
from boothsync.room import sound_rows

MUSIC = "master"  # as /waveform's `source` names it
MAX_LOOKED = 200_000  # files walked past in the chosen folders
MAX_READ = 400  # files opened to compare their facts, the ones of the same name first
SOUND_FRAME_S = 0.04  # "within a frame" for a file with no picture

Why = Literal["not_there", "different", "two_fit", "in_use", "beside"]


@dataclass
class Wanted:
    """A file that isn't where the project says, and which recordings use it (None: the music)."""

    path: str
    info: MediaInfo
    recs: list[str | None] = field(default_factory=list)

    @property
    def gone(self) -> str:
        """The name of the file that isn't there: of a 360 camera's two, it can be the second lens's."""
        files = files_of(self.path, self.info.lenses)
        return next((f.name for f in files if not f.exists()), files[0].name)

    @property
    def name(self) -> str:
        return _name(self.path)


@dataclass
class Left:
    why: Why
    by: str | None = None  # in_use: the camera (or room sound) that has it, None for the music
    length_s: float | None = None  # different: how long the file there is


@dataclass
class Answer:
    found: dict[str, tuple[str, MediaInfo]] = field(default_factory=dict)  # where it was -> where it is
    left: dict[str, Left] = field(default_factory=dict)


def _name(path: str | Path) -> str:
    return unicodedata.normalize("NFC", Path(path).name).casefold()


def _real(path: str | Path) -> str:
    return os.path.realpath(path)


def _files_of(rec: Recording) -> Iterator[tuple[str, MediaInfo]]:
    """Every file of a recording with what was read of it: a room sound's tracks too, heard or not."""
    yield from zip(rec.files, rec.media)
    for t in rec.tracks:
        yield from zip(t.files, t.media)


def wanted(project: Project, rec_id: str | None = None) -> list[Wanted]:
    """The files that are gone, of the whole project or of `rec_id` (MUSIC: only the music)."""
    out: dict[str, Wanted] = {}

    def want(path: str, info: MediaInfo, rec: str | None) -> None:
        w = out.setdefault(path, Wanted(path, info))
        if rec not in w.recs:
            w.recs.append(rec)

    for row in sound_rows(project):
        for rec in row.recordings:
            if rec_id in (None, rec.id) and rec.offline and rec.angle_of is None:
                for path, info in _files_of(rec):
                    if not all(f.exists() for f in files_of(path, info.lenses)):
                        want(path, info, rec.id)
    if project.master_audio is not None and project.master_offline and rec_id in (None, MUSIC):
        want(project.master_audio.path, project.master_audio, None)
    return list(out.values())


def _in_use(project: Project) -> dict[str, tuple[str | None, MediaInfo]]:
    """{a file the project has: (whose it is, what was read of it)}; None: the music's."""
    used = {_real(path): (row.label, info) for row in sound_rows(project) for rec in row.recordings for path, info in _files_of(rec)}
    if project.master_audio is not None:
        used.setdefault(_real(project.master_audio.path), (None, project.master_audio))
    return used


def _utc(t):
    return t if t.tzinfo is not None else t.replace(tzinfo=timezone.utc)


def same_recording(info: MediaInfo, was: MediaInfo) -> bool:
    """Whether a file is the one that was read as `was`. A fact only one of them has says nothing: an older BoothSync
    didn't read all of them."""
    frame = was.fps.den / was.fps.num if was.fps and was.fps.num > 0 and was.fps.den > 0 else SOUND_FRAME_S
    if abs(info.duration_s - was.duration_s) > frame + 1e-3:
        return False
    if bool(info.width) != bool(was.width) or info.has_audio != was.has_audio:
        return False
    size = was.sphere or (was.width, was.height)  # whichever of them was taken as 360: that is the project's to say
    if size not in (info.sphere or (info.width, info.height), info.stored_size):
        return False
    if info.fps and was.fps and was.fps.den > 0:
        rates = [info.fps.value] + ([2 * info.fps.value] if info.interlaced and was.interlaced is None else [])  # halves, once counted
        if all(abs(r - was.fps.value) > 0.0005 * was.fps.value for r in rates):
            return False
    for a, b in ((info.video_codec, was.video_codec), (info.audio_sample_rate, was.audio_sample_rate), (info.audio_channels, was.audio_channels)):
        if a is not None and b is not None and a != b:
            return False
    if info.creation_time is not None and was.creation_time is not None:
        return abs((_utc(info.creation_time) - _utc(was.creation_time)).total_seconds()) <= 1.0
    return True


def same_samples(info: MediaInfo, was: MediaInfo) -> bool:
    """Whether music is as long as it was to the sample: then what was worked out from it still holds."""
    return abs(info.duration_s - was.duration_s) <= 1 / (was.audio_sample_rate or 48000) + 1e-6


def _look_in(folder: Path, kinds: set[str]) -> Iterator[Path]:
    """The files of these kinds in a folder and the ones inside it; not in hidden folders, apps or libraries."""
    seen = 0
    for at, dirs, files in os.walk(folder):
        dirs[:] = sorted(d for d in dirs if not d.startswith(".") and not d.lower().endswith((".app", ".photoslibrary", ".fcpbundle")))
        for f in sorted(files):
            seen += 1
            if not f.startswith(".") and os.path.splitext(f)[1].lower() in kinds:
                yield Path(at, f)
        if seen > MAX_LOOKED:
            return


def _tail(a: str | Path, b: str | Path) -> int:
    """How many names two paths share, counted from the file up."""
    n = 0
    for x, y in zip(reversed(Path(a).parts), reversed(Path(b).parts)):
        if _name(x) != _name(y):
            break
        n += 1
    return n


class _Facts:
    """What the files say, each read once and MAX_READ in all."""

    def __init__(self) -> None:
        self.read: dict[Path, MediaInfo | None] = {}

    @staticmethod
    def _probe(f: Path) -> MediaInfo | None:
        try:
            return probe_file(f)
        except (FFmpegError, OSError, ValueError, KeyError):
            return None

    def of(self, files: Iterable[Path]) -> None:
        new = [f for f in dict.fromkeys(files) if f not in self.read][: max(0, MAX_READ - len(self.read))]
        with ThreadPoolExecutor(6) as pool:
            self.read.update(zip(new, pool.map(self._probe, new)))

    def fits(self, f: Path, w: Wanted) -> bool:
        info = self.read.get(f)
        return info is not None and same_recording(info, w.info)


def search(project: Project, want: list[Wanted], paths: list[Path]) -> Answer:
    """Where the `want`ed files are among `paths`: files as given, folders looked through. First the file of the same
    name, else the only one whose facts fit. Two that could be it, or one the project has already, are left alone."""
    kinds = {Path(w.path).suffix.lower() for w in want}
    given = [main_file(p) or p for p in paths if not p.is_dir()]  # a 360 camera's second file is read with its first one
    used = _in_use(project)
    here: dict[str, Path] = {}
    for p in [*given, *(main_file(f) or f for d in paths if d.is_dir() for f in _look_in(d, kinds))]:
        here.setdefault(_real(p), p)
    free = [p for real, p in here.items() if real not in used]
    named: dict[str, list[Path]] = {}
    for p in free:
        named.setdefault(_name(p), []).append(p)

    out, facts = Answer(), _Facts()
    facts.of(f for w in want for f in named.get(w.name, []))
    for w in want:
        fit = [f for f in named.get(w.name, []) if facts.fits(f, w)]
        if len(fit) > 1:  # copies: the one in the same folders as before, if only one is
            best = max(_tail(f, w.path) for f in fit)
            fit = [f for f in fit if _tail(f, w.path) == best]
        if len(fit) == 1:
            out.found[w.path] = (str(fit[0]), facts.read[fit[0]])
        elif fit:
            out.left[w.path] = Left("two_fit")
    for f in {now for now, _ in out.found.values()}:  # wanted twice (two cameras number alike): whose folders these are
        claims = sorted((_tail(f, was), was) for was, (now, _) in out.found.items() if now == f)
        lose = claims[:-1] if len(claims) > 1 and claims[-2][0] < claims[-1][0] else claims if len(claims) > 1 else []
        for _, was in lose:
            del out.found[was]

    rest = [w for w in want if w.path not in out.found and w.path not in out.left]
    if rest:
        taken = {now for now, _ in out.found.values()}
        spare = [f for f in free if str(f) not in taken]
        facts.of(spare)
        # a camera's own numbering says which part it is: GX020033 is never GX010033 renamed
        fits = {w.path: [f for f in spare if facts.fits(f, w) and not (parse_gopro_name(f.name) and parse_gopro_name(Path(w.path).name)
                                                                      and _name(f) != w.name)] for w in rest}
        for w in rest:
            mine = fits[w.path]
            if len(mine) == 1 and sum(mine[0] in other for other in fits.values()) == 1:
                out.found[w.path] = (str(mine[0]), facts.read[mine[0]])
            else:
                out.left[w.path] = Left("two_fit") if mine else _why_not(w, want, paths, given, named, facts, used, here)
    return out


def _why_not(w: Wanted, want: list[Wanted], paths: list[Path], given: list[Path], named: dict[str, list[Path]], facts: _Facts,
             used: dict[str, tuple[str | None, MediaInfo]], here: dict[str, Path]) -> Left:
    if w.info.lenses is not None and w.info.lenses.other and Path(w.path).exists():  # the first lens's file is where it was
        return Left("beside" if any(_name(p) == _name(w.gone) for p in here.values()) else "not_there")
    only = len(given) == 1 and len(paths) == 1  # one file, picked by hand: it is what the answer is about
    for real, p in here.items():
        if real in used and (only or (_name(p) == w.name and same_recording(used[real][1], w.info))):
            return Left("in_use", by=used[real][0])
    other = [*named.get(w.name, []), *(given if only and len(want) == 1 else [])]
    length = next((info.duration_s for f in other if (info := facts.read.get(f)) is not None), None)
    return Left("not_there") if length is None else Left("different", length_s=length)


def with_seconds(p: Project, found: dict[str, tuple[str, MediaInfo]]) -> dict[str, tuple[str, MediaInfo]]:
    """`found` with the second file of each 360 recording of two, told before the project is pointed at them (`move`)."""
    out = dict(found)
    for row in sound_rows(p):
        for rec in row.recordings:
            for path, m in _files_of(rec):
                if path in found:
                    now, info = found[path]
                    out.update({str(a): (str(b), info) for a, b in zip(files_of(path, m.lenses)[1:], files_of(now, info.lenses)[1:])})
    return out


def move(p: Project, found: dict[str, tuple[str, MediaInfo]]) -> None:
    """Point the project at where its files are now, in place. Nothing else of a recording changes. The music keeps its
    analysis and every camera its place on it when it is as long as it was to the sample; else they are made again."""
    def now(path: str) -> str:
        return found[path][0] if path in found else path

    def media(items: list[MediaInfo]) -> list[MediaInfo]:
        out = []
        for m in items:
            new = found[m.path][1].lenses if m.path in found else None
            if new is not None and m.lenses is not None:  # which file has its second picture; how it is read stays, and with it the preview
                m = m.model_copy(update={"lenses": m.lenses.model_copy(update={"other": new.other, "order": new.order, "kind": new.kind})})
            out.append(m.model_copy(update={"path": now(m.path)}))
        return out

    def seconds(rec: Recording) -> set[str]:
        return {str(f) for m in rec.media if m.path in found for f in files_of(m.path, m.lenses)}

    for row in sound_rows(p):
        for rec in row.recordings:
            here = seconds(rec)
            rec.files, rec.media = [now(f) for f in rec.files], media(rec.media)
            for t in rec.tracks:
                t.files, t.media = [now(f) for f in t.files], media(t.media)
            rec.missing = [f for f in rec.missing if f not in found and f not in here]
            rec.offline = bool(rec.missing)
            rec.drive_away = rec.drive_away and rec.offline
    was = p.master_audio
    if was is None or was.path not in found:
        return
    path, info = found[was.path]
    p.master_offline = p.master_drive_away = False
    if was.path in p.analysis_overrides_by_master:
        p.analysis_overrides_by_master[path] = p.analysis_overrides_by_master.pop(was.path, AnalysisOverrides())
    if not same_samples(info, was):
        p.master_audio = info
        p.sync = {rid: pending_result() for rid in p.sync}
        return
    p.master_audio = was.model_copy(update={"path": path})
    mtime = os.stat(path).st_mtime_ns
    for rid, res in p.sync.items():
        if res.master_path == was.path:
            p.sync[rid] = res.model_copy(update={"master_path": path, "master_mtime_ns": mtime if res.master_mtime_ns is not None else None})


class Rekeyed:
    """The project's own notes of which file a preview, the analysis, the beats and the stems were made from, moved to
    where the file is now: they are good as they are. `undo` puts them back (the project couldn't be saved)."""

    def __init__(self) -> None:
        self.before: list[tuple[Path, str]] = []

    def _change(self, file: Path, change) -> None:
        """`change(what the JSON file says)` answers True when it changed it. A note that can't be read or written is
        left: then what it is about is made again."""
        try:
            text = file.read_text(encoding="utf-8")
            data = json.loads(text)
            if isinstance(data, dict) and change(data):
                _atomic_write(file, json.dumps(data))
                self.before.append((file, text))
        except (OSError, ValueError, KeyError, TypeError, AttributeError, IndexError):
            pass

    def undo(self) -> None:
        for file, text in reversed(self.before):
            try:
                _atomic_write(file, text)
            except OSError:
                pass

    def previews(self, project_dir: Path, project: Project, found: dict[str, tuple[str, MediaInfo]]) -> None:
        def moved(sources: list) -> bool:
            hit = False
            for s in sources:  # [path, time] or, for sound, [path, time, size]
                if s[0] in found:
                    s[0] = found[s[0]][0]
                    s[1], hit = os.stat(s[0]).st_mtime_ns, True
            return hit

        for row in sound_rows(project):
            for rec in row.recordings:
                self._change(project_dir / "proxies" / f"{rec.id}.mp4.json", lambda d: moved(d["sources"]))
                self._change(project_dir / "proxies" / f"{rec.id}.flac.json", lambda d: moved(d["sig"]["sources"]))

    def music(self, project_dir: Path, was: str, now: str) -> None:
        """Only for music that is the same to the sample."""
        st = os.stat(now)
        old: dict = {}

        def analysis(d: dict) -> bool:
            s = d["stamp"]
            if s["master_path"] != was:
                return False
            old["mtime"] = s["master_mtime_ns"]
            s["made_from"] = s.get("made_from") or [s["master_path"], s["master_mtime_ns"]]
            s["master_path"], s["master_mtime_ns"] = now, st.st_mtime_ns
            return True

        def cache(stamp: str):
            def change(d: dict) -> bool:
                path, _, rest = stamp.partition(f"|{st.st_mtime_ns}|")
                if not path or not d["stamp"].endswith(f"|{old['mtime']}|{rest}"):
                    return False  # of another file, or another model
                d["stamp"] = stamp
                return True
            return change

        self._change(analysis_path(project_dir), analysis)
        if old.get("mtime") is None:
            return
        self._change(project_dir / "analysis" / beats.CACHE_NAME, cache(beats.master_stamp(Path(now))))
        self._change(stems.stems_dir(project_dir) / stems.CACHE_NAME, cache(stems.master_stamp(Path(now))))
        waveform.moved((was, st.st_size, old["mtime"]), Path(now))
