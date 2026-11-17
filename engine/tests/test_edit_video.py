"""Footage check: video analysis of proxies (edit/video.py) and its job wiring."""
from __future__ import annotations

import os
import time

import pytest

from conftest import make_video
from setcut.edit import video
from setcut.edit.video import analyze_video, load_video, video_path

from test_api import (  # noqa: F401  (fixtures + helpers)
    all_recs, client, import_and_wait_proxies, new_camera, new_project, project, wait_for,
)


def _noop(frac, msg):
    pass


def an(tmp_path, name, **kw):
    p = make_video(tmp_path, name, no_audio=True, **kw)
    return p, analyze_video(p, "r1", _noop)


def test_black_clip_is_all_unusable(tmp_path):
    _, va = an(tmp_path, "black.mp4", vf="drawbox=x=0:y=0:w=iw:h=ih:color=black:t=fill", seconds=3.0)
    assert va.usable == [False] * len(va.usable) and len(va.usable) >= 5
    assert va.rate == 2.0 and len(va.motion) == len(va.shake) == len(va.usable)


def test_moving_testsrc_is_usable_and_has_more_motion_than_solid(tmp_path):
    _, moving = an(tmp_path, "moving.mp4", seconds=3.0)
    _, solid = an(tmp_path, "solid.mp4", vf="drawbox=x=0:y=0:w=iw:h=ih:color=gray:t=fill", seconds=3.0)
    assert all(moving.usable)
    assert sum(moving.motion) > sum(solid.motion)
    assert not any(solid.usable)  # flat: no structure


def test_jittery_crop_is_high_shake_and_unusable(tmp_path):
    _, steady = an(tmp_path, "steady.mp4", seconds=3.0)
    _, shaky = an(tmp_path, "shaky.mp4", seconds=3.0, vf="crop=w=400:h=360:x='random(1)*240':y=0")
    assert max(steady.shake) < video.SHAKE_MAX
    assert sum(shaky.shake) / len(shaky.shake) > 2 * video.SHAKE_MAX / 2
    assert sum(not u for u in shaky.usable) >= len(shaky.usable) // 2


def test_same_file_name_two_recordings_are_two_files(tmp_path):
    proj = tmp_path / "proj"
    for cam in ("camA", "camB"):
        (tmp_path / cam).mkdir()
    a = make_video(tmp_path / "camA", "GX010001.mp4", seconds=2.0, no_audio=True)
    b = make_video(tmp_path / "camB", "GX010001.mp4", seconds=2.0, no_audio=True)
    video.save_video(proj, analyze_video(a, "rec-a", _noop))
    video.save_video(proj, analyze_video(b, "rec-b", _noop))
    assert video_path(proj, "rec-a") != video_path(proj, "rec-b")
    assert video_path(proj, "rec-a").is_file() and video_path(proj, "rec-b").is_file()
    assert load_video(proj, "rec-a", a).rec_id == "rec-a"
    assert load_video(proj, "rec-b", b).rec_id == "rec-b"


def test_load_video_none_when_missing_or_proxy_replaced(tmp_path):
    proj = tmp_path / "proj"
    p = make_video(tmp_path, "p.mp4", seconds=2.0, no_audio=True)
    assert load_video(proj, "r1", p) is None
    video.save_video(proj, analyze_video(p, "r1", _noop))
    assert load_video(proj, "r1", p) is not None
    future = p.stat().st_mtime + 10
    os.utime(p, (future, future))
    assert load_video(proj, "r1", p) is None
    assert load_video(proj, "r1", tmp_path / "gone.mp4") is None


def test_failed_analysis_leaves_no_file(tmp_path):
    bad = tmp_path / "bad.mp4"
    bad.write_bytes(b"not a video")
    with pytest.raises(Exception):
        analyze_video(bad, "r1", _noop)
    assert not (tmp_path / "analysis").exists()


# -- job wiring -----------------------------------------------------------------------------
def _setup(client, tmp_path, name="clip.mp4"):
    pid = new_project(client)
    cam = new_camera(client, pid)
    clip = make_video(tmp_path, name, seconds=2.0)
    import_and_wait_proxies(client, pid, cam, [clip])
    rec = all_recs(project(client, pid))[0]
    return pid, rec


def _video_jobs(client, pid):
    return [j for j in client.get(f"/api/projects/{pid}/jobs").json() if j["kind"] == "video"]


def test_video_job_chained_after_proxy(client, tmp_path):
    pid, rec = _setup(client, tmp_path)
    vp = video_path(client.app.state.store.project_dir(pid), rec["id"])
    wait_for(lambda: vp.is_file(), "video analysis file")
    jobs = _video_jobs(client, pid)
    assert len(jobs) == 1 and jobs[0]["target"] == rec["id"]
    wait_for(lambda: _video_jobs(client, pid)[0]["status"] == "done", "video job done")
    assert load_video(client.app.state.store.project_dir(pid), rec["id"], rec["proxy_path"]) is not None


def test_video_if_needed_requeues_when_proxy_replaced(client, tmp_path):
    pid, rec = _setup(client, tmp_path)
    svc = client.app.state.services
    pdir = client.app.state.store.project_dir(pid)
    wait_for(lambda: load_video(pdir, rec["id"], rec["proxy_path"]), "first analysis")
    wait_for(lambda: all(j["status"] == "done" for j in _video_jobs(client, pid)), "idle")
    assert svc.video_if_needed(pid) == []  # current: nothing to do
    future = os.stat(rec["proxy_path"]).st_mtime + 10
    os.utime(rec["proxy_path"], (future, future))
    assert load_video(pdir, rec["id"], rec["proxy_path"]) is None
    queued = svc.video_if_needed(pid)
    assert [j.target for j in queued] == [rec["id"]]
    wait_for(lambda: load_video(pdir, rec["id"], rec["proxy_path"]), "re-analysis")


def test_failed_video_job_leaves_no_file(client, tmp_path, monkeypatch):
    from setcut.api import services

    def boom(proxy, rec_id, on_progress):
        on_progress(0.5, "x")
        raise RuntimeError("decode failed")

    monkeypatch.setattr(services.video_mod, "analyze_video", boom)
    pid, rec = _setup(client, tmp_path)
    wait_for(lambda: _video_jobs(client, pid) and _video_jobs(client, pid)[0]["status"] == "failed", "failed")
    d = client.app.state.store.project_dir(pid) / "analysis" / "video"
    assert not d.exists() or list(d.iterdir()) == []
