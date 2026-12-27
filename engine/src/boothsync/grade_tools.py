"""The Colour step's tools: what each control does to a picture in the space colour is graded in (media/working.py).

In this order, as the plan has it: exposure and white balance on light itself; contrast, dark and bright parts and the
wheels on its log, where a step looks the same size anywhere; saturation and single colours on light again; then the
picture is made, and the curves are drawn on it. Every tool leaves the picture exactly as it was at 0, and none of them
turns a brighter value into a darker one."""
from __future__ import annotations

import math
from collections.abc import Mapping, Sequence

import numpy as np

from boothsync.late import late
from boothsync.media.working import FROM_709, GREY, LIMIT, LUMA, TO_709, Light, behind_seen, from_log, out_of, seen_light, to_log
from boothsync.project.grading import Grade, OneColour, Wheel

PchipInterpolator = late("scipy.interpolate", "PchipInterpolator")

MID = float(to_log(np.array(GREY)))
STOP = 0.07329248  # one stop, in the log

# -- white balance

_BRADFORD = np.array([[0.8951, 0.2664, -0.1614], [-0.7502, 1.7135, 0.0367], [0.0389, -0.0685, 1.0296]])
_XYZ_709 = np.array([[0.4123908, 0.3575843, 0.1804808], [0.2126390, 0.7151687, 0.0721923], [0.0193308, 0.1191948, 0.9505322]])
_WARMEST, _TINT = 100.0, 0.03  # what 100 on each is: mireds, and a step off the line of whites (CIE 1960 v)


def _planck_uv(mired: float) -> np.ndarray:
    """CIE 1960 (u, v) of a glowing body (Krystek 1985)."""
    t = 1e6 / mired
    return np.array([(0.860117757 + 1.54118254e-4 * t + 1.28641212e-7 * t * t) / (1 + 8.42420235e-4 * t + 7.08145163e-7 * t * t),
                     (0.317398726 + 4.22806245e-5 * t + 4.20481691e-8 * t * t) / (1 - 2.89741816e-5 * t + 1.61456053e-7 * t * t)])


def _white_xyz(temperature: float, tint: float) -> np.ndarray:
    x, y = 0.3127, 0.3290
    d65 = np.array([4 * x, 6 * y]) / (-2 * x + 12 * y + 3)
    u, v = d65 + _planck_uv(153.8 + _WARMEST * temperature / 100) - _planck_uv(153.8) + [0.0, -_TINT * tint / 100]
    x, y = 3 * u / (2 * u - 8 * v + 4), 2 * v / (2 * u - 8 * v + 4)
    return np.array([x / y, 1.0, (1 - x - y) / y])


def balance(temperature: float, tint: float) -> np.ndarray:
    """The matrix that turns white into that much warmer (+) and pinker (+) a white, as bright as it was."""
    if not temperature and not tint:
        return np.eye(3)
    temperature, tint = np.clip(temperature, -140, 200), np.clip(tint, -200, 200)
    gain = (_BRADFORD @ _white_xyz(temperature, tint)) / (_BRADFORD @ _white_xyz(0, 0))
    adapt = np.linalg.inv(_BRADFORD) @ np.diag(gain) @ _BRADFORD
    m = FROM_709 @ np.linalg.inv(_XYZ_709) @ adapt @ _XYZ_709 @ TO_709
    return m / float(LUMA @ m @ np.ones(3))


def white_for(rgb: np.ndarray) -> tuple[float, float]:
    """The temperature and tint that turn this light (WIDE, linear) grey."""
    from scipy.optimize import minimize

    def cast(p: np.ndarray) -> float:
        c = TO_709 @ balance(p[0] * 100, p[1] * 100) @ np.asarray(rgb, dtype=np.float64)
        return float(np.var(c) / max(np.mean(c), 1e-6) ** 2 + 1e-7 * (p @ p))

    best = min((minimize(cast, s, method="Nelder-Mead", bounds=[(-1, 1), (-1, 1)]) for s in ((0, 0), (.5, 0), (-.5, 0))), key=lambda r: r.fun)
    return round(float(best.x[0]) * 100, 1), round(float(best.x[1]) * 100, 1)


# -- dark and bright

def _bump(y: np.ndarray, at: float, width: float) -> np.ndarray:
    return np.exp(-(((y - at) / width) ** 2))


