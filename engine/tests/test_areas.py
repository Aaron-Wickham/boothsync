"""Areas: ffmpeg draws what the maths says, which is also what the app's graphics chip draws (ui/src/lib/areas.ts), and
an area stays on its spot of the camera's picture."""
from __future__ import annotations

import struct
import subprocess

import numpy as np
import pytest

from boothsync import areas, grade
from boothsync.export.render import item_graph
from boothsync.export.timeline import ClipItem, ExportSequence, Keyframe as Key, Media, Param, Rate
from boothsync.media.as_filmed import read_as
from boothsync.project.grading import Area, Grade


def _look(*own, **more):
    return grade.Look(grades=(Grade(areas=[*own], **more),))


def _colours(h, w):
    """A smooth picture with every kind of colour in it."""
    x, y = np.meshgrid((np.arange(w) + 0.5) / w, (np.arange(h) + 0.5) / h)
    return np.stack([0.15 + 0.6 * x, 0.2 + 0.5 * y, 0.65 - 0.4 * x * y], axis=-1)


def _ffmpeg(img, chain, frames=1):
    h, w = img.shape[:2]
    raw = np.round(img * 65535).astype("<u2").tobytes() * frames
    out = subprocess.run(["ffmpeg", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb48le", "-s", f"{w}x{h}", "-r", "30", "-i", "-", "-filter_complex", chain,
                          "-map", "[out]", "-f", "rawvideo", "-pix_fmt", "rgb48le", "-"], input=raw, capture_output=True, check=True).stdout
    return np.frombuffer(out, "<u2").astype(float) / 65535


def test_an_area_is_whole_in_its_middle_and_none_far_away():
    at = lambda a, x, y: float(areas.weight(a, np.array(x), np.array(y), 16 / 9))  # noqa: E731
    oval = Area(shape="oval", x=0.3, y=0.4, w=0.2, h=0.4)
    assert at(oval, 0.3, 0.4) == 1 and at(oval, 0.9, 0.9) == 0 and at(oval, 0.4, 0.4) == pytest.approx(0.5)  # half way on its edge
    assert at(oval.model_copy(update={"outside": True}), 0.3, 0.4) == 0
    box = Area(shape="rectangle", x=0.5, y=0.5, w=0.4, h=0.4, soft=0)
    assert at(box, 0.68, 0.68) == 1 and at(box, 0.72, 0.5) == 0
    # turned a quarter: as wide as it was high, on the screen, whatever the picture's shape
    turned = box.model_copy(update={"angle": 90.0})
    assert at(turned, 0.5, 0.5 + 0.19 * 16 / 9) == 1 and at(turned, 0.5 + 0.21 * 9 / 16, 0.5) == 0
    sky = Area(shape="gradient", x=0.5, y=0.5, h=0.4)
    assert at(sky, 0.1, 0.2) == 1 and at(sky, 0.9, 0.5) == pytest.approx(0.5) and at(sky, 0.5, 0.8) == 0


ONE = Area(shape="oval", x=0.35, y=0.4, w=0.5, h=0.6, angle=20, exposure=0.8, saturation=140)
TWO = Area(shape="rectangle", x=0.6, y=0.5, w=0.5, h=0.5, soft=30, exposure=-0.7)
SKY = Area(shape="gradient", y=0.3, h=0.5, angle=-15, temperature=40)


@pytest.mark.parametrize("own", [[ONE], [ONE, TWO], [ONE, TWO, SKY]])
@pytest.mark.parametrize("more", [{}, {"contrast": 30}])
def test_the_file_and_a_still_have_the_same_areas(tmp_path, own, more):
    look, img = _look(*own, **more), _colours(270, 480)
    got = _ffmpeg(img, "[0:v]" + ",".join(grade.look_filters(look, tmp_path, 480, 270)) + "[out]").reshape(img.shape)
    want = grade.draw(look, img)
    assert np.abs(got - want).max() < 0.006
    base = grade.draw(look.around, img)
    assert np.abs(want - base).max() > 0.05


def test_where_two_areas_cross_the_later_one_is_on_top(tmp_path):
    img = np.broadcast_to(np.array([0.35, 0.2, 0.6]), (90, 160, 3)).copy()  # a purple room
    dark = Area(shape="rectangle", x=0.4, y=0.5, w=0.4, h=1.5, soft=0, exposure=-1)
    grey = dark.model_copy(update={"x": 0.6, "exposure": 0, "saturation": 0})
    got = grade.draw(_look(dark, grey), img)
    alone = [grade.draw(_look(a), img) for a in (dark, grey)]
    assert np.allclose(got[45, 40], alone[0][45, 40])
    for x in (80, 120):  # added up, the colour taken out twice would leave green
        assert np.allclose(got[45, x], alone[1][45, x]) and np.ptp(got[45, x]) < 0.01
    file = _ffmpeg(img, "[0:v]" + ",".join(grade.look_filters(_look(dark, grey), tmp_path, 160, 90)) + "[out]").reshape(img.shape)
    assert np.abs(file - got).mean() < 0.006


