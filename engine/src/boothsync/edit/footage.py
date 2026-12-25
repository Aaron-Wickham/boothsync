"""Footage tracks: which recording of each camera is on air at every beat, and how alive it is.

Pure functions over the project (sync results), the per-recording `VideoAnalysis` and the
effective beat grid. A recording is placed when its sync status is ok, manual or needs_review;
its master span is `to_master(sync, 0 .. duration)`. Each beat owns the interval up to the next
beat; per-beat usable fraction and alive score are averaged over the video samples that interval
covers, via prefix sums, so `covers` (called per candidate interval by the generator) is O(log n).

Content: alive is how much the picture moves (and how steady the camera is), scaled by its quality
where the footage check measured it (`sharp` against the camera's own footage, and `exposure`): a soft
or badly exposed stretch is that much less alive (down to QUALITY_FLOOR). Each beat also keeps the
picture's `movement` alone (0-1 against the camera's own footage; NaN unmeasured), which the role
rules read for a crowd camera, and `present`, the share of the beat with the DJ in frame (NaN where
nobody was looked for), which the drop opener reads.
"""
from __future__ import annotations

from dataclasses import dataclass, field

import numpy as np

from boothsync.edit.video import VideoAnalysis
from boothsync.project.models import Motion, Project, Role
from boothsync.sync.service import to_master

PLACED = frozenset({"ok", "manual", "needs_review"})
# roles whose picture is a person: where the people check has run (boothsync.edit.people), a beat with
# nobody in frame (the DJ stepped away, the booth is empty) is that much less alive
PERSON_ROLES = frozenset({"dj_face", "behind_dj", "booth"})
PRESENT_FLOOR = 0.2  # alive x this when nobody is in frame for the whole beat
PRESENT_CONF = 0.5  # a person box at least this sure counts
UNMEASURED_ALIVE = 0.5
MOTION_WEIGHT, STEADY_WEIGHT = 0.75, 0.25
MOBILE_SHAKE_W, GIMBAL_SHAKE_W, FIXED_SHAKE_W = 0.4, 0.7, 1.0
SHAKE_WEIGHT = {"fixed": FIXED_SHAKE_W, "gimbal": GIMBAL_SHAKE_W, "mobile": MOBILE_SHAKE_W}
COVER_MIN_USABLE = 0.9
BEAT_USABLE_MIN = 0.5
QUALITY_FLOOR = 0.6  # alive x this for the softest, worst exposed picture of a camera


@dataclass(eq=False)
class CamTrack:
    camera_id: str
    role: Role
    motion: Motion
    rec_at: list[str | None]  # recording on air at each beat, None in a gap
    usable: np.ndarray  # bool per beat
    alive: np.ndarray  # float 0-1 per beat
    measured: bool
    # Lookup data for `covers` (derived from the beat grid; not part of the public contract).
    beat_times: np.ndarray = field(default_factory=lambda: np.zeros(0))
    usable_frac: np.ndarray = field(default_factory=lambda: np.zeros(0))
    _cum_usable: np.ndarray = field(default_factory=lambda: np.zeros(1))
    _cum_breaks: np.ndarray = field(default_factory=lambda: np.zeros(1, dtype=np.int64))
    movement: np.ndarray | None = None  # float 0-1 per beat, NaN unmeasured (None: nothing measured)
    present: np.ndarray | None = None  # DJ in frame 0-1 per beat, NaN not looked for (None: never)
    shake: np.ndarray | None = None  # mean camera shake (px per frame) per beat, NaN unmeasured (None: never)


def recording_spans(project: Project) -> dict[str, tuple[float, float]]:
    """Placed recording id -> (master start, master end)."""
    spans: dict[str, tuple[float, float]] = {}
    for cam in project.cameras:
        for rec in cam.recordings:
            sync = project.sync.get(rec.id)
            if sync is None or sync.status not in PLACED:
                continue
            spans[rec.id] = (to_master(sync, 0.0), to_master(sync, rec.duration_s))
    return spans


