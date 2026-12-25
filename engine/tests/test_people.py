"""Finding people (edit/people.py): decode, the Vision seam, storage and staleness."""
from __future__ import annotations

import importlib.util
import os
import sys

import numpy as np
import pytest

from conftest import make_video
from boothsync.edit import people
from boothsync.edit.people import Box, PeopleAnalysis, analyze_people, load_people, people_path, save_people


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
