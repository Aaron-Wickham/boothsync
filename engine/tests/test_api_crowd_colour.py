"""Routes for crowd sound under the music and matched camera colour."""
from __future__ import annotations

import pytest

from boothsync.api import export as export_api
from boothsync.colour_match import CameraMatch
from boothsync.export.timeline import Lumetri

from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import gen
from test_api_export import _wav, rig, url  # noqa: F401


def test_crowd_level_is_a_setting_off_by_default(client, rig):
    pid, *_ = rig
    gen(client, pid)
    assert client.get(url(pid)).json()["settings"]["crowd_level"] == "off"
    v = client.patch(url(pid, "/settings"), json={"crowd_level": "medium"}).json()
    assert v["settings"]["crowd_level"] == "medium"
    assert client.patch(url(pid, "/settings"), json={"crowd_level": "loud"}).status_code == 400


def test_crowd_changes_the_xml_and_says_where_to_hear_it(client, rig, monkeypatch):
    pid, *_ = rig
    gen(client, pid)
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: 0.0)
    off = export_api._sequence(client.app.state.edit, pid).xml
    v = client.get(url(pid)).json()
    assert v["crowd"] is not None and "at" in v["crowd"]
    client.patch(url(pid, "/settings"), json={"crowd_level": "high"})
    r = client.get(url(pid, "/preview"), params={"which": "crowd"})
    assert r.status_code == 200 and _wav(r)[2] == 12 * 48000
    on = export_api._sequence(client.app.state.edit, pid).xml
    assert on != off and on.count("<clipitem") < off.count("<clipitem")  # one room item through the set


def test_colour_is_off_by_default_and_switches_on(client, rig, monkeypatch):
    pid, loud, quiet = rig
    gen(client, pid)
    v = client.get(url(pid)).json()
    assert v["colour"]["on"] is False and v["colour"]["cameras"] == []
    lum = Lumetri(temperature=-8.0, tint=0.0, exposure=0.15)
    monkeypatch.setattr(export_api, "match_cameras", lambda p, ref, span, spans, version: [
        CameraMatch(ref, "reference"), *[CameraMatch(c.id, "matched", lum) for c in p.cameras if c.id != ref]])
    export_api._COLOUR.clear()
    v = client.patch(url(pid, "/colour"), json={"on": True, "reference_id": quiet}).json()
    cams = {c["camera_id"]: c for c in v["colour"]["cameras"]}
    assert v["colour"]["on"] is True and v["colour"]["reference_id"] == quiet
    assert cams[quiet]["status"] == "reference" and cams[loud]["line"] == "A little cooler, a little brighter"
    xml = client.post(url(pid, "/premiere")).json()["path"]
    with open(xml) as fh:
        assert "<effectid>Lumetri</effectid>" in fh.read()
    assert client.patch(url(pid, "/colour"), json={"reference_id": "nope"}).status_code == 400
    assert client.patch(url(pid, "/colour"), json={"bright": 1}).status_code == 400


def test_colour_frame_without_a_proxy_is_no_picture(client, rig):
    pid, loud, _ = rig
    gen(client, pid)
    r = client.get(url(pid, "/colour/frame"), params={"camera_id": loud, "moment": 3})
    assert r.status_code == 404 and r.json()["error"] == "no_picture"
    assert client.get(url(pid, "/colour/frame"), params={"camera_id": loud, "moment": 16}).status_code in (400, 422)


def test_clip_crowd_setting(client, rig):
    pid, loud, quiet = rig
    base = f"/api/projects/{pid}/clips"
    later = {"remove_pa": True, "ride": True, "loudness": "off", "loudness_custom_lufs": -14.0}
    assert client.get(base).json()["crowd"] == {"camera_id": None, "level": "off", "custom_db": -15} | later
    assert client.patch(f"{base}/crowd", json={"level": "low", "camera_id": loud}).json() == {"camera_id": loud, "level": "low", "custom_db": -15} | later
    assert client.patch(f"{base}/crowd", json={"level": "custom", "custom_db": -22}).json()["custom_db"] == -22
    assert client.patch(f"{base}/crowd", json={"custom_db": -31}).status_code == 400
    assert client.get(base).json()["crowd"]["level"] == "custom"
    assert client.patch(f"{base}/crowd", json={"camera_id": quiet}).status_code == 400  # no sound
    assert client.patch(f"{base}/crowd", json={"level": "max"}).status_code == 400


def test_custom_crowd_uses_the_sliders_db(client, rig, monkeypatch):
    pid, *_ = rig
    gen(client, pid)
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: 3.0)
    v = client.patch(url(pid, "/settings"), json={"crowd_level": "custom", "crowd_custom_db": -21}).json()
    assert v["settings"]["crowd_custom_db"] == -21
    project = client.app.state.services.load(pid)
    assert export_api.crowd_db(project, None, "c", "custom", (0.0, 240.0), custom_db=-21) == -18.0
    assert export_api.crowd_db(project, None, "c", "medium", (0.0, 240.0), custom_db=-21) == -9.0
    assert export_api.crowd_db(project, None, "c", "off", (0.0, 240.0), custom_db=-21) is None
    assert client.patch(url(pid, "/settings"), json={"crowd_custom_db": 1}).status_code == 400