def recording_owner(project: Project) -> dict[str, str]:
    """Recording id -> the id of the camera it belongs to."""
    return {rec.id: cam.id for cam in project.cameras for rec in cam.recordings}


def _percentile_norm(values: np.ndarray, pool: np.ndarray, flat: float = 0.5) -> np.ndarray:
    """0-1 by the pool's p10-p90; `flat` when the pool has no spread to normalise by."""
    if pool.size == 0:
        return np.full(values.shape, flat)
    lo, hi = np.percentile(pool, [10, 90])
    if hi - lo < 1e-9:
        return np.full(values.shape, flat)
    return np.clip((values - lo) / (hi - lo), 0.0, 1.0)


def _prefix(a: np.ndarray) -> np.ndarray:
    return np.concatenate(([0.0], np.cumsum(a)))


DJ_REACH = {"dj_face": 0.15, "behind_dj": 0.2, "booth": 0.25}  # how far (picture widths) the DJ moves from their spot
DJ_SIZE = 0.6  # ... and at least this share of their usual size (someone further back is not the DJ)


def dj_spot(pa) -> tuple[float, float] | None:
    """(centre across, height) of the DJ in this recording: the median of the largest person in each
    sample (the DJ is the one in front of the camera all set long). None: nobody seen."""
    xs, hs = [], []
    for s in pa.samples:
        sure = [b for b in s if b.conf >= PRESENT_CONF]
        if sure:
            b = max(sure, key=lambda b: b.w * b.h)
            xs.append(b.x)
            hs.append(b.h)
    return (float(np.median(xs)), float(np.median(hs))) if xs else None


def _dj_there(pa, role: str) -> np.ndarray:
    """Prefix sums of whether each people sample has the DJ in frame: a person at the DJ's spot (dj_spot,
    within DJ_REACH for the role) at nearly their size; anyone else (a friend at the side, the crowd behind)
    doesn't count. Worked out once per check and role: every edit and undo asks."""
    memo = getattr(pa, "_memo", None)
    if memo is not None and ("there", role) in memo:
        return memo["there", role]
    spot = dj_spot(pa)
    reach = DJ_REACH.get(role, 0.25)

    def dj_in(s) -> bool:
        if spot is None:
            return False
        return any(b.conf >= PRESENT_CONF and abs(b.x - spot[0]) <= reach and b.h >= DJ_SIZE * spot[1] for b in s)

    cs = _prefix(np.array([dj_in(s) for s in pa.samples], dtype=float))
    if memo is not None:
        memo["there", role] = cs
    return cs


def _presence(pa, r0: np.ndarray, r1: np.ndarray, role: str = "dj_face") -> np.ndarray:
    """Per beat: the fraction of people samples in recording time [r0, r1) with the DJ in frame (_dj_there).
    1 where no sample falls in it."""
    cs = _dj_there(pa, role)
    m = len(cs) - 1
    s0 = np.clip(np.floor(r0 * pa.rate).astype(int), 0, m)
    s1 = np.clip(np.maximum(np.ceil(r1 * pa.rate).astype(int), s0 + 1), 0, m)
    cnt = s1 - s0
    return np.where(cnt > 0, (cs[s1] - cs[s0]) / np.maximum(cnt, 1), 1.0)


def _quality(v: VideoAnalysis, sharp_pool: np.ndarray) -> np.ndarray:
    """Per sample, QUALITY_FLOOR-1: focus against the camera's own footage, and exposure. 1 where not measured."""
    n = len(v.usable)
    q = np.ones(n)
    if v.sharp is not None and len(v.sharp) == n:
        q *= 0.5 + 0.5 * _percentile_norm(np.asarray(v.sharp, float), sharp_pool, flat=1.0)
    if v.exposure is not None and len(v.exposure) == n:
        q *= np.clip(np.asarray(v.exposure, float), 0.0, 1.0)
    return QUALITY_FLOOR + (1.0 - QUALITY_FLOOR) * q


