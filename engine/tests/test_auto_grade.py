"""Auto grade's solver: one camera made to look good, and the others brought to it, on made-up club pictures."""
from __future__ import annotations

import numpy as np
import pytest

from boothsync import auto_grade as ag
from boothsync import grade_tools
from boothsync.auto_grade import Moment, Shots
from boothsync.grade import Look
from boothsync.media.working import from_picture
from boothsync.project.grading import Grade
from boothsync.project.models import ColourLook

NONE = np.zeros((0, 3))
LIGHTS = {"red": (1.0, 0.12, 0.10), "blue": (0.12, 0.2, 1.0), "green": (0.1, 1.0, 0.3), "room": (1.0, 0.97, 0.92)}


def scene(light: str, seed: int, n: int = 900) -> np.ndarray:
    """A dark room with something lit in it."""
    rng = np.random.default_rng(seed)
    lit = rng.beta(1.3, 1.6, (n, 1)) * 0.95
    return np.clip(lit * np.array(LIGHTS[light]) + rng.uniform(0, 0.03, (n, 3)), 0, 1)


def filmed(px: np.ndarray, **how) -> np.ndarray:
    """The same picture from a camera set another way."""
    if not how or not len(px):
        return px
    light, own = grade_tools.develop(from_picture(px, 1.0), (Grade(**how),))
    return grade_tools.finish(light, own)


def camera(name: str, lights=("red", "blue", "green", "red", "blue", "green", "red", "blue"), look: Look | None = None, walls: bool = False, hand: Grade | None = None,
           held=(), thin: bool = False, **how) -> Shots:
    grey = np.random.default_rng(9).uniform(0.45, 0.6, (300, 1)) * np.ones(3)
    moments = {float(t): Moment(filmed(scene(c, t), **how), NONE, NONE) for t, c in enumerate(lights)}
    if walls:
        moments |= {100.0 + k: Moment(NONE, NONE, filmed(grey, **how)) for k in range(3)}
    return Shots(name, look or Look(), moments, hand=hand or Grade(), held=frozenset(held), thin=thin)


def by_id(results):
    return {r.camera_id: r for r in results}


def test_a_darker_camera_is_brought_to_the_one_the_others_look_like():
    lead, got = ag.solve([camera("a"), camera("b"), camera("c", exposure=-0.8)])
    assert lead in ("a", "b")
    c = by_id(got)["c"]
    assert c.state == "matched" and c.after < c.before * 0.8
    assert c.grade.exposure - by_id(got)[lead].grade.exposure > 0.3


def test_club_light_never_moves_the_white_balance():
    _, got = ag.solve([camera("a"), camera("b", temperature=30, tint=-15)])
    assert all((r.grade.temperature, r.grade.tint) == (0, 0) for r in got)


def test_a_grey_wall_in_room_light_does():
    _, got = ag.solve([camera("a", walls=True), camera("b", walls=True, temperature=30)], "a")
    assert by_id(got)["b"].grade.temperature < -5


def test_a_control_changed_by_hand_is_kept():
    _, got = ag.solve([camera("a"), camera("b", exposure=-0.8, hand=Grade(exposure=0.1, whites=20), held=("exposure",))], "a")
    g = by_id(got)["b"].grade
    assert (g.exposure, g.whites) == (0.1, 20)


@pytest.mark.parametrize("name", ["warm", "punchy"])
def test_under_a_look_the_leading_cameras_colours_are_held(name):
    _, got = ag.solve([camera("a", look=Look(mood=ColourLook(name=name)), exposure=-0.8)])
    g = got[0].grade
    assert (g.saturation, g.temperature, g.tint) == (100, 0, 0) and g.exposure > 0


def test_black_and_white_matches_brightness_only():
    look = Look(mood=ColourLook(name="mono"))
    _, got = ag.solve([camera("a", look=look), camera("b", look=look, exposure=-0.8)], "a")
    b = by_id(got)["b"]
    assert b.state == "matched" and b.grade.saturation == 100 and b.grade.exposure > 0.2


