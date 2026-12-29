"""Detail: ffmpeg draws what the maths here says, which is also what the app's graphics chip draws (ui/src/lib/detail.ts)."""
from __future__ import annotations

import subprocess

import numpy as np
import pytest

from boothsync import detail as D, grade
from boothsync.detail import Detail, filters
from boothsync.media.as_filmed import read_as
from boothsync.media.ffmpeg import lut_filter
from boothsync.project.grading import Detail as Amounts, Grade


def _picture(h=1080, w=1920):
    """Brightness ramps, hard edges and noise, in the 219 steps of a video's brightness; colour is grey."""
    rng = np.random.default_rng(3)
    y = np.linspace(30, 220, w)[None, :] + np.where(np.arange(h)[:, None] // 90 % 2, 25, -10)
    y[h // 3 : h // 2, w // 4 : w // 2] = 60
    return np.clip(y + rng.normal(0, 4, (h, w)), 16, 235).round().astype(np.uint8)


def _draw(y, d, tmp_path, frames=1, **more):
    h, w = y.shape
    raw = np.concatenate([y.ravel(), np.full(w * h // 2, 128, np.uint8)]).tobytes() * frames
    graph = ",".join([read_as("bt709"), *D.filters(d, w, h, "30", tmp_path, **more), "format=yuv420p"])
    out = subprocess.run(["ffmpeg", "-v", "error", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-s", f"{w}x{h}", "-r", "30", "-i", "-", "-vf", graph,
                          "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"], input=raw, capture_output=True, check=True).stdout
    assert len(out) == len(raw)
    return np.frombuffer(out, np.uint8).reshape(frames, h * 3 // 2, w)[:, :h].astype(float)


def _blended(y, spread, reach):
    """Less noise: each way in turn, a neighbour counts less with every step of distance and every step of brightness on the way to it."""
    fade = np.exp(-np.sqrt(2) / spread)

    def along(v):
        step = np.exp(-np.abs(np.diff(y0, axis=1)) / (reach * 255)) * fade
        fwd, back = v.copy(), v.copy()
        for x in range(1, v.shape[1]):
            fwd[:, x] = (1 - fade) * v[:, x] + step[:, x - 1] * fwd[:, x - 1]
        for x in range(v.shape[1] - 2, -1, -1):
            back[:, x] = (1 - fade) * v[:, x] + step[:, x] * back[:, x + 1]
        return (fwd + back) / 2

    y0 = y
    num, den = along(y), along(np.ones_like(y))
    y0 = y.T
    return (along(num.T) / along(den.T)).T


def test_less_noise_blends_neighbours_that_look_alike(tmp_path):
    y = _picture()
    got = _draw(y, Detail(noise=0.5), tmp_path)[0]
    want = _blended(y.astype(float), D.NOISE_SPREAD, D.NOISE_RANGE * 0.5)
    inside = (slice(40, -40), slice(40, -40))
    assert np.abs(got - want)[inside].mean() < 0.6
    flat = (slice(420, 440), slice(500, 900))
    assert got[flat].std() < y[flat].astype(float).std() * 0.6


@pytest.mark.parametrize(("amount", "h", "w"), [(1.0, 1080, 1920), (-1.0, 1080, 1920), (0.5, 2160, 3840)])
def test_sharpen_moves_each_spot_away_from_its_surroundings(tmp_path, amount, h, w):
    from scipy.ndimage import gaussian_filter

    y = _picture(h, w)
    got = _draw(y, Detail(sharpen=amount), tmp_path)[0]
    f = y.astype(float)
    want = np.clip(f + (f - gaussian_filter(f, D.SHARPEN_SPREAD * h / 1080)) * amount * (D.SHARPEN_MOST if amount > 0 else 1), 0, 255)
    assert np.abs(got - want)[40:-40, 40:-40].mean() < 1.5


@pytest.mark.parametrize(("h", "w"), [(1080, 1920), (1920, 1080)])
def test_the_vignette_darkens_the_corners_of_the_frame_and_leaves_the_middle(tmp_path, h, w):
    y = np.full((h, w), 180, np.uint8)
    got = _draw(y, Detail(vignette=0.8), tmp_path, frames=3)
    x, z = (np.arange(w) + 0.5) / w, (np.arange(h) + 0.5) / h
    want = 16 + (180 - 16) * (1 - D.darkening(x[None, :], z[:, None], 0.8))
    for frame in got:  # it stays for the whole of a clip
        assert np.abs(frame - want).max() < 3
    assert got[0][h // 2, w // 2] == 180 and got[0][0, 0] < 80


@pytest.mark.parametrize(("h", "w"), [(1080, 1920), (2160, 3840)])
def test_grain_is_as_strong_at_any_size_moves_and_is_not_on_a_still(tmp_path, h, w):
    y = np.full((h, w), 120, np.uint8)
    a, b = _draw(y, Detail(grain=0.5), tmp_path, frames=2)
    assert a.std() == pytest.approx(D.GRAIN_MOST * 0.5 * 219, rel=0.1) and abs(a.mean() - 120) < 1
    assert np.abs(a - b).mean() > 2
    assert np.array_equal(_draw(y, Detail(grain=0.5), tmp_path, grain=False)[0], y)


def test_the_levels_add_up_and_fade_is_in_the_table():
    g = lambda **k: Grade(detail=Amounts(**k))  # noqa: E731
    look = grade.Look(grades=(g(sharpen=60, fade=30), g(sharpen=70, grain=20), g(noise=40)))
    assert look.detail == Detail(noise=0.4, sharpen=1.0, grain=0.2, fade=0.3)
    assert not look.graded and not look.plain
    out = grade.values(look, np.array([[0.0, 0, 0], [1, 1, 1]]))
    assert 0.05 < out[0, 0] < 0.07 and 0.97 < out[1, 0] < 0.99
    sharp = grade.Look(grades=(g(sharpen=20),))
    assert np.array_equal(grade.values(sharp, grade.grid(9)), grade.grid(9)) and sharp.table_plain and not sharp.plain
    assert grade.key(sharp) != grade.key(grade.Look()) and grade.Look(grades=(g(),)).plain
    assert Grade(detail=Amounts(grain=5), off=["detail"]).live.plain
    assert np.frombuffer(grade.packed(look, 2)[4:20], "<f4").tolist() == pytest.approx([0.4, 1.0, 0, 0.2])


@pytest.mark.parametrize("d", [Detail(vignette=0.6), Detail(sharpen=0.3), Detail(noise=0.3), Detail(grain=0.001)])
def test_detail_after_a_colour_table_keeps_the_colours(tmp_path, d):
    """ffmpeg picked Rec.601 for the picture once a vignette's own had to be the same kind as it."""
    g = (0, 1)
    cube = tmp_path / "same.cube"
    cube.write_text("LUT_3D_SIZE 2\n" + "\n".join(f"{r} {gr} {b}" for b in g for gr in g for r in g))
    colour = np.array([90, 40, 150], dtype=np.uint8)
    chain = ",".join(["scale=out_color_matrix=bt709:out_range=tv,format=yuv420p10,setparams=colorspace=bt709:range=tv", lut_filter(cube),
                      *filters(d, 320, 180, "30", tmp_path), "format=yuv420p", "scale=in_color_matrix=bt709:in_range=tv,format=rgb24"])
    p = subprocess.run(["ffmpeg", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "320x180", "-i", "-", "-filter_complex", chain,
                        "-frames:v", "1", "-f", "rawvideo", "-"], input=np.tile(colour, (180, 320, 1)).tobytes(), capture_output=True, check=True)
    middle = np.frombuffer(p.stdout, np.uint8).reshape(180, 320, 3)[80:100, 150:170].mean((0, 1))
    assert np.abs(middle - colour).max() < 2


def test_grain_leaves_a_ten_bit_picture_its_ten_bits(tmp_path):
    """Drawn in 8 bits, a smooth sky lost three of every four of its steps."""
    w, h = 640, 360
    y = np.tile(np.linspace(300, 420, w).round().astype("<u2"), (h, 1))
    raw = np.concatenate([y.ravel(), np.full(w * h // 2, 512, "<u2")]).tobytes()
    graph = ",".join([read_as("bt709"), *D.filters(Detail(grain=0.001), w, h, "30", tmp_path), "format=yuv420p10le"])
    out = subprocess.run(["ffmpeg", "-v", "error", "-f", "rawvideo", "-pix_fmt", "yuv420p10le", "-s", f"{w}x{h}", "-r", "30", "-i", "-", "-vf", graph,
                          "-f", "rawvideo", "-pix_fmt", "yuv420p10le", "-"], input=raw, capture_output=True, check=True).stdout
    got = np.frombuffer(out, "<u2")[: w * h].reshape(h, w)
    assert abs(got.mean() - y.mean()) < 1  # as bright as it was
    assert min((got % 4 == k).mean() for k in range(4)) > 0.1  # and in every step between the 8-bit ones
