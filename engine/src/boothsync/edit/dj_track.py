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

`pins` are the user's "this is the DJ" clicks: the path must go through the person clicked, and "looks
like the DJ" then means "looks like the person clicked" (so someone smaller than a bystander can be
followed). They are held for a few seconds around the click, while nobody else can be mistaken for them.

The path becomes the DJ's head per sample (`Seen`): the face or pose head found in the box, unless it is
someone else's inside a big box; short gaps bridged straight; the odd stray sample smoothed away.
"""
from __future__ import annotations

import math
import time
from collections.abc import Sequence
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
PIN_REACH = 0.12  # a click this far outside a box (picture widths) is still that person
PIN_HOLD_S = 3.0  # the person clicked is held this long before and after, while there is no mistaking them:
HOLD_STEP = 0.1  # ... they move no further than this from one sample to the next
HOLD_CLEAR = 2.0  # ... and the next person is this many times further off

# (size, place): how much each says "this is the DJ" on a camera of this role
ROLE_WEIGHTS = {"dj_face": (1.2, 0.8), "booth": (0.8, 2.0), "behind_dj": (0.8, 2.0)}
OTHER_ROLE = (1.0, 1.2)


class BoxLike(Protocol):
    x: float
    w: float
    h: float
    conf: float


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

    __slots__ = ("x", "y", "w", "h", "conf", "hx", "hy", "head", "n")

    def __init__(self, boxes: Sequence[BoxLike]):
        sure = [b for b in boxes if b.conf >= SURE]
        self.n = len(sure)
        self.x = np.array([b.x for b in sure], float)
        self.y = np.array([_of(b, "y", 0.5) for b in sure], float)
        self.w = np.array([b.w for b in sure], float)
        self.h = np.array([b.h for b in sure], float)
        self.conf = np.array([b.conf for b in sure], float)
        self.head = np.array([getattr(b, "fx", None) is not None for b in sure], bool)
        self.hx = np.array([_of(b, "fx", b.x) for b in sure], float)
        top = self.y - self.h / 2
        self.hy = np.array([_of(b, "fy", float(top[i] + 0.25 * self.h[i])) for i, b in enumerate(sure)], float)

    def add(self, x: float, y: float, w: float, h: float) -> int:
        """A person the detector missed, where the user clicked their head."""
        for name, v in (("x", x), ("y", y + 0.25 * h), ("w", w), ("h", h), ("conf", 1.0), ("hx", x), ("hy", y)):
            setattr(self, name, np.append(getattr(self, name), v))
        self.head = np.append(self.head, True)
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


def _pinned(frames: list[_Boxes], rate: float, lag: float, pins: Sequence[Pin],
            usual: tuple[float, float, float, float]) -> dict[int, int]:
    """{sample: box} the path must go through. A click on nobody makes a person there, the DJ's usual size."""
    out: dict[int, int] = {}
    for t, px, py in pins:
        i = min(max(math.floor((t - lag) * rate + 0.5), 0), len(frames) - 1)
        f = frames[i]
        if f.n:
            dx = np.maximum(np.abs(f.x - px) - f.w / 2, 0.0)
            dy = np.zeros(f.n) if py is None else np.maximum(np.abs(f.y - py) - f.h / 2, 0.0)
            off = dx + dy
            # of the boxes the click is on, the one whose head is nearest it (a big box can hold a small one)
            near = np.abs(f.hx - px) + (0.0 if py is None else 0.5 * np.abs(f.hy - py))
            k = int(np.argmin(np.where(off <= 1e-9, near, 10.0 + off)))
            if off[k] <= PIN_REACH / 2:
                out[i] = k
                continue
        h = usual[3]
        out[i] = f.add(px, py if py is not None else 0.35, usual[0] / max(h, 1e-6), h)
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


