"""The crowd bed as one audio file on the master's clock.

A camera's own files run on the camera's clock: laid on the timeline as they are, drift is only put
right where each piece starts, and a piece can start no closer than half a frame. Here the camera's
sound is read through the sync model sample by sample (master time t plays recording time
(t - offset) / k), so the bed stays on the master from the first sample to the last. Chapters are
joined on the recording's own timeline (chapter n + 1 starts where chapter n's file ends, as sync
heard them), stretches with no sound are silence, and every place the sound starts or stops gets a
short fade so nothing clicks.

`Bed.read` is the one place the bed is made: the stem written beside the export and the "Hear it"
previews both come from it.
"""
from __future__ import annotations

import hashlib
import logging
import math
import os
import subprocess
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import soundfile as sf

from boothsync.edit.footage import recording_spans
from boothsync.export.fades import CROSSFADE_CURVE, rise
from boothsync.media.audio_clip import soft_limit
from boothsync.media.cut_off import sound_stops
from boothsync.media.probe import audio_channels
from boothsync.project.models import Project, Recording
from boothsync.room import sound_view
from boothsync.sync.service import to_master, to_recording

log = logging.getLogger(__name__)

STEM_SR = 48000
EDGE_FADE_S = 0.02  # the fade baked in wherever the camera's sound starts or stops
BLOCK = 1 << 18  # samples made at a time (about 5 s): the render can stop between two
STEM_VERSION = 1  # part of a stem's name: raise it when the same inputs would render differently
CLEAN_VERSION = 1  # the same for the PA taken out (export/crowd_clean.py)

# the resampler: a 16-tap windowed sinc, tabulated at 4096 positions between two samples (the nearest
# is used: at most 1/8192 of a sample out, far below what the bed's level could show)
TAPS = 16
PHASES = 4096
_HALF = TAPS // 2


def _kernel() -> np.ndarray:
    frac = np.arange(PHASES + 1)[:, None] / PHASES
    x = np.arange(-_HALF + 1, _HALF + 1)[None, :] - frac  # tap k weighs sample i + k for position i + frac
    window = np.i0(8.0 * np.sqrt(np.clip(1.0 - (x / _HALF) ** 2, 0.0, 1.0))) / np.i0(8.0)
    table = np.sinc(x) * window
    return (table / table.sum(axis=1, keepdims=True)).astype(np.float32)


_KERNEL = _kernel()


class StemCancelled(Exception):
    """The render was asked to stop; nothing is left behind."""


@dataclass(frozen=True)
class Stem:
    """A rendered bed: sample 0 is the sequence's frame 0. `peak` is the file's highest sample (linear)."""

    path: str
    channels: int = 2
    peak: float = 0.0


@dataclass(frozen=True)
class Stretch:
    """Master seconds [a, b) over which `rec` is the camera's sound."""

    rec: Recording
    a: float
    b: float


def bed_stretches(project: Project, camera_id: str | None) -> list[Stretch]:
    """Where the camera has sound, in master time and in order: each placed recording's chapters with
    sound, joined where they touch. Where two recordings overlap the earlier one plays to its end."""
    project = sound_view(project)
    cam = next((c for c in project.cameras if c.id == camera_id), None)
    if cam is None:
        return []
    from boothsync.edit.guard import confirmed

    spans = recording_spans(project)
    out: list[Stretch] = []
    cursor = -math.inf
    # only recordings the edit may use on its own: an unconfirmed restart clip is not a burst of crowd in a gap
    for rec in sorted((r for r in cam.recordings if r.id in spans and confirmed(project, r)), key=lambda r: spans[r.id][0]):
        sync = project.sync[rec.id]
        if rec.media:
            parts: list[list[float]] = []
            at = 0.0
            for m in rec.media:
                if m.has_audio:
                    if parts and abs(parts[-1][1] - at) < 1e-9:
                        parts[-1][1] = at + m.duration_s
                    else:
                        parts.append([at, at + m.duration_s])
                at += m.duration_s
        else:
            parts = [[0.0, rec.duration_s]]
        for r0, r1 in parts:
            a, b = max(to_master(sync, r0), cursor), to_master(sync, r1)
            if b - a > 1e-6:
                out.append(Stretch(rec, a, b))
                cursor = b
    return out


