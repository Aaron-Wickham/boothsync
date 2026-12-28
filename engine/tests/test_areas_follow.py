"""An area that follows the DJ: it moves as their head does, the same in a still, a saved video and the app."""
from __future__ import annotations

import struct

import numpy as np
import pytest

from boothsync import areas, grade
from boothsync.export.render import item_graph
from boothsync.export.timeline import ClipItem, ExportSequence, Media, Param, Rate
from boothsync.follow import Way, way_through
from boothsync.media.as_filmed import read_as
from boothsync.project.grading import Area, Grade
from test_areas import _colours, _ffmpeg

SPOT = Area(shape="oval", x=0.3, y=0.4, w=0.25, h=0.4, soft=60, exposure=1.2, follow=(0.3, 0.35))
WAY = Way(4.0, tuple((0.3 + 0.05 * i, 0.35 + 0.02 * i) for i in range(9)))  # two seconds, to the right and down


def _look(*own, way=WAY):
    return grade.Look(grades=(Grade(areas=[*own]),), way=way)


def _seen(x, y=0.4):
    return (x, y, x, y, 0.2, 0.4)


def test_the_way_is_straight_between_the_samples_and_held_at_its_ends():
    assert WAY.at(0.125) == pytest.approx((0.325, 0.36))
    assert WAY.at(-3) == pytest.approx((0.3, 0.35)) and WAY.at(99) == pytest.approx((0.7, 0.51))


def test_a_short_gap_is_crossed_and_a_long_one_waited_out():
    short = way_through([_seen(0.2), None, None, None, _seen(0.6)], 4.0)
    assert short.at(0.5)[0] == pytest.approx(0.4)
    long = way_through([None, _seen(0.2), *[None] * 39, _seen(0.6)], 4.0)
    assert long.at(0)[0] == pytest.approx(0.2)  # before they are first seen
    assert long.at(8)[0] == pytest.approx(0.2) and long.at(10.25)[0] == pytest.approx(0.6)
    assert 0.2 < long.at(9.75)[0] < 0.6  # there by the time they are back
    assert way_through([None] * 9, 4.0) is None and way_through([], 4.0) is None


def test_it_is_as_far_from_the_dj_as_it_was_put():
    moved = areas.placed(SPOT, WAY, 1.0)
    assert (moved.x, moved.y) == pytest.approx((0.5, 0.48))
    assert areas.placed(SPOT, None, 1.0) is SPOT  # nobody found: where it was put
    still = SPOT.model_copy(update={"follow": None})
    assert areas.placed(still, WAY, 1.0) is still


def test_a_gradient_follows_nobody():
    assert Area(shape="gradient", follow=(0.5, 0.5)).follow is None


def test_a_still_has_it_where_the_dj_is_then():
    img = _colours(270, 480)
    want = grade.draw(_look(SPOT.model_copy(update={"x": 0.5, "y": 0.48, "follow": None})), img)
    assert np.abs(grade.draw(_look(SPOT).at(1.0), img) - want).max() < 1e-6


@pytest.mark.parametrize("own", [SPOT, SPOT.model_copy(update={"outside": True}), SPOT.model_copy(update={"shape": "rectangle", "angle": 25, "soft": 10})])
@pytest.mark.parametrize("off", [0, 15])
@pytest.mark.parametrize("scale", [100.0, 150.0])
def test_a_saved_cut_has_it_where_a_still_does_on_every_frame(tmp_path, own, off, scale):
    img, n = _colours(270, 480), 12
    seq = ExportSequence(id="s", name="s", duration=60, rate=Rate(timebase=30, ntsc=False), width=480, height=270, video=[], audio=[], media=[], markers=[])
    media = Media(id="m", path="x.mov", duration=60, width=480, height=270)
    item = ClipItem(name="c", media_id="m", start=0, end=45, src_in=0, src_out=45, params=[Param(name="scale", value=scale)])
    look = _look(own)
    graph = item_graph(item, media, seq, look, n, tmp_path, f"[0:v]{read_as('bt709')},format=yuv444p10,", "[out]", off=off, pix="yuv444p10")
    got = _ffmpeg(img, graph, n).reshape(n, *img.shape)
    plain = item_graph(item, media, seq, grade.Look(), n, tmp_path, f"[0:v]{read_as('bt709')},format=yuv444p10,", "[out]", off=off, pix="yuv444p10")
    base = _ffmpeg(img, plain, n).reshape(n, *img.shape)
    for f in (0, 5, 11):
        t = (off + f) / 30
        p = areas.placed(own, WAY, t)
        k = scale / 100  # a zoom is about the frame's middle
        seen = p.model_copy(update={"x": 0.5 + (p.x - 0.5) * k, "y": 0.5 + (p.y - 0.5) * k, "w": p.w * k, "h": p.h * k, "follow": None})
        want = grade.draw(_look(seen, way=None), base[f])
        assert np.abs(got[f] - want).mean() < 0.004 and np.percentile(np.abs(got[f] - want), 99) < 0.03
    assert np.abs(got[0] - got[11]).max() > 0.05  # it went


def test_what_the_app_is_sent_has_the_way_and_where_the_dj_was():
    raw = grade.packed(_look(SPOT), 9)
    one = 9 ** 3 * 8
    at = 20 + one
    assert struct.unpack("<HH", raw[:4]) == (9, 1)
    assert struct.unpack("<10f", raw[at:at + 40])[8:] == pytest.approx((0.3, 0.35))
    rest = raw[at + 40 + one:]
    rate, count = struct.unpack("<fI", rest[:8])
    assert (rate, count) == (4.0, 9) and np.frombuffer(rest[8:], "<f4").reshape(-1, 2)[4] == pytest.approx((0.5, 0.43))
    still = grade.packed(_look(SPOT.model_copy(update={"follow": None})), 9)
    assert len(still) == at + 40 + one and np.isnan(struct.unpack("<10f", still[at:at + 40])[8:]).all()


def test_its_name_changes_when_the_dj_is_found_elsewhere():
    other = Way(4.0, tuple((x + 0.1, y) for x, y in WAY.points))
    assert grade.key(_look(SPOT)) != grade.key(_look(SPOT, way=other))
    still = SPOT.model_copy(update={"follow": None})
    assert grade.key(_look(still)) == grade.key(_look(still, way=other))
