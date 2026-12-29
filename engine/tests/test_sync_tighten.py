"""Projects an older BoothSync synced are lined up closer when opened (sync.closer, api.tighten)."""
from __future__ import annotations

import time

import numpy as np
import pytest

from boothsync.api import tighten
from boothsync.api.tighten import due
from boothsync.edit.store import read_edit
from boothsync.project.models import SYNC_VERSION, Recording, SyncResult, SyncWindow
from boothsync.sync.closer import line_up_closer
from conftest import make_camera, noise_bursts
from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import gen, rig, url  # noqa: F401
from test_sync_arrival import echoing, two_speakers
from test_sync_service import _media

SR = 16000


def old(offset: float, seconds: float, step: float = 30.0, **more) -> SyncResult:
    at = np.arange(min(4.0, seconds / 2), max(seconds - 3.9, seconds / 2 + 0.1), step)
    return SyncResult(**{"offset_s": offset, "drift_ppm": 0.0, "confidence": 0.9, "status": "ok", "windows": [
        SyncWindow(rec_t=float(t), offset_s=offset, score=0.9, inlier=True) for t in at], **more})


# -- the lining up -----------------------------------------------------------


@pytest.fixture(scope="module")
def music():
    return noise_bursts(330, SR, seed=33)


@pytest.mark.parametrize("seconds", [8.0, 200.0])
def test_a_camera_left_on_the_echo_moves_to_the_direct_sound(music, seconds):
    room = echoing if seconds < 70 else two_speakers
    cam = room(make_camera(music, start_s=60.0, seconds=seconds))
    got = line_up_closer(music, cam, SR, old(60.0 - 0.009, seconds), 30.0)
    assert got.offset_s == pytest.approx(60.0, abs=0.001) and got.sync_version == SYNC_VERSION
    assert got.status == "ok" and [(r.code, r.level) for r in got.reasons] == [("lined_up_closer", "info")]


def test_a_camera_that_is_right_or_far_off_stays_and_is_not_asked_about_again(music):
    cam = make_camera(music, start_s=60.0, seconds=200.0)
    for offset in (60.0002, 60.045, 63.0):
        before = old(offset, 200.0)
        got = line_up_closer(music, cam, SR, before, 30.0)
        assert got == before.model_copy(update={"sync_version": SYNC_VERSION}), offset


# -- the project -------------------------------------------------------------


@pytest.fixture
def opened(client, rig, media, monkeypatch):  # noqa: F811
    """The edit rig as an older BoothSync left it, each camera with a file; every one of them would move 9 ms."""
    pid, cams = rig
    svc, work = client.app.state.services, client.app.state.tighten
    work.wait = 0.0

    def age(p):
        for c in p.cameras:
            for r in c.recordings:
                r.files, r.media = [str(media[0])], [_media(str(media[0]), dur=400.0)]
                p.sync[r.id] = old(-1.0, 400.0)

    svc.mutate(pid, age)
    heard = []

    def closer(_m, _x, _sr, res, _fps, _check):
        heard.append(res.offset_s)
        return res.model_copy(update={"offset_s": res.offset_s + 0.009, "sync_version": SYNC_VERSION})

    monkeypatch.setattr(tighten, "_load_master", lambda *_a: np.zeros(1))
    monkeypatch.setattr(tighten, "load_recording", lambda *_a: np.zeros(1))
    monkeypatch.setattr(tighten, "line_up_closer", closer)
    return pid, [f"{c}-r" for c in cams], svc, work, heard


def offsets(svc, pid):
    return {rid: round(r.offset_s, 4) for rid, r in svc.load(pid).sync.items()}


def unchanged(now, before):
    """The very same edit (made at the same moment, not made again), for the cameras' new places."""
    return now["inputs_hash"] != before["inputs_hash"] and {**now, "inputs_hash": ""} == {**before, "inputs_hash": ""}


def settle(work, pid):
    end = time.monotonic() + 60
    while work.pending(pid):
        assert time.monotonic() < end
        time.sleep(0.01)


