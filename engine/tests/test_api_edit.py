"""Edit routes: view, generate, settings, shot operations; stale and gone-camera behaviour."""
from __future__ import annotations

import json
import time

import pytest

from setcut.edit.models import Edit, ShotEffect
from setcut.edit.store import edit_path
from setcut.edit.store import read_edit as store_read
from setcut.edit.store import save_edit as store_save
from setcut.project.models import EffectSetting, Recording, SyncResult

from test_api import new_camera, new_project, wait_for
from test_api_analysis import EVIL, fake, wait_status, with_master  # noqa: F401  (fixtures + helpers)
from test_api import client, media  # noqa: F401

DUR = 128 * 4 * 60 / 128 + 5  # make_stored: 128 bars at 128 BPM plus 5 s


def url(pid, tail=""):
    return f"/api/projects/{pid}/edit{tail}"


def add_recording(client, pid, cam, rec_id, offset=-1.0, duration=400.0, status="ok"):
    def apply(p):
        c = next(c for c in p.cameras if c.id == cam)
        c.recordings.append(Recording(id=rec_id, files=[], media=[], duration_s=duration))
        p.sync[rec_id] = SyncResult(offset_s=offset, drift_ppm=0.0, confidence=0.9, status=status)

    client.app.state.services.mutate(pid, apply)


@pytest.fixture
def rig(client, media, fake):
    """A project with an analysed master and two cameras, each with a recording covering it all."""
    pid = with_master(client, media[0])
    wait_status(client, pid, "ready")
    cams = [new_camera(client, pid, label=name) for name in ("Wide", "Crowd")]
    for cam in cams:
        add_recording(client, pid, cam, f"{cam}-r")
    return pid, cams


def gen(client, pid, **body):
    r = client.post(url(pid, "/generate"), json=body)
    assert r.status_code == 200, r.text
    return r.json()


def shots(v):
    return v["edit"]["shots"]


def ops(client, pid, *items, headers=None):
    return client.patch(url(pid, "/shots"), json={"ops": list(items)}, headers=headers)


def test_view_before_generating_is_none_with_footage_status(client, rig):
    pid, cams = rig
    v = client.get(url(pid)).json()
    assert v["status"] == "none" and v["edit"] is None and v["blocked_reason"] is None and v["warning"] is None
    assert v["settings"] == {"energy": 1, "ratios": {}, "part_overrides": [], "kind_overrides": {}, "song_overrides": []}
    assert v["footage"] == {f"{c}-r": "no_proxy" for c in cams}


def test_blocked_without_analysis_or_synced_camera(client, media, fake):
    pid = new_project(client)
    v = client.get(url(pid)).json()
    assert v["status"] == "blocked" and v["blocked_reason"] == "no_analysis"
    assert client.post(url(pid, "/generate"), json={}).json()["error"] == "no_analysis"
    assert client.put(f"/api/projects/{pid}/master", json={"path": str(media[0])}).status_code == 200
    wait_status(client, pid, "ready")
    cam = new_camera(client, pid, label="Wide")
    add_recording(client, pid, cam, "r1", status="pending")
    v = client.get(url(pid)).json()
    assert v["status"] == "blocked" and v["blocked_reason"] == "no_synced_camera"
    r = client.post(url(pid, "/generate"), json={})
    assert r.status_code == 409 and r.json()["error"] == "no_synced_camera"


def test_generate_makes_a_ready_contiguous_edit(client, rig):
    pid, cams = rig
    v = gen(client, pid)
    assert v["status"] == "ready" and v["blocked_reason"] is None
    sh = shots(v)
    assert sh[0]["start"] == 0 and sh[-1]["end"] == pytest.approx(DUR)
    assert all(a["end"] == b["start"] for a, b in zip(sh, sh[1:]))
    assert {s["camera_id"] for s in sh} == set(cams)
    assert client.get(url(pid)).json()["edit"] == v["edit"]
    assert Edit.model_validate_json(edit_path(client.app.state.store.project_dir(pid)).read_text()).seed == v["edit"]["seed"]


def test_seeds_fresh_for_generate_and_all_kept_for_update_and_settings(client, rig):
    pid, _ = rig
    s1 = gen(client, pid)["edit"]["seed"]
    s2 = gen(client, pid, reroll="all")["edit"]["seed"]
    assert s1 != s2
    assert gen(client, pid, keep_seed=True)["edit"]["seed"] == s2
    r = client.patch(url(pid, "/settings"), json={"energy": 2})
    assert r.status_code == 200 and r.json()["edit"]["seed"] == s2 and r.json()["edit"]["settings"]["energy"] == 2
    assert gen(client, pid, reroll={"start": 10, "end": 30})["edit"]["seed"] != s2


