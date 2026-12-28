"""Which of the people seen in a recording is the DJ, from its first sample to its last.

`edit/people.py` finds people frame by frame; it doesn't say who is who. Picking the nearest box each
time follows whoever the DJ walks past. Here one path is chosen through the whole recording at once
(Viterbi): the cheapest way through all the boxes, or through "not seen", so one wrong frame costs more
than it saves. A box costs less the more it looks like the DJ:

- size: the DJ stands in front of the camera, a bystander further back is smaller. Against the
  recording's own usual size (the median of each sample's largest person).
- place: near where the DJ usually stands, and reaching as far down the picture as they do (behind the
  decks). How much each counts depends on the camera's role (`ROLE_WEIGHTS`).
- how sure the detector is.

Going from one box to the next costs more the further apart and the less alike in size they are. Links
reach over up to GAP_S without the DJ, so a few missed samples don't lose who was followed; a longer
time away goes through "not seen", which remembers nobody.

Someone seen without a break is one person (`_same`), and what they look like is judged over all that while:
the DJ walking to the back of the room stays the DJ, a friend stepping up to the camera stays a friend. Where
the path still says "not seen", it is carried on for as long as that same person is there (`_carried`): to the
picture's side as they leave, and from it as they come back.

`poses` are the people the body poses found, each as a box (`people.pose_box`). They know what the boxes don't
(`_with_poses`): someone bent over, leaning far to one side or turned away, whom the detector misses for a second
or two, and which of two heads in a big box belongs to the shoulders below it. Someone only a pose found never
starts a path: they fill it in between two sightings of the DJ (`_filled`), when they could be them.

Someone the path only visits, away from the DJ and back, is somebody who came up while the DJ was out of sight
(`_detours`).

`pins` are the user's "this is the DJ" clicks (`_clicked`: whose head it is nearest, in their own size): the path must go through the person clicked, and "looks
like the DJ" then means "looks like the person clicked" (so someone smaller than a bystander can be
followed). They are held for a few seconds around the click, while nobody else can be mistaken for them.

The path becomes the DJ's head per sample (`Seen`): the face or pose head found in the box, unless it is
someone else's inside a big box; short gaps bridged straight; the odd stray sample smoothed away.
"""
from __future__ import annotations

import math
import time
from collections.abc import Container, Sequence
from copy import copy
from typing import NamedTuple, Protocol

import numpy as np

# A long recording takes about half a second of solid Python: it steps aside this often (samples) and this long
# (s), so an undo or a click asked for meanwhile is answered at once instead of after it.
ASIDE_EVERY = 32
ASIDE_S = 0.0002

SURE = 0.5  # a person box at least this sure counts (footage.PRESENT_CONF)
SIZE_COST = 3.0  # x ln(usual area / this area), for a box smaller than the DJ
PIN_SIZE_COST = 2.0  # x |ln(area ratio)|, bigger or smaller, once the user has said who the DJ is
SIZE_MAX = 8.0
CONF_COST = 2.0  # x (1 - conf)
PLACE_REACH = 0.3  # picture widths from the usual spot at which the whole place cost counts
LOW_COST = 5.0  # x how much higher (picture heights) the box ends than the DJ's usually does, at most LOW_MAX
LOW_MAX = 2.0
HIDDEN_COST = 4.5  # per sample "not seen"
HIDE_COST = 3.0  # going into "not seen", and coming out of it
MOVE_COST = 15.0  # x (|dx| + |dy|) / height, from one sample to the next: someone near the camera crosses it faster
GROW_COST = 4.0  # x |ln(height ratio)|
LINK_MAX = 12.0  # a link costs no more than this ...
PIN_LINK_MAX = 40.0  # ... unless the user said who the DJ is: then leaving that person has to be worth it
GAP_S = 2.0  # a link reaches over this long without the DJ
DRIFT = 0.04  # picture widths per missed sample they may have moved for free
BRIDGE_S = 1.5  # shorter gaps are bridged straight from where they were to where they are again
EDGE = 0.01  # a box this near the picture's side is cut off by it
CARRY_REACH = 0.35  # x their height: how far from where they were heading someone hurrying is still taken for them
TURN = 0.06  # picture widths, for someone whose speed isn't known
HEAD_REACH = 0.3  # box widths a head may be from where it usually is in the box
HURRY = 0.05  # picture widths from one sample to the next
PIN_REACH = 0.12  # a click this far outside a box (picture widths) is still that person
SAME_POINT = 2e-4  # a click this near someone's head (picture widths) is the app sending that head
PIN_HOLD_S = 3.0  # the person clicked is held this long before and after, while there is no mistaking them:
HOLD_STEP = 0.1  # ... they move no further than this from one sample to the next
BESIDE_S = 0.5  # someone seen beside the DJ for this long in all is not the DJ ...
BESIDE_CLEAR = 0.5  # ... when they look this much less like the DJ (cost) than the one followed meanwhile
BESIDE_APART = 0.6  # ... and stand this many box widths away: not the same person found twice
DETOUR_JUMP = 0.12  # picture widths between two people followed one after the other: not the same person moving
DETOUR_S = 12.0  # someone followed for less than this, away from the DJ and back, is not the DJ
BESIDE_PASSES = 3  # look for them, and for the DJ again without them, this many times at most
NOT_DJ = 16.0  # how unlike the DJ (cost) they count as from then on
FOUND_REACH = 0.2  # as far as this (picture widths and heights) from where someone was lost, they are found again ...
FOUND_LIKE = 2.0  # ... unless the one found looks this much more like the DJ (cost)
MISS_S = 0.5  # the same person may be missed this long and still be known for them
HOLD_CLEAR = 2.0  # ... and the next person is this many times further off
FILL_LIKE = 2.5  # how unlike the DJ (cost) someone may look who is taken for them where the path left a sample out
FILL_PACE = 0.6  # picture widths per second a head moves at most, bending or stepping aside
POSE_ALIKE = 0.6  # |ln(width ratio)| of a box and a body pose that can be the same person
POSE_BIG = 0.6  # a body pose without a box counts as someone missed when it is this share of the DJ's usual width
POSE_FACE = 0.05  # picture widths: the face found this near the pose's head is that head, and better placed

