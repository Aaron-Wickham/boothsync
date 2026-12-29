"""Clip bank routes: GET / PATCH, atomicity, names, re-analysis, the Origin guard."""
from __future__ import annotations

import threading
from datetime import datetime, timezone

import pytest

from boothsync.analysis.store import save_analysis
from boothsync.analysis.structure import Drop, Song
from boothsync.edit import people as people_mod
from boothsync.edit.people import Box, PeopleAnalysis, save_people
from boothsync.edit.store import edit_path
from boothsync.project.models import Camera, Framing, Recording

from test_analysis_effective import bar_t, make_stored
from test_api import client, media, new_project, project, wait_for  # noqa: F401
from test_api_analysis import EVIL, fake, wait_status, with_master  # noqa: F401  (fixtures + helpers)


def url(pid):
    return f"/api/projects/{pid}/clips"


@pytest.fixture
def pid(client, media, fake):
    pid = with_master(client, media[0])
    wait_status(client, pid, "ready")
    return pid


def patch(client, pid, *ops, headers=None):
    return client.patch(url(pid), json={"ops": list(ops)}, headers=headers)


def drop_t(client, pid):
    return next(d["t"] for d in client.get(f"/api/projects/{pid}/analysis").json()["drops"] if d["visible"])


def clips(client, pid):
    r = client.get(url(pid))
    assert r.status_code == 200, r.text
    return r.json()["clips"]


def mm(t):
    return f"{int(t // 60)}:{int(t % 60):02d}"


def test_old_project_without_clips_loads_and_lists_none(client, pid):
    assert clips(client, pid) == []
    assert project(client, pid).get("clips", []) == []


def test_add_drop_is_one_click_and_saved(client, pid):
    t = drop_t(client, pid)
    r = patch(client, pid, {"op": "add_drop", "t": t})
    assert r.status_code == 200, r.text
    body = r.json()
    (c,) = body["clips"]
    assert body["added"] == c["id"] and body["existing"] is None
    assert (c["name"], c["auto_name"], c["source"], c["song_label"], c["drop_n"]) == (
        "Song 1 · Drop 1", True, "drop", "Song 1", 1)
    assert c["score"] is not None and c["rank"] == 1
    assert 15.0 <= c["seconds"] <= 45.5 and c["start"] == pytest.approx(t - 8 * 60 / 128, abs=1e-3)
    assert clips(client, pid) == body["clips"]
    assert [x["id"] for x in project(client, pid)["clips"]] == [c["id"]]


def test_duplicate_add_drop_adds_nothing_and_names_the_existing_clip(client, pid):
    t = drop_t(client, pid)
    first = patch(client, pid, {"op": "add_drop", "t": t}).json()
    again = patch(client, pid, {"op": "add_drop", "t": t + 0.03}).json()
    assert again["added"] is None and again["existing"] == first["added"] and len(again["clips"]) == 1


def test_add_drop_where_there_is_none_is_invalid_op(client, pid):
    r = patch(client, pid, {"op": "add_drop", "t": drop_t(client, pid) + 5})
    assert r.status_code == 400 and r.json()["error"] == "invalid_op" and r.json()["index"] == 0


def test_add_span_snaps_and_defaults_the_name(client, pid):
    a, b = bar_t(10) + 0.05, bar_t(18) - 0.05
    r = patch(client, pid, {"op": "add_span", "start": a, "end": b})
    assert r.status_code == 200, r.text
    (c,) = r.json()["clips"]
    assert (c["start"], c["end"], c["bars"]) == (bar_t(10), bar_t(18), 8.0)
    assert c["name"] == f"Song 1 · {mm(bar_t(10))}–{mm(bar_t(18))}" and c["drop_n"] is None
    named = patch(client, pid, {"op": "add_span", "start": bar_t(20), "end": bar_t(28), "name": "Song 1 · Build ↗"})
    assert [x["name"] for x in named.json()["clips"]].count("Song 1 · Build ↗") == 1


def test_two_beat_span_is_400(client, pid):
    t = bar_t(10)
    r = patch(client, pid, {"op": "add_span", "start": t, "end": t + 2 * 60 / 128})
    assert r.status_code == 400 and r.json()["error"] == "invalid_op" and r.json()["index"] == 0
    assert clips(client, pid) == []