def test_settings_round_trip_and_partial_patch(client, rig):
    pid, cams = rig
    r = client.patch(url(pid, "/settings"), json={"ratios": {cams[0]: 70, cams[1]: 30}})
    assert r.status_code == 200 and r.json()["status"] == "none"  # nothing to regenerate yet
    client.patch(url(pid, "/settings"), json={"energy": 0.5})
    s = client.get(url(pid)).json()["settings"]
    assert s == {"energy": 0.5, "ratios": {cams[0]: 70, cams[1]: 30}, "part_overrides": [],
                 "kind_overrides": {}, "song_overrides": []}
    assert client.get(f"/api/projects/{pid}").json()["edit_settings"]["energy"] == 0.5
    client.patch(url(pid, "/settings"), json={"part_overrides": [{"t": 70.0, "rate": 4, "ratios": {cams[0]: 100}}]})
    assert client.get(url(pid)).json()["settings"]["part_overrides"] == [
        {"t": 70.0, "rate": 4, "ratios": {cams[0]: 100}}]
    for bad in ({"energy": 3}, {"part_overrides": [{"t": 1, "rate": 5}]}, [1]):
        r = client.patch(url(pid, "/settings"), json=bad)
        assert r.status_code == 400 and r.json()["error"] == "invalid_settings", bad


def test_kind_and_song_overrides_round_trip_and_replace_whole(client, rig):
    pid, cams = rig
    gen(client, pid)
    kinds = {"build": {"ramp": [8, 2]}, "drop": {"rate": 4, "ratios": {cams[0]: 80, "ghost": 20}}}
    r = client.patch(url(pid, "/settings"), json={"kind_overrides": kinds, "song_overrides": [{"t": 30.0, "rate": 16}]})
    assert r.status_code == 200 and r.json()["status"] == "ready"
    s = r.json()["settings"]
    assert s["kind_overrides"] == {"build": {"rate": None, "ramp": [8, 2], "ratios": None},
                                   "drop": {"rate": 4, "ramp": None, "ratios": {cams[0]: 80}}}  # ghost dropped
    assert s["song_overrides"] == [{"t": 30.0, "rate": 16, "ratios": None}]
    assert client.get(f"/api/projects/{pid}").json()["edit_settings"]["kind_overrides"]["drop"]["ratios"] == {
        cams[0]: 80, "ghost": 20}  # kept on disk, dropped at read time
    # a partial patch replaces the whole dict / list and leaves the other keys alone
    s = client.patch(url(pid, "/settings"), json={"kind_overrides": {"calm": {"rate": 32}}}).json()["settings"]
    assert s["kind_overrides"] == {"calm": {"rate": 32, "ramp": None, "ratios": None}}
    assert s["song_overrides"] == [{"t": 30.0, "rate": 16, "ratios": None}]
    s = client.patch(url(pid, "/settings"), json={"song_overrides": []}).json()["settings"]
    assert s["song_overrides"] == [] and "calm" in s["kind_overrides"]
    for bad in ({"kind_overrides": {"outside": {"rate": 4}}}, {"kind_overrides": {"build": {"ramp": [16, 5]}}},
                {"kind_overrides": [1]}, {"song_overrides": [{"rate": 4}]}, {"song_overrides": [{"t": 1, "rate": 3}]}):
        r = client.patch(url(pid, "/settings"), json=bad)
        assert r.status_code == 400 and r.json()["error"] == "invalid_settings", bad


def test_ratio_for_an_unknown_camera_is_dropped_silently(client, rig):
    pid, cams = rig
    client.patch(url(pid, "/settings"), json={"ratios": {cams[0]: 50, "ghost": 50}})
    assert client.get(url(pid)).json()["settings"]["ratios"] == {cams[0]: 50}
    assert gen(client, pid)["status"] == "ready"


def test_stale_after_sync_nudge_and_update_edit_clears_it(client, rig):
    pid, cams = rig
    gen(client, pid)
    client.app.state.services.mutate(
        pid, lambda p: p.sync.__setitem__(f"{cams[0]}-r", p.sync[f"{cams[0]}-r"].model_copy(update={"nudge_s": 0.2})))
    v = client.get(url(pid)).json()
    assert v["status"] == "stale" and v["edit"] is not None
    assert gen(client, pid, keep_seed=True)["status"] == "ready"


def _undo_restore(cur, snap):
    """The restore op the UI sends for undo: the current edit with the snapshot's shots, settings,
    seed and inputs hash."""
    keys = ("shots", "settings", "seed", "inputs_hash")
    return {"op": "restore", "edit": {**cur, **{k: snap[k] for k in keys}}}


def test_undo_of_a_settings_change_stays_ready_and_undo_of_update_is_stale_again(client, rig):
    pid, cams = rig
    first = gen(client, pid)["edit"]
    cur = client.patch(url(pid, "/settings"), json={"energy": 2}).json()["edit"]
    assert cur["inputs_hash"] != first["inputs_hash"]
    v = ops(client, pid, _undo_restore(cur, first)).json()
    assert v["status"] == "ready" and v["edit"]["settings"]["energy"] == 1
    client.app.state.services.mutate(
        pid, lambda p: p.sync.__setitem__(f"{cams[0]}-r", p.sync[f"{cams[0]}-r"].model_copy(update={"nudge_s": 0.2})))
    before = client.get(url(pid)).json()
    assert before["status"] == "stale"
    cur = gen(client, pid, keep_seed=True)["edit"]
    v = ops(client, pid, _undo_restore(cur, before["edit"])).json()
    assert v["status"] == "stale"
    v = ops(client, pid, _undo_restore(v["edit"], cur)).json()  # redo
    assert v["status"] == "ready"