# (size, place): how much each says "this is the DJ" on a camera of this role
ROLE_WEIGHTS = {"dj_face": (1.2, 0.8), "booth": (0.8, 2.0), "behind_dj": (0.8, 2.0)}
OTHER_ROLE = (1.0, 1.2)


class BoxLike(Protocol):
    x: float
    w: float
    h: float
    conf: float


TRACK_VERSION = 2  # raise it when the same boxes would be followed differently (tests/test_kept.py)


class Seen(NamedTuple):
    """The DJ in one sample (picture fractions): their head, and the box around them."""

    hx: float
    hy: float
    x: float
    y: float
    w: float
    h: float


Pin = tuple[float, float, float | None]  # (recording time, across, down) of a click on the DJ


def _of(b: BoxLike, name: str, other: float) -> float:
    v = getattr(b, name, None)
    return other if v is None else float(v)


class _Boxes:
    """One sample's boxes as arrays."""

    __slots__ = ("x", "y", "w", "h", "conf", "hx", "hy", "head", "n", "sure")

    def __init__(self, boxes: Sequence[BoxLike]):
        sure = [b for b in boxes if b.conf >= SURE]
        self.n = len(sure)
        self.sure = np.zeros(self.n, bool)  # the head is known to be theirs: it sits on their own shoulders
        self.x = np.array([b.x for b in sure], float)
        self.y = np.array([_of(b, "y", 0.5) for b in sure], float)
        self.w = np.array([b.w for b in sure], float)
        self.h = np.array([b.h for b in sure], float)
        self.conf = np.array([b.conf for b in sure], float)
        self.head = np.array([getattr(b, "fx", None) is not None for b in sure], bool)
        self.hx = np.array([_of(b, "fx", b.x) for b in sure], float)
        top = self.y - self.h / 2
        self.hy = np.array([_of(b, "fy", float(top[i] + 0.25 * self.h[i])) for i, b in enumerate(sure)], float)

    def cut(self) -> np.ndarray:
        """Which boxes the side of the picture cuts off."""
        return (self.x - self.w / 2 < EDGE) | (self.x + self.w / 2 > 1 - EDGE)

    def add(self, x: float, y: float, w: float, h: float, hx: float | None = None, hy: float | None = None,
            conf: float = 1.0, sure: bool = False) -> int:
        """A person the detector missed, their head where it was seen just before or after, or was clicked."""
        for name, v in (("x", x), ("y", y), ("w", w), ("h", h), ("conf", conf), ("hx", x if hx is None else hx),
                        ("hy", y - 0.25 * h if hy is None else hy)):
            setattr(self, name, np.append(getattr(self, name), v))
        self.head = np.append(self.head, True)
        self.sure = np.append(self.sure, sure)
        self.n += 1
        return self.n - 1


def _usual(frames: list[_Boxes]) -> tuple[float, float, float, float] | None:
    """(area, across, bottom edge, height) the DJ usually has: medians of each sample's largest person."""
    rows = []
    for f in frames:
        if f.n:
            i = int(np.argmax(f.w * f.h))
            rows.append((f.w[i] * f.h[i], f.x[i], f.y[i] + f.h[i] / 2, f.h[i]))
    if not rows:
        return None
    area, x, low, h = np.median(np.array(rows), axis=0)
    return float(area), float(x), float(low), float(h)


def _usual_width(frames: list[_Boxes]) -> float:
    """How wide the largest person in a sample usually is."""
    return float(np.median([f.w.max() for f in frames if f.n])) if any(f.n for f in frames) else 0.0