@pytest.mark.parametrize("off", [0, 7])
def test_an_area_moves_with_a_zoom(tmp_path, off):
    """On every frame it is on the same spot of the camera's picture."""
    w, h, frames = 320, 180, 20
    spot = Area(shape="oval", x=0.6, y=0.4, w=0.15, h=0.27, soft=20, exposure=1.5)
    item = ClipItem(name="a", media_id="m", start=0, end=40, src_in=0, src_out=40, params=[
        Param(name="scale", value=100.0, keys=[Key(frame=0, value=100.0), Key(frame=39, value=200.0)]),
        Param(name="position", point=(0.0, 0.0), keys=[Key(frame=0, point=(0.0, 0.0)), Key(frame=39, point=(-30.0, 15.0))])])
    media = Media(id="m", path="x", duration=60, width=w, height=h)
    seq = ExportSequence(name="s", width=w, height=h, duration=40, rate=Rate(timebase=30, ntsc=False), media=[media], video=[[item]], audio=[])
    graph = item_graph(item, media, seq, _look(spot), frames, tmp_path, "[0:v]", "[out]", off=off)
    got = _ffmpeg(np.full((h, w, 3), 0.3), graph, 25).reshape(-1, h, w, 3)
    assert len(got) == frames
    for n in (0, 9, 19):
        part = (off + n) / 39
        k, dx, dy = 1 + part, -30 * part, 15 * part
        lit = np.clip(got[n, ..., 1] - got[n].min(), 0, None)
        lit = lit * (lit > lit.max() * 0.2)
        cy, cx = (np.array(np.meshgrid(np.arange(h), np.arange(w), indexing="ij")) * lit).sum((1, 2)) / lit.sum() + 0.5
        assert cx == pytest.approx(w / 2 + dx + (0.6 - 0.5) * w * k, abs=1.0)
        assert cy == pytest.approx(h / 2 + dy + (0.4 - 0.5) * h * k, abs=1.0)


def test_what_the_app_is_sent():
    size = 9
    got = grade.packed(_look(ONE, TWO), size)
    one = size ** 3 * 8
    assert len(got) == 20 + one + 2 * (32 + one)
    assert struct.unpack("<8f", got[20 + one:52 + one]) == pytest.approx((0, 0.35, 0.4, 0.5, 0.6, 20, 50, 0))
    assert struct.unpack("<8f", got[52 + 2 * one:84 + 2 * one])[0] == 1
    assert got[20:20 + one] == grade.packed(grade.Look(), size)[20:]  # around them nothing changes


def test_an_area_that_does_nothing_is_kept_and_not_drawn():
    g = Grade(areas=[Area(shape="oval")])
    assert not g.plain and g.live.plain and not g.moves_colour
    assert grade.Look(grades=(g.live,)).plain
    off = Grade(areas=[ONE], off=["areas"])
    assert off.off == ["areas"] and off.live.plain
    assert grade.key(_look(ONE)) != grade.key(_look(TWO)) and not _look(ONE).plain and _look(ONE).table_plain


@pytest.mark.parametrize("off", [0, 10])
def test_a_colour_that_changes_over_its_cut_is_mixed_evenly(tmp_path, off):
    """Each frame of the export is the start's picture and the end's, by how far into the cut it is; areas and Detail with it."""
    w, h, frames = 160, 90, 20
    start = grade.Look(grades=(Grade(exposure=0.6),))
    end = _look(ONE, exposure=-0.8)
    look = grade.replace(start, end=end, over=(100, 140))
    item = ClipItem(name="a", media_id="m", start=100, end=140, src_in=0, src_out=40)
    media = Media(id="m", path="x", duration=60, width=w, height=h)
    seq = ExportSequence(name="s", width=w, height=h, duration=140, rate=Rate(timebase=30, ntsc=False), media=[media], video=[[item]], audio=[])
    img = _colours(h, w)
    graph = item_graph(item, media, seq, look, frames, tmp_path, "[0:v]", "[out]", off=off, pix="yuv422p10")
    got = _ffmpeg(img, graph, 25).reshape(-1, h, w, 3)
    assert len(got) == frames
    a, b = grade.draw(start, img), grade.draw(end, img)
    for n in (0, 7, 19):
        p = (off + n) / 40
        assert np.abs(got[n] - (a * (1 - p) + b * p)).mean() < 0.006
    assert np.abs(got[0] - got[19]).mean() > 0.05


def test_a_still_of_it_is_as_the_cut_starts(tmp_path):
    look = grade.Look(end=grade.Look(grades=(Grade(exposure=1),)), over=(0, 40))
    assert not look.plain and grade.look_filters(look, tmp_path, 160, 90) == []


def test_the_time_a_save_is_said_to_take_counts_areas():
    from boothsync.api.export import render_cost
    from boothsync.project.models import Project
    p = Project(id="p", name="p", created_at="2026-01-01T00:00:00Z")
    p.grade.all = Grade(exposure=0.5)
    plain = render_cost(p, 3840, 2160)
    p.grade.all = Grade(exposure=0.5, areas=[ONE, TWO])
    assert render_cost(p, 3840, 2160) > plain * 1.8
    p.grade.all = Grade(exposure=0.5, areas=[ONE, TWO], off=["areas"])
    assert render_cost(p, 3840, 2160) == pytest.approx(plain)
