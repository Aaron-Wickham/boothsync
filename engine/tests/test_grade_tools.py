"""The Colour step's tools: nothing at 0, the right way round, and never a brighter value turned darker."""
from __future__ import annotations

import numpy as np
import pytest
from pydantic import ValidationError

from boothsync import grade_tools as gt
from boothsync.media import working
from boothsync.project.grading import Grade, OneColour, Wheel

rng = np.random.default_rng(2)
PX = rng.uniform(0, 1, (4000, 3))
RAMP = np.repeat(np.linspace(0, 1, 513)[:, None], 3, axis=1)
NAMES = ("contrast", "highlights", "shadows", "whites", "blacks", "temperature", "tint", "vibrance")


def make(px, *grades, profile=None, only=None):
    return gt.finish(*gt.develop(working.into(px, profile), grades, only))


def grey(px, **k):
    return make(px, Grade(**k))[:, 1]


def test_nothing_moved_changes_nothing():
    assert np.abs(make(PX, Grade()) - PX).max() < 1e-3
    assert np.abs(make(PX, Grade(exposure=1e-4)) - PX).max() < 1e-3  # and no jump as a control leaves 0
    assert np.abs(make(PX, Grade(shadows=1e-3, saturation=100.001, colours={"red": OneColour(hue=29, shade=0.001)})) - PX).max() < 2e-3


@pytest.mark.parametrize("profile", [None, "slog3", "vlog", "gp_log2"])
@pytest.mark.parametrize("sign", [-1, 1])
def test_brighter_stays_brighter(profile, sign):
    rows = [{k: 100 * sign} for k in NAMES[:5]] + [{"exposure": 3 * sign}]
    rows += [{"shadows": 100 * sign, "highlights": -100 * sign}, {"blacks": 100 * sign, "shadows": -100 * sign}, {"whites": 100 * sign, "highlights": -100 * sign},
             {"contrast": -100, "blacks": 100 * sign, "shadows": -100 * sign, "highlights": 100 * sign, "whites": -100 * sign}]
    rows += [{"wheels": {n: Wheel(level=100 * sign)}} for n in ("shadows", "midtones", "highlights", "everything")]
    rows += [{"wheels": {"shadows": Wheel(level=100 * sign), "highlights": Wheel(level=-100 * sign)}}]
    for r in rows:
        out = make(RAMP, Grade(**r), profile=profile)
        assert np.diff(out, axis=0).min() > -1e-6, r


def test_each_control_does_what_it_says():
    at = lambda x: np.full((1, 3), x)  # noqa: E731
    assert grey(at(0.4), exposure=1)[0] > 0.52 and grey(at(0.4), exposure=-1)[0] < 0.3
    assert grey(at(0.95), exposure=1)[0] < 1.0  # rolled off, not cut
    dark, mid, bright = grey(np.vstack([at(0.12), at(0.42), at(0.85)]), contrast=60) - [0.12, 0.42, 0.85]
    assert dark < -0.02 and bright > 0.02 and abs(mid) < 0.02
    for name, near, away in (("shadows", 0.2, 0.9), ("highlights", 0.75, 0.05), ("whites", 0.95, 0.1), ("blacks", 0.03, 0.8)):
        moved, still = grey(np.vstack([at(near), at(away)]), **{name: 100}) - [near, away]
        assert moved > 0.02 and abs(still) < moved / 2, name
    warm = make(at(0.5), Grade(temperature=50))[0]
    assert warm[0] > 0.5 > warm[2] and abs(working.into(warm).rgb @ working.LUMA - working.into(at(0.5)).rgb @ working.LUMA)[0] < 0.01
    pink = make(at(0.5), Grade(tint=50))[0]
    assert pink[1] < pink[0] and pink[1] < pink[2]


def test_saturation_and_vibrance():
    none = make(PX, Grade(saturation=0))
    assert np.ptp(none, axis=1).max() < 1e-3
    mild, strong = np.array([[0.5, 0.45, 0.4]]), np.array([[0.8, 0.1, 0.1]])
    more = lambda px, **k: np.ptp(make(px, Grade(**k))) / np.ptp(px)  # noqa: E731
    assert more(mild, vibrance=100) > 1.4 and more(strong, vibrance=100) < 1.1
    assert more(mild, saturation=200) > 1.7