def test_rename_lifecycle(client, pid):
    t = drop_t(client, pid)
    cid = patch(client, pid, {"op": "add_drop", "t": t}).json()["added"]
    (c,) = patch(client, pid, {"op": "rename", "id": cid, "name": "  Opener "}).json()["clips"]
    assert c["name"] == "Opener" and not c["auto_name"]
    (c,) = patch(client, pid, {"op": "rename", "id": cid, "name": "  "}).json()["clips"]
    assert c["name"] == "Song 1 · Drop 1" and c["auto_name"]
    r = patch(client, pid, {"op": "rename", "id": cid, "name": "x" * 81})
    assert r.status_code == 400 and r.json()["error"] == "invalid_op"
    assert patch(client, pid, {"op": "rename", "id": cid, "name": "x" * 80}).status_code == 200


def test_blank_rename_on_a_range_clip_falls_back_to_its_time_range(client, pid):
    cid = patch(client, pid, {"op": "add_span", "start": bar_t(10), "end": bar_t(18), "name": "Mine"}).json()["added"]
    (c,) = patch(client, pid, {"op": "rename", "id": cid, "name": ""}).json()["clips"]
    assert c["name"] == f"Song 1 · {mm(bar_t(10))}–{mm(bar_t(18))}"


def test_batch_is_all_or_nothing(client, pid):
    t = drop_t(client, pid)
    r = patch(client, pid, {"op": "add_drop", "t": t}, {"op": "remove", "id": "nope"})
    assert r.status_code == 400 and r.json()["index"] == 1
    assert clips(client, pid) == [] and project(client, pid).get("clips", []) == []


def test_unknown_op_and_empty_batch_are_invalid_op(client, pid):
    for body in ({"ops": [{"op": "nuke"}]}, {"ops": []}, {"ops": [{"op": "add_drop"}]}, None):
        r = client.patch(url(pid), json=body)
        assert r.status_code == 400 and r.json()["error"] == "invalid_op"


def test_remove_then_restore_undoes_it(client, pid):
    cid = patch(client, pid, {"op": "add_drop", "t": drop_t(client, pid)}).json()["added"]
    before = project(client, pid)["clips"]
    assert patch(client, pid, {"op": "remove", "id": cid}).json()["clips"] == []
    back = patch(client, pid, {"op": "restore", "clips": before}).json()
    assert [c["id"] for c in back["clips"]] == [cid]


def test_restore_round_trips_each_clips_settings_and_export_state(client, pid):
    cid = patch(client, pid, {"op": "add_drop", "t": drop_t(client, pid)}).json()["added"]
    (view,) = clips(client, pid)
    assert view["edit_settings"] is None and view["effect_settings"] is None and view["last_export"] is None
    p = project(client, pid)
    own = {**view, "edit_settings": {**p["edit_settings"], "energy": 2}, "effect_settings": p["effect_settings"],
           "last_export": {"path": "/x/exports/a.xml", "at": "2026-01-01T00:00:00Z", "fingerprint": "f" * 16}}
    # a clip coming back (absent now) takes its snapshot whole; a present one keeps its own settings
    assert patch(client, pid, {"op": "remove", "id": cid}).status_code == 200
    assert patch(client, pid, {"op": "restore", "clips": [own]}).status_code == 200
    (before,) = clips(client, pid)  # the UI's undo snapshot is the view it read
    assert patch(client, pid, {"op": "rename", "id": cid, "name": "Peak"}).status_code == 200
    (back,) = patch(client, pid, {"op": "restore", "clips": [before]}).json()["clips"]
    assert back["name"] == before["name"]
    for k in ("edit_settings", "effect_settings", "last_export", "fade_out_s"):
        assert back[k] == before[k], k
    assert back["edit_settings"]["energy"] == 2 and back["last_export"]["fingerprint"] == "f" * 16
    (stored,) = project(client, pid)["clips"]
    assert stored["edit_settings"] == before["edit_settings"] and stored["last_export"] == before["last_export"]