def edge_gain(stretches: list[Stretch], t, ramp: float, start: float, end: float):
    """The bed's own level at master `t` (a number or an array): 0 where the camera has no sound, rising
    over `ramp` seconds from where a stretch starts and sinking over `ramp` to where it stops, on the
    crossfade's curve. A stretch that reaches `start` or `end` (the sequence's own edges) has no ramp
    there: the sequence's fades do that."""
    scalar = np.isscalar(t)
    tt = np.atleast_1d(np.asarray(t, dtype=float))
    out = np.zeros_like(tt)
    for s in stretches:
        inside = (tt >= s.a) & (tt <= s.b)
        if not inside.any():
            continue
        g = np.ones_like(tt)
        if ramp > 0 and s.a > start + 1e-9:
            g = np.minimum(g, rise((tt - s.a) / ramp, CROSSFADE_CURVE))
        if ramp > 0 and s.b < end - 1e-9:
            g = np.minimum(g, rise((s.b - tt) / ramp, CROSSFADE_CURVE))
        out = np.where(inside, np.maximum(out, g), out)
    return float(out[0]) if scalar else out


# -- reading a recording's sound ----------------------------------------------


@dataclass(frozen=True)
class _Source:
    """A file holding recording samples [start, end); `path` None: nothing can be read there."""

    path: Path | None
    start: int
    end: int


def _sources(rec: Recording, sr: int) -> tuple[list[_Source], bool]:
    """The files to read a recording's sound from, on its own timeline, and whether any part can't be
    read. The camera's own files chapter by chapter; the proxy (the whole recording) when one is away."""
    total = max(1, round(rec.duration_s * sr))
    files = [Path(p) for p in rec.files]
    chapters: list[_Source] = []
    if rec.media and len(rec.media) == len(files):
        at = 0.0
        for path, m in zip(files, rec.media):
            a, b = round(at * sr), round((at + m.duration_s) * sr)
            chapters.append(_Source(path if m.has_audio else None, a, b))
            at += m.duration_s
    elif len(files) == 1:
        chapters = [_Source(files[0], 0, total)]
    wanted = [s for s in chapters if s.path is not None]
    if wanted and all(s.path.is_file() for s in wanted):
        return chapters, False
    if rec.proxy_path and Path(rec.proxy_path).is_file():
        return [_Source(Path(rec.proxy_path), 0, total)], False
    if not chapters:
        return [_Source(None, 0, total)], True
    return [s if s.path is None or s.path.is_file() else _Source(None, s.start, s.end) for s in chapters], True