@pytest.mark.parametrize(("x", "y", "first"), [(1, 0, 0), (-0.5, 0.866, 1), (-0.5, -0.866, 2)])
def test_a_wheel_pushes_towards_its_colour(x, y, first):
    out = make(np.array([[0.15] * 3, [0.85] * 3]), Grade(wheels={"shadows": Wheel(x=x, y=y)}))
    assert out[0].argmax() == first and np.ptp(out[0]) > 0.03 > np.ptp(out[1])


def test_one_colour_moves_and_the_others_stay():
    red, blue, grey_ = np.array([[0.8, 0.15, 0.12]]), np.array([[0.1, 0.2, 0.8]]), np.array([[0.5, 0.5, 0.5]])
    g = Grade(colours={"blue": OneColour(hue=264, saturation=-100)})
    assert np.ptp(make(blue, g)) < 0.1
    assert np.abs(make(red, g) - red).max() < 0.004 and np.abs(make(grey_, g) - grey_).max() < 0.004
    only = OneColour(hue=264)
    assert np.ptp(make(red, only=only)) < 0.02 and np.ptp(make(blue, only=only)) > 0.5
    assert abs(gt.hue_of([1, 0, 0]) - 29.2) < 0.3 and abs(gt.hue_of([0, 0, 1]) - 264.1) < 0.3
    assert np.allclose(gt.from_oklab(gt.to_oklab(PX)), PX, atol=1e-6)


def test_levels_add_up():
    a, b = Grade(exposure=0.5, shadows=20, wheels={"shadows": Wheel(x=0.2)}), Grade(exposure=-0.2, shadows=10, saturation=150)
    both = Grade(exposure=0.3, shadows=30, saturation=150, wheels={"shadows": Wheel(x=0.2)})
    assert np.allclose(make(PX, a, b), make(PX, both), atol=1e-9)
    light = Grade(curves={"light": [(0, 0), (0.5, 0.6), (1, 1)]})
    assert make(np.full((1, 3), 0.5), light, light)[0, 0] > 0.65  # drawn on what the first one made


def test_a_curve_goes_through_its_points():
    pts = [(0.0, 0.05), (0.25, 0.2), (0.75, 0.9), (1.0, 1.0)]
    x = np.array([p[0] for p in pts])
    assert np.allclose(gt.curve_at(pts, x), [p[1] for p in pts])
    out = make(np.repeat(x[:, None], 3, 1), Grade(curves={"green": pts}))
    assert np.allclose(out[:, 1], [p[1] for p in pts], atol=2e-3) and np.allclose(out[:, 0], x, atol=2e-3)


def test_picking_white_makes_it_white():
    for t, n in ((40, 0), (-30, 15), (10, -40)):
        cast = gt.balance(t, n) @ np.full(3, 0.2)
        got = gt.balance(*gt.white_for(cast)) @ cast
        assert np.ptp(working.TO_709 @ got) / np.mean(working.TO_709 @ got) < 0.02


def test_what_a_grade_cannot_be():
    assert Grade(curves={"light": [(0, 0), (1, 1)]}).plain and Grade(wheels={"shadows": Wheel()}).plain
    for bad in ({"exposure": float("nan")}, {"exposure": 9}, {"curves": {"light": [(0.5, 0), (0.5, 1)]}}, {"curves": {"light": [(0, 0)]}}, {"gamma": 1},
                {"colours": {"red": {"hue": 400}}}):
        with pytest.raises(ValidationError):
            Grade.model_validate(bad)


@pytest.mark.parametrize("change", [{"highlights": -60}, {"contrast": 30}, {"shadows": -40}, {"saturation": 130}, {"highlights": -40, "exposure": 0.8, "saturation": 75}])
def test_a_wall_in_led_light_keeps_its_texture(change):
    # a red to orange wall as a normal picture has it: red is full, and only the green tells one part from another
    green = np.linspace(0.05, 0.3, 26)
    wall = np.stack([np.ones(26), green, np.full(26, 0.03)], axis=1)
    light, own = gt.develop(working.from_picture(wall, 8.0), (Grade(**change),))
    out = gt.finish(light, own)[:, 1]
    assert (np.diff(out) > 0.002).all(), out.round(3)