def test_stale_after_analysis_override(client, rig):
    pid, _ = rig
    gen(client, pid)
    r = client.patch(f"/api/projects/{pid}/analysis/overrides", json={"ops": [{"op": "remove_drop", "t": 33 * 4 * 60 / 128 - 4 * 60 / 128}]})
    assert r.status_code == 200, r.text
    assert client.get(url(pid)).json()["status"] == "stale"


def test_camera_deleted_after_generating_is_stale_and_update_does_not_crash(client, rig):
    pid, cams = rig
    gen(client, pid)
    assert client.delete(f"/api/projects/{pid}/cameras/{cams[1]}").status_code in (200, 204)
    v = client.get(url(pid)).json()
    assert v["status"] == "stale"
    v = gen(client, pid, keep_seed=True)
    assert v["status"] == "ready" and {s["camera_id"] for s in shots(v)} == {cams[0]}


def test_locked_shot_of_a_deleted_camera_is_dropped_with_a_note(client, rig):
    pid, cams = rig
    v = gen(client, pid)
    target = next(s for s in shots(v) if s["camera_id"] == cams[1] and s["start"] > 20)
    assert ops(client, pid, {"op": "lock", "start": target["start"], "end": target["end"]}).status_code == 200
    client.delete(f"/api/projects/{pid}/cameras/{cams[1]}")
    stale = client.get(url(pid)).json()  # viewing the stale edit never crashes
    assert stale["status"] == "stale"
    v = gen(client, pid, keep_seed=True)
    assert v["status"] == "ready" and not any(s["locked"] for s in shots(v))
    notes = [n for n in v["edit"]["notes"] if n["code"] == "lock_dropped"]
    assert len(notes) == 1 and cams[1] not in notes[0]["text"] and "lost its camera" in notes[0]["text"]


def test_locked_shot_of_a_removed_recording_is_dropped_with_a_note(client, rig):
    pid, cams = rig
    v = gen(client, pid)
    target = next(s for s in shots(v) if s["camera_id"] == cams[0] and s["start"] > 20)
    ops(client, pid, {"op": "lock", "start": target["start"], "end": target["end"]})

    def drop_rec(p):
        cam = next(c for c in p.cameras if c.id == cams[0])
        cam.recordings = []
        p.sync.pop(f"{cams[0]}-r")

    client.app.state.services.mutate(pid, drop_rec)
    assert client.get(url(pid)).json()["status"] == "stale"
    v = gen(client, pid, keep_seed=True)
    assert [n["code"] for n in v["edit"]["notes"] if n["code"] == "lock_dropped"] == ["lock_dropped"]
    assert all(s["recording_id"] != f"{cams[0]}-r" for s in shots(v))


def test_locks_survive_generate_update_and_settings_changes(client, rig):
    pid, _ = rig
    v = gen(client, pid)
    t = shots(v)[3]
    ops(client, pid, {"op": "lock", "start": t["start"], "end": t["end"]})

    def locked(v):
        return [(s["start"], s["end"], s["camera_id"], s["recording_id"]) for s in shots(v) if s["locked"]]

    want = [(t["start"], t["end"], t["camera_id"], t["recording_id"])]
    assert locked(client.get(url(pid)).json()) == want
    assert locked(gen(client, pid, reroll="all")) == want
    assert locked(gen(client, pid, keep_seed=True)) == want
    assert locked(client.patch(url(pid, "/settings"), json={"energy": 2}).json()) == want
    assert locked(gen(client, pid, reroll={"start": 0, "end": 60})) == want


def test_range_reroll_keeps_shots_outside_and_needs_an_edit(client, rig):
    pid, _ = rig
    r = client.post(url(pid, "/generate"), json={"reroll": {"start": 10, "end": 20}})
    assert r.status_code == 409 and r.json()["error"] == "no_edit"
    v = gen(client, pid)
    after = gen(client, pid, reroll={"start": 60, "end": 80})
    before_out = [s for s in shots(v) if s["end"] <= 60 or s["start"] >= 80]
    assert all(s in shots(after) for s in before_out[:3])
    assert client.post(url(pid, "/generate"), json={"reroll": {"start": 20, "end": 10}}).status_code == 400
    assert client.post(url(pid, "/generate"), json={"reroll": "none"}).status_code == 400


def test_lock_and_unlock_apply_to_every_overlapping_shot(client, rig):
    pid, _ = rig
    sh = shots(gen(client, pid))
    a, b = sh[2], sh[4]
    v = ops(client, pid, {"op": "lock", "start": a["start"] + 0.1, "end": b["end"] - 0.1}).json()
    assert [s["locked"] for s in shots(v)[1:6]] == [False, True, True, True, False]
    v = ops(client, pid, {"op": "unlock", "start": sh[3]["start"], "end": sh[3]["end"]}).json()
    assert [s["locked"] for s in shots(v)[2:5]] == [True, False, True]