def _with_poses(f: _Boxes, poses: Sequence[BoxLike], big: float) -> list[BoxLike]:
    """What the body poses know put into one sample's boxes. A pose whose head is in the upper part of a box as wide
    as it is that person: the box takes its head (the face, when it is the same head). Returned are those that fit no
    box and are `big` wide or more: someone the detector missed."""
    taken: set[int] = set()
    fits = []
    for p, b in enumerate(poses):
        px, py = _of(b, "fx", b.x), _of(b, "fy", 0.5)
        for k in range(f.n):
            alike = abs(math.log(max(b.w, 1e-6) / max(f.w[k], 1e-6)))
            if alike <= POSE_ALIKE and abs(px - f.x[k]) <= f.w[k] / 2 and abs(py - (f.y[k] - f.h[k] / 4)) <= 0.4 * f.h[k]:
                fits.append((alike + abs(b.x - f.x[k]) / f.w[k] + abs(b.y - f.y[k]) / f.h[k], p, k))
    left = set(range(len(poses)))
    for _, p, k in sorted(fits):
        if p not in left or k in taken:
            continue
        left.discard(p)
        taken.add(k)
        b = poses[p]
        if not (f.head[k] and abs(f.hx[k] - b.fx) <= POSE_FACE and abs(f.hy[k] - b.fy) <= 2 * POSE_FACE):
            f.hx[k], f.hy[k] = b.fx, b.fy
        f.head[k] = f.sure[k] = True
    return [poses[p] for p in sorted(left) if poses[p].w >= big]


def _missed(frames: list[_Boxes], same: list[list[int]], i: int, rate: float) -> list[tuple[int, tuple[float, ...]]]:
    """(number, box and head) of everyone not found in sample i who was just before or after it: of two people one
    behind the other, the detector often finds one."""
    f = frames[i]
    out: list[tuple[int, tuple[float, ...]]] = []
    got = set(same[i])
    for d in range(1, max(1, round(MISS_S * rate)) + 1):
        for j in (i - d, i + d):
            if not 0 <= j < len(frames):
                continue
            g = frames[j]
            for k, num in enumerate(same[j]):
                if num in got:
                    continue
                here = [v for v in range(f.n) if abs(f.x[v] - g.x[k]) + abs(f.y[v] - g.y[k]) < HOLD_STEP
                        and abs(math.log(max(f.h[v], 1e-6) / max(g.h[k], 1e-6))) < 0.35]
                near = [b for _, b in out if abs(b[0] - g.x[k]) + abs(b[1] - g.y[k]) < HOLD_STEP]
                if not here and not near:
                    out.append((num, tuple(float(getattr(g, name)[k]) for name in ("x", "y", "w", "h", "hx", "hy"))))
                got.add(num)
    return out


def _clicked(f: _Boxes, px: float, py: float | None) -> tuple[int, float]:
    """(the person clicked, how far outside their box): of the people the click is on, the one it is nearest the
    head of, measured in their own size. A click on the DJ's shoulder is near their head and far from that of the
    friend behind it; one on the friend's face the other way round. The app's twin is ui/src/lib/pickDj.ts: it asks
    which of two it was when this can't tell them well apart, and sends the head of the one taken."""
    hx = np.where([_others_head(f, k) for k in range(f.n)], f.x, f.hx)
    dx = hx - px
    dy = np.zeros(f.n) if py is None else f.hy - py
    if py is not None:  # the very head the app showed
        k = int(np.argmin(np.abs(dx) + np.abs(dy)))
        if abs(dx[k]) + abs(dy[k]) <= SAME_POINT:
            return k, 0.0
    off = np.maximum(np.abs(f.x - px) - f.w / 2, 0.0)
    if py is not None:
        off = off + np.maximum(np.abs(f.y - py) - f.h / 2, 0.0)
    w = np.maximum(f.w, 1e-6)
    far = np.hypot(dx / w, dy / np.maximum(f.h, 1e-6)) + off / w
    k = int(np.argmin(np.where(off <= PIN_REACH / 2, far, 1e3 + off)))
    return k, float(off[k])


def _pinned(frames: list[_Boxes], rate: float, lag: float, pins: Sequence[Pin],
            usual: tuple[float, float, float, float], same: list[list[int]]) -> dict[int, int]:
    """{sample: box} the path must go through. A click on nobody makes a person there, the DJ's usual size."""
    out: dict[int, int] = {}
    new = 1 + max((k for ids in same for k in ids), default=-1)
    for t, px, py in pins:
        i = min(max(math.floor((t - lag) * rate + 0.5), 0), len(frames) - 1)
        f = frames[i]
        there = f.n
        missed = _missed(frames, same, i, rate)
        everyone = copy(f)  # `add` replaces the arrays: f keeps its own
        for _, box in missed:
            everyone.add(*box)
        if everyone.n:
            k, off = _clicked(everyone, px, py)
            if off <= PIN_REACH / 2:
                if k >= there:
                    num, box = missed[k - there]
                    same[i].append(num)
                    k = f.add(*box)
                out[i] = k
                continue
        h = usual[3]
        out[i] = f.add(px, (py if py is not None else 0.35) + 0.25 * h, usual[0] / max(h, 1e-6), h)
        same[i].append(new)
        new += 1
    return out


