"""Never a black screen: every moment of an edit shows a camera's picture.

Cuts land on beats, so a cut can run on past the end of its camera's file (a GoPro chapter ends, the
camera stops) while another camera already has picture: that stretch is handed over to a camera that
has picture there, off the beat if it must be (a cut off the beat beats black). Only where no camera has
any picture at all (before every camera started, after every one stopped, both batteries out) does a
frame hold still: the last frame of the picture before the gap, else the first one after it.

`ensure_picture` runs over every edit as it is made, changed by hand, undone or redone, so the saved edit,
the app's program monitor and the export all show the same thing.

The same camera never jumps (`one_camera_shots`, its last step): two shots in a row on one camera are one
shot. On the same file they become one record (the earlier one's start, cut and reason; locked if either
was). Across two files of the camera (a GoPro chapter, a restart back to back) the later record stays,
because every clip of the export is cut from one file, but its cut is "continue": not a cut, and it shares
the earlier one's lock, Motion, direction and framing, so the two play as one shot with one move.
Held frames (no camera has picture) are not camera cuts and are left as they are.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence

from setcut.edit.models import Shot

SLIVER = 0.02  # s: coverage gaps shorter than this (rounding between back-to-back files) count as covered
NEAR_END = 0.3  # s: a stretch this close to the cut's end goes to the next cut's camera (no flash cut)
HOLD_BACK = 0.05  # s: a held last frame is taken this far before the recording's end (a whole frame)


def ensure_picture(
    shots: Sequence[Shot],
    recs: Mapping[str, tuple[float, float]],
    owner: Mapping[str, str],
) -> list[Shot]:
    """`shots` (contiguous, in order) with every stretch its own recording doesn't cover given a camera
    that has picture there, or a held frame where none has. `recs`: recording id -> (master start, end);
    `owner`: recording id -> its camera id. Shots that already have picture throughout come back as they
    are (a stale no_footage flag is dropped); the rest are split, and only the pieces on their own
    recording keep the cut's lock, Motion and framing."""
    live = {r: span for r, span in recs.items() if r in owner and span[1] > span[0]}
    out: list[Shot] = []
    for k, s in enumerate(shots):
        nxt = shots[k + 1] if k + 1 < len(shots) else None
        if s.hold is not None and s.recording_id in live and not _covering(live, s.start):
            out.append(s)  # a held frame stays one while still no camera has picture there
            continue
        if s.recording_id in live and _covers(live[s.recording_id], s.start, s.end):
            out.append(_own(s, s.start, s.end, first=True))
            continue
        out.extend(_fill(s, nxt, out, live, owner))
    return one_camera_shots(_join(out))


def _camera_shot(s: Shot) -> bool:
    """A shot showing its camera's moving picture (not a held frame, not a stretch with no picture at all)."""
    return s.camera_id is not None and s.recording_id is not None and s.hold is None and "no_footage" not in s.flags


def one_camera_shots(shots: Sequence[Shot]) -> list[Shot]:
    """`shots` with no two in a row on one camera (see the module docstring)."""
    out: list[Shot] = []
    for s in shots:
        q = out[-1] if out else None
        if q is None or not (_camera_shot(q) and _camera_shot(s) and q.camera_id == s.camera_id):
            # a "continue" whose camera no longer carries on from the shot before is a real cut again
            out.append(s.model_copy(update={"cut": "handover"}) if s.cut == "continue" else s)
            continue
        # the run's first record carries the shot's lock, Motion, direction and framing
        k = len(out) - 1
        while out[k].cut == "continue" and k > 0:
            k -= 1
        head = out[k]
        locked = head.locked or s.locked
        motion = head.motion if head.motion is not None else s.motion
        zoom_dir = head.zoom_dir or s.zoom_dir
        if (locked, motion, zoom_dir) != (head.locked, head.motion, head.zoom_dir):
            for j in range(k, len(out)):
                out[j] = out[j].model_copy(update={"locked": locked, "motion": motion, "zoom_dir": zoom_dir})
            q = out[-1]
        if s.recording_id == q.recording_id:
            span = s.end - q.start
            alive = (q.alive * (q.end - q.start) + s.alive * (s.end - s.start)) / span if span > 0 else q.alive
            flags = [*q.flags, *(f for f in s.flags if f not in q.flags)]
            out[-1] = q.model_copy(update={"end": s.end, "alive": round(alive, 4), "flags": flags, "effects": []})
        else:
            out.append(s.model_copy(update={
                "cut": "continue", "rate": None, "level": None, "locked": locked, "motion": motion,
                "zoom_dir": zoom_dir, "framing": head.framing}))
    return out