def test_cameras_that_hardly_filmed_together_are_graded_alone():
    b = camera("b")
    b.moments = {t + 500: m for t, m in b.moments.items()}
    lead, got = ag.solve([camera("a"), b], "a")
    assert lead == "a" and by_id(got)["b"].state == "alone"


def test_a_camera_with_nothing_to_judge_by_is_left_alone():
    _, got = ag.solve([camera("a"), Shots("b", Look(), {}, hand=Grade(contrast=5))])
    assert by_id(got)["b"].state == "needs_look" and by_id(got)["b"].grade == Grade(contrast=5)
    assert ag.solve([Shots("b", Look(), {})]) == (None, [ag.Result("b", "needs_look", Grade())])


def test_one_camera_is_made_to_look_good():
    lead, got = ag.solve([camera("a", exposure=-1.2)])
    assert (lead, got[0].state) == ("a", "alone") and got[0].grade.exposure > 0.2


def test_8_bit_log_is_lifted_only_so_far():
    _, got = ag.solve([camera("a", exposure=0.9), camera("b", exposure=-1.5, thin=True)], "a")
    assert by_id(got)["b"].grade.shadows <= ag.SHADOWS_8BIT


def test_every_setting_stays_within_its_limits():
    _, got = ag.solve([camera("a", exposure=1.5), camera("b", exposure=-2.5, contrast=60)], "a")
    for r in got:
        for n in ag.LIGHT:
            top = ag.FOLLOW_STOPS if n == "exposure" else ag.HIGH[n]
            assert ag.LOW[n] <= getattr(r.grade, n) <= top, (r.camera_id, n)


def test_a_camera_that_only_saw_a_wall_is_left_alone():
    wall = Moment(NONE, NONE, np.full((300, 3), 0.5))
    assert ag.solve([Shots("b", Look(), {5.0: wall}, hand=Grade(contrast=5))]) == (None, [ag.Result("b", "needs_look", Grade(contrast=5))])
    lead, got = ag.solve([camera("a"), Shots("b", Look(), {5.0: wall})], "b")
    assert lead == "a" and by_id(got)["b"].state == "needs_look"


def test_a_stronger_cast_never_leaves_less_of_it():
    left = [float(np.abs(ag.warmth_kept(np.array([m, 0.0, -m]))).max()) for m in np.linspace(0, 0.6, 200)]
    assert left[10] == pytest.approx(np.linspace(0, 0.6, 200)[10]) and np.all(np.diff(left) >= 0) and np.diff(left).max() < 0.004
    assert left[-1] < 0.6 * 0.6


def test_the_fit_crosses_places_where_a_small_step_shows_nothing():
    """A share of cut-off pixels or the middle of a face moves in jumps: by slopes alone it stood still at its start."""
    def off(g: Grade) -> np.ndarray:
        return np.array([round(abs(g.exposure - 0.8) * 5) / 5 * 3, round(abs(g.contrast - 18) / 6) / 2])

    got = ag._solve(("exposure", "contrast"), Grade(), off, 0.01)
    assert abs(got.exposure - 0.8) <= 0.15 and abs(got.contrast - 18) <= 4


def test_a_look_on_the_leading_camera_alone_is_a_part_of_what_the_others_are_brought_to():
    """The same pictures: under the same look nothing is apart; with the look on one camera only, the other is brought to the picture it makes."""
    punchy = Look(mood=ColourLook(name="punchy"))
    lead = camera("a", look=punchy)
    _, same = ag.solve([lead, camera("b", look=punchy)], "a")
    assert by_id(same)["b"].after < 0.01
    plain = camera("b")
    _, got = ag.solve([lead, plain], "a")
    a, b = by_id(got)["a"], by_id(got)["b"]
    assert b.state == "matched" and b.after < b.before and b.grade.contrast > 5  # Punchy is mostly contrast
    assert ag.apart(lead, a.grade, plain, b.grade, shown=True) < ag.apart(lead, a.grade, plain, Grade(), shown=True)
