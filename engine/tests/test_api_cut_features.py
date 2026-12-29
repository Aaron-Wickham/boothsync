"""Shuffle with choices (boothsync.api.cut_features), the cut-feature settings through the edit routes and
finding people queued after a proxy (boothsync.api.services)."""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

from boothsync.edit.store import read_edit
from boothsync.project.models import Recording, SyncResult

from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import gen, rig, shots, url  # noqa: F401


def key(v_or_shots, w0, w1):
    sh = v_or_shots["edit"]["shots"] if isinstance(v_or_shots, dict) else v_or_shots
    return [(round(s["start"], 6), round(s["end"], 6), s["camera_id"], s["cut"] == "continue")
            for s in sh if s["end"] > w0 + 1e-6 and s["start"] < w1 - 1e-6]


def test_shuffle_offers_three_different_cuts_and_saves_nothing(client, rig):
    pid, _ = rig
    before = gen(client, pid)
    path = client.app.state.services.store.project_dir(pid) / "edit" / "edit.json"
    stamp = path.stat().st_mtime_ns
    r = client.post(url(pid, "/shuffle"), json={"start": 40.0, "end": 90.0})
    assert r.status_code == 200, r.text
    body = r.json()
    w0, w1 = body["start"], body["end"]
    assert w0 <= 40.0 and w1 >= 90.0
    choices = body["choices"]
    assert len(choices) == 3
    keys = [key(c["shots"], w0, w1) for c in choices]
    assert len({tuple(k) for k in keys}) == 3 and key(before, w0, w1) not in keys  # all different, none as now
    for c in choices:
        assert c["shots"][0]["start"] <= w0 + 1e-6 and c["shots"][-1]["end"] >= w1 - 1e-6  # the whole range
        assert all({"camera_id", "recording_id", "start", "end", "effects"} <= set(s) for s in c["shots"])
    assert path.stat().st_mtime_ns == stamp  # nothing saved
    assert key(client.get(url(pid)).json(), w0, w1) == key(before, w0, w1)


def test_applying_a_choice_keeps_exactly_that_cut_and_the_rest(client, rig):
    pid, _ = rig
    before = gen(client, pid)
    body = client.post(url(pid, "/shuffle"), json={"start": 40.0, "end": 90.0}).json()
    pick = body["choices"][1]
    r = client.post(url(pid, "/shuffle/apply"), json={"start": 40.0, "end": 90.0, "seed": pick["seed"]})
    assert r.status_code == 200, r.text
    v = r.json()
    w0, w1 = body["start"], body["end"]
    assert key(v, w0, w1) == key(pick["shots"], w0, w1)
    assert key(v, 0, w0) == key(before, 0, w0) and key(v, w1, 1e9) == key(before, w1, 1e9)
    edit, _ = read_edit(client.app.state.services.store.project_dir(pid))
    assert edit.rerolls[-1].seed == pick["seed"]  # remembered: an update makes the same cut again
    again = gen(client, pid, keep_seed=True)
    assert key(again, w0, w1) == key(pick["shots"], w0, w1)


def test_shuffle_refuses_without_an_edit_or_with_a_bad_range(client, rig):
    pid, _ = rig
    assert client.post(url(pid, "/shuffle"), json={"start": 1.0, "end": 5.0}).json()["error"] == "no_edit"
    gen(client, pid)
    assert client.post(url(pid, "/shuffle"), json={"start": 5.0, "end": 1.0}).status_code == 400
    assert client.post(url(pid, "/shuffle/apply"), json={"start": 1.0, "end": 5.0}).status_code == 400  # no seed
    assert client.post("/api/projects/nope/edit/shuffle", json={"start": 1.0, "end": 5.0}).status_code == 404


def test_the_cut_features_are_edit_and_effect_settings(client, rig):
    pid, _ = rig
    gen(client, pid)
    v = client.patch(url(pid, "/settings"), json={"punch_ins": "lots", "strobe": True, "hero_drops": False}).json()
    assert "punch_ins" not in v["settings"] and v["settings"]["strobe"] is True  # punch-ins are gone: ignored
    assert v["settings"]["hero_drops"] is False and v["status"] == "ready"
    v = client.patch(url(pid, "/effects"), json={"drop_in": "whip", "beat_pulse": True}).json()
    assert v["effects"]["drop_in"] == "whip" and v["effects"]["beat_pulse"] is True
    assert client.patch(url(pid, "/effects"), json={"drop_in": "spin"}).status_code == 400