class _RecStream:
    """A recording's sound as samples on its own timeline, read front to back through one ffmpeg per
    file. A read that carries on from the last one costs nothing extra; any other one seeks."""

    def __init__(self, rec: Recording, sr: int, channels: int):
        self.sr, self.channels = sr, channels
        self.sources, self.unread = _sources(rec, sr)
        self.total = self.sources[-1].end
        self._proc: subprocess.Popen | None = None
        self._ahead: _ReadAhead | None = None
        self._pos = -1  # the recording sample the open stream gives next
        self._src = -1
        self._decoded = channels  # the channels ffmpeg is asked for from the open file
        self._last: tuple[int, np.ndarray] | None = None
        self.lost = False  # a file that was there went away while it was read

    def close(self) -> None:
        if self._proc is not None:
            self._proc.kill()
            self._proc.wait()
            if self._ahead is not None:
                self._ahead.close()
                self._ahead = None
            if self._proc.stdout is not None:
                self._proc.stdout.close()
            self._proc = None
        self._pos = -1

    def read(self, i0: int, n: int) -> np.ndarray:
        """Samples [i0, i0 + n) as float32 (n, channels); silence before 0, past the end and where a
        file can't be read."""
        out = np.zeros((n, self.channels), dtype=np.float32)
        lo, hi = max(i0, 0), min(i0 + n, self.total)
        at = lo
        if self._last is not None:  # the start of this read is usually the tail of the last one
            l0, kept = self._last
            if l0 <= at < l0 + len(kept):
                take = min(l0 + len(kept), hi) - at
                out[at - i0: at - i0 + take] = kept[at - l0: at - l0 + take]
                at += take
        while at < hi:
            if self._pos != at:
                self._open(at)
            src = self.sources[self._src]
            want = min(hi, src.end) - at
            got = self._pull(want)
            if len(got) < want and src.path is not None and not src.path.is_file():
                self.lost = True
            out[at - i0: at - i0 + len(got)] = got
            # a file whose sound ends before its picture: silence up to the next chapter
            at += want
            self._pos = at
            if at >= src.end:
                self.close()
        self._last = (i0, out)
        return out

    def _open(self, i: int) -> None:
        self.close()
        self._src = next(j for j, s in enumerate(self.sources) if s.start <= i < s.end or j == len(self.sources) - 1)
        src = self.sources[self._src]
        self._pos = i
        if src.path is None:
            return
        # seek to a sample whose time is a whole number of microseconds (all -ss can say), then drop
        # the few samples up to the one asked for
        step = self.sr // math.gcd(self.sr, 1_000_000)
        local = i - src.start
        seek = local - local % step
        cmd = ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error"]
        if seek > 0:
            cmd += ["-ss", f"{seek / self.sr:.6f}"]
        # a mono file in a stereo bed is read as mono and put on both sides (ffmpeg's own mono-to-stereo
        # lowers it 3 dB, so a mono chapter among stereo ones would dip)
        self._decoded = 1 if audio_channels(src.path, default=self.channels) == 1 else self.channels
        # the sound on the file's own timeline: a late start or a hole is silence, not a slide
        cmd += ["-i", str(src.path), "-map", "0:a:0", "-vn", "-af", "aresample=async=1:min_hard_comp=0.001:first_pts=0",
                "-ac", str(self._decoded), "-ar", str(self.sr), "-f", "s16le", "pipe:1"]
        try:
            self._proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
            self._ahead = _ReadAhead(self._proc.stdout)
        except OSError as exc:
            log.warning("couldn't read %s: %s", src.path, exc)
            self.unread = True
            return
        self._pull(local - seek)

    def _pull(self, n: int) -> np.ndarray:
        """Up to `n` samples from the open file (fewer when it ends)."""
        if self._ahead is None or n <= 0:
            return np.zeros((0, self.channels), dtype=np.float32)
        buf = self._ahead.read(n * self._decoded * 2)
        usable = len(buf) - len(buf) % (self._decoded * 2)
        pcm = np.frombuffer(bytes(buf[:usable]), dtype="<i2").reshape(-1, self._decoded)
        out = pcm.astype(np.float32) / 32768.0
        return out if self._decoded == self.channels else np.repeat(out, self.channels, axis=1)


