"""Auto grade: ordinary Light settings for every camera, worked out from what the cameras saw at the same moments.

One camera is made to look good (`look_good`) and the others are brought to it (`follow`), over all the moments
together. Every setting is judged on the picture it makes, through the same maths the app and the exports draw with.
Coloured light is left alone: white balance only moves where a grey wall in ordinary light says what white is."""
from __future__ import annotations

from collections.abc import Callable, Sequence
from dataclasses import dataclass, field
from typing import Literal

import numpy as np

from boothsync.late import late
from boothsync import grade_tools
from boothsync.colour_match import to_lab
from boothsync.grade import Look, _input, _light, _through_file
from boothsync.looks import apply_look, is_file, is_plain
from boothsync.media.working import TO_709, Light
from boothsync.project.grading import Grade

least_squares = late("scipy.optimize", "least_squares")

MIN_SHARED = 4  # moments two cameras must both have before one is brought to the other
LIGHT = ("exposure", "contrast", "highlights", "shadows", "blacks", "temperature", "tint", "saturation")
# how far each may go, and how far counts as one step of the fit
COLOUR = ("temperature", "tint", "saturation")
LOW = {"exposure": -1.2, "contrast": 0, "highlights": -45, "shadows": -20, "blacks": -25, "temperature": -20, "tint": -20, "saturation": 85}
HIGH = {"exposure": 1.0, "contrast": 25, "highlights": 20, "shadows": 20, "blacks": 0, "temperature": 20, "tint": 20, "saturation": 112}
STEP = {"exposure": 0.5, "contrast": 12, "highlights": 30, "shadows": 15, "blacks": 10, "temperature": 12, "tint": 12, "saturation": 12}
_SLOPE = 0.05  # how far a control is moved to see what it does, in its steps
SHADOWS_8BIT = 10  # 8-bit log has few steps down there: lifted more, they show as bands
FOLLOW_STOPS = 1.5  # a camera set darker than the leading one may need more than that one does
CUT_OFF = 0.985
WARM = 0.05  # stops between a grey wall's channels that are left alone

State = Literal["leads", "matched", "light_only", "alone", "needs_look"]


@dataclass
class Moment:
    raw: np.ndarray  # (n, 3) thinned-out picture values, as filmed
    face: np.ndarray  # (m, 3) those of faces
    wall: np.ndarray  # (k, 3) those of bright greys in ordinary room light


@dataclass
class Shots:
    """A camera's moments (master time -> Moment), and how it was filmed."""

    camera_id: str
    look: Look  # its conversion, and the look or colour file that goes over the grade
    moments: dict[float, Moment]
    thin: bool = False  # 8-bit log
    hand: Grade = field(default_factory=Grade)  # controls already set by hand: kept
    held: frozenset[str] = frozenset()  # their names
    done: bool = False  # it has a look in the picture already: only its brightness may move


@dataclass
class Result:
    camera_id: str
    state: State
    grade: Grade
    before: float | None = None  # how far the picture was from the leading camera's, and is now
    after: float | None = None
    held_dark: bool = False  # its darks stopped where 8-bit log would show bands


class Pixels:
    """Pixel values as filmed, ready to be graded again and again."""

    def __init__(self, look: Look, raw: np.ndarray):
        self.look, self.raw = look, np.asarray(raw, dtype=np.float64).reshape(-1, 3)
        fn = _input(look)
        self.normal = np.clip(fn(self.raw), 0.0, 1.0) if fn is not None else self.raw
        self.light: Light = _light(look, self.raw, self.normal)

    def picture(self, g: Grade, looked: bool = False) -> np.ndarray:
        """`looked`: with the look or colour file over it."""
        light, own = grade_tools.develop(self.light, (g,))
        out = self.normal if g.plain else grade_tools.finish(light, own)
        if not looked or is_plain(self.look.mood):
            return out
        if self.look.file is not None:
            return np.clip(_through_file(self.look, self.raw, out, light, self.light), 0.0, 1.0)
        return out if is_file(self.look.mood) else np.clip(apply_look(out, self.look.mood), 0.0, 1.0)