def _path(frames: list[_Boxes], rate: float, role: str, usual: tuple[float, float, float, float],
          pinned: dict[int, int]) -> list[int]:
    """The box taken in each sample, -1 for "not seen": the cheapest path through all of them."""
    n = len(frames)
    size_w, place_w = ROLE_WEIGHTS.get(role, OTHER_ROLE)
    gap = max(1, round(GAP_S * rate))
    link_max = PIN_LINK_MAX if pinned else LINK_MAX
    pin_at = sorted(pinned)

    def look(i: int) -> np.ndarray:
        f = frames[i]
        cost = CONF_COST * (1.0 - f.conf)
        area = np.maximum(f.w * f.h, 1e-6)
        if pin_at:  # like the person clicked nearest in time
            k = min(pin_at, key=lambda p: abs(p - i))
            g, b = frames[k], pinned[k]
            return cost + np.minimum(PIN_SIZE_COST * np.abs(np.log(area / (g.w[b] * g.h[b]))), SIZE_MAX)
        cost = cost + size_w * np.clip(SIZE_COST * np.log(usual[0] / area), 0.0, SIZE_MAX)
        cost = cost + place_w * np.minimum((np.abs(f.x - usual[1]) / PLACE_REACH) ** 2, 1.0)
        return cost + np.clip(LOW_COST * (usual[2] - (f.y + f.h / 2)), 0.0, LOW_MAX)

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
        cost = cost + look(i)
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


def _others_head(f: _Boxes, b: int) -> bool:
    """The head found in box b is someone else's: a narrower box holds it, nearer its own middle."""
    x, y = f.hx[b], f.hy[b]
    off = np.abs(f.x - x)
    holds = (off < f.w / 2) & (np.abs(f.y - y) < f.h / 2) & (f.w < f.w[b]) & (off < abs(f.x[b] - x))
    return bool(holds.any())


def _heads(frames: list[_Boxes], path: list[int], rate: float) -> list[Seen | None]:
    """The DJ per sample. A head that is someone else's (`_others_head`), or found well away from where theirs has been against their box (a friend's
    face behind the DJ's shoulder) gives way to where theirs usually is."""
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
            if math.isnan(off[i]) or abs(off[i] - usual) > 0.3:
                hx = float(f.x[b] + usual * f.w[b])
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


def _smooth(seen: list[Seen | None], lag: float, rate: float) -> list[Seen | None]:
    """Stray samples out (a median of 3), a light 1-2-1 blur, and each sample put on its own time: sample i
    was taken `lag` s after i / rate."""
    def over(rows: list[Seen | None], f) -> list[Seen | None]:
        out: list[Seen | None] = []
        for i, s in enumerate(rows):
            a = rows[i - 1] if i > 0 else None
            b = rows[i + 1] if i + 1 < len(rows) else None
            out.append(s if s is None or a is None or b is None else Seen(*(f(p, q, r) for p, q, r in zip(a, s, b))))
        return out

    rows = over(over(seen, lambda p, q, r: max(min(p, q), min(max(p, q), r))), lambda p, q, r: (p + 2 * q + r) / 4)
    u = lag * rate
    if u <= 0:
        return rows
    return [s if s is None or i == 0 or rows[i - 1] is None else Seen(*(q + (p - q) * u for p, q in zip(rows[i - 1], s)))
            for i, s in enumerate(rows)]


def dj_track(samples: Sequence[Sequence[BoxLike]], rate: float, role: str = "", pins: Sequence[Pin] = (),
             lag: float = 0.0) -> list[Seen | None]:
    """The DJ in each sample (at i / rate), None while they aren't seen. `lag`: how long after i / rate the
    samples were really taken (people.LAG_S)."""
    frames = [_Boxes(s) for s in samples]
    usual = _usual(frames)
    if usual is None:
        if not pins or not frames:
            return [None] * len(frames)
        usual = (0.15, 0.5, 0.9, 0.6)  # nobody found at all: a person clicked still counts, where they were clicked
    pinned = _held(frames, rate, _pinned(frames, rate, lag, pins, usual))
    path = _path(frames, rate, role, usual, pinned)
    return [None if s is None else Seen(*(round(v, 4) for v in s))
            for s in _smooth(_bridge(_heads(frames, path, rate), rate), lag, rate)]