class _ReadAhead:
    """A pipe read on a thread of its own, up to AHEAD bytes ahead of the reader: ffmpeg decodes the
    next stretch while the last one is being cleaned, instead of waiting for each read."""

    AHEAD = 1 << 23  # 8 MB: about 40 s of 16-bit stereo at 48 kHz

    def __init__(self, pipe):
        self._pipe = pipe
        self._buf = bytearray()
        self._eof = False
        self._closed = False
        self._cv = threading.Condition()
        self._thread = threading.Thread(target=self._run, name="crowd-stem-read", daemon=True)
        self._thread.start()

    def _run(self) -> None:
        while True:
            with self._cv:
                while len(self._buf) >= self.AHEAD and not self._closed:
                    self._cv.wait()
                if self._closed:
                    return
            try:
                chunk = self._pipe.read1(1 << 16) if hasattr(self._pipe, "read1") else self._pipe.read(1 << 16)
            except (OSError, ValueError):
                chunk = b""
            with self._cv:
                if chunk:
                    self._buf += chunk
                else:
                    self._eof = True
                self._cv.notify_all()
                if not chunk:
                    return

    def read(self, size: int) -> bytes:
        """`size` bytes, fewer only at the end of the stream."""
        with self._cv:
            while len(self._buf) < size and not self._eof:
                self._cv.wait()
            out = bytes(self._buf[:size])
            del self._buf[:size]
            self._cv.notify_all()
            return out

    def close(self) -> None:
        """Stop reading (the process is killed first, so a blocked read returns)."""
        with self._cv:
            self._closed = True
            self._cv.notify_all()
        self._thread.join(timeout=5)


# -- the bed --------------------------------------------------------------------

_CHUNK = 1 << 15
_POOL = ThreadPoolExecutor(max_workers=max(1, min(6, os.cpu_count() or 1)), thread_name_prefix="crowd-stem")


def _resample(x: np.ndarray, first: np.ndarray, phase: np.ndarray) -> np.ndarray:
    """One output sample per entry: the kernel row `phase` laid over the TAPS samples of `x` (n, channels)
    from `first`. Done in chunks side by side (numpy lets go of the lock while it works)."""
    windows = np.lib.stride_tricks.sliding_window_view(x, TAPS, axis=0)  # (len - TAPS + 1, channels, TAPS)

    def run(i: int) -> np.ndarray:
        j = min(i + _CHUNK, len(first))
        return np.einsum("nct,nt->nc", windows[first[i:j]], _KERNEL[phase[i:j]], optimize=True)

    starts = range(0, len(first), _CHUNK)
    if len(first) <= _CHUNK:
        return run(0)
    return np.concatenate(list(_POOL.map(run, starts)))