def test_set_camera_locks_and_assigns_the_covering_recording(client, rig):
    pid, cams = rig
    sh = shots(gen(client, pid))
    s = sh[3]
    other = next(c for c in cams if c != s["camera_id"])
    v = ops(client, pid, {"op": "set_camera", "t": (s["start"] + s["end"]) / 2, "camera_id": other}).json()
    n = shots(v)[3]
    assert (n["camera_id"], n["recording_id"], n["locked"]) == (other, f"{other}-r", True)
    assert "no_footage" not in n["flags"] and n["alive"] > 0
    assert (n["start"], n["end"]) == (s["start"], s["end"]) and len(shots(v)) == len(sh)
    shares = {c["camera_id"]: c["actual"] for c in v["edit"]["stats"]["shares"]}
    assert sum(shares.values()) == pytest.approx(1.0, abs=0.02)


def test_set_camera_without_footage_flags_no_footage_and_keeps_the_most_overlap(client, rig):
    pid, cams = rig
    sh = shots(gen(client, pid))
    s = next(x for x in sh if x["start"] > 60 and x["end"] - x["start"] > 2)
    mid = (s["start"] + s["end"]) / 2
    short = new_camera(client, pid, label="Phone")
    add_recording(client, pid, short, "short-r", offset=mid, duration=1000.0)  # starts mid-shot
    v = ops(client, pid, {"op": "set_camera", "t": s["start"] + 0.01, "camera_id": short}).json()
    n = next(x for x in shots(v) if x["start"] == s["start"])
    assert n["locked"] and n["camera_id"] == short and "no_footage" in n["flags"]
    assert n["recording_id"] == "short-r"
    first = sh[1]  # ends well before the phone starts
    v = ops(client, pid, {"op": "set_camera", "t": first["start"] + 0.01, "camera_id": short}).json()
    m = next(x for x in shots(v) if x["start"] == first["start"])
    assert m["recording_id"] is None and "no_footage" in m["flags"] and m["alive"] == 0


def test_invalid_ops_are_all_or_nothing_with_an_index(client, rig):
    pid, cams = rig
    r = ops(client, pid, {"op": "lock", "start": 0, "end": 5})
    assert r.status_code == 409 and r.json()["error"] == "no_edit"
    v = gen(client, pid)
    before = client.get(url(pid)).json()["edit"]
    good = {"op": "lock", "start": 0, "end": 5}
    for bad, detail in [
        ({"op": "lock", "start": 5, "end": 5}, "end must come after start"),
        ({"op": "unlock", "start": DUR + 10, "end": DUR + 20}, "no shot in that range"),
        ({"op": "set_camera", "t": 3, "camera_id": "ghost"}, "unknown camera"),
        ({"op": "set_camera", "t": DUR + 5, "camera_id": cams[0]}, "no shot at that time"),
    ]:
        r = ops(client, pid, good, bad)
        assert r.status_code == 400, bad
        assert r.json() == {"error": "invalid_op", "index": 1, "detail": detail}
        assert client.get(url(pid)).json()["edit"] == before  # the good op was not kept
    for body in ({"ops": [{"op": "nope"}]}, {"ops": "x"}, None, {"ops": [good, {"op": "set_camera", "t": "a"}]}):
        r = client.patch(url(pid, "/shots"), json=body)
        assert r.status_code == 400 and r.json()["error"] == "invalid_op", body
    assert v["edit"] == before


def test_restore_undoes_and_rejects_bad_edits(client, rig):
    pid, cams = rig
    v0 = gen(client, pid)
    first = v0["edit"]
    ops(client, pid, {"op": "lock", "start": 0, "end": 30})
    r = ops(client, pid, {"op": "restore", "edit": first})
    assert r.status_code == 200 and not any(s["locked"] for s in shots(r.json()))
    assert r.json()["status"] == "ready"

    def bad(mutator, why):
        e = Edit.model_validate(first).model_dump(mode="json")
        mutator(e)
        r = ops(client, pid, {"op": "restore", "edit": e})
        assert r.status_code == 400 and r.json()["error"] == "invalid_op" and r.json()["index"] == 0, why
        return r.json()["detail"]

    assert "contiguous" in bad(lambda e: e["shots"].pop(2), "gap")
    assert "contiguous" in bad(lambda e: e["shots"][3].__setitem__("start", e["shots"][3]["start"] - 1), "overlap")
    assert "contiguous" in bad(lambda e: e["shots"].insert(1, e["shots"].pop(2)), "unsorted")
    assert "unknown camera" in bad(lambda e: e["shots"][1].__setitem__("camera_id", "ghost"), "camera")
    assert "unknown recording" in bad(lambda e: e["shots"][1].__setitem__("recording_id", "ghost"), "recording")
    assert "from 0 to" in bad(lambda e: e["shots"].pop(), "short")
    assert "from 0 to" in bad(lambda e: e["shots"][0].__setitem__("start", 1.0), "late start")


def test_restore_brings_back_the_settings_of_that_edit(client, rig):
    pid, _ = rig
    first = gen(client, pid)["edit"]
    client.patch(url(pid, "/settings"), json={"energy": 2})
    v = ops(client, pid, {"op": "restore", "edit": first}).json()
    assert v["settings"]["energy"] == 1 and v["edit"]["settings"]["energy"] == 1
    assert v["status"] == "ready"


def test_shot_ops_keep_a_stale_edit_stale(client, rig):
    pid, cams = rig
    gen(client, pid)
    client.app.state.services.mutate(
        pid, lambda p: p.sync.__setitem__(f"{cams[0]}-r", p.sync[f"{cams[0]}-r"].model_copy(update={"nudge_s": 0.2})))
    assert ops(client, pid, {"op": "lock", "start": 0, "end": 5}).json()["status"] == "stale"