@pytest.mark.parametrize("change", [{"saturation": 75}, {"saturation": 50}, {"highlights": -50}, {"contrast": -30}, {"contrast": 40}, {"highlights": 40}])
@pytest.mark.parametrize("wall", [(0.25, 0.2, 1.0), (0.95, 0.1, 0.35), (0.1, 0.9, 0.5), (0.9, 0.25, 0.9)])
def test_led_light_keeps_its_hue(change, wall):
    """A violet wall stays violet: turning colour or highlights down never makes it another colour, or a purer one."""
    def look(px):
        lab = gt.to_oklab(working._undo_oetf(px))
        return np.degrees(np.arctan2(lab[0, 2], lab[0, 1])), np.hypot(lab[0, 1], lab[0, 2]) / lab[0, 0]

    px = np.array([wall])
    light, own = gt.develop(working.from_picture(px, 8.0), (Grade(**change),))
    (h0, c0), (h1, c1) = look(px), look(gt.finish(light, own))
    assert abs((h1 - h0 + 180) % 360 - 180) < 12, (h0, h1)
    if "saturation" in change:
        assert c1 < c0


def test_lifted_noise_near_black_is_not_a_colour():
    """One step of red in a black picture is noise: lifted, it stays close to the grey beside it."""
    px = np.array([[2, 0, 0], [0, 0, 0], [0, 0, 2]]) / 255
    light, own = gt.develop(working.from_picture(px, 8.0), (Grade(blacks=100),))
    out = gt.finish(light, own) * 255
    assert np.all(out.max(axis=1) - out.min(axis=1) < 5), out


def _hue(deg, chroma=0.12, light=0.6):
    return gt.from_oklab(np.array([light, chroma * np.cos(np.radians(deg)), chroma * np.sin(np.radians(deg))]))


FLAT = [(i / 6, 0.5) for i in range(6)]


def test_a_hue_curve_moves_the_hues_under_it_and_goes_round():
    lift = [(x, 1.0 if x == 0 else y) for x, y in FLAT]  # at red, which is at both ends
    ask = lambda name, deg: gt.to_oklab(gt.move_colours(_hue(deg)[None], (), {name: lift}))[0]  # noqa: E731
    was = gt.to_oklab(_hue(0))
    assert np.hypot(*ask("saturation", 0)[1:]) == pytest.approx(2 * np.hypot(*was[1:]), rel=0.01)  # as far as one colour's 100
    assert ask("brightness", 0)[0] == pytest.approx(1.4 * 0.6, rel=0.01)
    assert np.degrees(np.arctan2(*ask("shade", 0)[:0:-1])) == pytest.approx(45, abs=0.5)
    near = [np.hypot(*ask("saturation", d)[1:]) for d in (350, 10)]
    assert near[0] == pytest.approx(near[1], rel=1e-3) and near[0] > 0.2  # no seam where the circle closes
    assert ask("saturation", 180) == pytest.approx(gt.to_oklab(_hue(180)), abs=1e-6)


def test_a_hue_curve_leaves_greys_alone_and_is_kept_only_when_it_does_something():
    lift = [(x, 1.0) for x, _ in FLAT]
    grey = np.full((1, 3), 0.3)
    assert gt.move_colours(grey, (), {"brightness": lift}) == pytest.approx(grey, abs=1e-6)
    assert Grade(hues={"shade": FLAT}).plain
    g = Grade(hues={"shade": lift}, off=["curves"])
    assert g.moves_colour and g.off == ["curves"] and g.live.plain
    for bad in ([(0, 0.5)], [(0, 0.6), (1, 0.5)], [(0.5, 0.6), (0.4, 0.5)]):
        with pytest.raises(ValidationError):
            Grade(hues={"shade": bad})