def footage_tracks(
    project: Project, videos: dict[str, VideoAnalysis | None], beat_times: np.ndarray,
    people: dict | None = None,
    allowed: set[str] | frozenset[str] | None = None,
) -> list[CamTrack]:
    """`people`: recording id -> PeopleAnalysis for the cameras in PERSON_ROLES (missing = not checked).
    `allowed`: only these recordings (the automatic edit's, boothsync.edit.guard.auto_recordings); a camera
    with none of them gets no track. None = every placed recording."""
    beats = np.asarray(beat_times, dtype=float)
    n = len(beats)
    if n > 1:
        step = float(np.median(np.diff(beats)))
        ends = np.append(beats[1:], beats[-1] + step)
    else:
        ends = beats + 0.5
    tracks: list[CamTrack] = []
    for cam in project.cameras:
        if not cam.recordings:
            continue  # no footage at all (e.g. its only import failed): nothing to cut to, no share in the mix
        placed = []
        for rec in cam.recordings:
            sync = project.sync.get(rec.id)
            if sync is not None and sync.status in PLACED and (allowed is None or rec.id in allowed):
                placed.append((to_master(sync, 0.0), to_master(sync, rec.duration_s), rec, sync))
        placed.sort(key=lambda p: p[0])
        if allowed is not None and not placed:
            continue
        w = SHAKE_WEIGHT.get(cam.motion, FIXED_SHAKE_W)

        # Normalisation pool: this camera's own usable samples, across its recordings.
        vids = {p[2].id: videos.get(p[2].id) for p in placed}
        pool_m = [np.asarray(v.motion)[np.asarray(v.usable, dtype=bool)] for v in vids.values() if v]
        pool_s = [np.asarray(v.shake)[np.asarray(v.usable, dtype=bool)] for v in vids.values() if v]
        pool_q = [np.asarray(v.sharp)[np.asarray(v.usable, dtype=bool)] for v in vids.values()
                  if v and v.sharp is not None and len(v.sharp) == len(v.usable)]
        pm = np.concatenate(pool_m) if pool_m else np.zeros(0)
        ps = np.concatenate(pool_s) if pool_s else np.zeros(0)
        pq = np.concatenate(pool_q) if pool_q else np.zeros(0)
        movement = np.full(n, np.nan)
        present = np.full(n, np.nan)
        shake = np.full(n, np.nan)

        rec_at: list[str | None] = [None] * n
        covered = np.zeros(n, dtype=bool)
        ufrac = np.zeros(n)
        alive = np.zeros(n)
        for start, end, rec, sync in placed:
            mine = (~covered) & (beats >= start) & (beats < end)
            idx = np.nonzero(mine)[0]
            if idx.size == 0:
                continue
            covered[idx] = True
            for i in idx:
                rec_at[i] = rec.id
            v = vids[rec.id]
            if v is None:
                ufrac[idx] = 1.0
                alive[idx] = UNMEASURED_ALIVE
                continue
            us = np.asarray(v.usable, dtype=bool)
            mo = np.asarray(v.motion, dtype=float)
            sh = np.asarray(v.shake, dtype=float)
            mn = _percentile_norm(mo, pm)
            sa = MOTION_WEIGHT * mn + STEADY_WEIGHT * (1.0 - w * _percentile_norm(sh, ps, flat=0.0))
            sa = sa * _quality(v, pq)
            sa = np.where(us, sa, 0.0)
            cu, ca = _prefix(us.astype(float)), _prefix(sa)
            cm = _prefix(np.where(us, mn, 0.0))
            ck = _prefix(np.where(us, np.nan_to_num(sh), 0.0))
            m = len(us)
            k = 1.0 + sync.drift_ppm * 1e-6
            off = sync.offset_s + sync.nudge_s
            r0 = (beats[idx] - off) / k
            r1 = (np.minimum(ends[idx], end) - off) / k
            # Samples past the end of a truncated analysis count as unusable: the denominator
            # keeps them, the prefix sums stop at m.
            s0 = np.maximum(np.floor(r0 * v.rate).astype(int), 0)
            s1 = np.maximum(np.ceil(r1 * v.rate).astype(int), s0 + 1)
            cnt = s1 - s0
            uc = cu[np.minimum(s1, m)] - cu[np.minimum(s0, m)]
            ufrac[idx] = uc / cnt
            alive[idx] = np.where(uc > 0, (ca[np.minimum(s1, m)] - ca[np.minimum(s0, m)]) / np.maximum(uc, 1.0), 0.0)
            movement[idx] = np.where(uc > 0, (cm[np.minimum(s1, m)] - cm[np.minimum(s0, m)]) / np.maximum(uc, 1.0), np.nan)
            shake[idx] = np.where(uc > 0, (ck[np.minimum(s1, m)] - ck[np.minimum(s0, m)]) / np.maximum(uc, 1.0), np.nan)
            pa = (people or {}).get(rec.id)
            if pa is not None and pa.samples:
                pr = _presence(pa, r0, r1, cam.role if cam.role in PERSON_ROLES else "booth")
                present[idx] = pr
                if cam.role in PERSON_ROLES:
                    alive[idx] *= PRESENT_FLOOR + (1.0 - PRESENT_FLOOR) * pr
        usable = covered & (ufrac >= BEAT_USABLE_MIN)
        alive = np.where(usable, alive, 0.0)
        codes = {rid: j for j, rid in enumerate(sorted({r for r in rec_at if r}))}
        code_arr = np.array([codes.get(r, -1) if r else -1 for r in rec_at], dtype=np.int64)
        breaks = np.concatenate(([0], (code_arr[1:] != code_arr[:-1]).astype(np.int64))) if n else np.zeros(0, dtype=np.int64)
        tracks.append(CamTrack(
            camera_id=cam.id, role=cam.role, motion=cam.motion, rec_at=rec_at, usable=usable,
            alive=np.clip(alive, 0.0, 1.0), measured=any(v is not None for v in vids.values()),
            beat_times=beats, usable_frac=np.where(covered, ufrac, 0.0),
            _cum_usable=_prefix(np.where(covered, ufrac, 0.0)), _cum_breaks=_prefix(breaks.astype(float)),
            movement=movement if not np.isnan(movement).all() else None,
            present=present if not np.isnan(present).all() else None,
            shake=shake if not np.isnan(shake).all() else None,
        ))
    return tracks


