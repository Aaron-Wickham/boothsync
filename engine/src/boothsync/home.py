"""What the Projects home shows of each project: what's next, the set at a glance, a picture.

`overview(project, project_dir, stored)` is pure-ish (reads the edit and exports folders); the API
caches it per project by the files it reads (boothsync.api.services.home_overview), so the home list
stays fast.

The stage is the one next move, in the order the steps go: the drive offline, no footage yet, sync
needing a look or still running, music being analysed, drops to check (shown drops not confirmed,
plus possible drops not answered), no edit yet (ready to cut), an edit not exported since it was last
made (ready to export), else exported. Each carries the step it opens and a tone the UI colours
(ok / review / running / muted).

The picture is one frame from the footage: the camera whose role faces the DJ or the room first (the
DJ's face, the booth, behind the DJ, the crowd, wide, then the decks), at the set's first shown drop
when that camera has it (else a third of the way into its recording), 640 px wide, cached under
analysis/thumbs/home-<key>.jpg; the key changes when what it is made of does.
"""
from __future__ import annotations

import hashlib
import os
import secrets
from datetime import datetime, timezone
from pathlib import Path
from typing import NamedTuple

from boothsync.analysis.effective import effective_analysis
from boothsync.analysis.store import StoredAnalysis, is_current
from boothsync.camera_colour import lut_tag, preview_lut, rec_lut
from boothsync.edit import store as edit_store
from boothsync.media.as_filmed import as_whole, unsqueezed
from boothsync.media.ffmpeg import AS_JPEG, FFmpegError, lut_filter, read_args, run_ffmpeg
from boothsync.media.sphere import small_view, view_of
from boothsync.project.models import MediaInfo, Project, Recording, View
from boothsync.set_clock import within_set
from boothsync.sync.service import to_recording

PLACED = {"ok", "manual", "needs_review"}
ROLE_ORDER = ["dj_face", "booth", "behind_dj", "crowd", "wide", "decks"]
THUMB_W = 640
FRAME_KEEP = 300  # Drops card frames kept per project


def _mtime(p: Path) -> float | None:
    try:
        return p.stat().st_mtime
    except OSError:
        return None


def _latest_export(project: Project, project_dir: Path) -> float | None:
    """When the set was last saved, as a video or for an editor."""
    d, s = project_dir / "exports", project.export_settings
    try:
        times = [e.stat().st_mtime for e in d.iterdir() if e.suffix.lower() == ".xml"]
    except OSError:
        times = []
    times += [x.at.timestamp() for x in (s.last_video, s.last_export, s.last_editor) if x is not None]
    return max(times) if times else None


def stage(project: Project, a, edit_mtime: float | None, export_mtime: float | None) -> dict:
    def s(key, label, tone, step):
        return {"key": key, "label": label, "tone": tone, "step": step}

    recs = [r for c in project.cameras for r in c.recordings]
    if project.master_offline or any(r.offline for r in recs):
        return s("offline", "Drive offline", "muted", "import")
    if project.master_audio is None or not recs:
        return s("footage", "Add footage", "muted", "import")
    results = [project.sync.get(r.id) for r in recs]
    listen = sum(1 for x in results if x is not None and x.status in ("needs_review", "manual_required"))
    pending = sum(1 for x in results if x is None or x.status == "pending")
    if pending:
        return s("syncing", f"Syncing {len(recs) - pending} of {len(recs)}", "running", "sync")
    if listen:
        return s("listen", f"{listen} {'needs' if listen == 1 else 'need'} a look", "review", "sync")
    if project.event is not None:
        n, made = len(project.event.sets), sum(1 for x in project.event.sets if x.project_id)
        if n and made == n:
            return s("sets", f"{n} {'set' if n == 1 else 'sets'} made", "muted", "sets")
        return s("sets", f"{made} of {n} sets made" if made else "Ready to split", "ok", "sets")
    if a is None:
        return s("analysing", "Analyzing music", "running", "drops")
    # as the Drops screen counts: the shown drops not yet confirmed (open suggestions are optional)
    check = sum(1 for d in a.drops if d.visible and not d.confirmed)
    if check:
        return s("drops", f"{check} {'drop' if check == 1 else 'drops'} to check", "review", "drops")
    if edit_mtime is None:
        return s("cut", "Ready to cut", "ok", "cuts")
    if export_mtime is not None and export_mtime >= edit_mtime:
        return s("exported", "Exported", "muted", "export")
    return s("export", "Ready to export", "ok", "export")


