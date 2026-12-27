"""Which camera's mic makes the best room sound: each one scored on what it heard during the music.

- coverage: how much of the music (and 15 s either side, the usual handles) it has sound for, less
  stretches where it heard nothing while the music played (a dead or muted mic);
- clipping: the share of samples at full scale (a mic too close to a speaker);
- rumble: the share of its energy under RUMBLE_HZ (wind, a hand on the camera, a stand being knocked);
- steadiness: how much its level moves against the master's over the set (a camera carried about, or
  turned towards and away from the PA).

Read at WINDOWS moments over the music, on the master's clock (export/crowd_stem.Bed). A camera none of
whose sound can be read is not scored (`measured` False); the automatic pick then falls back to the
first camera with handles, as before.
"""
from __future__ import annotations

import hashlib
import math
import os
from pathlib import Path

import numpy as np
from pydantic import BaseModel

from boothsync import kept
from boothsync.export.crowd_stem import Bed, bed_stretches
from boothsync.project.models import Project
from boothsync.room import sound_view

SR = 16000
WINDOWS = 12
WINDOW_S = 3.0
HANDLE_S = 15.0
RUMBLE_HZ = 40.0
FULL = 0.98  # |sample| at or over this is clipped (camera limiters stop just under full scale)
DEAD_DB = -60.0
WEIGHTS = {"coverage": 0.35, "clipping": 0.25, "rumble": 0.2, "steadiness": 0.2}


class MicScore(BaseModel):
    camera_id: str
    label: str
    measured: bool
    score: float  # 0-1, higher is better
    coverage: float  # 0-1: share of the music and its handles with sound
    clipped: float  # share of samples clipped
    rumble: float  # share of energy under RUMBLE_HZ
    level_swing_db: float  # spread (sd) of its level against the master's
    parts: dict[str, float]  # each measure's own 0-1 score
    why: list[str]  # the measures that cost it, in words


SCORE_VERSION = 1  # raise it when a camera's sound would score differently (tests/test_kept.py)
_CACHE: dict[str, MicScore] = {}


def _key(project: Project, cam_id: str, span: tuple[float, float], master: Path | None) -> str:
    parts: list = [cam_id, [round(x, 3) for x in span], str(master)]
    for s in bed_stretches(project, cam_id):
        files = []
        for p in s.rec.files:
            try:
                st = os.stat(p)
                files.append((p, st.st_size, st.st_mtime_ns))
            except OSError:
                files.append((p, -1, -1))
        parts.append((s.rec.id, repr(s.a), repr(s.b), files))
    return hashlib.sha256(repr(parts).encode()).hexdigest()


def _rms_db(x: np.ndarray) -> float:
    return 10 * math.log10(float(np.mean(np.square(x, dtype=np.float64))) + 1e-20)