def covers(
    track: CamTrack, t0: float, t1: float, recs: dict[str, tuple[float, float]]
) -> str | None:
    """The one recording covering [t0, t1] with >= 90 % usable samples, else None."""
    bt = track.beat_times
    n = len(bt)
    if n == 0:
        return None
    a = int(np.searchsorted(bt, t0, side="left"))
    b = int(np.searchsorted(bt, t1, side="left"))
    # [t0, bt[a]) belongs to the beat before a; the beat holding t1 is b-1 (bt[b-1] < t1).
    if a > 0 and (a == n or bt[a] > t0 + 1e-9):
        a -= 1
    b = max(b, a + 1)
    rid = track.rec_at[a]
    if rid is None:
        return None
    # Same recording on every beat: no change of code inside (a, b-1] and no gap.
    if track._cum_breaks[b] - track._cum_breaks[a + 1] != 0:
        return None
    span = recs.get(rid)
    if span is None or t0 < span[0] - 1e-9 or t1 > span[1] + 1e-9:
        return None
    if (track._cum_usable[b] - track._cum_usable[a]) / (b - a) < COVER_MIN_USABLE:
        return None
    return rid


def most_overlap(rec_ids, recs: dict[str, tuple[float, float]], t0: float, t1: float) -> str | None:
    """Of `rec_ids`, the placed recording whose master span overlaps [t0, t1) the most (None when
    none does); ties go to the first by id."""
    best, best_len = None, 1e-6
    for r in sorted(rec_ids):
        span = recs.get(r)
        if span is None:
            continue
        lap = min(t1, span[1]) - max(t0, span[0])
        if lap > best_len:
            best, best_len = r, lap
    return best
