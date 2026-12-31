"""360 footage: telling it from a flat 2:1 picture, and the flat view an angle shows (boothsync.media.sphere)."""
import subprocess

import numpy as np
import pytest

from boothsync.media.sphere import fields, flat_size, look_at, small_view, view_filter, wraps
from boothsync.project.models import View

W, H = 1024, 512


def directions() -> bytes:
    """A sphere whose colour says which way it is: red right, green up, blue ahead."""
    lon = (np.arange(W) + 0.5) / W * 2 * np.pi - np.pi
    lat = np.pi / 2 - (np.arange(H) + 0.5) / H * np.pi
    a = np.zeros((H, W, 3))
    a[..., 0] = np.sin(lon)[None] * np.cos(lat)[:, None]
    a[..., 1] = np.sin(lat)[:, None]
    a[..., 2] = np.cos(lon)[None] * np.cos(lat)[:, None]
    return ((a + 1) * 127.5).round().astype(np.uint8).tobytes()


@pytest.mark.parametrize("size", [(320, 180), (180, 320)])
@pytest.mark.parametrize("view", [View(), View(yaw=70), View(pitch=35), View(roll=20, fov=60),
                                  View(yaw=170, pitch=-40, fov=70), View(yaw=-120, pitch=30, roll=-25, fov=110)])
def test_a_view_looks_where_it_says(view, size):
    w, h = size
    out = subprocess.run(["ffmpeg", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-i", "-",
                          "-vf", "format=gbrp," + view_filter(view, w, h), "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                         input=directions(), capture_output=True, check=True).stdout
    got = np.frombuffer(out, np.uint8).reshape(h, w, 3) / 127.5 - 1
    for x, y in ((0.5, 0.5), (0.1, 0.1), (0.9, 0.2), (0.2, 0.9)):
        lon, lat = np.radians(look_at(view, w, h, x, y))
        want = np.array([np.sin(lon) * np.cos(lat), np.sin(lat), np.cos(lon) * np.cos(lat)])
        seen = got[int(y * h), int(x * w)]
        assert np.degrees(np.arccos(np.clip(want @ seen / np.linalg.norm(seen), -1, 1))) < 2


def test_the_longer_side_takes_in_the_same_in_every_shape():
    assert fields(View(fov=90), 1920, 1080)[0] == pytest.approx(90)
    assert fields(View(fov=90), 1080, 1920)[1] == pytest.approx(90)


def test_the_flat_size_is_16_by_9_and_even():
    assert flat_size((7680, 3840)) == (3840, 2160)
    assert flat_size((5760, 2880)) == (2880, 1620)


def test_a_flat_camera_needs_no_view():
    assert small_view(None, 320) == []


def room(seed: int = 1) -> np.ndarray:
    """A made-up room all the way round: smooth along, plain at the top and the bottom."""
    rng = np.random.default_rng(seed)
    x, y = np.linspace(0, 2 * np.pi, 256, endpoint=False), np.linspace(0, np.pi, 128)
    f = sum(rng.uniform(-1, 1) * np.sin(k * x + rng.uniform(0, 6))[None] for k in range(1, 9)) * np.sin(y)[:, None]
    return np.clip(110 + 30 * f, 0, 255)


def test_a_room_all_the_way_round_is_360():
    assert wraps(room()) is True


def test_something_standing_at_the_seam_is_still_360():
    f = room()
    f[45:85, :20] = 240  # a pole behind the camera, its edge right where the picture ends
    assert wraps(f) is True


def test_a_flat_wide_picture_is_not_360():
    f = room()[:, 40:150]
    flat = np.repeat(f, 3, axis=1)[:, :256] + np.linspace(-40, 40, 256)[None]
    assert wraps(flat) is False


def test_a_flat_picture_with_black_bars_is_not_360():
    f = np.repeat(room()[:, 40:150], 3, axis=1)[:, :256] + np.linspace(-40, 40, 256)[None]
    f[:16], f[-16:] = 0, 0
    assert wraps(f) is False


def test_a_black_picture_says_nothing():
    assert wraps(np.zeros((128, 256))) is None