class Bed:
    """A camera's sound on the master's clock. Use as a context manager (it holds ffmpeg open)."""

    def __init__(self, project: Project, camera_id: str | None, sr: int = STEM_SR, fade_s: float = EDGE_FADE_S,
                 channels: int | None = None, clean: str | None = None, master: Path | None = None):
        """`clean`: take the PA out ("subtract" the master, or "high_pass"; None: the bed as it is),
        export/crowd_clean.py. `master`: the master file to subtract (unreadable: the high-pass)."""
        project = sound_view(project)  # room sound (boothsync.room) beside the cameras
        self.project, self.sr, self.fade_s = project, sr, fade_s
        self.stretches = bed_stretches(project, camera_id)
        self.channels = channels or bed_channels(self.stretches)
        self._streams: dict[str, _RecStream] = {}
        self.cleaner = None
        self._master: _MasterReader | None = None
        if clean is not None:
            from boothsync.export.crowd_clean import Cleaner

            readable = master is not None and Path(master).is_file()
            self._master = _MasterReader(Path(master), sr) if readable else None
            self.cleaner = Cleaner(lambda i0, n: self._raw(i0 / sr, n),
                                   self._master.read if self._master is not None else None,
                                   sr, clean)

    def __enter__(self) -> "Bed":
        return self

    def __exit__(self, *exc) -> None:
        self.close()

    def close(self) -> None:
        for s in self._streams.values():
            s.close()
        if self._master is not None:
            self._master.close()

    @property
    def unread(self) -> bool:
        """Some of what was asked for so far could not be read (a file is away)."""
        return any(s.unread for s in self._streams.values())

    @property
    def lost(self) -> bool:
        """A file went away (a drive unplugged) while it was read: what came after is silence that isn't its sound."""
        return any(s.lost for s in self._streams.values()) or (self._master is not None and not self._master.path.is_file())

    def heard(self, t0: float, t1: float) -> bool:
        """Whether the camera has any sound over master [t0, t1]."""
        return any(s.b > t0 and s.a < t1 for s in self.stretches)

    def _stream(self, rec: Recording) -> _RecStream:
        if rec.id not in self._streams:
            self._streams[rec.id] = _RecStream(rec, self.sr, self.channels)
        return self._streams[rec.id]

    def read(self, t0: float, n: int) -> np.ndarray:
        """`n` samples from master `t0` as float32 (n, channels): each one the camera's sound at that
        master moment, faded at the sound's own edges, with the PA taken out when asked, never over
        full scale. Cleaned, sample m is master sample round(t0 * sr) + m (within half a sample of t0's)."""
        if self.cleaner is not None:
            if not self.heard(t0 - 1.0, t0 + n / self.sr + 1.0):
                return np.zeros((n, self.channels), dtype=np.float32)
            out = self.cleaner.read(round(t0 * self.sr), n)
            # silence stays silence where the camera has no sound (the STFT spreads a frame's worth)
            t = t0 + np.arange(n) / self.sr
            inside = np.zeros(n, dtype=bool)
            for s in self.stretches:
                inside |= (t >= s.a) & (t <= s.b)
            out[~inside] = 0.0
            return soft_limit(out)
        return soft_limit(self._raw(t0, n))

    def _raw(self, t0: float, n: int) -> np.ndarray:
        """`read` as the camera has it: no PA taken out, no limit."""
        sr = self.sr
        out = np.zeros((n, self.channels), dtype=np.float32)
        for s in self.stretches:
            n0 = max(0, math.ceil((s.a - t0) * sr - 1e-9))
            n1 = min(n, math.ceil((s.b - t0) * sr - 1e-9))
            if n1 <= n0:
                continue
            sync = self.project.sync[s.rec.id]
            off = to_master(sync, 0.0)
            k = to_master(sync, 1.0) - off
            m = np.arange(n0, n1, dtype=np.float64)
            pos = ((t0 - off) * sr + m) / k  # where in the recording (in samples) each one is
            whole = np.floor(pos).astype(np.int64)
            phase = np.rint((pos - whole) * PHASES).astype(np.int64)
            lo = int(whole[0]) - _HALF + 1
            x = self._stream(s.rec).read(lo, int(whole[-1]) + _HALF - lo + 1)
            part = _resample(x, whole - whole[0], phase)
            t = t0 + m / sr
            if self.fade_s > 0:
                u = np.clip(np.minimum(t - s.a, s.b - t) / self.fade_s, 0.0, 1.0)
                part *= (0.5 - 0.5 * np.cos(np.pi * u)).astype(np.float32)[:, None]
            out[n0:n1] = part
        return out

    def mono(self, t0: float, n: int) -> np.ndarray:
        """`read`, mixed to one channel."""
        return self.read(t0, n).mean(axis=1)

    def stereo(self, t0: float, n: int) -> np.ndarray:
        """`read` as two channels (a mono camera on both sides)."""
        x = self.read(t0, n)
        return x if x.shape[1] == 2 else np.repeat(x[:, :1], 2, axis=1)