def overview(project: Project, project_dir: Path, stored: StoredAnalysis | None) -> dict:
    """The home's extra fields for one project (see the module docstring)."""
    a = None
    if stored is not None and project.master_audio is not None and is_current(stored, project.master_audio):
        a = within_set(effective_analysis(stored, project.analysis_overrides, project.tracklist, of_set=project.from_event))
    edit_mtime = _mtime(edit_store.edit_path(project_dir))
    export_mtime = _latest_export(project, project_dir)
    times = [t for t in (_mtime(project_dir / "project.json"), edit_mtime, export_mtime) if t is not None]
    out: dict = {
        "modified_at": datetime.fromtimestamp(max(times), timezone.utc).isoformat() if times else None,
        "exported_at": datetime.fromtimestamp(export_mtime, timezone.utc).isoformat() if export_mtime else None,
        "duration_s": None, "songs": 0, "drops": 0, "strip": None,
        "stage": stage(project, a, edit_mtime, export_mtime),
    }
    if project.master_audio is not None:
        of = project.from_event  # a set is as long as it is, not as its piece of the night with the spare minutes
        out["duration_s"] = round(of.end_s - of.zero_s if of is not None else project.master_audio.duration_s, 1)
    if a is not None:
        lo, hi = a.music_span
        span = max(hi - lo, 1e-6)
        out["duration_s"] = round(hi - lo, 1)
        frac = lambda t: round(min(1.0, max(0.0, (t - lo) / span)), 4)  # noqa: E731
        shown = [d for d in a.drops if d.visible]
        out["songs"], out["drops"] = len(a.songs), len(shown)
        out["strip"] = {"songs": [[frac(s.start), frac(s.end)] for s in a.songs], "drops": [frac(d.t) for d in shown]}
    src = thumb_source(project, a, project_dir)
    out["thumb_key"] = thumb_key(src) if src else None
    return out


# ------------------------------------------------------------------ the picture

class Picture(NamedTuple):
    """A frame to show: whose it is, from which file and when in it, and the .cube it still needs."""

    rec_id: str
    path: Path
    t: float
    lut: Path | None = None
    filmed: MediaInfo | None = None  # the file is the camera's own
    view: View | None = None  # where an angle of a 360 camera looks


def _picture(rec: Recording, project_dir: Path, t: float) -> Picture | None:
    """The recording's picture at its own time `t`: from its proxy (only one inside the project's own proxies
    folder is used), or from the file it was filmed in until there is one. None when neither is here."""
    if rec.proxy_path:
        proxy = Path(rec.proxy_path).resolve()
        if proxy.is_relative_to((project_dir / "proxies").resolve()) and proxy.is_file():
            return Picture(rec.id, proxy, round(t, 2), preview_lut(rec), view=view_of(rec))
        return None
    if rec.media and rec.media[0].lenses is not None:
        return None
    at = 0.0
    for path, m in zip(rec.files, rec.media):
        if t < at + m.duration_s and Path(path).is_file():
            return Picture(rec.id, Path(path), round(t - at, 2), rec_lut(rec), m, view_of(rec))
        at += m.duration_s
    return None


def _part(project: Project, rec: Recording) -> tuple[float, float] | None:
    """What of a recording is the set's (s of the recording): all of it, but in one of an event's sets, whose cameras may
    have filmed the whole night. None: nothing."""
    s, sync = project.from_event, project.sync.get(rec.id)
    if s is None or sync is None or sync.status not in PLACED:
        return 0.0, rec.duration_s
    a, b = max(0.0, to_recording(sync, s.zero_s)), min(rec.duration_s, to_recording(sync, s.end_s))
    return (a, b) if b > a else None


def _a_third_in(project: Project, rec: Recording) -> float:
    a, b = _part(project, rec) or (0.0, rec.duration_s)
    return a + (b - a) / 3


def thumb_source(project: Project, a, project_dir: Path) -> Picture | None:
    """The home's frame, or None without footage to show."""
    rank = {r: i for i, r in enumerate(ROLE_ORDER)}
    cams = sorted(project.cameras, key=lambda c: rank.get(c.role, len(ROLE_ORDER)))
    first_drop = next((d.t for d in (a.drops if a is not None else []) if d.visible), None)
    for cam in cams:
        for rec in sorted(cam.recordings, key=lambda r: _part(project, r) is None):  # one of the neighbors' minutes last
            sync = project.sync.get(rec.id)
            if sync is None or sync.status not in PLACED:
                continue
            t = None
            if first_drop is not None:
                rt = to_recording(sync, first_drop + 1.0)  # a beat into the drop: the room moving
                if 0 <= rt < rec.duration_s:
                    t = rt
            if t is None:
                t = _a_third_in(project, rec)
            pic = _picture(rec, project_dir, t)
            if pic is not None:
                return pic
    return None