def score_camera(project: Project, cam_id: str, span: tuple[float, float], master: Path | None) -> MicScore:
    project = sound_view(project)
    cam = next(c for c in project.cameras if c.id == cam_id)
    key = _key(project, cam_id, span, master)
    if key in _CACHE:
        return _CACHE[key].model_copy(update={"label": cam.label})
    # the master too: its level is what the camera's is held against
    disk = (SCORE_VERSION, key, kept.file_mark(master) if master is not None else None)
    try:
        was = kept.load_json("room-mic", disk)
        if was is not None:
            _CACHE[key] = MicScore.model_validate(was)
            return _CACHE[key].model_copy(update={"label": cam.label})
    except ValueError:
        pass  # damaged: measured again
    m0, m1 = span
    lo, hi = m0 - HANDLE_S, m1 + HANDLE_S
    stretches = bed_stretches(project, cam_id)
    covered = sum(max(0.0, min(s.b, hi) - max(s.a, lo)) for s in stretches) / max(1e-9, hi - lo)
    n = int(WINDOW_S * SR)
    clipped = total = 0
    low = energy = 0.0
    diffs: list[float] = []
    dead = heard = 0
    missed = False  # something couldn't be read: a reading for now, not one to keep
    freqs = np.fft.rfftfreq(n, 1 / SR)
    from boothsync.media.audio_clip import clip_samples

    with Bed(project, cam_id, SR) as bed:
        for i in range(WINDOWS):
            t = m0 + (m1 - m0) * (i + 0.5) / WINDOWS - WINDOW_S / 2
            if not bed.heard(t, t + WINDOW_S):
                continue
            x = bed._raw(t, n)
            if not np.any(x):
                missed = True  # off, or a file that couldn't be read just now: the two look the same here
                if not bed.unread:  # read, and nothing there: a mic that was off
                    heard += 1
                    dead += 1
                continue
            heard += 1
            mono = x.mean(axis=1)
            clipped += int(np.count_nonzero(np.abs(x) >= FULL))
            total += x.size
            spec = np.abs(np.fft.rfft(mono - mono.mean())) ** 2
            low += float(spec[freqs < RUMBLE_HZ].sum())
            energy += float(spec.sum())
            room_db = _rms_db(mono)
            if room_db < DEAD_DB:
                dead += 1
                continue
            if master is not None and master.is_file():
                try:
                    mdb = _rms_db(clip_samples(master, t, t + WINDOW_S, SR))
                except Exception:  # noqa: BLE001 - the master unreadable here: no steadiness reading
                    mdb = None
                    missed = True
                if mdb is not None and mdb > DEAD_DB:
                    diffs.append(room_db - mdb)
            else:
                diffs.append(room_db)
    if heard == 0:
        out = MicScore(camera_id=cam_id, label=cam.label, measured=False, score=0.0, coverage=round(covered, 3),
                       clipped=0.0, rumble=0.0, level_swing_db=0.0, parts={}, why=[])
        _CACHE[key] = out
        return out
    coverage = covered * (1 - dead / max(1, heard))
    clip_share = clipped / max(1, total)
    rumble = low / energy if energy > 0 else 0.0
    swing = float(np.std(diffs)) if len(diffs) >= 2 else 0.0
    parts = {
        "coverage": max(0.0, min(1.0, coverage)),
        "clipping": 1.0 - min(1.0, clip_share / 0.01),  # 1 % of samples clipped scores 0
        "rumble": 1.0 - min(1.0, max(0.0, rumble - 0.05) / 0.3),
        "steadiness": 1.0 - min(1.0, max(0.0, swing - 1.0) / 6.0),
    }
    score = sum(WEIGHTS[k] * v for k, v in parts.items())
    why = []
    if parts["coverage"] < 0.9:
        why.append(f"Sound for {round(100 * coverage)}% of the music")
    if clip_share >= 0.0005:
        why.append(f"Clips in {clip_share * 100:.1f}% of its sound")
    if parts["rumble"] < 0.8:
        why.append("Wind or handling rumble")
    if parts["steadiness"] < 0.8:
        why.append(f"Its level swings ({swing:.0f} dB)")
    out = MicScore(camera_id=cam_id, label=cam.label, measured=True, score=round(score, 3),
                   coverage=round(coverage, 3), clipped=round(clip_share, 5), rumble=round(rumble, 3),
                   level_swing_db=round(swing, 2), parts={k: round(v, 3) for k, v in parts.items()}, why=why)
    _CACHE[key] = out
    if not bed.unread and not missed and (master is None or disk[2] is not None):  # heard whole: a drive that was away is tried again
        kept.save_json("room-mic", disk, out.model_dump())
    return out


def mic_scores(project: Project, span: tuple[float, float], camera_ids: list[str]) -> list[MicScore]:
    master = Path(project.master_audio.path) if project.master_audio else None
    return [score_camera(project, cid, span, master) for cid in camera_ids]


def best_mic(scores: list[MicScore]) -> str | None:
    """The best measured camera (ties: the first), None when none could be measured."""
    measured = [s for s in scores if s.measured]
    if not measured:
        return None
    return max(measured, key=lambda s: s.score).camera_id