def test_restore_rejects_duplicate_ids_and_bad_ranges(client, pid):
    cid = patch(client, pid, {"op": "add_drop", "t": drop_t(client, pid)}).json()["added"]
    one = project(client, pid)["clips"][0]
    for bad in ([one, one], [{**one, "start": 50.0, "end": 50.0}], [{**one, "start": -3.0}], [{**one, "end": 1e9}]):
        r = patch(client, pid, {"op": "restore", "clips": bad})
        assert r.status_code == 400 and r.json()["error"] == "invalid_op", bad
    assert [c["id"] for c in clips(client, pid)] == [cid]


def test_renaming_a_song_renames_its_auto_clips_only(client, pid):
    t = drop_t(client, pid)
    patch(client, pid, {"op": "add_drop", "t": t})
    patch(client, pid, {"op": "add_span", "start": bar_t(10), "end": bar_t(18)})
    r = client.patch(f"/api/projects/{pid}/analysis/overrides",
                     json={"ops": [{"op": "rename_song", "t": t, "name": "Opener"}]})
    assert r.status_code == 200
    names = {c["source"]: c["name"] for c in clips(client, pid)}
    assert names["drop"] == "Opener · Drop 1"
    assert names["span"] == f"Song 1 · {mm(bar_t(10))}–{mm(bar_t(18))}"  # stored once: a name, not a label


def test_removing_a_drop_keeps_the_clip_and_its_times(client, pid):
    t = drop_t(client, pid)
    (c,) = patch(client, pid, {"op": "add_drop", "t": t}).json()["clips"]
    r = client.patch(f"/api/projects/{pid}/analysis/overrides", json={"ops": [{"op": "remove_drop", "t": t}]})
    assert r.status_code == 200
    (after,) = clips(client, pid)
    assert after["drop_missing"] and (after["start"], after["end"]) == (c["start"], c["end"])
    assert after["name"] == f"Drop at {mm(t)}" and after["drop_n"] is None


def test_clips_survive_a_reanalysis_with_new_ids(client, pid):
    t = drop_t(client, pid)
    patch(client, pid, {"op": "add_drop", "t": t})
    patch(client, pid, {"op": "add_span", "start": bar_t(10), "end": bar_t(18)})
    svc = client.app.state.services
    old = svc.stored_analysis(pid)
    new = make_stored(drops=[Drop(id="zz9", t=old.drops[0].t, bar=33, confidence="high", kind="full", absence_bars=8)])
    new = new.model_copy(update={
        "stamp": old.stamp, "created_at": datetime.now(timezone.utc),
        "songs": [Song(id=f"new{i}", start=s.start, end=s.end, bpm=s.bpm) for i, s in enumerate(old.songs)]})
    save_analysis(svc.store.project_dir(pid), new)
    by = {c["source"]: c for c in clips(client, pid)}
    drop, span = by["drop"], by["span"]
    assert drop["song_id"] == "s1" and drop["name"] == "Song 1 · Drop 1" and not drop["drop_missing"]
    assert span["song_id"] == "s1" and span["start"] == bar_t(10)


def test_add_without_a_current_analysis_is_409_but_get_lists(client, media, fake):
    pid = new_project(client, "No master")
    r = patch(client, pid, {"op": "add_span", "start": 1.0, "end": 9.0})
    assert r.status_code == 409 and r.json()["error"] == "no_analysis"
    assert clips(client, pid) == []


def test_unknown_project_is_404(client):
    assert client.get(url("nope")).status_code == 404
    assert patch(client, "nope", {"op": "remove", "id": "x"}).status_code == 404


def test_clip_routes_never_touch_the_edit(client, pid):
    ep = edit_path(client.app.state.services.store.project_dir(pid))
    patch(client, pid, {"op": "add_drop", "t": drop_t(client, pid)})
    clips(client, pid)
    assert not ep.exists()


def test_a_foreign_origin_is_refused(client, pid):
    r = patch(client, pid, {"op": "add_drop", "t": drop_t(client, pid)}, headers=EVIL)
    assert r.status_code == 403 and r.json() == {"error": "forbidden_origin"}
    assert clips(client, pid) == []
    ok = {"Origin": "http://127.0.0.1:8765"}
    assert patch(client, pid, {"op": "add_drop", "t": drop_t(client, pid)}, headers=ok).status_code == 200
    assert client.get(url(pid), headers={"Host": "evil.example"}).status_code == 400


