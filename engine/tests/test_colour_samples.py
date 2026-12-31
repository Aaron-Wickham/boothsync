"""Reading what each camera saw: which moments count, where they are read from, and keeping them."""
from __future__ import annotations

import subprocess
import sys

import numpy as np
import pytest

from boothsync import colour_samples as cs
from boothsync.auto_grade import Moment
from boothsync.grade import Look

from conftest import make_video
from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_export import rig  # noqa: F401


def _frames(*levels):
    return np.stack([np.full((60, 80, 3), v) * np.linspace(0.2, 1.0, 80)[None, :, None] for v in levels])


def _nobody(_):
    return []


def test_dark_blown_and_strobing_moments_say_nothing():
    assert cs.seen_in(_frames(0.6, 0.6), Look(), _nobody) is not None
    assert cs.seen_in(_frames(0.03, 0.03), Look(), _nobody) is None
    assert cs.seen_in(np.ones((2, 60, 80, 3)), Look(), _nobody) is None
    assert cs.seen_in(_frames(0.6, 0.1), Look(), _nobody) is None


def test_faces_are_read_from_the_picture_as_filmed():
    f = _frames(0.6, 0.6)
    f[:, 20:40, 30:50] = [0.7, 0.4, 0.3]
    m = cs.seen_in(f, Look(), lambda _: [(30 / 80, 20 / 60, 20 / 80, 20 / 60)])
    assert len(m.face) and np.allclose(m.face, [0.7, 0.4, 0.3])


def test_the_people_in_the_dark_behind_the_nearest_face_are_not_judged_by():
    f = _frames(0.6, 0.6)
    f[:, 20:40, 30:50] = [0.7, 0.4, 0.3]  # the DJ, near the camera
    f[:, 5:13, 2:10] = [0.02, 0.02, 0.03]  # someone in the crowd, small and in the dark
    f[:, 20:36, 60:76] = [0.5, 0.3, 0.2]  # someone beside the DJ, about as near
    boxes = [(30 / 80, 20 / 60, 20 / 80, 20 / 60), (2 / 80, 5 / 60, 8 / 80, 8 / 60), (60 / 80, 20 / 60, 16 / 80, 16 / 60)]
    m = cs.seen_in(f, Look(), lambda _: boxes)
    seen = {tuple(np.round(p, 2)) for p in m.face}
    assert seen == {(0.7, 0.4, 0.3), (0.5, 0.3, 0.2)}


def test_walls_need_ordinary_light():
    grey = np.random.default_rng(1).uniform(0.4, 0.7, (4000, 1)) * np.ones(3)
    assert len(cs.grey_walls(grey, grey)) > 1000
    red = grey * [1.0, 0.1, 0.1]
    assert len(cs.grey_walls(red, red)) == 0


def _room(wall, rest=(0.10, 0.09, 0.08), share=0.6, n=6000):
    """A picture with a wall of one colour over a part of it, from its shaded side to its lit one."""
    lit = np.random.default_rng(3).uniform(0.65, 1.0, (n, 1))
    return np.where((np.arange(n) < n * share)[:, None], lit * np.array(wall), np.array(rest))


def test_a_white_wall_a_camera_shows_as_cream_is_still_a_wall():
    cream = _room((0.86, 0.80, 0.66))  # the Pocket 3 on #014: too warm to be called grey, and the same all over
    assert (np.hypot(*cs.to_lab(cream)[: 3600, 1:].T) > 12).mean() > 0.7
    assert len(cs.grey_walls(cream, cream)) > 1000


@pytest.mark.parametrize("light", [(0.86, 0.69, 0.80), (0.69, 0.86, 0.74), (0.66, 0.76, 0.88)])
def test_a_wall_in_pale_club_light_is_not_white(light):
    pale = _room(light)
    assert np.hypot(*cs.to_lab(np.array([light]))[0, 1:]) < 25  # as near grey as a warm wall may be
    assert len(cs.grey_walls(pale, pale)) == 0


def test_a_little_cream_among_other_colours_says_nothing():
    some = _room((0.86, 0.80, 0.66), rest=(0.2, 0.25, 0.8), share=0.2)
    assert len(cs.grey_walls(some, some)) == 0