def test_opening_lines_the_cameras_up_once_and_keeps_every_cut(client, opened, monkeypatch):  # noqa: F811
    pid, recs, svc, work, heard = opened
    r = client.patch(f"/api/projects/{pid}/clips", json={"ops": [{"op": "add_drop", "t": 60.0}]})
    clip_url = f"/api/projects/{pid}/clips/{r.json()['added']}/edit"
    before = gen(client, pid)["edit"]
    r = client.post(f"{clip_url}/generate", json={})
    assert r.status_code == 200, r.text
    clip = r.json()["edit"]
    monkeypatch.setenv("BOOTHSYNC_AUTO_UPDATE", "1")
    client.get(f"/api/projects/{pid}")
    settle(work, pid)
    assert offsets(svc, pid) == {rid: -0.991 for rid in recs}
    v = client.get(url(pid)).json()
    assert v["status"] == "ready" and unchanged(v["edit"], before)
    v = client.get(clip_url).json()
    assert v["status"] == "ready" and unchanged(v["edit"], clip)
    client.get(f"/api/projects/{pid}")
    settle(work, pid)
    assert len(heard) == len(recs) and not svc.jobs.active()


def test_an_edit_that_was_out_of_date_stays_out_of_date(client, opened):  # noqa: F811
    pid, recs, svc, work, _ = opened
    gen(client, pid)
    svc.mutate(pid, lambda p: setattr(p.edit_settings, "energy", 2))
    before = read_edit(svc.store.project_dir(pid))[0]
    assert set(work.run(pid)) == set(recs)
    assert read_edit(svc.store.project_dir(pid))[0] == before
    assert client.get(url(pid)).json()["status"] == "stale"


def test_a_camera_the_user_decided_on_is_never_touched(client, opened):  # noqa: F811
    pid, (a, b), svc, work, _ = opened
    for change in ({"nudge_s": 0.02}, {"decision_rev": 1}, {"status": "manual"}, {"accepted_overlaps": ["x"]},
                   {"sync_version": SYNC_VERSION}, {"windows": []}):
        svc.mutate(pid, lambda p: p.sync.__setitem__(a, old(-1.0, 400.0).model_copy(update=change)))
        assert [r.id for r in due(svc.load(pid))] == [b], change
    svc.mutate(pid, lambda p: p.sync.__setitem__(a, old(-1.0, 400.0, nudge_s=0.02)))
    assert work.run(pid) == [b]
    assert offsets(svc, pid) == {a: -1.0, b: -0.991}


def test_a_nudge_made_while_it_listens_wins(client, opened, monkeypatch):  # noqa: F811
    pid, (a, b), svc, work, _ = opened

    def nudged_meanwhile(rec):
        if rec.id == a:
            assert client.post(f"/api/projects/{pid}/sync/{a}/nudge", json={"delta_s": 0.1}).status_code == 200
        return np.zeros(1)

    monkeypatch.setattr(tighten, "load_recording", nudged_meanwhile)
    assert work.run(pid) == [b]
    res = svc.load(pid).sync[a]
    assert (res.offset_s, res.nudge_s, res.sync_version) == (-1.0, 0.1, 0)


def test_an_unplugged_drive_waits_for_the_next_time(client, opened, tmp_path):  # noqa: F811
    pid, (a, b), svc, work, _ = opened
    away = tmp_path / "away.mp4"

    def unplug(p):
        next(r for c in p.cameras for r in c.recordings if r.id == a).files = [str(away)]

    svc.mutate(pid, unplug)
    assert work.run(pid) == [b]
    assert svc.load(pid).sync[a].sync_version == 0
    away.write_bytes(b"x")  # back
    assert work.run(pid) == [a]


def test_it_stands_back_while_the_project_is_synced_or_exported(client, opened):  # noqa: F811
    import threading

    pid, recs, svc, work, heard = opened
    go = threading.Event()
    job = svc.jobs.submit("render", pid, "full_set", lambda _p: go.wait(60))
    client.get(f"/api/projects/{pid}")
    assert not work.pending(pid) and heard == []
    go.set()
    assert svc.jobs.wait(job.id, 60)
    client.get(f"/api/projects/{pid}")
    settle(work, pid)
    assert offsets(svc, pid) == {rid: -0.991 for rid in recs}


def test_sound_that_cannot_be_read_is_tried_once(client, opened, monkeypatch):  # noqa: F811
    pid, recs, svc, work, _ = opened
    tries = []

    def broken(rec: Recording):
        tries.append(rec.id)
        raise OSError("no")

    monkeypatch.setattr(tighten, "load_recording", broken)
    assert work.run(pid) == [] and work.run(pid) == []
    assert sorted(tries) == sorted(recs) and set(offsets(svc, pid).values()) == {-1.0}