def test_remove_moves_the_clips_edit_aside_and_restore_brings_it_back(client, pid, tmp_path):
    from boothsync.edit.store import clip_edit_path
    t = drop_t(client, pid)
    cid = patch(client, pid, {"op": "add_drop", "t": t}).json()["added"]
    snap = client.get(url(pid)).json()["clips"][0]
    pdir = client.app.state.services.store.project_dir(pid)
    path = clip_edit_path(pdir, cid)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{}")  # content is not read by remove / restore
    assert patch(client, pid, {"op": "remove", "id": cid}).status_code == 200
    assert not path.exists() and path.with_name(f"{cid}.removed.json").exists()
    restore = {k: snap[k] for k in ("id", "start", "end", "source", "drop_t", "created_at")} | {"name": None}
    assert patch(client, pid, {"op": "restore", "clips": [restore]}).status_code == 200
    assert path.exists()


def test_add_every_drop_and_fade_out_over_the_api(client, pid):
    r = patch(client, pid, {"op": "add_every_drop"})
    assert r.status_code == 200, r.text
    body = r.json()
    assert isinstance(body["added"], list) and len(body["added"]) == len(body["clips"]) >= 1
    cid = body["clips"][0]["id"]
    v = patch(client, pid, {"op": "set_fade_out", "id": cid, "seconds": 0.5}).json()["clips"][0]
    assert v["fade_out_s"] == 0.5 and v["export_state"] == "never" and v["has_edit"] is False
    bad = patch(client, pid, {"op": "set_fade_out", "id": cid, "seconds": 4.5})
    assert bad.status_code == 400 and bad.json()["error"] == "invalid_op"


def test_failed_save_leaves_the_edit_files_untouched(client, pid, monkeypatch):
    from boothsync.edit.store import clip_edit_path
    cid = patch(client, pid, {"op": "add_drop", "t": drop_t(client, pid)}).json()["added"]
    pdir = client.app.state.services.store.project_dir(pid)
    path = clip_edit_path(pdir, cid)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{}")

    def boom(project):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(client.app.state.services.store, "save", boom)
    r = patch(client, pid, {"op": "remove", "id": cid})
    assert r.status_code == 507 and r.json()["error"] == "disk_full"  # the folder is there: not "offline"
    assert path.exists() and not path.with_name(f"{cid}.removed.json").exists()


def test_concurrent_remove_and_undo_cannot_interleave_the_edit_moves(client, pid, monkeypatch):
    """A remove holds the project's edit lock from its save until its edit is moved aside, so an undo
    sent in that gap waits, then brings the edit back. Without the lock the undo's bring-back runs
    first (nothing aside yet) and the remove then hides the restored clip's edit."""
    import threading

    from boothsync.edit import store as edit_store
    from boothsync.edit.store import clip_edit_path
    t = drop_t(client, pid)
    cid = patch(client, pid, {"op": "add_drop", "t": t}).json()["added"]
    snap = client.get(url(pid)).json()["clips"][0]
    pdir = client.app.state.services.store.project_dir(pid)
    path = clip_edit_path(pdir, cid)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{}")
    restore = {k: snap[k] for k in ("id", "start", "end", "source", "drop_t", "created_at")} | {"name": None}

    undo_done = threading.Event()
    real_move = edit_store.move_clip_edit_aside
    undo_codes: list[int] = []

    def undo():
        undo_codes.append(patch(client, pid, {"op": "restore", "clips": [restore]}).status_code)
        undo_done.set()

    def slow_move(project_dir, clip_id):
        # the remove is saved but its edit not yet moved: send the undo now and give it every chance to finish
        threading.Thread(target=undo, daemon=True).start()
        undo_done.wait(timeout=1.0)  # with the lock it can't finish: it waits for this remove
        real_move(project_dir, clip_id)

    monkeypatch.setattr(edit_store, "move_clip_edit_aside", slow_move)
    assert patch(client, pid, {"op": "remove", "id": cid}).status_code == 200
    assert undo_done.wait(timeout=10.0) and undo_codes == [200]
    assert [c["id"] for c in clips(client, pid)] == [cid]
    assert path.exists() and not path.with_name(f"{cid}.removed.json").exists()


