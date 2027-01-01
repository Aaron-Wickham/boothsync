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

With `bad` (boothsync.edit.guard.bad_spans: start-up and stop frames, and footage the check found unusable),
`polish` runs too, until nothing changes: a shot running into bad picture ends just before it and the
stretch goes to a camera with good picture there (at a shot's head the camera before runs on, at its tail
the next one starts early); where none has good picture the shot keeps its own. Then no shot shorter than
SLIVER_BEATS beats or SLIVER_S seconds stays (the strobe's one-beat shots, `rate` 1, excepted): it becomes
part of the shot before it or after it, whichever has good picture over it (a cut on the beat stays on it).
What the user made stays as they made it: a locked shot, and one whose start they placed (cut "hand"), keep
their camera over bad picture and stay however short they are, and nothing tidied beside them moves the edges.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence

import numpy as np

from boothsync.edit.models import Shot

EDGE_S = 0.5  # s: start-up and stop frames at each real end of a recording (boothsync.edit.guard)

SLIVER = 0.02  # s: coverage gaps shorter than this (rounding between back-to-back files) count as covered
NEAR_END = 0.3  # s: a stretch this close to the cut's end goes to the next cut's camera (no flash cut)
HOLD_BACK = 0.05  # s: a held last frame is taken this far before the recording's end (a whole frame)


def ensure_picture(
    shots: Sequence[Shot],
    recs: Mapping[str, tuple[float, float]],
    owner: Mapping[str, str],
    *,
    bad: Mapping[str, Sequence[tuple[float, float]]] | None = None,
    beats: Sequence[float] | None = None,
    edges: Mapping[str, tuple[bool, bool]] | None = None,
) -> list[Shot]:
    """`_picture` (below), then with `bad` the `polish` until nothing changes (see the module docstring).
    `edges`: recording id -> whether its start / end is a real start or stop of the camera
    (boothsync.edit.guard.edges); with `bad`, those EDGE_S are no picture at all: where no other camera
    has picture there, the frame next to them holds."""
    if bad is None:
        return _picture(shots, recs, owner)
    origin = {r: span[0] for r, span in recs.items()}
    cut = {}
    for r, (a, b) in recs.items():
        head, tail = (edges or {}).get(r, (False, False))
        a1, b1 = a + (EDGE_S if head else 0.0), b - (EDGE_S if tail else 0.0)
        if b1 > a1:
            cut[r] = (a1, b1)
    out = _picture(shots, cut, owner, origin)
    live = {r: span for r, span in cut.items() if r in owner and span[1] > span[0]}
    bt = np.asarray(beats if beats is not None else [], float)
    for _ in range(8):
        nxt = _picture(polish(out, live, owner, bad, bt), cut, owner, origin)
        if nxt == out:
            break
        out = nxt
    return out


def _picture(
    shots: Sequence[Shot],
    recs: Mapping[str, tuple[float, float]],
    owner: Mapping[str, str],
    origin: Mapping[str, float] | None = None,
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
        out.extend(_fill(s, nxt, out, live, owner, origin or {}))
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
        # the run's first record carries the shot's lock, Motion, direction, colour and framing
        k = len(out) - 1
        while out[k].cut == "continue" and k > 0:
            k -= 1
        head = out[k]
        locked = head.locked or s.locked
        motion = head.motion if head.motion is not None else s.motion
        zoom_dir = head.zoom_dir or s.zoom_dir
        grade, grade_to = (head.grade, head.grade_to) if head.grade or head.grade_to else (s.grade, s.grade_to)
        look = head.look or s.look
        aim = head.aim or s.aim
        framing = head.framing if head.framing is not None else s.framing
        if (locked, motion, zoom_dir, grade, grade_to, look, aim, framing) != (
                head.locked, head.motion, head.zoom_dir, head.grade, head.grade_to, head.look, head.aim, head.framing):
            for j in range(k, len(out)):
                out[j] = out[j].model_copy(update={"locked": locked, "motion": motion, "zoom_dir": zoom_dir, "grade": grade, "grade_to": grade_to, "look": look, "aim": aim,
                                                   "framing": framing})
            q = out[-1]
        if s.recording_id == q.recording_id:
            span = s.end - q.start
            alive = (q.alive * (q.end - q.start) + s.alive * (s.end - s.start)) / span if span > 0 else q.alive
            flags = [*q.flags, *(f for f in s.flags if f not in q.flags)]
            out[-1] = q.model_copy(update={"end": s.end, "alive": round(alive, 4), "flags": flags,
                                            "stand_in": q.stand_in and s.stand_in, "effects": []})
        else:
            out.append(s.model_copy(update={
                "cut": "continue", "rate": None, "level": None, "locked": locked, "motion": motion,
                "zoom_dir": zoom_dir, "grade": grade, "grade_to": grade_to, "look": look, "aim": aim, "framing": framing}))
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


def run_spans(shots: Sequence[Shot]) -> dict[int, tuple[float, float]]:
    """{id(record): (start, end) of the whole shot it is part of}."""
    out: dict[int, tuple[float, float]] = {}
    run: list[Shot] = []
    for s in [*shots, None]:
        if run and (s is None or s.cut != "continue"):
            out.update({id(x): (run[0].start, run[-1].end) for x in run})
            run = []
        if s is not None:
            run.append(s)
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
          owner: Mapping[str, str], origin: Mapping[str, float]) -> list[Shot]:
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
                "motion": None, "zoom_dir": None, "grade": None, "grade_to": None, "look": None, "aim": None, "framing": None,
                "alive": 0.0, "stand_in": True,
            }))
        else:
            ahead = [a for a, _ in live.values() if a > x + SLIVER]
            end = min([s.end, *ahead])
            held = _held(x, end, pieces or done, live, origin)
            if held is None:  # no recording anywhere: nothing to hold (an edit isn't made without one)
                pieces.append(s.model_copy(update={"start": x, "end": end, "flags": ["no_footage"], "effects": []}))
            else:
                rid, t = held
                pieces.append(s.model_copy(update={
                    "start": x, "end": end, "camera_id": owner[rid], "recording_id": rid, "hold": round(t, 3),
                    "cut": s.cut if first else "hold", "locked": s.locked, "flags": ["held_frame"], "effects": [],
                    "motion": None, "zoom_dir": None, "grade": None, "grade_to": None, "look": None, "aim": None, "framing": None,
                    "alive": 0.0, "stand_in": False,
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


def _held(x: float, end: float, before: list[Shot], live: Mapping[str, tuple[float, float]],
          origin: Mapping[str, float] | None = None) -> tuple[str, float] | None:
    """(recording, seconds into it) of the frame to hold over [x, end): the last frame of the picture just
    before, else the first frame of the picture just after, else the nearest picture at all. `origin`:
    where each recording really starts, when `live` leaves its start-up frames out."""
    org = origin or {}
    if before and before[-1].hold is not None and before[-1].recording_id in live and abs(before[-1].end - x) <= 1e-6:
        return before[-1].recording_id, before[-1].hold  # the same frame holds on across a cut
    last = next((p for p in reversed(before) if p.recording_id in live and p.hold is None), None)
    if last is not None and abs(live[last.recording_id][1] - x) <= 1.0:
        a, b = live[last.recording_id]
        return last.recording_id, max(0.0, b - org.get(last.recording_id, a) - HOLD_BACK)
    after = [(a, r) for r, (a, _) in live.items() if a >= end - SLIVER]
    if after:
        a, r = min(after)
        return r, a - org.get(r, a)
    if not live:
        return None
    r, (a, b) = max(live.items(), key=lambda kv: kv[1][1])  # the latest picture before the gap
    return r, max(0.0, b - org.get(r, a) - HOLD_BACK)


def _filler(s: Shot) -> bool:
    """A handed-over stretch (not a cut of the edit's own): no Motion, colour, framing or effects of its own."""
    return s.hold is None and s.motion is None and not s.coloured and s.framing is None and s.aim is None and not s.effects and s.stand_in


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


# ------------------------------------------------------------------ polish

BAD_MIN = 0.05  # s: an overlap with bad picture shorter than this is rounding, not a bad frame
SLIVER_BEATS = 2.0
SLIVER_S = 0.5
_ON_BEAT = ("start", "beat", "kick", "drop", "lock", "hand", "song")


def _beats_between(bt: np.ndarray, t0: float, t1: float) -> float:
    if len(bt) < 2:
        return (t1 - t0) / 0.5

    def pos(x: float) -> float:
        if x <= bt[0]:
            return (x - bt[0]) / (bt[1] - bt[0])
        if x >= bt[-1]:
            return len(bt) - 1 + (x - bt[-1]) / (bt[-1] - bt[-2])
        i = int(np.searchsorted(bt, x, side="right")) - 1
        return i + float((x - bt[i]) / (bt[i + 1] - bt[i]))

    return pos(t1) - pos(t0)


def is_sliver(bt: np.ndarray, t0: float, t1: float) -> bool:
    """Shorter than SLIVER_BEATS beats or SLIVER_S seconds."""
    return t1 - t0 < SLIVER_S - 1e-6 or _beats_between(bt, t0, t1) < SLIVER_BEATS - 1e-3


def _bad_in(bad: Mapping[str, Sequence[tuple[float, float]]], rid: str, t0: float, t1: float) -> list[tuple[float, float]]:
    return [(max(a, t0), min(b, t1)) for a, b in bad.get(rid, ()) if min(b, t1) - max(a, t0) > BAD_MIN]


def good(live: Mapping[str, tuple[float, float]], bad: Mapping[str, Sequence[tuple[float, float]]],
         rid: str | None, t0: float, t1: float) -> bool:
    """Whether recording `rid` has good picture all through [t0, t1)."""
    return rid in live and _covers(live[rid], t0, t1) and not _bad_in(bad, rid, t0, t1)


def _good_until(live, bad, rid: str, x: float) -> float:
    """Where `rid`'s good picture from `x` ends (x itself: none at x)."""
    a, b = live[rid]
    if not (a <= x + SLIVER and b > x + BAD_MIN):
        return x
    end = b
    for p, q in bad.get(rid, ()):
        if q <= x + BAD_MIN:
            continue
        if p <= x + BAD_MIN:
            return x
        end = min(end, p)
        break
    return end


def _piece(s: Shot, t0: float, t1: float, *, first: bool) -> Shot:
    return _own(s, t0, t1, first=first)


def _other(s: Shot, rid: str, owner: Mapping[str, str], t0: float, t1: float, *, first: bool) -> Shot:
    return s.model_copy(update={
        "start": t0, "end": t1, "camera_id": owner[rid], "recording_id": rid, "hold": None,
        "cut": s.cut if first else "handover", "flags": [], "effects": [], "motion": None, "zoom_dir": None,
        "grade": None, "grade_to": None, "look": None, "aim": None, "framing": None, "alive": 0.0, "stand_in": True,
    })


def _mine(s: Shot) -> bool:
    """A shot the user made: locked, or its start placed by hand. Tidying leaves it alone."""
    return s.locked or s.cut == "hand"


def _runs_into(s: Shot | None, camera: str | None) -> bool:
    """Whether a stretch of `camera` just before `s` would take away the start the user gave it (one camera twice in a
    row is one shot)."""
    return s is not None and _mine(s) and _camera_shot(s) and s.camera_id == camera


def _runs_on(s: Shot | None, camera: str | None) -> bool:
    """Whether a stretch of `camera` just after `s` would make a locked shot longer."""
    return s is not None and s.locked and _camera_shot(s) and s.camera_id == camera


def _avoid_bad(shots: list[Shot], live, owner, bad) -> list[Shot]:
    out: list[Shot] = []
    for k, s in enumerate(shots):
        rid = s.recording_id
        if _mine(s) or not _camera_shot(s) or rid not in live or not _bad_in(bad, rid, s.start, s.end):
            out.append(s)
            continue
        prev = out[-1] if out else None
        before = prev.recording_id if prev is not None and _camera_shot(prev) else None
        nxt = shots[k + 1] if k + 1 < len(shots) else None
        after = nxt.recording_id if nxt is not None and _camera_shot(nxt) else None
        pieces: list[Shot] = []
        x = s.start
        for b0, b1 in _bad_in(bad, rid, s.start, s.end):
            if b1 <= x + 1e-9:
                continue
            if b0 > x + 1e-9:
                pieces.append(_piece(s, x, b0, first=not pieces))
                x = b0
            while x < b1 - 1e-9:
                alts = [(r, _good_until(live, bad, r, x)) for r in live if r != rid]
                alts = [(r, e) for r, e in alts if e > x + BAD_MIN
                        and not (x <= s.start + 1e-9 and _runs_on(prev, owner[r])) and not (e >= s.end - 1e-9 and _runs_into(nxt, owner[r]))]
                if not alts:
                    # nobody has good picture here: the shot keeps its own until someone does
                    starts = [z for r in live if r != rid for z in _good_starts(live, bad, r, x, b1)]
                    z = min([b1, *starts])
                    pieces.append(_piece(s, x, z, first=not pieces))
                    x = z
                    continue
                want = [before] if abs(x - s.start) <= 1e-9 else []
                if b1 >= s.end - 1e-9:
                    want.append(after)
                pick = next(((r, e) for r, e in alts if r in want and e >= min(b1, s.end) - 1e-9), None)
                if pick is None:
                    pick = max(alts, key=lambda re: (owner.get(re[0]) != s.camera_id, re[1]))
                z = min(s.end, pick[1])
                pieces.append(_other(s, pick[0], owner, x, z, first=not pieces))
                x = z
            if x >= s.end - 1e-9:
                break
        if x < s.end - 1e-9:
            pieces.append(_piece(s, x, s.end, first=not pieces))
        out.extend(pieces)
    return out


def _good_starts(live, bad, rid: str, x: float, limit: float) -> list[float]:
    """Times in (x, limit] where `rid`'s good picture begins."""
    a, b = live[rid]
    out = [a] if x < a <= limit else []
    out += [q for _, q in bad.get(rid, ()) if x < q <= limit and q < b]
    return out


def _runs(shots: Sequence[Shot]) -> list[tuple[int, int]]:
    out: list[tuple[int, int]] = []
    for i, s in enumerate(shots):
        if s.cut == "continue" and out:
            out[-1] = (out[-1][0], i + 1)
        else:
            out.append((i, i + 1))
    return out


def _no_slivers(shots: list[Shot], live, bad, bt: np.ndarray) -> list[Shot]:
    out = list(shots)
    tried: set[tuple[float, float]] = set()
    for _ in range(len(out) + 1):
        runs = _runs(out)
        hit = None
        for j, (a, b) in enumerate(runs):
            t0, t1 = out[a].start, out[b - 1].end
            if (t0, t1) in tried or not all(_camera_shot(x) for x in out[a:b]) or out[a].rate == 1 or any(map(_mine, out[a:b])):
                continue
            if is_sliver(bt, t0, t1):
                hit = j
                break
        if hit is None:
            return out
        a, b = runs[hit]
        t0, t1 = out[a].start, out[b - 1].end
        tried.add((t0, t1))
        prev = out[a - 1] if a > 0 else None
        nxt = out[b] if b < len(out) else None
        can_prev = (prev is not None and _camera_shot(prev) and not prev.locked and not _runs_into(nxt, prev.camera_id)
                    and good(live, bad, prev.recording_id, t0, t1))
        can_next = (nxt is not None and _camera_shot(nxt) and not _mine(nxt) and not _runs_on(prev, nxt.camera_id)
                    and good(live, bad, nxt.recording_id, t0, t1))
        order = ["next", "prev"] if out[a].cut in _ON_BEAT else ["prev", "next"]
        for way in order:
            if way == "prev" and can_prev:
                out[a - 1:b] = [prev.model_copy(update={"end": t1, "effects": []})]
                break
            if way == "next" and can_next:
                cut = out[a].cut if out[a].cut != "continue" else "handover"
                out[a:b + 1] = [nxt.model_copy(update={"start": t0, "cut": cut, "effects": [],
                                                       "rate": out[a].rate, "level": out[a].level})]
                break
        else:
            continue
        out = one_camera_shots(_join(out))
        tried.clear()
    return out


def polish(shots: Sequence[Shot], live: Mapping[str, tuple[float, float]], owner: Mapping[str, str],
           bad: Mapping[str, Sequence[tuple[float, float]]], beats: np.ndarray) -> list[Shot]:
    """One pass of the bad-picture and sliver rules (see the module docstring)."""
    out = one_camera_shots(_join(_avoid_bad(list(shots), live, owner, bad)))
    return one_camera_shots(_join(_no_slivers(out, live, bad, beats)))