def _held(frames: list[_Boxes], rate: float, pinned: dict[int, int]) -> dict[int, int]:
    """`pinned`, and the same person in the samples around each click. Without them the path may stay with
    someone else until the very sample clicked, and the bridge between the two is drawn over the person picked."""
    out = dict(pinned)
    for i, k in pinned.items():
        for step in (-1, 1):
            j, b = i + step, k
            while 0 <= j < len(frames) and j not in out and abs(j - i) <= round(PIN_HOLD_S * rate):
                f, g = frames[j - step], frames[j]
                if not g.n:
                    break
                off = (np.minimum(np.abs(g.x - f.x[b]), np.abs(g.hx - f.hx[b])) + np.abs(g.y - f.y[b])
                       + 0.25 * np.abs(np.log(np.maximum(g.h, 1e-6) / max(f.h[b], 1e-6))))
                order = np.argsort(off)
                b = int(order[0])
                if off[b] > HOLD_STEP or (g.n > 1 and off[order[1]] < HOLD_CLEAR * max(off[b], 0.03)):
                    break
                out[j] = b
                j += step
    return out


def _same(frames: list[_Boxes], rate: float) -> list[list[int]]:
    """Who is the same person from one sample to the next, only where there is no mistaking it: a number per box,
    the same one for as long as that person is seen without a break of more than MISS_S. Someone hurrying is looked
    for where they are heading as well as where they were. Two who can't be told apart both get a new number."""
    out: list[list[int]] = []
    live: list[tuple[int, int, float, float, float, float, float]] = []  # (number, last sample, x, head x, y, ln h, speed)
    miss = max(1, round(MISS_S * rate))
    count = 0
    for i, f in enumerate(frames):
        if i % ASIDE_EVERY == ASIDE_EVERY - 1:
            time.sleep(ASIDE_S)
        rows = list(zip(f.x.tolist(), f.hx.tolist(), f.y.tolist(), np.log(np.maximum(f.h, 1e-6)).tolist()))
        live = [p for p in live if i - p[1] <= miss]
        off = [[min(abs(x - p[2]), abs(hx - p[3]), abs(x - p[2] - p[6] * (i - p[1]))) + abs(y - p[4]) + 0.25 * abs(lh - p[5])
                for x, hx, y, lh in rows] for p in live]
        mine = [-1] * len(rows)
        for a, row in enumerate(off):
            if not row:
                continue
            k = min(range(len(row)), key=row.__getitem__)
            d = row[k]
            clear = HOLD_CLEAR * max(d, 0.03)
            if d <= HOLD_STEP and all(v >= clear for j, v in enumerate(row) if j != k) \
                    and all(o[k] >= clear for b, o in enumerate(off) if b != a):
                mine[k] = a
        new = []
        ids = []
        for k, (x, hx, y, lh) in enumerate(rows):
            if mine[k] >= 0:
                p = live[mine[k]]
                num, speed = p[0], (x - p[2]) / (i - p[1])
            else:
                num, speed = count, 0.0
                count += 1
            ids.append(num)
            new.append((num, i, x, hx, y, lh, speed))
        taken = {a for a in mine if a >= 0}
        live = [p for a, p in enumerate(live) if a not in taken] + new
        out.append(ids)
    return out


def _odd(f: _Boxes, role: str, usual: tuple[float, float, float, float]) -> np.ndarray:
    """How unlike the DJ (cost) each box of one sample is, by itself."""
    size_w, place_w = ROLE_WEIGHTS.get(role, OTHER_ROLE)
    cost = size_w * np.clip(SIZE_COST * np.log(usual[0] / np.maximum(f.w * f.h, 1e-6)), 0.0, SIZE_MAX)
    cost = cost + place_w * np.minimum((np.abs(f.x - usual[1]) / PLACE_REACH) ** 2, 1.0)
    return cost + np.clip(LOW_COST * (usual[2] - (f.y + f.h / 2)), 0.0, LOW_MAX)


def _unlike(frames: list[_Boxes], role: str, usual: tuple[float, float, float, float], pinned: dict[int, int],
            same: list[list[int]]) -> np.ndarray:
    """How unlike the DJ each box is: every box of the recording in one row, sample after sample."""
    n = len(frames)
    pin_at = sorted(pinned)

    def like(i: int) -> np.ndarray:
        f = frames[i]
        if pin_at:  # like the person clicked nearest in time
            k = min(pin_at, key=lambda p: abs(p - i))
            g, b = frames[k], pinned[k]
            area = np.maximum(f.w * f.h, 1e-6)
            return np.minimum(PIN_SIZE_COST * np.abs(np.log(area / (g.w[b] * g.h[b]))), SIZE_MAX)
        return _odd(f, role, usual)

    # someone seen without a break is one person: what they look like is what they look like all that while, so the
    # DJ walking off to the back of the room stays the DJ, and a friend stepping up to the camera stays a friend
    # (or while all of them is in the picture, if that says DJ more: its side cuts them narrow, not further away)
    of = np.repeat(np.arange(n), [f.n for f in frames])
    who = np.array([k for ids in same for k in ids], int)
    unlike = np.concatenate([like(i) for i in range(n)])
    if len(who):
        whole = np.concatenate([~f.cut() for f in frames])
        always = np.bincount(who, unlike) / np.maximum(np.bincount(who), 1)
        seen = np.bincount(who, whole)
        entire = np.where(seen > 0, np.bincount(who, unlike * whole) / np.maximum(seen, 1), always)
        unlike = np.minimum(always, entire)[who]
        if pinned:  # the person clicked is the DJ all that while, and whoever else is there meanwhile is not
            chosen = np.isin(who, [same[i][k] for i, k in pinned.items()])
            meanwhile = np.zeros(n, bool)
            meanwhile[of[chosen]] = True
            unlike = np.where(chosen, 0.0, unlike + SIZE_MAX * meanwhile[of])
    return unlike