def whole_shots(shots: Sequence[Shot]) -> list[tuple[float, float]]:
    """(start, end) of each shot as the viewer sees it: a record and the "continue" records after it are one."""
    out: list[tuple[float, float]] = []
    for s in shots:
        if s.cut == "continue" and out:
            out[-1] = (out[-1][0], s.end)
        else:
            out.append((s.start, s.end))
    return out


def _covers(span: tuple[float, float], t0: float, t1: float) -> bool:
    return span[0] <= t0 + SLIVER and span[1] >= t1 - SLIVER


def _covering(live: Mapping[str, tuple[float, float]], x: float) -> list[str]:
    """Recordings with picture just after `x`."""
    return [r for r, (a, b) in live.items() if a <= x + SLIVER and b > x + SLIVER]


def _own(s: Shot, t0: float, t1: float, *, first: bool) -> Shot:
    """The part of `s` on its own recording: everything it carries but a stale no_footage flag."""
    return s.model_copy(update={
        "start": t0, "end": t1, "cut": s.cut if first else "handover", "hold": None,
        "flags": [f for f in s.flags if f not in ("no_footage", "held_frame")],
        "effects": s.effects if (t0, t1) == (s.start, s.end) else [],
    })


def _fill(s: Shot, nxt: Shot | None, done: list[Shot], live: Mapping[str, tuple[float, float]],
          owner: Mapping[str, str]) -> list[Shot]:
    pieces: list[Shot] = []
    x = s.start
    own = s.recording_id if s.recording_id in live else None
    while x < s.end - 1e-9:
        here = _covering(live, x)
        first = not pieces
        if own in here:
            end = min(s.end, live[own][1])
            pieces.append(_own(s, x, end, first=first))
        elif here:
            rid = _pick(here, x, s, nxt, [*done, *pieces], live, owner)
            end = min(s.end, live[rid][1])
            back = [a for r, (a, _) in live.items() if owner[r] == s.camera_id and x < a < end]
            if back:  # back to the cut's own camera the moment it has picture again
                end = min(back)
            pieces.append(s.model_copy(update={
                "start": x, "end": end, "camera_id": owner[rid], "recording_id": rid, "hold": None,
                "cut": s.cut if first else "handover", "locked": s.locked, "flags": [], "effects": [],
                "motion": None, "zoom_dir": None, "framing": None, "alive": 0.0,
            }))
        else:
            ahead = [a for a, _ in live.values() if a > x + SLIVER]
            end = min([s.end, *ahead])
            held = _held(x, end, pieces or done, live)
            if held is None:  # no recording anywhere: nothing to hold (an edit isn't made without one)
                pieces.append(s.model_copy(update={"start": x, "end": end, "flags": ["no_footage"], "effects": []}))
            else:
                rid, t = held
                pieces.append(s.model_copy(update={
                    "start": x, "end": end, "camera_id": owner[rid], "recording_id": rid, "hold": round(t, 3),
                    "cut": s.cut if first else "hold", "locked": s.locked, "flags": ["held_frame"], "effects": [],
                    "motion": None, "zoom_dir": None, "framing": None, "alive": 0.0,
                }))
        x = pieces[-1].end
    return _merge(pieces)


