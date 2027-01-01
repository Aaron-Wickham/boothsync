"""The Projects home: each project's next step, the set at a glance and its picture (boothsync.home)."""
from __future__ import annotations

import shutil
from datetime import datetime, timezone
from types import SimpleNamespace as NS

import pytest

from boothsync import home
from boothsync.project.models import DropRef, LastExport, Project

from conftest import make_video
from test_api import client, media, new_project  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import gen
from test_api_export import rig  # noqa: F401  (fixture)


def listed(client, pid):
    r = client.get("/api/projects")
    assert r.status_code == 200, r.text
    return next(p for p in r.json() if p["id"] == pid)


def mutate(client, pid, fn):
    client.app.state.services.mutate(pid, fn)


def pdir(client, pid):
    return client.app.state.store.project_dir(pid)


def drop(t, visible=True, confirmed=False, dismissed=False):
    return NS(t=t, visible=visible, confirmed=confirmed, dismissed=dismissed)


@pytest.fixture
def live(client, rig, tmp_path):
    """`rig` with its recordings' files on disk (rig's are only named, so they read as offline)."""
    pid, loud, quiet = rig

    def apply(p):
        for cam in p.cameras:
            for rec in cam.recordings:
                f = tmp_path / f"{rec.id}.mp4"
                f.write_bytes(b"")
                rec.files = [str(f)]

    mutate(client, pid, apply)
    return rig


# ------------------------------------------------------------------ stage order

def project_with(client, pid):
    return client.app.state.services.load(pid)


def test_new_project_asks_for_footage(client):
    pid = new_project(client)
    h = listed(client, pid)["home"]
    assert h["stage"] == {"key": "footage", "label": "Add footage", "tone": "muted", "step": "import"}
    assert h["songs"] == 0 and h["strip"] is None and h["thumb_key"] is None
    assert h["modified_at"] is not None and h["exported_at"] is None


def test_stage_goes_in_step_order(client, live):
    pid, _, _ = live
    p = project_with(client, pid)
    a = NS(drops=[drop(10), drop(15), drop(20, confirmed=True), drop(30, visible=False)])
    assert home.stage(p, a, None, None)["label"] == "2 drops to check"  # as the Drops screen: shown, unconfirmed

    a.drops = [drop(10, confirmed=True), drop(30, visible=False)]  # an open suggestion is optional
    assert home.stage(p, a, None, None)["key"] == "cut"
    assert home.stage(p, a, 100.0, None) == {"key": "export", "label": "Ready to export", "tone": "ok", "step": "export"}
    assert home.stage(p, a, 100.0, 50.0)["key"] == "export"  # exported before the last change
    assert home.stage(p, a, 100.0, 150.0)["key"] == "exported"
    assert home.stage(p, None, None, None)["key"] == "analysing"

    p.sync["r-quiet"] = p.sync["r-quiet"].model_copy(update={"status": "needs_review"})
    assert home.stage(p, a, None, None)["label"] == "1 needs a look"
    p.sync["r-loud"] = p.sync["r-loud"].model_copy(update={"status": "pending"})
    assert home.stage(p, a, None, None) == {"key": "syncing", "label": "Syncing 1 of 2", "tone": "running", "step": "sync"}
    p.cameras[0].recordings[0].offline = True
    assert home.stage(p, a, None, None)["key"] == "offline"


def test_overview_has_the_set_at_a_glance(client, live):
    pid, _, _ = live
    h = listed(client, pid)["home"]
    a = client.app.state.services.stored_analysis(pid)
    assert h["duration_s"] == pytest.approx(240.0, abs=0.5)
    assert h["songs"] >= 1 and len(h["strip"]["songs"]) == h["songs"]
    assert all(0 <= x <= 1 for s in h["strip"]["songs"] for x in s)
    assert len(h["strip"]["drops"]) == h["drops"]
    assert a is not None and h["stage"]["key"] in {"drops", "cut"}


def test_an_edit_then_an_export_move_the_stage_on(client, live):
    pid, _, _ = live

    def answer_all(p):
        a = client.app.state.services.stored_analysis(pid)
        p.analysis_overrides.drops_confirmed = [DropRef(t=d.t) for d in a.drops if d.visible]
        p.analysis_overrides.drops_dismissed = [DropRef(t=d.t) for d in a.drops if not d.visible]

    mutate(client, pid, answer_all)
    assert listed(client, pid)["home"]["stage"]["key"] == "cut"
    gen(client, pid)
    assert listed(client, pid)["home"]["stage"]["key"] == "export"
    r = client.post(f"/api/projects/{pid}/export/premiere")
    assert r.status_code == 200, r.text
    h = listed(client, pid)["home"]
    assert h["stage"]["key"] == "exported" and h["exported_at"] is not None


def test_stale_analysis_not_running_reads_as_to_analyse(client, live, monkeypatch):
    pid, _, _ = live
    svc = client.app.state.services
    real = home.overview

    def stale(project, project_dir, stored):
        return real(project, project_dir, None)

    monkeypatch.setattr(home, "overview", stale)
    svc._home_cache.clear()
    monkeypatch.setattr(svc, "analysis_running", lambda _pid: False)
    st = listed(client, pid)["home"]["stage"]
    assert st["key"] == "analysing" and st["label"] == "Music to analyze" and st["tone"] == "muted"
    monkeypatch.setattr(svc, "analysis_running", lambda _pid: True)
    assert listed(client, pid)["home"]["stage"]["label"] == "Analyzing music"