def _beside(frames: list[_Boxes], path: list[int], same: list[list[int]], unlike: np.ndarray, rate: float) -> set[int]:
    """The numbers (`_same`) of everyone seen standing beside the DJ for BESIDE_S or more: they are somebody else, for
    as long as they are seen without a break, also once the DJ has ducked or left. Only next to someone followed who
    looks more like the DJ than they do (by BESIDE_CLEAR), so a wrong turn of the path doesn't rule the DJ out.
    Someone new who turns up where one of them was just lost is the same one found again, unless they look more like
    the DJ than that one did, or the DJ was last seen about as near."""
    need = max(1, round(BESIDE_S * rate))
    reach = round(GAP_S * rate)
    count: dict[int, int] = {}
    out: set[int] = set()
    last: dict[int, tuple[int, int, float]] = {}  # number: (sample, box, how unlike) of everyone seen within `reach`
    dj: tuple[int, int, float] | None = None  # (sample, box, how unlike) of the DJ when last seen
    at = 0
    for i, (f, ids) in enumerate(zip(frames, same)):
        def off(k: int, j: int, v: int) -> float:
            g = frames[j]
            return float(abs(f.x[k] - g.x[v]) + abs(f.y[k] - g.y[v])
                         + 0.25 * abs(math.log(max(f.h[k], 1e-6) / max(g.h[v], 1e-6))))

        b = path[i]
        last = {o: v for o, v in last.items() if i - v[0] <= reach}
        for k, num in enumerate(ids):
            odd = float(unlike[at + k])
            if num not in last and dj is not None and odd >= dj[2] + BESIDE_CLEAR:
                lost = [off(k, j, v) for o, (j, v, was) in last.items()
                        if o in out and o not in ids and odd >= was - FOUND_LIKE]
                if lost and min(lost) <= FOUND_REACH and off(k, dj[0], dj[1]) >= HOLD_CLEAR * min(lost):
                    out.add(num)
            if b >= 0 and k != b and odd >= unlike[at + b] + BESIDE_CLEAR \
                    and abs(f.x[k] - f.x[b]) >= BESIDE_APART * max(f.w[k], f.w[b]):
                count[num] = count.get(num, 0) + 1
                if count[num] >= need:
                    out.add(num)
        if b >= 0 and ids[b] not in out:
            dj = (i, b, float(unlike[at + b]))
        last.update((num, (i, k, float(unlike[at + k]))) for k, num in enumerate(ids))
        at += f.n
    return out


def _detours(frames: list[_Boxes], path: list[int], same: list[list[int]], unlike: np.ndarray, rate: float) -> set[int]:
    """The numbers (`_same`) of everyone the path only visits: it leaves the DJ for someone standing elsewhere who looks
    less like them (by BESIDE_CLEAR), and within DETOUR_S is back with the DJ about where they were lost. Nobody
    walked there and back: the DJ was out of sight, and that is somebody who came up meanwhile."""
    first = np.concatenate([[0], np.cumsum([f.n for f in frames])])
    legs: list[list[int]] = []  # samples in which the path stays with someone, without a jump
    for i, b in enumerate(path):
        if b < 0:
            continue
        if legs:
            j = legs[-1][-1]
            f, g = frames[j], frames[i]
            jump = min(abs(g.x[b] - f.x[path[j]]), abs(g.hx[b] - f.hx[path[j]])) > DETOUR_JUMP
            if same[i][b] == same[j][path[j]] or not jump:
                legs[-1].append(i)
                continue
        legs.append([i])
    odd = [float(np.mean([unlike[first[i] + path[i]] for i in leg])) for leg in legs]

    def head(i: int) -> float:
        return float(frames[i].hx[path[i]])

    out: set[int] = set()
    for k in range(1, len(legs) - 1):
        a, leg, c = legs[k - 1][-1], legs[k], legs[k + 1][0]
        apart = min(abs(head(leg[0]) - head(a)), abs(head(leg[-1]) - head(c)))
        if c - a <= DETOUR_S * rate and abs(head(c) - head(a)) < apart and odd[k] >= max(odd[k - 1], odd[k + 1]) + BESIDE_CLEAR:
            out.update(same[i][path[i]] for i in leg)
    return out - {same[i][path[i]] for leg in legs if len(leg) > DETOUR_S * rate for i in leg}


