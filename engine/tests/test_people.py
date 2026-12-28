"""Finding people (edit/people.py): decode, the Vision seam, storage and staleness."""
from __future__ import annotations

import importlib.util
import os
import sys

import numpy as np
import pytest

from conftest import make_video
from boothsync.edit import people
from boothsync.edit.people import Box, PeopleAnalysis, analyze_people, load_people, people_path, save_people, trace_gaps


def _noop(frac, msg):
    pass


def _fake_detect(calls):
    def detect(frame):
        calls.append(frame.shape)
        return [Box(x=0.4, w=0.1, h=0.3, conf=0.9)] if len(calls) % 2 else []

    return detect


def test_analyze_decodes_at_4_fps_640_wide(tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(people, "detect", _fake_detect(calls))
    proxy = make_video(tmp_path, "p.mp4", seconds=2.0, no_audio=True)
    pa = analyze_people(proxy, "r1", _noop)
    assert pa.rate == 4.0 and pa.rec_id == "r1"
    assert 7 <= len(pa.samples) <= 9
    assert set(calls) == {(360, 640, 4)}
    assert pa.samples[0] == [Box(x=0.4, w=0.1, h=0.3, conf=0.9)] and pa.samples[1] == []
    assert pa.proxy_mtime_ns == os.stat(proxy).st_mtime_ns


def test_analyze_keeps_the_proxy_aspect(tmp_path, monkeypatch):
    calls = []
    monkeypatch.setattr(people, "detect", _fake_detect(calls))
    proxy = make_video(tmp_path, "p43.mp4", w=480, h=360, seconds=1.0, no_audio=True)
    analyze_people(proxy, "r1", _noop)
    assert set(calls) == {(480, 640, 4)}


def test_the_people_the_poses_found_are_kept_with_each_sample(tmp_path, monkeypatch):
    def detect(frame):
        found = people.Found([Box(x=0.4, w=0.1, h=0.3, conf=0.9)])
        found.poses = [Box(x=0.2, w=0.1, h=0.3, conf=0.6, fx=0.2, fy=0.3)]
        return found

    monkeypatch.setattr(people, "detect", detect)
    proxy = make_video(tmp_path, "p.mp4", seconds=1.0, no_audio=True)
    pa = analyze_people(proxy, "r1", _noop)
    assert len(pa.poses) == len(pa.samples) and pa.poses[0][0].fx == 0.2
    save_people(tmp_path / "proj", pa)
    assert load_people(tmp_path / "proj", "r1", proxy) == pa


def test_a_check_from_before_the_poses_were_kept_still_follows():
    old = PeopleAnalysis.model_validate({"rec_id": "r1", "proxy_mtime_ns": 1,
                                         "samples": [[{"x": 0.4, "w": 0.2, "h": 0.6, "conf": 0.9}]] * 8})
    assert old.poses is None and old.track()[4].hx == pytest.approx(0.4)


def _bent(tmp_path, seconds=6.0):
    """A check in which the DJ is missed from 2 s to 3 s, at 0.4 before and 0.5 after."""
    proxy = make_video(tmp_path, "p.mp4", seconds=seconds, no_audio=True)
    b = lambda x: [Box(x=x, w=0.2, h=0.6, conf=0.9, y=0.6, fx=x, fy=0.4)]  # noqa: E731
    samples = [b(0.4)] * 8 + [[]] * 4 + [b(0.5)] * 12
    return proxy, PeopleAnalysis(rec_id="r1", proxy_mtime_ns=os.stat(proxy).st_mtime_ns, samples=samples, poses=[[]] * 24)


def _tracer(monkeypatch, ahead, back, conf=0.8):
    """`track_head` played by two paths over the 21 frames from the last sighting to the next (4 to a sample)."""
    seen = []

    def track_head(frames, head):
        frames = list(frames)
        seen.append((len(frames), head[0]))
        path = ahead if len(seen) % 2 else back
        return [(*path(k), conf) for k in (range(len(frames)) if len(seen) % 2 else range(len(frames) - 1, -1, -1))]

    monkeypatch.setattr(people, "track_head", track_head)
    return seen


def test_a_bend_is_traced_where_both_directions_agree(tmp_path, monkeypatch):
    proxy, pa = _bent(tmp_path)
    low = lambda k: (0.4 + 0.15 * min(k, 20 - k) / 10, 0.4 + 0.02 * min(k, 20 - k))  # noqa: E731
    seen = _tracer(monkeypatch, low, low)
    got = trace_gaps(pa, proxy, "", _noop)
    assert seen == [(21, 0.4), (21, 0.5)]  # on from the last sighting, and back from the next
    assert got.traced and not pa.traced and pa.poses[9] == []
    assert [len(p) for p in got.poses[7:13]] == [0, 1, 1, 1, 1, 0]
    assert got.poses[9][0].fx == pytest.approx(0.52) and got.poses[9][0].fy == pytest.approx(0.56)
    assert got.track()[9].hx > 0.48 and pa.track()[9].hx < 0.45  # (each sample is put on its own time: a little back)


@pytest.mark.parametrize("back, conf", [(0.75, 0.8), (0.45, 0.1)])
def test_a_trace_that_lost_them_is_not_used(tmp_path, monkeypatch, back, conf):
    # the two directions end up with different people, or neither is sure
    proxy, pa = _bent(tmp_path)
    _tracer(monkeypatch, lambda k: (0.45, 0.4), lambda k: (back, 0.4), conf)
    got = trace_gaps(pa, proxy, "", _noop)
    assert got.traced and got.poses == pa.poses


def test_a_trace_counts_for_as_long_as_both_directions_agree(tmp_path, monkeypatch):
    proxy, pa = _bent(tmp_path)  # back from after the gap, it slips onto somebody else before half way
    _tracer(monkeypatch, lambda k: (0.45, 0.4), lambda k: (0.45 if k >= 12 else 0.75, 0.4))
    got = trace_gaps(pa, proxy, "", _noop)
    assert [len(p) for p in got.poses[7:13]] == [0, 0, 0, 1, 1, 0]


def test_a_gap_that_cant_be_traced_is_no_error(tmp_path, monkeypatch):
    proxy, pa = _bent(tmp_path)

    def broken(frames, head):
        raise RuntimeError("no Vision here")

    monkeypatch.setattr(people, "track_head", broken)
    got = trace_gaps(pa, proxy, "", _noop)
    assert got.traced and got.poses == pa.poses


def test_a_real_trace_stays_on_what_it_was_given(tmp_path):
    if sys.platform != "darwin" or importlib.util.find_spec("Vision") is None:
        pytest.skip("needs Apple Vision")
    rng = np.random.default_rng(1)
    room, face = rng.integers(0, 90, (360, 640, 4), np.uint8), rng.integers(120, 255, (60, 40, 4), np.uint8)
    frames = []
    for k in range(9):
        f = room.copy()
        f[100 + 4 * k:160 + 4 * k, 200 + 8 * k:240 + 8 * k] = face
        frames.append(f)
    path = people.track_head(frames, (220 / 640, 130 / 360, 40 / 640, 60 / 360))
    assert len(path) == 9 and path[-1][0] == pytest.approx(284 / 640, abs=0.02) and path[-1][1] == pytest.approx(162 / 360, abs=0.03)


def test_pose_box():
    head = [(0.40, 0.30, 0.9), (0.42, 0.30, 0.9)]
    b = people.pose_box(head, (0.41, 0.45, 0.8), [(0.33, 0.5, 0.8), (0.49, 0.5, 0.8)], 16 / 9)
    assert (b.fx, b.fy, b.x) == (0.41, 0.3, 0.41) and b.w == pytest.approx(1.4 * 0.16)
    # side on, the shoulders fall together: the neck tells the size
    side = people.pose_box(head, (0.41, 0.45, 0.8), [(0.41, 0.5, 0.8), (0.42, 0.5, 0.8)], 16 / 9)
    assert side.w == pytest.approx(1.4 * 1.7 * 0.15 * 9 / 16, abs=1e-3)
    assert people.pose_box([], (0.41, 0.45, 0.8), [], 16 / 9) is None
    assert people.pose_box(head, None, [], 16 / 9) is None  # no telling how big they are
    assert people.pose_box(head, (0.0, 0.0, 0.05), [(0.33, 0.5, 0.05)], 16 / 9) is None  # points it isn't sure of


def test_people_round_trip(tmp_path):
    proxy = make_video(tmp_path, "p.mp4", seconds=1.0, no_audio=True)
    pa = PeopleAnalysis(rec_id="r1", proxy_mtime_ns=os.stat(proxy).st_mtime_ns,
                        samples=[[Box(x=0.5, w=0.1, h=0.2, conf=0.8)], []])
    path = save_people(tmp_path / "proj", pa)
    assert path == people_path(tmp_path / "proj", "r1") == tmp_path / "proj" / "analysis" / "people" / "r1.json"
    assert load_people(tmp_path / "proj", "r1", proxy) == pa
    assert load_people(tmp_path / "proj", "r2", proxy) is None  # missing


def test_people_stale_on_proxy_change(tmp_path):
    proxy = make_video(tmp_path, "p.mp4", seconds=1.0, no_audio=True)
    save_people(tmp_path / "proj", PeopleAnalysis(rec_id="r1", proxy_mtime_ns=os.stat(proxy).st_mtime_ns,
                                                  samples=[[]]))
    assert load_people(tmp_path / "proj", "r1", proxy) is not None
    future = os.stat(proxy).st_mtime + 10
    os.utime(proxy, (future, future))
    assert load_people(tmp_path / "proj", "r1", proxy) is None


def test_bad_proxy_raises(tmp_path, monkeypatch):
    monkeypatch.setattr(people, "detect", lambda f: [])
    bad = tmp_path / "bad.mp4"
    bad.write_bytes(b"not a video")
    with pytest.raises(Exception):
        analyze_people(bad, "r1", _noop)


@pytest.mark.skipif(sys.platform != "darwin" or importlib.util.find_spec("Vision") is None,
                    reason="Apple Vision only on macOS")
def test_real_vision_on_a_blank_frame():
    assert people.detect(np.zeros((360, 640, 4), np.uint8)) == []