class _MasterReader:
    """The master as mono samples at `sr`. A file soundfile reads at `sr` (a WAV, AIFF or FLAC master) is
    read straight from disk, one open handle for the whole render; anything else goes through ffmpeg
    (_master_mono). Reading the WAV directly is the same samples ffmpeg gives (within its 16-bit
    rounding) at a fraction of the cost: no process per stretch, no decode."""

    def __init__(self, path: Path, sr: int):
        self.path, self.sr = path, sr
        self._fh: sf.SoundFile | None = None
        try:
            fh = sf.SoundFile(str(path))
            if fh.samplerate == sr:
                self._fh = fh
            else:
                fh.close()
        except (OSError, RuntimeError):
            self._fh = None

    def close(self) -> None:
        if self._fh is not None:
            self._fh.close()
            self._fh = None

    def read(self, i0: int, n: int) -> np.ndarray:
        """Samples [i0, i0 + n), silence before the start, past the end and where it can't be read."""
        if self._fh is None:
            return _master_mono(self.path, i0, n, self.sr)
        out = np.zeros(n, dtype=np.float32)
        lo, hi = max(i0, 0), min(i0 + n, self._fh.frames)
        if hi <= lo:
            return out
        try:
            self._fh.seek(lo)
            x = self._fh.read(hi - lo, dtype="float32", always_2d=True)
        except (OSError, RuntimeError):
            return _master_mono(self.path, i0, n, self.sr)
        out[lo - i0: lo - i0 + len(x)] = x.mean(axis=1) if x.shape[1] > 1 else x[:, 0]
        return out


def _master_mono(path: Path, i0: int, n: int, sr: int) -> np.ndarray:
    """Master samples [i0, i0 + n) at `sr`, mono; silence where it can't be read."""
    from boothsync.media.audio_clip import clip_samples

    out = np.zeros(n, dtype=np.float32)
    try:
        got = clip_samples(path, i0 / sr, (i0 + n) / sr, sr)
    except Exception:  # noqa: BLE001 - an unreadable stretch is silence: nothing is taken out there
        return out
    out[: min(n, len(got))] = got[:n]
    return out


def bed_channels(stretches: list[Stretch]) -> int:
    """2 when the camera records stereo (or more), else 1; 2 when no file can be asked."""
    for s in stretches:
        for path in s.rec.files:
            if Path(path).is_file():
                return 2 if audio_channels(path) >= 2 else 1
    return 2


def stops_early(project: Project, camera_id: str | None, t0: float, t1: float) -> list[str]:
    """The camera's files (their names) whose sound stops before the last moment of master [t0, t1] taken from them, though
    they say it goes on (a copy that was interrupted): the bed is silent from there."""
    out = []
    view = sound_view(project)
    for s in bed_stretches(project, camera_id):
        a, b = max(s.a, t0), min(s.b, t1)
        if b <= a:
            continue
        sync = view.sync[s.rec.id]
        ra, rb = to_recording(sync, a), to_recording(sync, b)
        sources, _ = _sources(s.rec, STEM_SR)
        for src in sources:
            if src.path is not None and src.start < rb * STEM_SR and src.end > ra * STEM_SR and src.path.name not in out \
                    and sound_stops(src.path, min(rb * STEM_SR, src.end) / STEM_SR - src.start / STEM_SR):
                out.append(src.path.name)
    return out


# -- the file -------------------------------------------------------------------


def stem_key(project: Project, camera_id: str | None, t0: float, seconds: float, sr: int = STEM_SR,
             clean: str | None = None, master: Path | None = None) -> str:
    """Ten hex characters that change when the stem would: the window, each recording's place on the
    master, and its files (path, size, time written); with the PA taken out, how, and the master file."""
    project = sound_view(project)
    parts: list = [STEM_VERSION, sr, EDGE_FADE_S, round(t0 * sr), round(seconds * sr)]
    if clean is not None:
        try:
            st = os.stat(master) if master is not None else None
            mark = (str(master), st.st_size, st.st_mtime_ns) if st else None
        except OSError:
            mark = (str(master), -1, -1)
        parts.append(("clean", CLEAN_VERSION, clean, mark))
    for s in bed_stretches(project, camera_id):
        sync = project.sync[s.rec.id]
        files = []
        for p in [*s.rec.files, s.rec.proxy_path or ""]:
            try:
                st = os.stat(p)
                files.append((p, st.st_size, st.st_mtime_ns))
            except OSError:
                files.append((p, -1, -1))
        parts.append((s.rec.id, repr(to_master(sync, 0.0)), repr(to_master(sync, 1.0)), repr(s.a), repr(s.b), files))
    return hashlib.sha256(repr(parts).encode()).hexdigest()[:10]