def _path(frames: list[_Boxes], rate: float, unlike: np.ndarray, pinned: dict[int, int]) -> list[int]:
    """The box taken in each sample, -1 for "not seen": the cheapest path through all of them."""
    n = len(frames)
    gap = max(1, round(GAP_S * rate))
    link_max = PIN_LINK_MAX if pinned else LINK_MAX

    # every box of the recording in one row, sample after sample: `of` its sample, `first[i]` where sample i starts
    first = np.concatenate([[0], np.cumsum([f.n for f in frames])])
    of = np.repeat(np.arange(n), [f.n for f in frames])
    x, y, h, hx = (np.concatenate([getattr(f, k) for f in frames]) for k in ("x", "y", "h", "hx"))
    lh = [np.log(np.maximum(f.h, 1e-6)) for f in frames]
    logh = np.concatenate(lh)
    total = np.zeros(len(of))  # `best`, in that row

    best: list[np.ndarray] = []  # per sample, the cheapest path ending on each box
    back: list[np.ndarray] = []  # ... and where it came from: (sample, box), box -1 for "not seen"
    hidden = np.zeros(n)
    hidden_from = np.full(n, -1, dtype=int)  # the box of the sample before it came from, -1: "not seen" there too
    last_pin = -1
    for i in range(n):
        if i % ASIDE_EVERY == ASIDE_EVERY - 1:
            time.sleep(ASIDE_S)
        f = frames[i]
        must = pinned.get(i)
        if i == 0:
            cost, src = np.zeros(f.n), np.full((f.n, 2), -1)
            hidden[0] = HIDDEN_COST
        else:
            cost = np.full(f.n, hidden[i - 1] + HIDE_COST)
            src = np.tile([i - 1, -1], (f.n, 1))
            if f.n:
                a, b = first[max(0, i - gap, last_pin)], first[i]  # every box the link may come from
                if b > a:
                    missed = i - 1 - of[a:b]
                    # a head turn or an arm out moves one of the two, a step moves both
                    dx = np.minimum(np.abs(f.x[:, None] - x[a:b]), np.abs(f.hx[:, None] - hx[a:b]))
                    move = np.maximum(dx + np.abs(f.y[:, None] - y[a:b]) - DRIFT * missed, 0.0)
                    tall = np.maximum(np.maximum(f.h[:, None], h[a:b]), 0.1)
                    grow = np.abs(lh[i][:, None] - logh[a:b])
                    link = np.minimum(MOVE_COST * move / tall + GROW_COST * grow, link_max) + HIDDEN_COST * missed + total[a:b]
                    k = np.argmin(link, axis=1)
                    v = link[np.arange(f.n), k]
                    better = v < cost
                    cost = np.where(better, v, cost)
                    src[better] = np.stack([of[a + k], a + k - first[of[a + k]]], axis=1)[better]
            stay = hidden[i - 1]
            leave = float(best[i - 1].min()) + HIDE_COST if frames[i - 1].n else math.inf
            hidden[i] = min(stay, leave) + HIDDEN_COST
            hidden_from[i] = int(np.argmin(best[i - 1])) if leave < stay else -1
        cost = cost + CONF_COST * (1.0 - f.conf) + unlike[first[i]:first[i + 1]]
        if must is not None:
            cost = np.where(np.arange(f.n) == must, cost, math.inf)
            hidden[i] = math.inf
            last_pin = i
        best.append(cost)
        total[first[i]:first[i + 1]] = cost
        back.append(src)

    out = [-1] * n
    i = n - 1
    box = int(np.argmin(best[i])) if frames[i].n and best[i].min() <= hidden[i] else -1
    while i >= 0:
        out[i] = box
        if box < 0:
            box = int(hidden_from[i])
            i -= 1
        else:
            i, box = int(back[i][box][0]), int(back[i][box][1])
    return out


def _filled(frames: list[_Boxes], path: list[int], rate: float, usual: tuple[float, float, float, float], role: str,
            others: Container[int], same: list[list[int]], picked: bool) -> list[int]:
    """The path with the samples it stepped over filled in, between two where the DJ was seen no more than GAP_S apart.
    Bending or leaning fast, they change shape so much from one sample to the next that leaving a sample out is
    cheaper than linking it. Someone is only taken for them who looks like the DJ (FILL_LIKE), isn't known for
    somebody else, and could have got there from the last sample and on to the next one (FILL_PACE). Once the user
    `picked` them, looking like the DJ is being the size they were in the last sample."""
    out = list(path)
    pace = FILL_PACE / rate
    last = -1
    for e, end in enumerate(path):
        if end < 0:
            continue
        if last >= 0 and 1 < e - last <= round(GAP_S * rate) + 1:
            goal = float(frames[e].hx[end])
            at, x = last, float(frames[last].hx[path[last]])
            for i in range(last + 1, e):
                f = frames[i]
                if out[i] >= 0:
                    at, x = i, float(f.hx[out[i]])
                    continue
                if picked:
                    g, b = frames[last], path[last]
                    odd = PIN_SIZE_COST * np.abs(np.log(np.maximum(f.w * f.h, 1e-6) / max(g.w[b] * g.h[b], 1e-6)))
                else:
                    odd = _odd(f, role, usual)
                fits = [(abs(float(f.hx[k]) - (x + (goal - x) * (i - at) / (e - at))), k) for k in range(f.n)
                        if f.head[k] and odd[k] <= FILL_LIKE and same[i][k] not in others
                        and abs(f.hx[k] - x) <= pace * (i - at) and abs(goal - f.hx[k]) <= pace * (e - i)]
                if fits:
                    out[i] = min(fits)[1]
                    at, x = i, float(f.hx[out[i]])
        last = e
    return out