def test_overview_is_cached_until_a_file_changes(client, live, monkeypatch):
    pid, _, _ = live
    svc = client.app.state.services
    calls = []
    real = home.overview
    monkeypatch.setattr(home, "overview", lambda *a: calls.append(1) or real(*a))
    svc._home_cache.clear()
    listed(client, pid), listed(client, pid)
    assert len(calls) == 1
    mutate(client, pid, lambda p: setattr(p, "name", "Gig 2"))
    listed(client, pid)
    assert len(calls) == 2


# ------------------------------------------------------------------ the picture

@pytest.fixture
def pictured(client, live, tmp_path):
    """`live` with a small 4 s proxy for each recording."""
    pid, loud, quiet = live
    proxies = pdir(client, pid) / "proxies"
    proxies.mkdir(parents=True, exist_ok=True)
    src = make_video(tmp_path, "proxy.mp4", w=320, h=180, fps="25", seconds=4.0, no_audio=True)
    for rid in ("r-loud", "r-quiet"):
        shutil.copy(src, proxies / f"{rid}.mp4")

    def apply(p):
        for cam in p.cameras:
            for rec in cam.recordings:
                rec.proxy_path = str(proxies / f"{rec.id}.mp4")
                rec.duration_s = 4.0

    mutate(client, pid, apply)
    return pid, loud, quiet


def test_thumb_is_a_frame_of_the_room_camera(client, pictured):
    pid, loud, quiet = pictured
    mutate(client, pid, lambda p: [setattr(c, "role", "crowd" if c.id == quiet else "decks") for c in p.cameras])
    h = listed(client, pid)["home"]
    assert h["thumb_key"]
    p = project_with(client, pid)
    src = home.thumb_source(p, None, pdir(client, pid))
    assert src[0] == "r-quiet"  # the crowd camera comes before the decks
    r = client.get(f"/api/projects/{pid}/thumb")
    assert r.status_code == 200 and r.headers["content-type"] == "image/jpeg" and r.content[:2] == b"\xff\xd8"
    assert "immutable" in r.headers["cache-control"]
    files = list((pdir(client, pid) / "analysis" / "thumbs").glob("home-*.jpg"))
    assert [f.name for f in files] == [f"home-{h['thumb_key']}.jpg"]


def test_no_picture_without_a_placed_proxy(client, pictured, tmp_path):
    pid, _, _ = pictured

    def unplace(p):
        for rid in list(p.sync):
            p.sync[rid] = p.sync[rid].model_copy(update={"status": "manual_required"})

    mutate(client, pid, unplace)
    assert listed(client, pid)["home"]["thumb_key"] is None
    r = client.get(f"/api/projects/{pid}/thumb")
    assert r.status_code == 404 and r.json()["error"] == "no_picture"


def test_a_proxy_outside_the_project_is_not_read(client, pictured, tmp_path):
    pid, _, _ = pictured
    outside = make_video(tmp_path, "elsewhere.mp4", w=320, h=180, fps="25", seconds=4.0, no_audio=True)
    mutate(client, pid, lambda p: [setattr(r, "proxy_path", str(outside)) for c in p.cameras for r in c.recordings])
    assert home.thumb_source(project_with(client, pid), None, pdir(client, pid)) is None
    assert client.get(f"/api/projects/{pid}/thumb").status_code == 404


def test_unknown_project_thumb_is_404(client):
    assert client.get("/api/projects/nope/thumb").status_code == 404



def test_frame_route_shows_the_set_at_a_time(client, pictured):
    pid, _, _ = pictured
    p = project_with(client, pid)
    from boothsync.sync.service import to_recording
    t = next(x / 10 for x in range(-6000, 6000) if 0.5 < to_recording(p.sync["r-loud"], x / 10) < 3.5)
    r = client.get(f"/api/projects/{pid}/frame", params={"t": t})
    assert r.status_code == 200 and r.content[:2] == b"\xff\xd8"
    assert any(f.name.startswith("frame-") for f in (pdir(client, pid) / "analysis" / "thumbs").iterdir())
    assert client.get(f"/api/projects/{pid}/frame", params={"t": 99999}).status_code == 404


def test_frame_cache_keeps_the_newest(client, pictured, monkeypatch):
    pid, _, _ = pictured
    monkeypatch.setattr(home, "FRAME_KEEP", 2)
    p = project_with(client, pid)
    from boothsync.sync.service import to_recording
    ts = [x / 10 for x in range(-6000, 6000) if 0.5 < to_recording(p.sync["r-loud"], x / 10) < 3.5][:4]
    for t in ts:
        assert client.get(f"/api/projects/{pid}/frame", params={"t": t}).status_code == 200
    assert len(list((pdir(client, pid) / "analysis" / "thumbs").glob("frame-*.jpg"))) == 2


def test_a_saved_video_counts_as_exported(tmp_path):
    (tmp_path / "exports").mkdir()
    p = Project(id="p", name="Set", created_at=datetime.now(timezone.utc))
    assert home._latest_export(p, tmp_path) is None
    at = datetime(2027, 1, 1, 12, 0)
    p.export_settings.last_video = LastExport(path="/v.mp4", at=at, fingerprint="f")
    assert home._latest_export(p, tmp_path) == at.timestamp()