def test_mutating_routes_refuse_a_foreign_origin(client, rig):
    pid, _ = rig
    gen(client, pid)
    before = client.get(url(pid)).json()
    for method, tail, body in [("post", "/generate", {}), ("patch", "/settings", {"energy": 2}),
                               ("patch", "/shots", {"ops": [{"op": "lock", "start": 0, "end": 5}]})]:
        r = client.request(method, url(pid, tail), json=body, headers=EVIL)
        assert r.status_code == 403 and r.json() == {"error": "forbidden_origin"}, tail
    assert client.get(url(pid)).json() == before


def test_unreadable_edit_gives_a_view_with_a_warning_and_is_kept_on_regenerate(client, rig):
    pid, _ = rig
    gen(client, pid)
    path = edit_path(client.app.state.store.project_dir(pid))
    path.write_text("{broken")
    v = client.get(url(pid))
    assert v.status_code == 200 and v.json()["status"] == "none" and v.json()["edit"] is None
    assert v.json()["warning"]["code"] == "edit_unreadable"
    assert path.read_text() == "{broken"
    assert ops(client, pid, {"op": "lock", "start": 0, "end": 5}).json()["error"] == "edit_unreadable"
    v = gen(client, pid)
    assert v["status"] == "ready" and v["warning"] is None
    assert path.with_name("edit.unreadable.json").read_text() == "{broken"


def test_unknown_project_is_404(client):
    for method, tail, body in [("get", "", None), ("post", "/generate", {}), ("patch", "/settings", {}),
                               ("patch", "/shots", {"ops": []})]:
        r = client.request(method, url("nope", tail), json=body)
        assert r.status_code == 404, tail


def test_no_cut_point_notes_name_the_camera_by_label(client, rig):
    from setcut.api.edit_service import EditService
    from setcut.edit.models import EditNote

    pid, cams = rig
    v = gen(client, pid)
    e = Edit.model_validate(v["edit"])
    e.notes.append(EditNote(code="no_cut_point", text=f"No beat to cut on while {cams[0]} hands over: 1:00–1:08 has no picture.",
                            camera_id=cams[0]))
    out = EditService._edit_json(e, client.app.state.store.load(pid))
    assert "Wide hands over" in out["notes"][-1]["text"] and cams[0] not in out["notes"][-1]["text"]
    client.delete(f"/api/projects/{pid}/cameras/{cams[0]}")
    gone = EditService._edit_json(e, client.app.state.store.load(pid))
    assert cams[0] not in gone["notes"][-1]["text"]


def test_view_footage_status_follows_proxies_and_checks(client, rig, tmp_path):
    pid, cams = rig
    proxy = tmp_path / "p.mp4"
    proxy.write_bytes(b"x")
    client.app.state.services.mutate(pid, lambda p: setattr(p.cameras[0].recordings[0], "proxy_path", str(proxy)))
    v = client.get(url(pid)).json()  # queues the footage check (which fails on a bogus proxy)
    assert v["footage"][f"{cams[1]}-r"] == "no_proxy"
    assert v["footage"][f"{cams[0]}-r"] in ("pending", "running", "failed")
    wait_for(lambda: client.get(url(pid)).json()["footage"][f"{cams[0]}-r"] == "failed", "failed footage check")


def test_generate_is_fast_for_a_35_minute_set_with_four_cameras(client, media, fake):
    from test_analysis_effective import make_stored

    fake.make = lambda: make_stored(bars=1120, song_bounds=(300, 700))
    pid = with_master(client, media[0])
    wait_status(client, pid, "ready")
    for name in ("Wide", "Crowd", "Decks", "DJ"):
        cam = new_camera(client, pid, label=name)
        add_recording(client, pid, cam, f"{cam}-r", duration=2300.0)
    gen(client, pid)  # warm
    t0 = time.perf_counter()
    v = gen(client, pid, reroll="all")
    assert time.perf_counter() - t0 < 1.0
    assert v["status"] == "ready" and len(shots(v)) > 100


def test_a_shot_op_never_rewrites_settings_saved_while_blocked(client, rig):
    pid, cams = rig
    gen(client, pid)
    client.app.state.services.mutate(pid, lambda p: p.sync.update(
        {f"{c}-r": p.sync[f"{c}-r"].model_copy(update={"status": "pending"}) for c in cams}))
    assert client.get(url(pid)).json()["status"] == "blocked"
    r = client.patch(url(pid, "/settings"), json={"energy": 2, "ratios": {cams[0]: 60, "ghost": 40}})
    assert r.status_code == 200
    client.app.state.services.mutate(pid, lambda p: p.sync.update(
        {f"{c}-r": p.sync[f"{c}-r"].model_copy(update={"status": "ok"}) for c in cams}))
    assert ops(client, pid, {"op": "lock", "start": 0, "end": 5}).status_code == 200
    saved = client.get(f"/api/projects/{pid}").json()["edit_settings"]
    assert saved == {"energy": 2, "ratios": {cams[0]: 60, "ghost": 40}, "part_overrides": [],
                     "kind_overrides": {}, "song_overrides": []}