_PEAKS: dict[tuple[str, int, int], float] = {}


def stem_peak(path: Path) -> float:
    """The highest sample of a written stem (linear), read once per file."""
    st = path.stat()
    key = (str(path), st.st_size, st.st_mtime_ns)
    if key not in _PEAKS:
        peak = 0.0
        with sf.SoundFile(str(path)) as fh:
            while True:
                block = fh.read(BLOCK * 4, dtype="float32")
                if not len(block):
                    break
                peak = max(peak, float(np.max(np.abs(block))))
        _PEAKS[key] = peak
    return _PEAKS[key]


def render_stem(project: Project, camera_id: str | None, t0: float, seconds: float, dest: Path,
                sr: int = STEM_SR, cancel: Callable[[], bool] | None = None, clean: str | None = None,
                master: Path | None = None, progress: Callable[[float], None] | None = None) -> Stem | None:
    """Write the camera's bed over master [t0, t0 + seconds] to `dest` (16-bit WAV at `sr`, stereo when
    the camera is). The file appears only once it is whole. None, and no file, when the camera has no
    sound there, none of it can be read, or its file went away meanwhile. `cancel` is asked between blocks: True stops the render
    (StemCancelled); `progress` is told the fraction done after each block."""
    total = max(1, math.ceil(seconds * sr - 1e-9))
    part = dest.with_name(f"{dest.name}.{os.getpid()}-{threading.get_ident()}.part")  # two renders never share one
    with Bed(project, camera_id, sr, clean=clean, master=master) as bed:
        if not bed.heard(t0, t0 + seconds):
            return None
        dest.parent.mkdir(parents=True, exist_ok=True)
        peak = 0.0
        # a WAV holds 4 GB (over 6 h of stereo at 48 kHz); past that the same thing as RF64
        kind = "WAV" if total * bed.channels * 2 < 3_900_000_000 else "RF64"
        try:
            with sf.SoundFile(str(part), "w", samplerate=sr, channels=bed.channels, subtype="PCM_16", format=kind) as fh:
                for i in range(0, total, BLOCK):
                    if cancel is not None and cancel():
                        raise StemCancelled()
                    block = bed.read(t0 + i / sr, min(BLOCK, total - i))
                    peak = max(peak, float(np.max(np.abs(block)))) if len(block) else peak
                    fh.write(block)
                    if progress is not None:
                        progress(min(1.0, (i + len(block)) / total))
            if bed.lost or peak <= 0.0 and bed.unread:  # half a bed must not be kept as the whole one
                part.unlink(missing_ok=True)
                return None
            os.replace(part, dest)
        except BaseException:
            part.unlink(missing_ok=True)
            raise
        st = dest.stat()
        _PEAKS[(str(dest), st.st_size, st.st_mtime_ns)] = peak
        return Stem(path=str(dest), channels=bed.channels, peak=peak)


def ensure_stem(project: Project, camera_id: str | None, t0: float, seconds: float, folder: Path, name: str,
                sr: int = STEM_SR, cancel: Callable[[], bool] | None = None, clean: str | None = None,
                master: Path | None = None, progress: Callable[[float], None] | None = None) -> Stem | None:
    """The stem `<folder>/<name> <key>.wav` for this window, rendered unless it is already there (the
    key names its inputs, so the same export again reuses the file). None as render_stem."""
    dest = folder / f"{name} {stem_key(project, camera_id, t0, seconds, sr, clean, master)}.wav"
    if dest.is_file():
        try:
            with sf.SoundFile(str(dest)) as fh:
                channels = fh.channels
            return Stem(path=str(dest), channels=channels, peak=stem_peak(dest))
        except (OSError, RuntimeError):
            pass  # not a whole file: made again
    return render_stem(project, camera_id, t0, seconds, dest, sr, cancel, clean, master, progress)