def _carried(frames: list[_Boxes], path: list[int], rate: float, same: list[list[int]]) -> list[int]:
    """The path carried on into each stretch of "not seen", from both its ends, for as long as the person followed is
    still there: walking out of the picture, or off into the room, they look less like the DJ but they are the same
    person. The next box has to be known for them (`_same`), or be someone who wasn't there the sample before,
    where they were heading. Anyone who was already standing there is somebody else."""
    out = list(path)
    n = len(path)
    miss = max(1, round(MISS_S * rate))
    first: dict[int, int] = {}
    last: dict[int, int] = {}
    for i, ids in enumerate(same):
        for k in ids:
            first.setdefault(k, i)
            last[k] = i
    for step, born in ((1, first), (-1, last)):
        for e in range(n) if step > 0 else range(n - 1, -1, -1):
            if path[e] < 0 or not 0 <= e + step < n or path[e + step] >= 0:
                continue
            at, b, speed, turn = e, path[e], 0.0, TURN  # from a standstill: a little either way
            if 0 <= e - step < n and path[e - step] >= 0:
                speed = float(frames[e].x[b] - frames[e - step].x[path[e - step]])
                turn = 0.0
            j = e + step
            while 0 <= j < n and path[j] < 0 and abs(j - at) <= miss:
                if out[j] >= 0:  # carried here from the other side already
                    break
                f, g = frames[at], frames[j]
                me = same[at][b]
                k = same[j].index(me) if me in same[j] else -1
                if k < 0 and g.n:
                    away = abs(j - at)
                    ahead = sorted((0.5 * speed * away, 1.5 * speed * away))  # nobody in a hurry turns round at once
                    gone = g.x - f.x[b]
                    off = (np.maximum(np.maximum(ahead[0] - gone, gone - ahead[1]) - turn, 0.0) + np.abs(g.y - f.y[b])
                           + 0.5 * np.abs(np.log(np.maximum(g.h, 1e-6) / max(f.h[b], 1e-6))))
                    off = np.where([born[q] == j for q in same[j]], off, math.inf)
                    c = int(np.argmin(off))
                    if off[c] <= CARRY_REACH * max(float(f.h[b]), 0.25):
                        k = c
                if k >= 0:
                    speed, turn = float(g.x[k] - f.x[b]) / abs(j - at), 0.0
                    out[j] = k
                    at, b = j, k
                j += step
    return out


def _others_head(f: _Boxes, b: int) -> bool:
    """The head found in box b is someone else's: a narrower box holds it, nearer its own middle."""
    if f.sure[b]:
        return False
    x, y = f.hx[b], f.hy[b]
    off = np.abs(f.x - x)
    holds = (off < f.w / 2) & (np.abs(f.y - y) < f.h / 2) & (f.w < f.w[b]) & (off < abs(f.x[b] - x))
    return bool(holds.any())


def _heads(frames: list[_Boxes], path: list[int], rate: float) -> list[Seen | None]:
    """The DJ per sample. A head that is someone else's (`_others_head`), or found well away from where theirs has
    been against their box (a friend's face behind the DJ's shoulder), gives way to where theirs usually is."""
    n = len(path)
    off = np.full(n, np.nan)
    for i, b in enumerate(path):
        if b >= 0 and frames[i].head[b] and not _others_head(frames[i], b):
            off[i] = (frames[i].hx[b] - frames[i].x[b]) / max(frames[i].w[b], 1e-6)
    reach = max(1, round(1.5 * rate))
    out: list[Seen | None] = []
    for i, b in enumerate(path):
        if b < 0:
            out.append(None)
            continue
        f = frames[i]
        hx = float(f.x[b] if math.isnan(off[i]) else f.hx[b])
        near = off[max(0, i - reach):i + reach + 1]
        near = near[~np.isnan(near)]
        if near.size:
            usual = float(np.median(near))
            if math.isnan(off[i]) or abs(off[i] - usual) > HEAD_REACH and not f.sure[b]:
                hx = float(f.x[b] + usual * f.w[b])
                k = i - 1 if i and path[i - 1] >= 0 else i
                pace = float(f.x[b] - frames[k].x[path[k]])
                if abs(pace) > HURRY and pace * (off[i] - usual) > 0:  # hurrying: the head goes ahead of the body
                    hx += math.copysign(HEAD_REACH * float(f.w[b]), pace)
        out.append(Seen(hx, float(f.hy[b]), float(f.x[b]), float(f.y[b]), float(f.w[b]), float(f.h[b])))
    return out


def _bridge(seen: list[Seen | None], rate: float) -> list[Seen | None]:
    """Gaps of up to BRIDGE_S filled straight between the samples on either side."""
    out = list(seen)
    last = None
    for i, s in enumerate(seen):
        if s is None:
            continue
        if last is not None and 1 < i - last <= round(BRIDGE_S * rate) + 1:
            a = seen[last]
            for k in range(last + 1, i):
                u = (k - last) / (i - last)
                out[k] = Seen(*(p + (q - p) * u for p, q in zip(a, s)))  # type: ignore[arg-type]
        last = i
    return out