def test_crowd_level_ignores_stretches_that_cant_be_measured(monkeypatch):
    """The crowd's gain was the median of three stretches with 0 dB standing in wherever the room
    camera wasn't recording: a camera that died early read (-8, 0, 0) and came out 8 dB too loud."""
    from boothsync.project.models import Project
    from datetime import datetime, timezone

    seen = iter([-8.0, -8.5, -7.5, None, None, None, None, None, None])
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: next(seen))
    project = Project(id="p", name="p", created_at=datetime.now(timezone.utc))
    from pathlib import Path as _Path

    got = export_api.crowd_db(project, _Path("master.wav"), "cam", "medium", (0.0, 600.0))
    assert got == pytest.approx(-8.0 + export_api.crowd_offset("medium", -15))


def test_a_colour_match_is_kept_for_the_next_start(client, rig, monkeypatch):
    pid, loud, quiet = rig
    gen(client, pid)
    asked = []

    def match(p, ref, span, spans, version):
        asked.append(ref)
        return [CameraMatch(ref, "reference"), *[CameraMatch(c.id, "matched", Lumetri(exposure=0.2)) for c in p.cameras if c.id != ref]]

    monkeypatch.setattr(export_api, "match_cameras", match)
    export_api._COLOUR.clear()
    first = client.patch(url(pid, "/colour"), json={"on": True, "reference_id": quiet}).json()["colour"]
    n = len(asked)
    assert n
    export_api._COLOUR.clear()  # the app started again
    assert client.get(url(pid)).json()["colour"] == first and len(asked) == n
    client.patch(url(pid, "/colour"), json={"on": True, "reference_id": loud})
    assert len(asked) == n + 1


def test_a_match_with_frames_missing_is_not_kept(client, rig, monkeypatch):
    pid, loud, quiet = rig
    gen(client, pid)
    asked = []
    monkeypatch.setattr(export_api, "match_cameras", lambda p, ref, span, spans, version: asked.append(ref) or [
        CameraMatch(ref, "reference"), *[CameraMatch(c.id, "too_little", sure=False) for c in p.cameras if c.id != ref]])
    export_api._COLOUR.clear()
    client.patch(url(pid, "/colour"), json={"on": True, "reference_id": quiet})
    n = len(asked)
    export_api._COLOUR.clear()
    client.get(url(pid))
    assert len(asked) == n + 1


@pytest.fixture
def slow_match(client, rig, monkeypatch):
    """Two cameras with pictures to measure, whose match waits until it is let go: (pid, the matches asked for, let go)."""
    import threading

    pid, *_ = rig
    gen(client, pid)
    asked, go = [], threading.Event()

    def match(p, ref, span, spans, version):
        asked.append(ref)
        assert go.wait(30)
        return [CameraMatch(ref, "reference"), *[CameraMatch(c.id, "matched", Lumetri(exposure=0.9)) for c in p.cameras if c.id != ref]]

    monkeypatch.setattr(export_api, "match_cameras", match)
    monkeypatch.setattr(export_api, "_measurable", lambda p: True)
    export_api._COLOUR.clear()
    yield pid, asked, go
    go.set()


def _measured(client, pid):
    """The view once the background match is over."""
    import threading

    for t in threading.enumerate():
        if t.name == "colour-suggest":
            t.join(30)
    return client.get(url(pid)).json()["colour"]["suggest"]


def test_the_export_view_never_waits_for_the_color_suggestion(client, slow_match, monkeypatch):
    pid, asked, go = slow_match
    told = []
    monkeypatch.setattr(client.app.state.jobs, "publish_project_changed", told.append)
    v = client.get(url(pid)).json()  # answered while the match still waits
    assert v["status"] == "ready" and v["colour"]["suggest"] is None and told == []
    go.set()
    assert _measured(client, pid) is True
    assert told == [pid] and len(asked) == 1  # the open screens are told once, and nothing is measured again


def test_first_requests_at_once_start_one_color_match(client, slow_match):
    from concurrent.futures import ThreadPoolExecutor

    pid, asked, go = slow_match
    with ThreadPoolExecutor(2) as pool:
        views = [f.result() for f in [pool.submit(lambda: client.get(url(pid)).json()) for _ in range(2)]]
    assert [v["colour"]["suggest"] for v in views] == [None, None]
    go.set()
    assert _measured(client, pid) is True and len(asked) == 1


def test_a_color_match_that_fails_leaves_no_suggestion_and_is_tried_again(client, slow_match, monkeypatch):
    pid, asked, go = slow_match
    go.set()
    good = export_api.match_cameras

    def broken(*a, **k):
        raise OSError("the drive went away")

    monkeypatch.setattr(export_api, "match_cameras", broken)
    assert client.get(url(pid)).json()["colour"]["suggest"] is None
    monkeypatch.setattr(export_api, "match_cameras", good)
    _measured(client, pid)
    assert _measured(client, pid) is True