def test_empty_ops_is_invalid_and_writes_nothing(client, rig):
    pid, _ = rig
    gen(client, pid)
    path = edit_path(client.app.state.store.project_dir(pid))
    mtime = path.stat().st_mtime_ns
    r = ops(client, pid)
    assert r.status_code == 400 and r.json()["error"] == "invalid_op"
    assert path.stat().st_mtime_ns == mtime


def test_shot_op_on_an_unreadable_edit_says_to_generate(client, rig):
    pid, _ = rig
    gen(client, pid)
    edit_path(client.app.state.store.project_dir(pid)).write_text("{broken")
    r = ops(client, pid, {"op": "lock", "start": 0, "end": 5})
    assert r.status_code == 409 and r.json()["detail"] == "The saved edit couldn't be read. Generate edit to make a new one."


def test_restore_rejects_a_recording_of_another_camera_or_without_a_camera(client, rig):
    pid, cams = rig
    first = gen(client, pid)["edit"]

    def bad(mutator):
        import copy
        e = copy.deepcopy(first)
        mutator(e)
        r = ops(client, pid, {"op": "restore", "edit": e})
        assert r.status_code == 400 and r.json()["index"] == 0
        return r.json()["detail"]

    s0 = first["shots"][0]
    other = next(c for c in cams if c != s0["camera_id"])
    assert "does not belong" in bad(lambda e: e["shots"][0].__setitem__("recording_id", f"{other}-r"))
    assert "does not belong" in bad(lambda e: e["shots"][0].__setitem__("camera_id", None))


def test_renaming_a_part_or_song_does_not_make_the_edit_stale(client, rig):
    pid, _ = rig
    gen(client, pid)
    a = client.get(f"/api/projects/{pid}/analysis").json()
    t = a["parts"][0]["start"] + 0.5
    r = client.patch(f"/api/projects/{pid}/analysis/overrides", json={"ops": [
        {"op": "rename_part", "t": t, "name": "Warmup"}, {"op": "rename_song", "t": t, "name": "Opener"}]})
    assert r.status_code == 200, r.text
    assert client.get(url(pid)).json()["status"] == "ready"


# ---------------------------------------------------------------- effects (Phase 2c)

def fx_events(v, kind=None):
    return [e for s in shots(v) for e in s["effects"] if kind is None or e["kind"] == kind]


def cut_of(v):
    return [{k: x for k, x in s.items() if k != "effects"} for s in shots(v)]


def patch_fx(client, pid, body, headers=None):
    return client.patch(url(pid, "/effects"), json=body, headers=headers)


T33 = 33 * 4 * 60 / 128 - 4 * 60 / 128  # the rig's drop (bar 33)


def test_new_edit_carries_default_effects_and_the_view_the_settings(client, rig):
    pid, _ = rig
    v = gen(client, pid)
    assert v["effects"]["motion"] == {"on": True, "intensity": 50} and v["effects"]["parts"] == []
    assert v["effects"]["flash"] == {"on": True, "intensity": 50}
    with_cam = [s for s in shots(v) if s["camera_id"]]
    assert with_cam and all([e["kind"] for e in s["effects"] if e["kind"] == "motion"] == ["motion"] for s in with_cam)
    assert [e["start"] for e in fx_events(v, "flash")] == [pytest.approx(T33)]
    assert v["edit"]["effects_hash"]
    assert client.get(url(pid)).json()["effects"] == v["effects"]


def test_changing_effects_moves_only_effects(client, rig):
    pid, _ = rig
    before = gen(client, pid)
    r = patch_fx(client, pid, {"flash": {"on": True, "intensity": 80}, "motion": {"on": True, "intensity": 100}})
    assert r.status_code == 200, r.text
    after = r.json()
    assert after["status"] == before["status"] == "ready"
    assert after["edit"]["inputs_hash"] == before["edit"]["inputs_hash"]
    assert after["edit"]["seed"] == before["edit"]["seed"]
    assert cut_of(after) == cut_of(before)  # camera and edges unchanged
    assert fx_events(after, "flash")[0]["amount"] == 0.8
    assert fx_events(after, "motion")[0]["amount"] == pytest.approx(2 * fx_events(before, "motion")[0]["amount"])
    assert after["effects"]["flash"] == {"on": True, "intensity": 80}
    assert client.get(f"/api/projects/{pid}").json()["effect_settings"]["flash"]["intensity"] == 80
    off = patch_fx(client, pid, {"flash": {"on": False, "intensity": 80}}).json()
    assert not fx_events(off, "flash") and fx_events(off, "motion") and off["effects"]["motion"]["intensity"] == 100
    off = patch_fx(client, pid, {"flash": {"on": True, "intensity": 80}, "motion": {"on": False, "intensity": 100}}).json()
    assert fx_events(off, "flash") and not fx_events(off, "motion")


def test_changing_effects_keeps_a_stale_edit_stale_and_without_an_edit_just_saves(client, rig):
    pid, cams = rig
    r = patch_fx(client, pid, {"flash": {"on": False, "intensity": 70}})
    assert r.status_code == 200 and r.json()["status"] == "none" and not r.json()["effects"]["flash"]["on"]
    gen(client, pid)
    client.app.state.services.mutate(
        pid, lambda p: p.sync.__setitem__(f"{cams[0]}-r", p.sync[f"{cams[0]}-r"].model_copy(update={"nudge_s": 0.2})))
    assert patch_fx(client, pid, {"motion": {"on": True, "intensity": 20}}).json()["status"] == "stale"


