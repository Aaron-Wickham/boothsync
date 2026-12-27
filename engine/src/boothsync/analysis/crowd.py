"""How the crowd answered each drop, from the room camera's sound (for the drops' intensity).

The room camera is the one the export takes its room sound from (boothsync.export.full_set
room_camera_for: the user's pick, else the best mic). Around each drop its sound is read through the
existing loaders (boothsync.export.loudness.recording_window, on the recording's clock through its
sync) next to the master's, in CROWD_BAND (where cheering sits above the PA): the room's level over
the master's in the AFTER_S seconds from the drop against the BEFORE_S seconds before it. The PA is in
both, so what is left is the crowd: CROWD_FULL_DB more = 1, none = 0. None where no placed room
recording covers the drop, or either side is silent.
"""
from __future__ import annotations

import logging
import math
from pathlib import Path

import numpy as np

from boothsync.late import late
from boothsync import kept

butter = late("scipy.signal", "butter")
sosfiltfilt = late("scipy.signal", "sosfiltfilt")

log = logging.getLogger(__name__)

SR = 16000
CROWD_BAND = (1500.0, 6000.0)
BEFORE_S = 4.0
AFTER_S = 4.0
LEAD_S = 0.5  # the drop's first hit is the PA's; the cheer comes just after
CROWD_FULL_DB = 6.0
SILENT = 1e-5
CROWD_VERSION = 1  # raise it when the same sound would read differently (tests/test_kept.py)
_cache: dict = {}


def _db(x: np.ndarray) -> float | None:
    if not x.size:
        return None
    r = float(np.sqrt(np.mean(np.square(x.astype(np.float64)))))
    return 20 * math.log10(r) if r > SILENT else None


def crowd_at(master: Path, rec, sync, t: float) -> float | None:
    """The crowd's answer (0-1) to a drop at master time t on one placed room recording."""
    from boothsync.export.loudness import recording_window
    from boothsync.media.audio_clip import clip_samples
    from boothsync.sync.service import to_recording

    r0 = to_recording(sync, t - BEFORE_S)
    if r0 < 0 or to_recording(sync, t + LEAD_S + AFTER_S) > rec.duration_s:
        return None
    sos = butter(4, CROWD_BAND, "bandpass", fs=SR, output="sos")
    span = BEFORE_S + LEAD_S + AFTER_S
    m = clip_samples(Path(master), t - BEFORE_S, t + LEAD_S + AFTER_S, SR)
    r = recording_window(rec, r0, span, SR)
    n = min(len(m), len(r))
    if n < int(span * SR * 0.9):
        return None
    m, r = sosfiltfilt(sos, m[:n]), sosfiltfilt(sos, r[:n])
    cut, go = int(BEFORE_S * SR), int((BEFORE_S + LEAD_S) * SR)
    parts = [_db(r[:cut]), _db(m[:cut]), _db(r[go:]), _db(m[go:])]
    if any(p is None for p in parts):
        return None
    rb, mb, ra, ma = parts
    return float(np.clip(((ra - ma) - (rb - mb)) / CROWD_FULL_DB, 0.0, 1.0))


def crowd_answers(project, times: list[float], music_span: tuple[float, float]) -> dict[float, float | None]:
    """{drop time: crowd answer 0-1 or None} for the project's room camera (module docstring); every
    None when there is no room camera with sound."""
    out: dict[float, float | None] = {t: None for t in times}
    if project.master_audio is None or project.master_offline or not times:
        return out
    try:
        from boothsync.export.full_set import room_camera_for
        from boothsync.edit.footage import PLACED
        from boothsync.room import sound_view

        cam_id = room_camera_for(project, project.export_settings, music_span)
    except Exception:  # noqa: BLE001 - the crowd is an extra: no room camera, no crowd reading
        log.info("no room camera for the crowd reading", exc_info=True)
        return out
    project = sound_view(project)
    cam = next((c for c in project.cameras if c.id == cam_id), None)
    if cam is None:
        return out
    master = Path(project.master_audio.path)
    syncs = {r.id: project.sync.get(r.id) for r in cam.recordings}
    try:
        mtime = master.stat().st_mtime_ns
    except OSError:
        return out
    key_base = (str(master), mtime, cam_id,
                tuple((rid, s.offset_s, s.drift_ppm, s.nudge_s) for rid, s in syncs.items() if s is not None))
    disk = ("crowd", CROWD_VERSION, kept.file_mark(master), key_base, [[kept.file_mark(f) for f in r.files] for r in cam.recordings])
    was = kept.load_json("crowd", disk) or {}
    learnt = dict(was)
    for t in times:
        key = (key_base, round(t, 3))
        if key in _cache:
            out[t] = _cache[key]
            continue
        if f"{t:.3f}" in was:
            _cache[key] = out[t] = was[f"{t:.3f}"]
            continue
        val = None
        for rec in cam.recordings:
            s = syncs.get(rec.id)
            if s is None or s.status not in PLACED or rec.offline:
                continue
            try:
                val = crowd_at(master, rec, s, t)
            except Exception:  # noqa: BLE001 - an unreadable stretch: no reading there
                log.info("crowd reading failed at %.1f", t, exc_info=True)
                val = None
            if val is not None:
                break
        if len(_cache) > 2000:
            _cache.clear()
        _cache[key] = out[t] = val
        if val is not None:  # none heard may be a file that couldn't be read just now
            learnt[f"{t:.3f}"] = val
    if len(learnt) > len(was):
        kept.save_json("crowd", disk, learnt)
    return out