def thumb_key(src: Picture) -> str:
    colour = f"|{lut_tag(src.lut)}" if src.lut else ""
    return hashlib.sha1(f"{src.rec_id}|{src.path}|{_mtime(src.path)}|{src.t}{colour}{f'|{src.view!r}' if src.view else ''}|601".encode()).hexdigest()[:16]


def camera_thumb_source(project: Project, cam_id: str, project_dir: Path) -> Picture | None:
    """One camera's picture for Import: a third of the way into its first recording with a picture
    (synced or not). None without one."""
    cam = next((c for c in project.cameras if c.id == cam_id), None)
    for rec in sorted(cam.recordings, key=lambda r: _part(project, r) is None) if cam else []:
        pic = _picture(rec, project_dir, _a_third_in(project, rec))
        if pic is not None:
            return pic
    return None


def sphere_source(project: Project, cam_id: str, project_dir: Path) -> Picture | None:
    """Everything a 360 camera sees, at the time of its picture on Import: what its angles are aimed in."""
    src = camera_thumb_source(project, cam_id, project_dir)
    return src._replace(view=None) if src is not None and src.view is not None else None


def frame_source(project: Project, project_dir: Path, t: float, rec_id: str | None = None) -> Picture | None:
    """The frame of the set at master time `t` for a Drops card: the recording the edit shows there
    (else `rec_id`, else the first placed one by role, as the home's picture), at its own time."""
    recs = {r.id: r for c in project.cameras for r in c.recordings}
    if rec_id is None:
        edit, _ = edit_store.read_edit(project_dir)
        shot = next((sh for sh in (edit.shots if edit else []) if sh.start <= t < sh.end and sh.recording_id), None)
        rec_id = shot.recording_id if shot else None
    rank = {r: i for i, r in enumerate(ROLE_ORDER)}
    order = ([rec_id] if rec_id else []) + [r.id for c in sorted(project.cameras, key=lambda c: rank.get(c.role, len(ROLE_ORDER))) for r in c.recordings]
    for rid in order:
        rec, sync = recs.get(rid), project.sync.get(rid)
        if rec is None or sync is None or sync.status not in PLACED:
            continue
        rt = to_recording(sync, t)
        pic = _picture(rec, project_dir, rt) if 0 <= rt < rec.duration_s else None
        if pic is not None:
            return pic
    return None


def render_thumb(project_dir: Path, src: Picture, prefix: str = "home", width: int = THUMB_W,
                 keep_others: bool = False) -> Path | None:
    """The cached frame (made first when missing; the same prefix's older ones removed). None when
    ffmpeg gave none."""
    key = thumb_key(src)
    d = project_dir / "analysis" / "thumbs"
    path = d / f"{prefix}-{key}.jpg"
    if path.is_file():
        return path
    d.mkdir(parents=True, exist_ok=True)
    tmp = d / f".{prefix}-{os.getpid()}-{secrets.token_hex(4)}.tmp.jpg"
    own = [*as_whole(src.filmed), *unsqueezed(src.filmed)] if src.filmed else []
    try:
        run_ffmpeg([*read_args(src.path), "-ss", f"{src.t:.3f}", "-i", str(src.path), "-an", "-frames:v", "1",
                    "-vf", ",".join([*own, *small_view(src.view, width), f"scale={width}:-2", *([lut_filter(src.lut)] if src.lut else []), AS_JPEG]), "-q:v", "4", "-f", "image2", str(tmp)])
        if not tmp.is_file() or tmp.stat().st_size == 0:
            return path if path.is_file() else None
        os.replace(tmp, path)
    except (FFmpegError, OSError):  # an unreadable proxy, or no ffmpeg: no picture
        return None
    finally:
        tmp.unlink(missing_ok=True)
    if keep_others:  # a cache of many (the Drops frames): keep the newest FRAME_KEEP
        frames = sorted(d.glob(f"{prefix}-*.jpg"), key=lambda f: f.stat().st_mtime, reverse=True)
        for old in frames[FRAME_KEEP:]:
            old.unlink(missing_ok=True)
        return path
    for old in d.glob(f"{prefix}-*.jpg"):
        if old != path:
            old.unlink(missing_ok=True)
    return path