def test_effect_parts_replace_the_list_and_override_one_part(client, rig):
    pid, _ = rig
    gen(client, pid)
    v = patch_fx(client, pid, {"flash": {"on": True, "intensity": 60},
                               "parts": [{"t": T33 + 1, "effects": {"flash": {"on": False, "intensity": 60}}}]}).json()
    assert not fx_events(v, "flash") and v["effects"]["parts"][0]["t"] == T33 + 1
    v = patch_fx(client, pid, {"parts": []}).json()
    assert fx_events(v, "flash") and v["effects"]["parts"] == []


@pytest.mark.parametrize("bad", [{"motion": {"on": True, "intensity": 101}}, {"flash": {"on": True, "intensity": -1}},
                                 {"motion": {"intensity": 10}}, {"parts": "x"}, [1], {"motion": 3}])
def test_invalid_effect_settings_are_400_and_change_nothing(client, rig, bad):
    pid, _ = rig
    before = gen(client, pid)
    r = patch_fx(client, pid, bad)
    assert r.status_code == 400 and r.json()["error"] == "invalid_body", r.text
    assert client.get(url(pid)).json() == before


def test_effects_route_refuses_a_foreign_origin_and_unknown_project(client, rig):
    pid, _ = rig
    before = gen(client, pid)
    r = patch_fx(client, pid, {"flash": {"on": False, "intensity": 50}}, headers=EVIL)
    assert r.status_code == 403 and r.json() == {"error": "forbidden_origin"}
    assert client.get(url(pid)).json() == before
    assert patch_fx(client, "nope", {}).status_code == 404


def test_effects_do_not_change_inputs_hash_or_staleness(client, rig):
    pid, _ = rig
    v = gen(client, pid)
    client.app.state.services.mutate(pid, lambda p: p.effect_settings.flash.__setattr__("on", False))
    w = client.get(url(pid)).json()
    assert w["status"] == "ready" and w["edit"]["inputs_hash"] == v["edit"]["inputs_hash"]
    assert fx_events(v, "flash") and not fx_events(w, "flash")  # re-placed on read


def test_moved_drop_moves_the_flash_at_once_while_stale(client, rig):
    pid, _ = rig
    t35 = T33 + 2 * 4 * 60 / 128
    gen(client, pid)
    r = client.patch(f"/api/projects/{pid}/analysis/overrides", json={"ops": [{"op": "move_drop", "t": T33, "to": t35}]})
    assert r.status_code == 200, r.text
    v = client.get(url(pid)).json()
    assert v["status"] == "stale"
    assert [e["start"] for e in fx_events(v, "flash")] == [pytest.approx(t35, abs=1e-3)]
    assert client.get(url(pid)).json() == v  # saved: a second read is the same


def test_removed_drop_leaves_no_flash_on_a_stale_edit_but_keeps_motion(client, rig):
    pid, _ = rig
    gen(client, pid)
    client.patch(f"/api/projects/{pid}/analysis/overrides", json={"ops": [{"op": "remove_drop", "t": T33}]})
    v = client.get(url(pid)).json()
    assert v["status"] == "stale" and not fx_events(v, "flash") and fx_events(v, "motion")


def test_locks_and_set_camera_keep_their_effects(client, rig):
    pid, cams = rig
    gen(client, pid)
    base = client.get(url(pid)).json()
    v = ops(client, pid, {"op": "lock", "start": 0, "end": 5}).json()
    assert fx_events(v) == fx_events(base) and fx_events(v)
    t = base["edit"]["shots"][3]["start"] + 0.01
    v2 = ops(client, pid, {"op": "set_camera", "t": t, "camera_id": cams[0]}).json()
    assert fx_events(v2) == fx_events(base)
    assert v2["edit"]["effects_hash"] == base["edit"]["effects_hash"]


def test_set_camera_on_a_shot_with_no_camera_gives_it_exactly_one_motion_event(client, rig):
    pid, cams = rig
    gen(client, pid)
    pdir = client.app.state.store.project_dir(pid)
    cur, _ = store_read(pdir)
    last = cur.shots[-1].model_copy(update={"camera_id": None, "recording_id": None, "flags": ["no_footage"]})
    store_save(pdir, cur.model_copy(update={"shots": [*cur.shots[:-1], last]}))
    v = client.get(url(pid)).json()  # re-placed: the trailing shot has no camera, so no Motion
    t = shots(v)[-1]["start"] + 0.01
    assert shots(v)[-1]["camera_id"] is None and not shots(v)[-1]["effects"]
    v = ops(client, pid, {"op": "set_camera", "t": t, "camera_id": cams[0]}).json()
    assert [e["kind"] for e in shots(v)[-1]["effects"]] == ["motion"]
    assert shots(client.get(url(pid)).json())[-1]["effects"] == shots(v)[-1]["effects"]