def _solve(names: Sequence[str], base: Grade, off: Callable[[Grade], np.ndarray], cost: float, high: dict[str, float] | None = None,
           rounds: int = 8) -> Grade:
    """`base` with `names` moved to make `off` small. Every step away from `base` costs a little."""
    if not names:
        return base
    top = HIGH | (high or {})
    start = np.array([getattr(base, n) for n in names], dtype=np.float64)
    step = np.array([STEP[n] for n in names])
    lo, hi = (np.array([d[n] for n in names]) for d in (LOW, top))
    start = np.clip(start, lo, hi)

    def at(q: np.ndarray) -> Grade:
        return base.model_copy(update={n: float(v) for n, v in zip(names, np.clip(start + q * step, lo, hi), strict=True)})

    def res(q: np.ndarray) -> np.ndarray:
        return np.r_[off(at(q)), q * cost]

    low, high_ = (lo - start) / step - 1e-6, (hi - start) / step + 1e-6

    def slope(q: np.ndarray) -> np.ndarray:
        """Over a step that shows on the picture: scipy's own is 1e-8 from nothing, where a share of pixels stands still."""
        here = res(q)
        out = np.empty((len(here), len(q)))
        for i in range(len(q)):
            h = _SLOPE if q[i] + _SLOPE <= high_[i] else -_SLOPE
            there = q.copy()
            there[i] += h
            out[:, i] = (res(there) - here) / h
        return out

    def cost_of(q: np.ndarray) -> float:
        return float((res(q) ** 2).sum())

    # faces, cut-off whites and darks make steps in the cost where a fit by slopes stands still, even at its start: the
    # brightness first, then each control tried both ways, and only then the fit
    first = np.zeros(len(names))
    if "exposure" in names:
        way = np.eye(len(names))[list(names).index("exposure")]
        first = min((np.clip(way * x, low, high_) for x in (0, -1, 1, -2, 2)), key=cost_of)
    first = _by_steps(cost_of, first, low, high_)
    got = least_squares(res, np.clip(first, low + 1e-9, high_ - 1e-9), jac=slope, bounds=(low, high_), x_scale=1.0, max_nfev=rounds, method="trf")
    return rounded(at(got.x))


def _by_steps(cost_of: Callable[[np.ndarray], float], q: np.ndarray, low: np.ndarray, high: np.ndarray) -> np.ndarray:
    """`q` with each control moved a step, then half a step, either way for as long as it helps."""
    best = cost_of(q)
    for step in (1.0, 0.5):
        for _ in range(4):
            before = best
            for i in range(len(q)):
                for d in (step, -step):
                    there = q.copy()
                    there[i] = np.clip(q[i] + d, low[i], high[i])
                    if there[i] != q[i] and (cost := cost_of(there)) < best - 1e-6:
                        q, best = there, cost
                        break
            if best == before:
                break
    return q


def rounded(g: Grade) -> Grade:
    return Grade.model_validate(g.model_dump() | {n: round(getattr(g, n), 2 if n == "exposure" else 0) + 0.0 for n in LIGHT})


def _outside(x: float, lo: float, hi: float) -> float:
    return min(x - lo, 0.0) + max(x - hi, 0.0)


def measures(picture: np.ndarray, faces: np.ndarray | None, mono: bool = False) -> dict[str, float]:
    lab = to_lab(picture)
    light = lab[:, 0]
    lit = light[light > 10]
    out = {"dark": np.percentile(light, 3), "lit": np.median(lit) if len(lit) > 50 else np.nan, "bright": np.percentile(light, 97),
           "spread": np.percentile(light, 92) - np.percentile(light, 10), "cut": float((picture.max(axis=1) >= CUT_OFF).mean())}
    out["strong"] = np.nan if mono else float(np.percentile(np.hypot(lab[:, 1], lab[:, 2])[light > 10], 90)) if len(lit) > 50 else np.nan
    out["face"] = float(np.median(to_lab(faces)[:, 0])) if faces is not None and len(faces) >= 60 else np.nan
    return {k: float(v) for k, v in out.items()}


# where a good picture's measures lie (L*, 0 to 100), and how much one L* outside counts
GOOD = {"dark": (0.3, 2.0, 0.35), "lit": (28.0, 44.0, 0.05), "bright": (76.0, 92.0, 0.05), "spread": (58.0, 78.0, 0.05), "strong": (30.0, 72.0, 0.025),
        "face": (38.0, 60.0, 0.06)}


def _good(m: dict[str, float], cut_before: float) -> np.ndarray:
    r = [_outside(m[k], lo, hi) * w for k, (lo, hi, w) in GOOD.items() if np.isfinite(m[k])]
    return np.r_[r, max(m["cut"] - min(cut_before, 0.004), 0.0) * 25]


def _all(s: Shots, part: str, ts: Sequence[float] | None = None) -> np.ndarray:
    got = [getattr(m, part) for t, m in s.moments.items() if ts is None or t in ts]
    got = [g for g in got if len(g)]
    return np.concatenate(got) if got else np.zeros((0, 3))