def _pick(here: list[str], x: float, s: Shot, nxt: Shot | None, before: list[Shot],
          live: Mapping[str, tuple[float, float]], owner: Mapping[str, str]) -> str:
    """The recording to hand over to at `x`: the cut's own camera's other recording, then the camera
    already on screen (the piece before) or, near the cut's end, the next cut's camera, so the picture
    doesn't flash to a third camera; else the one with picture longest."""
    prev = next((p.camera_id for p in reversed(before) if p.hold is None and p.camera_id and p.camera_id != s.camera_id), None)
    near_end = s.end - x <= NEAR_END
    order = [s.camera_id, nxt.camera_id if nxt else None, prev] if near_end else [s.camera_id, prev, nxt.camera_id if nxt else None]
    for cam in order:
        mine = [r for r in here if owner.get(r) == cam]
        if mine:
            return max(mine, key=lambda r: live[r][1])
    return max(here, key=lambda r: live[r][1])


def _held(x: float, end: float, before: list[Shot], live: Mapping[str, tuple[float, float]]) -> tuple[str, float] | None:
    """(recording, seconds into it) of the frame to hold over [x, end): the last frame of the picture just
    before, else the first frame of the picture just after, else the nearest picture at all."""
    if before and before[-1].hold is not None and before[-1].recording_id in live and abs(before[-1].end - x) <= 1e-6:
        return before[-1].recording_id, before[-1].hold  # the same frame holds on across a cut
    last = next((p for p in reversed(before) if p.recording_id in live and p.hold is None), None)
    if last is not None and abs(live[last.recording_id][1] - x) <= 1.0:
        a, b = live[last.recording_id]
        return last.recording_id, max(0.0, b - a - HOLD_BACK)
    after = [(a, r) for r, (a, _) in live.items() if a >= end - SLIVER]
    if after:
        a, r = min(after)
        return r, 0.0
    if not live:
        return None
    r, (a, b) = max(live.items(), key=lambda kv: kv[1][1])  # the latest picture before the gap
    return r, max(0.0, b - a - HOLD_BACK)


def _filler(s: Shot) -> bool:
    """A handed-over stretch (not a cut of the edit's own): no Motion, framing or effects of its own."""
    return s.hold is None and s.motion is None and s.framing is None and not s.effects and s.alive == 0.0


def _join(shots: list[Shot]) -> list[Shot]:
    """A handed-over stretch next to a cut on the same recording becomes part of that cut: the picture
    doesn't change there, so there's no cut. Locked cuts keep their edges."""
    out: list[Shot] = []
    for s in shots:
        q = out[-1] if out else None
        if (q is not None and q.hold is not None and s.hold is not None and (q.recording_id, q.hold) == (s.recording_id, s.hold)
                and q.locked == s.locked):
            out[-1] = q.model_copy(update={"end": s.end})  # one still frame held on: one held stretch
            continue
        same = (q is not None and q.recording_id is not None and q.recording_id == s.recording_id
                and q.camera_id == s.camera_id and q.hold is None and s.hold is None and q.locked == s.locked)
        if same and _filler(s) and s.cut == "handover":
            out[-1] = q.model_copy(update={"end": s.end})  # the cut runs on into the stretch
        elif same and _filler(q) and q.cut in ("handover", "hold") and not s.locked:
            out[-1] = s.model_copy(update={"start": q.start, "cut": q.cut})  # the next cut starts early
        else:
            out.append(s)
    return out


def _merge(pieces: list[Shot]) -> list[Shot]:
    """Neighbouring pieces on the same recording become one (no cut where the picture doesn't change)."""
    out: list[Shot] = []
    for p in pieces:
        q = out[-1] if out else None
        if q is not None and p.recording_id == q.recording_id and p.hold is None and q.hold is None and p.camera_id == q.camera_id:
            out[-1] = q.model_copy(update={"end": p.end, "effects": []})
        else:
            out.append(p)
    return out