def test_people_are_found_after_the_proxy_and_footage_check(client, tmp_path, monkeypatch):
    svc = client.app.state.services
    pid = client.post("/api/projects", json={"name": "people"}).json()["id"]
    proxy = tmp_path / "p.mp4"
    proxy.write_bytes(b"x")

    def apply(p):
        from boothsync.project.models import Camera
        p.cameras.append(Camera(id="c1", label="Cam", recordings=[
            Recording(id="r1", files=[], media=[], duration_s=10.0, proxy_path=str(proxy))]))
        p.sync["r1"] = SyncResult(offset_s=0.0, drift_ppm=0.0, confidence=0.9, status="ok")

    svc.mutate(pid, apply)
    monkeypatch.setenv("BOOTHSYNC_AUTO_PEOPLE", "1")
    asked: list[str] = []
    monkeypatch.setattr(svc, "submit_people", lambda project_id, rec_id: asked.append(rec_id) or SimpleNamespace(id="j"))
    later = []
    monkeypatch.setattr(svc.jobs, "on_done", lambda job_id, cb: later.append(cb))
    video = SimpleNamespace(id="v1")
    monkeypatch.setattr(svc, "_video_if_needed_rec", lambda project_id, rec_id, then=None: video)
    svc._video_after_proxy(pid, "r1")(SimpleNamespace(status="done"))
    assert asked == [] and len(later) == 1  # behind the footage check
    later[0](SimpleNamespace(status="done"))
    assert asked == ["r1"]
    # no footage check to wait for: at once; a failed proxy queues nothing; off with BOOTHSYNC_AUTO_PEOPLE=0
    monkeypatch.setattr(svc, "_video_if_needed_rec", lambda project_id, rec_id, then=None: None)
    svc._video_after_proxy(pid, "r1")(SimpleNamespace(status="done"))
    assert asked == ["r1", "r1"]
    svc._video_after_proxy(pid, "r1")(SimpleNamespace(status="failed"))
    monkeypatch.setenv("BOOTHSYNC_AUTO_PEOPLE", "0")
    svc._video_after_proxy(pid, "r1")(SimpleNamespace(status="done"))
    assert asked == ["r1", "r1"]
    assert Path(proxy).exists()


def test_shuffle_cuts_from_the_same_cameras_a_re_cut_does(client, rig, monkeypatch):
    """A camera the automatic edit leaves out (still waiting for its sync check, say) is left out of Shuffle too."""
    pid, _ = rig
    gen(client, pid)
    es = client.app.state.edit
    real_ctx, real_make, used = es.context, es._generate, []

    def ctx(*a):
        c = real_ctx(*a)
        c.auto = dict(list(c.auto.items())[:-1])
        return c

    monkeypatch.setattr(es, "context", ctx)
    monkeypatch.setattr(es, "_own", lambda pid, c: c)
    monkeypatch.setattr(es, "_generate", lambda c, tracks, *a: (used.append(({t.camera_id for t in tracks}, {t.camera_id for t in es._gen_tracks(c)}, {t.camera_id for t in es._tracks(c)})), real_make(c, tracks, *a))[1])
    span = {"start": 40.0, "end": 90.0}
    seed = client.post(url(pid, "/shuffle"), json=span).json()["choices"][0]["seed"]
    assert client.post(url(pid, "/shuffle/apply"), json=span | {"seed": seed}).status_code == 200
    assert len(used) > 1 and all(got == gen_ for got, gen_, _ in used)
    assert used[0][1] < used[0][2]  # one camera really is left out


def test_a_people_check_that_comes_in_after_the_cut_moves_the_edit_on(client, rig, tmp_path, monkeypatch):
    """Who is in frame tells the plan which camera is the DJ's, so the cut made without it is out of date."""
    from boothsync.edit.people import Box, PeopleAnalysis, save_people

    monkeypatch.setenv("BOOTHSYNC_AUTO_UPDATE", "0")
    pid, _ = rig
    svc = client.app.state.services
    proxy = tmp_path / "p.mp4"
    proxy.write_bytes(b"x")
    svc.mutate(pid, lambda p: setattr(p.cameras[0].recordings[0], "proxy_path", str(proxy)))
    rec = svc.load(pid).cameras[0].recordings[0]
    gen(client, pid)
    assert client.get(url(pid)).json()["status"] == "ready"
    found = PeopleAnalysis(rec_id=rec.id, proxy_mtime_ns=Path(rec.proxy_path).stat().st_mtime_ns,
                           samples=[[Box(x=0.5, w=0.2, h=0.6, conf=0.9)]] * 40)
    save_people(svc.store.project_dir(pid), found)
    assert client.get(url(pid)).json()["status"] == "stale"
    assert gen(client, pid, keep_seed=True)["status"] == "ready"
    # the same people with more worked out about them (a later version's gaps traced) cut the same: still current
    save_people(svc.store.project_dir(pid), found.model_copy(update={"traced": True, "poses": found.samples}))
    assert client.get(url(pid)).json()["status"] == "ready"