def _luma(picture: np.ndarray) -> float:
    """L* of the middle of a face."""
    return float(np.median(to_lab(picture)[:, 0]))


def _wall(px: Pixels, g: Grade) -> np.ndarray:
    """The colour of the greys, as log2 of each channel beside how bright it is."""
    light, _ = grade_tools.develop(px.light, (g,))
    c = np.median(np.log2(np.maximum(light.rgb @ TO_709.T, 1e-5)), axis=0)
    return c - c.mean()


def warmth_kept(cast: np.ndarray) -> np.ndarray:
    """What is left of a wall's colour cast: a small one is the room's own warmth, half of what is over that goes."""
    much = max(float(np.abs(cast).max()), 1e-6)
    return cast * min(1.0, (WARM + 0.5 * (much - WARM)) / much)


def look_good(s: Shots) -> Grade:
    """The camera's own picture made good: how bright its lit parts and faces are, its darks and brights, its colours."""
    raw, faces = _all(s, "raw"), _all(s, "face")
    if not len(raw):
        return s.hand
    px = Pixels(s.look, raw)
    skin = Pixels(s.look, faces) if len(faces) >= 60 else None
    walls = _all(s, "wall")
    wall = Pixels(s.look, walls) if len(walls) >= 200 else None
    styled = not is_plain(s.look.mood)
    mono = styled and s.look.mood.name == "mono"
    cut = measures(px.picture(s.hand, True), None)["cut"]
    names = [n for n in LIGHT if n not in s.held and not ((styled or s.done) and n in COLOUR) and (wall is not None or n not in ("temperature", "tint"))]

    def off(g: Grade) -> np.ndarray:
        r = _good(measures(px.picture(g, True), skin.picture(g, True) if skin else None, mono), cut)
        return np.r_[r, _wall(wall, g) - white] if wall is not None and not styled else r

    white = warmth_kept(_wall(wall, s.hand)) if wall is not None else np.zeros(3)
    return _solve(names, s.hand, off, 0.08, {"shadows": SHADOWS_8BIT} if s.thin else None)


_Q = np.linspace(0.03, 0.97, 25)
_LUMA = np.array([0.2126, 0.7152, 0.0722])


def tones(p: np.ndarray, colour: bool = True) -> np.ndarray:
    """How a picture's values are spread: brightness, and each channel and how strong its colours are."""
    luma = np.quantile(p @ _LUMA, _Q)
    if not colour:
        return luma * 1.5
    return np.concatenate([np.quantile(p, _Q, axis=0).ravel(), 1.5 * np.quantile(p.max(axis=1) - p.min(axis=1), _Q), luma])


def _soft(r: np.ndarray, few: float = 0.05) -> np.ndarray:
    """A large difference counts by its size, not its square: the cameras also see different things."""
    a = np.abs(r)
    return np.where(a <= few, r, np.sign(r) * np.sqrt(np.maximum(2 * few * a - few * few, 0)))


def _shared(a: Shots, b: Shots) -> list[float]:
    return [t for t, m in b.moments.items() if len(m.raw) and t in a.moments and len(a.moments[t].raw)]


def apart(a: Shots, ga: Grade, b: Shots, gb: Grade, colour: bool = True, shown: bool = False) -> float:
    """`shown`: between the pictures with each camera's look over them."""
    shared = _shared(a, b)
    if len(shared) < MIN_SHARED:
        return float("nan")
    return float(np.mean([np.abs(tones(Pixels(b.look, b.moments[t].raw).picture(gb, shown), colour)
                                 - tones(Pixels(a.look, a.moments[t].raw).picture(ga, shown), colour)).mean() for t in shared]))


def _over(look: Look) -> tuple:
    """What is drawn over a camera's grade."""
    return (None, None) if is_plain(look.mood) else (look.mood, look.file)


def leader(cameras: Sequence[Shots]) -> str | None:
    """The camera nearest the others as filmed."""
    if len(cameras) < 2:
        return cameras[0].camera_id if cameras else None
    far = {a.camera_id: [d for b in cameras if b is not a and np.isfinite(d := apart(a, a.hand, b, b.hand))] for a in cameras}
    seen = {k: float(np.mean(v)) for k, v in far.items() if v}
    return min(seen, key=seen.get) if seen else max(cameras, key=lambda s: len(s.moments)).camera_id