def _smooth(seen: list[Seen | None], lag: float, rate: float, held: Container[int] = ()) -> list[Seen | None]:
    """Stray samples out (a median of 3), a light 1-2-1 blur, and each sample put on its own time: sample i
    was taken `lag` s after i / rate (the first of someone walking in too, by their pace from there on). Nothing is mixed across the start or end of the `held` samples (the person
    clicked), where the one followed before may be somebody else, nor blurred while they cross the picture in one go."""
    def over(rows: list[Seen | None], f) -> list[Seen | None]:
        out: list[Seen | None] = []
        for i, s in enumerate(rows):
            a = rows[i - 1] if i > 0 and (i - 1 in held) == (i in held) else None
            b = rows[i + 1] if i + 1 < len(rows) and (i + 1 in held) == (i in held) else None
            out.append(s if s is None or a is None or b is None else Seen(*(f(p, q, r) for p, q, r in zip(a, s, b))))
        return out

    def median(p: float, q: float, r: float) -> float:
        return max(min(p, q), min(max(p, q), r))

    def blur(p: float, q: float, r: float) -> float:
        return q if abs(r - p) > 4 * HURRY else (p + 2 * q + r) / 4

    rows = over(over(seen, median), blur)
    u = lag * rate
    if u <= 0:
        return rows
    out: list[Seen | None] = []
    for i, s in enumerate(rows):
        before = rows[i - 1] if i > 0 and (i - 1 in held) == (i in held) else None
        after = rows[i + 1] if i + 1 < len(rows) and (i + 1 in held) == (i in held) else None
        if s is not None and before is not None:
            s = Seen(*(q + (p - q) * u for p, q in zip(before, s)))
        elif s is not None and after is not None and i > 0:  # the first of someone walking in: by their pace from here on
            s = Seen(*(min(max(q + (q - p) * u, 0.0), 1.0) for p, q in zip(after, s)))
        out.append(s)
    return out


def _seen(samples: Sequence[Sequence[BoxLike]], rate: float, role: str, pins: Sequence[Pin], lag: float,
          poses: Sequence[Sequence[BoxLike]] | None) -> tuple[list[Seen | None], Container[int]]:
    """(the DJ in each sample they were really seen in, the samples held by a click)."""
    frames = [_Boxes(s) for s in samples]
    usual = _usual(frames)
    if usual is None:
        if not pins or not frames:
            return [None] * len(frames), ()
        usual = (0.15, 0.5, 0.9, 0.6)  # nobody found at all: a person clicked still counts, where they were clicked
    same = _same(frames, rate)
    pinned = _held(frames, rate, _pinned(frames, rate, lag, pins, usual, same))
    # after the clicks: they were made on the heads the app shows, which are the boxes' own
    big = POSE_BIG * _usual_width(frames)
    missed = [_with_poses(f, found, big) for f, found in zip(frames, poses or [])]
    unlike = _unlike(frames, role, usual, pinned, same)
    path = _path(frames, rate, unlike, pinned)
    clicked = {same[i][k] for i, k in pinned.items()}
    who = np.array([k for ids in same for k in ids], int)
    others: set[int] = set()
    for _ in range(BESIDE_PASSES):
        others = (_beside(frames, path, same, unlike, rate) | _detours(frames, path, same, unlike, rate)) - clicked
        if not any(b >= 0 and same[i][b] in others for i, b in enumerate(path)):
            break  # nobody else was followed
        unlike = np.where(np.isin(who, list(others)), np.maximum(unlike, NOT_DJ), unlike)
        path = _path(frames, rate, unlike, pinned)
    path = _carried(frames, path, rate, same)
    if poses is not None:
        # only now: someone only a pose found is the DJ between two sightings of them, never the one to set off after
        for i, found in enumerate(missed):
            for b in found if path[i] < 0 else ():
                frames[i].add(b.x, b.y, b.w, b.h, b.fx, b.fy, b.conf, True)
                same[i].append(-1)
        path = _filled(frames, path, rate, usual, role, others, same, bool(pinned))
    return _heads(frames, path, rate), pinned


def dj_track(samples: Sequence[Sequence[BoxLike]], rate: float, role: str = "", pins: Sequence[Pin] = (),
             lag: float = 0.0, poses: Sequence[Sequence[BoxLike]] | None = None) -> list[Seen | None]:
    """The DJ in each sample (at i / rate), None while they aren't seen. `lag`: how long after i / rate the
    samples were really taken (people.LAG_S)."""
    seen, held = _seen(samples, rate, role, pins, lag, poses)
    return [None if s is None else Seen(*(round(v, 4) for v in s)) for s in _smooth(_bridge(seen, rate), lag, rate, held)]


def dj_gaps(samples: Sequence[Sequence[BoxLike]], rate: float, role: str = "",
            poses: Sequence[Sequence[BoxLike]] | None = None) -> list[tuple[int, int, Seen, Seen]]:
    """(last sample they are seen in, next one, the DJ there, and there) of every time the DJ is missed for two
    samples or more, up to GAP_S: bent right down, or leaning past the camera. What `people.trace_gaps` looks into."""
    seen, _ = _seen(samples, rate, role, (), 0.0, poses)
    there = [i for i, s in enumerate(seen) if s is not None]
    return [(a, b, seen[a], seen[b]) for a, b in zip(there, there[1:]) if 2 < b - a <= round(GAP_S * rate) + 1]