def test_what_is_kept_comes_back_the_same(tmp_path):
    rng = np.random.default_rng(2)
    seen = {1.5: Moment(rng.random((9, 3)), np.zeros((0, 3)), rng.random((4, 3))), 7.25: Moment(rng.random((3, 3)), rng.random((2, 3)), np.zeros((0, 3)))}
    cs._keep(tmp_path / "a" / "x.npz", seen)
    back = cs._load(tmp_path / "a" / "x.npz")
    assert list(back) == [1.5, 7.25]
    for t in seen:
        for k in ("raw", "face", "wall"):
            assert np.allclose(getattr(back[t], k), getattr(seen[t], k), atol=1e-6)
    cs._keep(tmp_path / "none.npz", {})
    assert cs._load(tmp_path / "none.npz") == {}
    (tmp_path / "bad.npz").write_bytes(b"half a file")
    whole = (tmp_path / "none.npz").read_bytes()
    (tmp_path / "cut.npz").write_bytes(whole[: len(whole) // 2])
    assert cs._load(tmp_path / "cut.npz") is None
    assert cs._load(tmp_path / "bad.npz") is None and cs._load(tmp_path / "missing.npz") is None


def test_a_camera_without_a_preview_is_read_from_its_own_files_once(client, rig, tmp_path, monkeypatch):
    pid, loud, _ = rig
    svc = client.app.state.services
    f = make_video(tmp_path, "own.mp4", seconds=2.0)

    def put(p):
        for r in (r for c in p.cameras for r in c.recordings):
            r.files, r.media, r.proxy_path = [str(f)], [r.media[0].model_copy(update={"path": str(f), "duration_s": 300.0})], None

    svc.mutate(pid, put)
    p, folder = svc.load(pid), svc.store.project_dir(pid)
    spans = {r.id: (0.0, 240.0) for c in p.cameras for r in c.recordings}
    asked = []
    monkeypatch.setattr(cs, "read_frames", lambda path, t, view=None: asked.append(str(path)) or _frames(0.6, 0.6))
    got = cs.sample(p, folder, (0.0, 240.0), spans, _nobody)
    assert len(got[loud].moments) >= 30 and set(asked) == {str(f)}
    n = len(asked)
    again = cs.sample(p, folder, (0.0, 240.0), spans, _nobody)
    assert len(asked) == n and list(again[loud].moments) == list(got[loud].moments)
    cs.sample(p, folder, (0.0, 200.0), spans, _nobody)  # the music starts elsewhere: other moments
    assert len(asked) > n
    assert len(list((folder / "analysis" / "colour").glob(f"{loud}-*.npz"))) == 1


def test_frames_are_read_from_a_real_file(tmp_path):
    f = make_video(tmp_path, "v.mp4", seconds=2.0)
    got = cs.read_frames(f, 0.5)
    assert got.shape[0] == cs.FRAMES and got.shape[2:] == (cs.WIDTH, 3) and 0 <= got.min() <= got.max() <= 1
    assert cs.read_frames(tmp_path / "no.mp4", 0) is None


def test_a_drive_that_dropped_out_is_not_remembered(client, rig, tmp_path, monkeypatch):
    pid, loud, _ = rig
    svc = client.app.state.services
    f = make_video(tmp_path, "own.mp4", seconds=2.0)

    def put(p):
        for r in (r for c in p.cameras for r in c.recordings):
            r.files, r.media, r.proxy_path = [str(f)], [r.media[0].model_copy(update={"path": str(f), "duration_s": 300.0})], None

    svc.mutate(pid, put)
    p, folder = svc.load(pid), svc.store.project_dir(pid)
    spans = {r.id: (0.0, 240.0) for c in p.cameras for r in c.recordings}
    monkeypatch.setattr(cs, "read_frames", lambda *_: None)
    assert not cs.sample(p, folder, (0.0, 240.0), spans, _nobody)[loud].moments
    monkeypatch.setattr(cs, "read_frames", lambda *_: _frames(0.6, 0.6))
    assert len(cs.sample(p, folder, (0.0, 240.0), spans, _nobody)[loud].moments) >= 30


def test_two_cameras_that_filmed_together_for_a_while_share_enough_moments(client, rig):
    pid, a, b = rig
    p = client.app.state.services.load(pid)
    ids = {c.id: [r.id for r in c.recordings] for c in p.cameras}
    spans = {r: (0.0, 7200.0) for r in ids[a]} | {r: (3000.0, 3600.0) for r in ids[b]}
    even = cs.moments((0.0, 7200.0), cs.MOMENTS)
    more = cs.together(p, even, (0.0, 7200.0), spans)
    assert len(more) == cs.TOGETHER and all(3000 < t < 3600 for t in more)
    assert cs.together(p, even, (0.0, 7200.0), {r: (0.0, 7200.0) for x in ids.values() for r in x}) == []
    assert cs.together(p, even, (0.0, 7200.0), spans | {r: (3000.0, 3010.0) for r in ids[b]}) == []


@pytest.mark.skipif(sys.platform != "darwin", reason="Apple Vision")
def test_the_first_faces_can_be_looked_for_by_many_threads_at_once():
    """In a process of its own: only the first use can fail."""
    code = ("import numpy as np; from concurrent.futures import ThreadPoolExecutor as P; from boothsync.colour_samples import find_faces\n"
            "print(sum(len(x) for x in P(8).map(find_faces, [np.zeros((270, 480, 3))] * 16)))")
    for _ in range(3):
        got = subprocess.run([sys.executable, "-c", code], capture_output=True, text=True)
        assert got.returncode == 0 and got.stdout.strip() == "0", got.stderr[-500:]