# ---- the framing a new clip gives cameras nobody has framed ----

def add_camera(client, pid, tmp_path, cam_id="c1", *, role="dj_face", x=0.7, framing=None):
    """A camera with one recording and a proxy; the DJ found at `x` (None: not looked through yet)."""
    svc = client.app.state.services
    proxy = tmp_path / f"{cam_id}.mp4"
    proxy.write_bytes(b"x")

    def apply(p):
        p.cameras.append(Camera(id=cam_id, label=cam_id, role=role, recordings=[
            Recording(id=f"r-{cam_id}", files=[], media=[], duration_s=10.0, proxy_path=str(proxy))]))
        if framing is not None:
            p.vertical_framing[cam_id] = framing

    svc.mutate(pid, apply)
    if x is not None:
        save_people(svc.store.project_dir(pid), found(f"r-{cam_id}", proxy, x))


def found(rec_id, proxy, x):
    return PeopleAnalysis(rec_id=rec_id, proxy_mtime_ns=proxy.stat().st_mtime_ns,
                          samples=[[Box(x=x, w=0.2, h=0.6, conf=0.9)]] * 40)


def framings(client, pid):
    return project(client, pid)["vertical_framing"]


def test_a_new_clip_follows_the_dj_on_cameras_nobody_framed(client, pid, tmp_path):
    add_camera(client, pid, tmp_path, "c1", x=0.7)
    add_camera(client, pid, tmp_path, "c2", x=0.3, framing=Framing(mode="fixed", x=0.5))
    add_camera(client, pid, tmp_path, "c3", x=0.3, role="crowd")
    assert set(framings(client, pid)) == {"c2"}  # looking through footage changes nothing on its own
    cid = patch(client, pid, {"op": "add_drop", "t": drop_t(client, pid)}).json()["added"]
    want = {"c1": {"mode": "follow", "x": 0.7}, "c2": {"mode": "fixed", "x": 0.5}}  # the user's own stays
    assert framings(client, pid) == want
    patch(client, pid, {"op": "rename", "id": cid, "name": "x"})
    assert framings(client, pid) == want


def test_renaming_or_restoring_a_clip_frames_nothing(client, pid, tmp_path):
    cid = patch(client, pid, {"op": "add_drop", "t": drop_t(client, pid)}).json()["added"]
    bank = project(client, pid)["clips"]
    add_camera(client, pid, tmp_path)  # an older project's camera, never framed
    patch(client, pid, {"op": "rename", "id": cid, "name": "x"})
    patch(client, pid, {"op": "remove", "id": cid})
    patch(client, pid, {"op": "restore", "clips": bank})
    assert framings(client, pid) == {}


def test_people_not_found_yet_are_found_then_the_camera_is_framed(client, pid, tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_AUTO_PEOPLE", "1")
    gate = threading.Event()

    def analyze(proxy, rec_id, progress):
        gate.wait(10)
        return found(rec_id, proxy, 0.3)

    monkeypatch.setattr(people_mod, "analyze_people", analyze)
    add_camera(client, pid, tmp_path, x=None)
    patch(client, pid, {"op": "add_drop", "t": drop_t(client, pid)})
    assert framings(client, pid) == {}  # the clip doesn't wait
    gate.set()
    wait_for(lambda: framings(client, pid) == {"c1": {"mode": "follow", "x": 0.3}}, "the framing")


def test_a_failed_look_for_people_leaves_the_middle(client, pid, tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_AUTO_PEOPLE", "1")

    def analyze(proxy, rec_id, progress):
        raise RuntimeError("no Vision here")

    monkeypatch.setattr(people_mod, "analyze_people", analyze)
    add_camera(client, pid, tmp_path, x=None)
    r = patch(client, pid, {"op": "add_drop", "t": drop_t(client, pid)})
    assert r.status_code == 200
    jobs = lambda: [j["status"] for j in client.get(f"/api/projects/{pid}/jobs").json() if j["kind"] == "people"]  # noqa: E731
    wait_for(lambda: jobs() == ["failed"], "the people job")
    assert client.get(f"/api/projects/{pid}/framing").json()["framing"]["c1"] == {"mode": "fixed", "x": 0.5}