def test_restore_replaces_effects_whose_hash_does_not_match(client, rig):
    pid, _ = rig
    gen(client, pid)
    cur = client.get(url(pid)).json()["edit"]
    bad = Edit.model_validate(cur)
    bad.shots[0].effects.append(ShotEffect(kind="flash", start=0.0, end=0.1, amount=1.0))
    bad.effects_hash = "old"
    v = ops(client, pid, {"op": "restore", "edit": bad.model_dump(mode="json")}).json()
    assert [e["start"] for e in fx_events(v, "flash")] == [pytest.approx(T33)]
    assert fx_events(v) == fx_events(client.get(url(pid)).json())
    # an edit made under other effect settings comes back with the current effects
    other = Edit.model_validate(cur)
    patch_fx(client, pid, {"motion": {"on": False, "intensity": 50}})
    v = ops(client, pid, {"op": "restore", "edit": other.model_dump(mode="json")}).json()
    assert not fx_events(v, "motion")


def test_restore_keeps_effects_whose_hash_matches(client, rig):
    pid, _ = rig
    gen(client, pid)
    cur = Edit.model_validate(client.get(url(pid)).json()["edit"])
    v = ops(client, pid, {"op": "restore", "edit": cur.model_dump(mode="json")}).json()
    assert fx_events(v) == [e.model_dump(mode="json") for s in cur.shots for e in s.effects]


def test_update_edit_and_settings_change_keep_effects_placed(client, rig):
    pid, _ = rig
    gen(client, pid)
    assert fx_events(client.patch(url(pid, "/settings"), json={"energy": 2}).json(), "motion")
    assert fx_events(gen(client, pid, keep_seed=True), "motion")


# ---------------------------------------------------------------- migration from Phase 2c

OLD_KINDS = ("punch_in", "pulse", "stutter", "push_in")


def old_effects_json():
    off = {"on": False, "intensity": 50}
    return {"punch_in": {"on": True, "intensity": 50}, "push_in": {"on": True, "intensity": 50}, "pulse": off,
            "flash": {"on": True, "intensity": 80}, "stutter": off,
            "parts": [{"t": T33 + 1, "effects": {"punch_in": off, "flash": {"on": False, "intensity": 80}}}]}


def test_a_2c_project_json_loads_with_motion_defaulted_and_flash_as_saved(client, rig):
    pid, _ = rig
    path = client.app.state.store.project_dir(pid) / "project.json"
    raw = json.loads(path.read_text())
    raw["effect_settings"] = old_effects_json()
    path.write_text(json.dumps(raw))
    p = client.app.state.store.load(pid)
    assert p.effect_settings.motion.on and p.effect_settings.motion.intensity == 50
    assert p.effect_settings.flash.intensity == 80
    assert [(x.t, list(x.effects)) for x in p.effect_settings.parts] == [(T33 + 1, ["flash"])]


def test_a_2c_edit_json_with_old_effect_kinds_loads_and_gets_motion_on_the_next_view(client, rig):
    pid, _ = rig
    v = gen(client, pid)
    path = edit_path(client.app.state.store.project_dir(pid))
    raw = json.loads(path.read_text())
    for s in raw["shots"]:
        s["effects"] = [{"kind": k, "start": s["start"], "end": s["end"], "amount": 0.5, "ramp": [s["start"], s["end"]],
                         "slice_s": 0.1, "decay_s": 0.2} for k in OLD_KINDS]
    raw["effects_hash"] = "effects-v2-hash"
    path.write_text(json.dumps(raw))
    w = client.get(url(pid))
    assert w.status_code == 200 and w.json()["warning"] is None, w.text
    w = w.json()
    assert not path.with_name("edit.unreadable.json").exists()
    assert w["status"] == "ready" and cut_of(w) == cut_of(v)
    assert not [e for e in fx_events(w) if e["kind"] in OLD_KINDS]
    with_cam = [s for s in shots(w) if s["camera_id"]]
    assert with_cam and all(len([e for e in s["effects"] if e["kind"] == "motion"]) == 1 for s in with_cam)
    assert fx_events(w) == fx_events(v)  # re-placed to exactly what a fresh edit carries


def test_a_2c_part_override_of_only_removed_kinds_loads_to_no_parts(client, rig):
    pid, _ = rig
    path = client.app.state.store.project_dir(pid) / "project.json"
    raw = json.loads(path.read_text())
    on = {"on": True, "intensity": 50}
    raw["effect_settings"] = {**old_effects_json(), "parts": [{"t": T33 + 1, "effects": {"push_in": on, "stutter": on}}]}
    path.write_text(json.dumps(raw))
    assert client.app.state.store.load(pid).effect_settings.parts == []
    assert client.get(url(pid)).json()["effects"]["parts"] == []


def test_an_untouched_2c_project_gets_the_new_defaults(client, rig):
    pid, _ = rig
    path = client.app.state.store.project_dir(pid) / "project.json"
    raw = json.loads(path.read_text())
    off, on = {"on": False, "intensity": 50}, {"on": True, "intensity": 50}
    raw["effect_settings"] = {"punch_in": on, "push_in": on, "pulse": off, "flash": off, "stutter": off, "parts": []}
    path.write_text(json.dumps(raw))
    fx = client.app.state.store.load(pid).effect_settings
    assert fx.motion == fx.flash == EffectSetting(on=True, intensity=50)