def _ease(y: np.ndarray, a: float, b: float) -> np.ndarray:
    t = np.clip((y - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


_STEEPEST = 0.42  # of a bump's own width: two that pull against each other still never cross


def tone(y: np.ndarray, g: Grade, top: float) -> np.ndarray:
    """Contrast, then blacks, shadows, highlights and whites, on log values; `top` is where the footage ends."""
    if g.contrast:
        y = MID + (y - MID) * 2 ** (0.7 * g.contrast / 100)
    wide = (top - MID) * 0.7
    for amount, at, width in ((g.blacks, 0.0, 0.16), (g.shadows, 0.2, 0.12), (g.highlights, MID + (top - MID) * 0.5, wide), (g.whites, top, wide)):
        if amount:
            y = y + amount / 100 * _STEEPEST * width * _bump(y, at, width)
    return y


def _direction(w: Wheel) -> np.ndarray:
    """The wheel's colour as a step in the log of each WIDE channel."""
    far = min(1.0, math.hypot(w.x, w.y))
    hue = math.atan2(w.y, w.x)
    # what a grey turns into, kept as bright as it was
    push = 2 ** (far * np.cos(hue - np.radians([0.0, 120.0, 240.0])))
    lit = FROM_709 @ push
    return np.log2(lit / float(LUMA @ lit)) * STOP


def wheels(y: np.ndarray, moves: dict[str, Wheel], top: float) -> np.ndarray:
    if not moves:
        return y
    dark, bright = 1 - _ease(y, 0.06, MID + 0.08), _ease(y, MID - 0.08, max(top, MID + 0.1))
    weights = {"shadows": dark, "midtones": _bump(y, MID, 0.12), "highlights": bright, "everything": np.ones_like(y)}
    out = y
    for name, w in moves.items():
        out = out + weights[name] * (_direction(w) * 0.8 + w.level / 100 * STOP * 0.8)
    return out


# -- colour

_LUMA_709 = np.array([0.2126, 0.7152, 0.0722])
_LMS = np.array([[0.4122214708, 0.5363325363, 0.0514459929], [0.2119034982, 0.6806995451, 0.1073969566], [0.0883024619, 0.2817188376, 0.6299787005]])
_LAB = np.array([[0.2104542553, 0.7936177850, -0.0040720468], [1.9779984951, -2.4285922050, 0.4505937099], [0.0259040371, 0.7827717662, -0.8086757660]])
_LMS_INV, _LAB_INV = np.linalg.inv(_LMS), np.linalg.inv(_LAB)


def to_oklab(rgb: np.ndarray) -> np.ndarray:
    """Linear Rec.709 -> Oklab (Björn Ottosson's)."""
    return np.cbrt(rgb @ _LMS.T) @ _LAB.T


def from_oklab(lab: np.ndarray) -> np.ndarray:
    return ((lab @ _LAB_INV.T) ** 3) @ _LMS_INV.T


def hue_of(rgb: Sequence[float]) -> float:
    """Degrees round Oklab of a linear Rec.709 colour."""
    lab = to_oklab(np.asarray(rgb, dtype=np.float64))
    return math.degrees(math.atan2(lab[2], lab[1])) % 360


def hue_at(rgb: np.ndarray) -> float | None:
    """`hue_of` a WIDE linear light; None for a grey, which has none."""
    seen = np.clip(TO_709 @ rgb, 0.0, None)
    lab = to_oklab(seen)
    return round(hue_of(seen), 1) if math.hypot(lab[1], lab[2]) > 0.04 * max(lab[0], 1e-4) and lab[0] > 0.02 else None


def _coloured(lab: np.ndarray) -> np.ndarray:
    """0 for a grey, which has no hue, to 1."""
    return _ease(np.hypot(lab[..., 1], lab[..., 2]) / np.maximum(lab[..., 0], 1e-4), 0.04, 0.12)


def _weight(lab: np.ndarray, c: OneColour) -> np.ndarray:
    """How much of each colour is the picked one, 0 to 1: all of it over half the range, easing out; greys are none."""
    far = np.abs((np.degrees(np.arctan2(lab[..., 2], lab[..., 1])) - c.hue + 180) % 360 - 180)
    reach = 12 + 0.6 * c.range
    return (1 - _ease(far, reach * 0.5, reach * 1.2)) * _coloured(lab)


def hue_curve(points: Sequence[tuple[float, float]], hue: np.ndarray) -> np.ndarray:
    """A curve over the hues (0 to 1), which has no ends: it goes round (ui/src/lib/gradeCurve.ts hueCurveAt)."""
    return curve_at([(x + k, y) for k in (-1, 0, 1) for x, y in points], hue)


def move_colours(rgb: np.ndarray, moves: Sequence[OneColour], hues: Mapping[str, Sequence[tuple[float, float]]] | None = None) -> np.ndarray:
    """Linear Rec.709 with single colours moved, and `hues`: curves over all of them, as far as a single one goes. Every colour is found in the picture as it came, not in each other's result."""
    if not moves and not hues:
        return rgb
    lab = to_oklab(rgb)
    turn, sat, lift = (np.zeros(lab.shape[:-1]) for _ in range(3))
    if hues:
        hue = np.arctan2(lab[..., 2], lab[..., 1]) / (2 * np.pi) % 1
        coloured = _coloured(lab)
        by = {name: (2 * hue_curve(points, hue) - 1) * coloured for name, points in hues.items()}
        turn, sat, lift = by.get("shade", turn) * 45, by.get("saturation", sat), by.get("brightness", lift)
    for c in moves:
        w = _weight(lab, c)
        turn, sat, lift = turn + w * c.shade / 100 * 45, sat + w * c.saturation / 100, lift + w * c.brightness / 100
    a = np.radians(np.clip(turn, -90, 90))
    k = np.maximum(1 + sat, 0.0) * (1 + 0.4 * np.clip(lift, -1, 1))
    light = lab[..., 0] * (1 + 0.4 * np.clip(lift, -1, 1))
    turned = np.stack([light, (lab[..., 1] * np.cos(a) - lab[..., 2] * np.sin(a)) * k, (lab[..., 1] * np.sin(a) + lab[..., 2] * np.cos(a)) * k], axis=-1)
    return from_oklab(turned)


def show_only(rgb: np.ndarray, c: OneColour) -> np.ndarray:
    """Linear Rec.709 with everything but the picked colour in grey."""
    w = _weight(to_oklab(rgb), c)[..., None]
    grey = (np.clip(rgb, 0, None) @ [0.2126, 0.7152, 0.0722])[..., None] * 0.5
    return grey + (rgb - grey) * w


def saturate(rgb: np.ndarray, saturation: float, vibrance: float, white: float = 1.0) -> np.ndarray:
    """WIDE linear light with more or less colour. Vibrance moves mild colours most and leaves strong ones. The grey each
    colour moves from is as bright as the screen shows it: WIDE's own blue is darker than black there, and turned down
    about that a violet wall went pure blue. Less colour is taken from the picture as it is seen, its bright parts rolled
    off: taken from the light, a wall brighter than white only got darker."""
    if saturation == 100 and not vibrance:
        return rgb
    seen = rgb @ TO_709.T
    k = np.full((*rgb.shape[:-1], 1), saturation / 100)
    if vibrance:
        there = np.clip(seen, 0.0, None)
        most = there.max(axis=-1, keepdims=True)
        strong = np.where(most > 1e-9, 1 - there.min(axis=-1, keepdims=True) / np.maximum(most, 1e-9), 0.0)
        k = k * np.maximum(1 + vibrance / 100 * (1 - strong) ** 1.5, 0.0)
    if (k < 1).any():
        shown = seen_light(Light(rgb, white))
        grey = (shown @ _LUMA_709)[..., None]
        seen = np.where(k < 1, behind_seen(grey + (shown - grey) * np.minimum(k, 1.0), white), seen)
    grey = np.maximum(seen @ _LUMA_709, 0.0)[..., None]
    return (grey + (seen - grey) * np.maximum(k, 1.0)) @ FROM_709.T


# -- curves

def curve_at(points: Sequence[tuple[float, float]], x: np.ndarray) -> np.ndarray:
    """A curve through its points, flat past the first and last (ui/src/lib/gradeCurve.ts draws the same one)."""
    px, py = np.array(points, dtype=np.float64).T
    return PchipInterpolator(px, py)(np.clip(x, px[0], px[-1]))


def _curves(picture: np.ndarray, g: Grade) -> np.ndarray:
    if not g.curves:
        return picture
    out = picture
    if "light" in g.curves:
        out = curve_at(g.curves["light"], out)
    for i, name in enumerate(("red", "green", "blue")):
        if name in g.curves:
            out = np.concatenate([curve_at(g.curves[name], out[..., k: k + 1]) if k == i else out[..., k: k + 1] for k in range(3)], axis=-1)
    return np.clip(out, 0.0, 1.0)


# -- all of it

_ADDED = ("exposure", "contrast", "highlights", "shadows", "whites", "blacks", "temperature", "tint", "vibrance")


def stack(grades: Sequence[Grade]) -> tuple[Grade, tuple[Grade, ...]]:
    """The levels as one: their amounts added (saturation multiplied), held where adding more would turn the picture
    over; and the ones with curves or single colours, which work one after the other."""
    total = {k: sum(getattr(g, k) for g in grades) for k in _ADDED}
    total["exposure"] = float(np.clip(total["exposure"], -6, 6))
    for k in _ADDED[1:]:
        total[k] = float(np.clip(total[k], -200 if k in ("temperature", "tint") else -100, 200 if k in ("temperature", "tint", "contrast") else 100))
    moved: dict[str, Wheel] = {}
    for g in grades:
        for name, w in g.wheels.items():
            had = moved.get(name, Wheel())
            moved[name] = Wheel.model_construct(x=had.x + w.x, y=had.y + w.y, level=float(np.clip(had.level + w.level, -100, 100)))
    saturation = float(np.clip(100 * np.prod([g.saturation / 100 for g in grades]), 0, 300))
    return Grade.model_construct(**total, saturation=saturation, wheels=moved, curves={}, colours={}), tuple(g for g in grades if g.curves or g.hues or g.colours)


def _strength(rgb: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    """(the brightest channel, how far the lowest is under it as a share of it): over 1 the screen has no such colour."""
    top = rgb.max(axis=-1, keepdims=True)
    return top, np.where(top > 1e-6, (top - rgb.min(axis=-1, keepdims=True)) / np.maximum(top, 1e-6), 0.0)


def _tone_light(rgb: np.ndarray, g: Grade, top: float) -> np.ndarray:
    """`tone` on WIDE linear light. A mild colour goes channel by channel, so contrast gives it colour as film does. A
    strong one, as LED light is, is only made brighter or darker: channel by channel its hue turned, and walls lit in it
    landed on one flat colour."""
    each = from_log(tone(to_log(rgb), g, top))
    lit, strength = _strength(rgb @ TO_709.T)
    whole = rgb * from_log(tone(to_log(lit), g, top)) / np.maximum(lit, 1e-6)
    # near black any speck of noise is a strong colour by this measure: lifted as one, it would show
    w = np.where(lit > 1e-6, _ease(strength, 0.45, 0.95) * _ease(lit, 0.001, 0.006), 0.0)
    return each + (whole - each) * w


def _keep_texture(before: np.ndarray, after: np.ndarray) -> np.ndarray:
    """WIDE linear light whose colours grew no stronger than the picture can hold (media/working.py eases in up to LIMIT):
    the stronger one was, the less it may grow, and past what a screen shows not at all."""
    seen = after @ TO_709.T
    _, was = _strength(before @ TO_709.T)
    top, now = _strength(seen)
    allowed = was + (now - was) * (1 - _ease(was, 0.6, 1.0))
    allowed = np.where(allowed > 1.0, np.maximum(1.0 + (LIMIT - 1.0) * np.tanh((allowed - 1.0) / (LIMIT - 1.0)), np.minimum(was, allowed)), allowed)
    k = np.where(now > allowed, allowed / np.maximum(now, 1e-6), 1.0)
    return np.where(k < 1.0, (top - (top - seen) * k) @ FROM_709.T, after)


def develop(light: Light, grades: Sequence[Grade], only: OneColour | None = None) -> tuple[Light, tuple[Grade, ...]]:
    """The light with every level's tools on it, before it is made a picture (`finish`)."""
    grades = tuple(g for g in grades if not g.plain)
    if not grades and only is None:
        return light, ()
    g, own = stack(grades)
    rgb = light.rgb @ balance(g.temperature, g.tint).T * 2 ** g.exposure
    # turned up, the brightest parts roll off instead of being cut; turned down, they come down
    white = light.white * 2 ** max(g.exposure, 0.0)
    lit = rgb
    top = float(to_log(np.array(white)))
    if g.contrast or g.highlights or g.shadows or g.whites or g.blacks:
        rgb = _tone_light(rgb, g, top)
    if g.wheels:
        rgb = from_log(wheels(to_log(rgb), g.wheels, top))
    rgb = saturate(rgb, g.saturation, g.vibrance, white)
    if only is not None or any(x.colours or x.hues for x in own):
        seen = rgb @ TO_709.T
        for x in own:
            seen = move_colours(seen, tuple(x.colours.values()), x.hues)
        rgb = (show_only(seen, only) if only is not None else seen) @ FROM_709.T
    return Light(rgb if only is not None else _keep_texture(lit, rgb), white), own


def finish(light: Light, own: Sequence[Grade]) -> np.ndarray:
    picture = out_of(light)
    for g in own:
        picture = _curves(picture, g)
    return picture