def follow(s: Shots, lead: Shots, lead_grade: Grade) -> Result:
    """The settings that bring a camera to the leading one's graded picture: before the look when both get the same one,
    and as it is shown when they don't (a look on one camera alone is a part of how far apart they are)."""
    shared = _shared(lead, s)
    if len(shared) < MIN_SHARED:
        return Result(s.camera_id, "alone", look_good(s))
    mono = not is_plain(s.look.mood) and s.look.mood.name == "mono"
    shown = _over(s.look) != _over(lead.look)
    px = [Pixels(s.look, s.moments[t].raw) for t in shared]
    led = [Pixels(lead.look, lead.moments[t].raw).picture(lead_grade, shown) for t in shared]
    both = [t for t in s.moments if t in lead.moments and len(s.moments[t].wall) and len(lead.moments[t].wall)]
    mine = [Pixels(s.look, s.moments[t].wall) for t in both]
    theirs = [_wall(Pixels(lead.look, lead.moments[t].wall), lead_grade) for t in both]
    ordinary = len(both) >= 2 and not mono
    whole = Pixels(s.look, np.concatenate([s.moments[t].raw for t in shared]))
    cut = min(float((whole.picture(s.hand).max(axis=1) >= CUT_OFF).mean()), 0.004)
    led_cut = float((np.concatenate(led).max(axis=1) >= CUT_OFF).mean())
    led_dark = measures(np.concatenate(led), None)["dark"]
    both_faces = [(Pixels(s.look, s.moments[t].face), _luma(Pixels(lead.look, lead.moments[t].face).picture(lead_grade, shown)))
                  for t in shared if len(s.moments[t].face) and len(lead.moments[t].face)]
    high = {"exposure": FOLLOW_STOPS} | ({"shadows": SHADOWS_8BIT} if s.thin else {})

    def fit(names: Sequence[str], colour: bool) -> Grade:
        want = [tones(p, colour) for p in led]
        n = np.sqrt(len(want) * len(want[0]))

        def off(g: Grade) -> np.ndarray:
            got = [p.picture(g, shown) for p in px]
            r = np.concatenate([_soft(tones(p, colour) - w) for p, w in zip(got, want, strict=True)]) / n * 20
            now = measures(np.concatenate(got), None)
            held = [_outside(now["dark"], 0.0, max(led_dark, 1.0)) * 0.35]
            if both_faces:
                held += [np.median([_luma(m.picture(g, shown)) - t for m, t in both_faces]) / 100 * 5]
            over = max(float(np.mean([(p.max(axis=1) >= CUT_OFF).mean() for p in got])) - max(cut, led_cut), 0.0) * 25
            if not ordinary:
                return np.r_[r, over, held]
            return np.r_[r, over, held, np.median([_wall(m, g) - t for m, t in zip(mine, theirs, strict=True)], axis=0) * 2]

        return _solve([x for x in names if x not in s.held], s.hand, off, 0.1, high)

    was = apart(lead, lead_grade, s, s.hand, not mono, shown)
    if not mono and not s.done:
        g = fit([n for n in LIGHT if ordinary or n not in ("temperature", "tint")], True)
        now = apart(lead, lead_grade, s, g, shown=shown)
        if now <= was * 0.98 or now < 0.03:
            return Result(s.camera_id, "matched", g, was, now)
    g = fit(("exposure", "contrast", "highlights", "shadows", "blacks"), False)
    was, now = apart(lead, lead_grade, s, s.hand, False, shown), apart(lead, lead_grade, s, g, False, shown)
    if now <= was * 1.0 or now < 0.03:
        return Result(s.camera_id, "matched" if mono else "light_only", g, was, now)
    return Result(s.camera_id, "needs_look", s.hand, was, was)


def solve(cameras: Sequence[Shots], lead_id: str | None = None) -> tuple[str | None, list[Result]]:
    """(the leading camera, each camera's settings). A camera with no moments to judge by is left as it is."""
    seen = [s for s in cameras if any(len(m.raw) for m in s.moments.values())]  # a wall alone is not a picture
    ids = {s.camera_id for s in seen}
    first = lead_id if lead_id in ids else leader(seen)
    lead = next((s for s in seen if s.camera_id == first), None)
    if lead is None:
        return None, [Result(s.camera_id, "needs_look", s.hand) for s in cameras]
    g = look_good(lead)
    out = [Result(s.camera_id, "leads" if len(seen) > 1 else "alone", g) if s is lead else follow(s, lead, g) if s.camera_id in ids
           else Result(s.camera_id, "needs_look", s.hand) for s in cameras]
    for s, r in zip(cameras, out, strict=True):
        r.held_dark = s.thin and "shadows" not in s.held and r.grade.shadows >= SHADOWS_8BIT
    return first, out
