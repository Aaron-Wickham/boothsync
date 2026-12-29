"""Edit routes: view, generate, settings, shot operations; stale and gone-camera behaviour."""
from __future__ import annotations

import errno
import json
import os
import time

import pytest

from boothsync.edit.models import Edit, ShotEffect
from boothsync.edit.store import edit_path
from boothsync.edit.store import read_edit as store_read
from boothsync.edit.store import save_edit as store_save
from boothsync.project.models import EffectSetting, Recording, SyncResult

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
    assert v["settings"] == {"energy": 1, "plan": "club", "ratios": {}, "part_overrides": [], "kind_overrides": {}, "song_overrides": [], "hero_drops": True, "strobe": False, "pace_from_energy": True, "role_rules": True}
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
    # a range re-roll keeps the edit's seed and remembers the range with a fresh one of its own
    e = gen(client, pid, reroll={"start": 10, "end": 30})["edit"]
    assert e["seed"] == s2 and [(r["start"], r["end"]) for r in e["rerolls"]] == [(10, 30)]
    assert e["rerolls"][0]["seed"] != s2
    assert gen(client, pid, reroll="all")["edit"]["rerolls"] == []


def test_a_rerolled_range_survives_update_settings_and_an_automatic_update(client, rig, monkeypatch):
    pid, _ = rig
    gen(client, pid)
    gen(client, pid, reroll={"start": 10, "end": 30})
    rolled = gen(client, pid, reroll={"start": 70, "end": 90})
    assert len(rolled["edit"]["rerolls"]) == 2
    assert shots(gen(client, pid, keep_seed=True)) == shots(rolled)  # Update edit makes the same picks
    r = client.patch(url(pid, "/settings"), json={"energy": 2})
    assert r.status_code == 200 and len(r.json()["edit"]["rerolls"]) == 2
    rolled = r.json()

    def cut(v):  # the cut alone (part ids and effects follow the song map)
        return [(s["start"], s["end"], s["camera_id"]) for s in shots(v) if s["end"] <= 110]

    # the possible drop at bar 81 (150 s) is not one: the song map changes after the re-rolled ranges
    r = client.patch(f"/api/projects/{pid}/analysis/overrides", json={"ops": [{"op": "remove_drop", "t": 80 * 4 * 60 / 128}]})
    assert r.status_code == 200, r.text
    monkeypatch.setenv("BOOTHSYNC_AUTO_UPDATE", "1")
    v = client.get(url(pid)).json()
    assert v["status"] == "ready" and v["edit"]["rerolls"] == rolled["edit"]["rerolls"]
    assert cut(v) == cut(rolled)  # nothing before the change moved, the re-rolled ranges included


def test_settings_round_trip_and_partial_patch(client, rig):
    pid, cams = rig
    r = client.patch(url(pid, "/settings"), json={"ratios": {cams[0]: 70, cams[1]: 30}})
    assert r.status_code == 200 and r.json()["status"] == "none"  # nothing to regenerate yet
    client.patch(url(pid, "/settings"), json={"energy": 0.5})
    s = client.get(url(pid)).json()["settings"]
    assert s == {"energy": 0.5, "plan": "club", "ratios": {cams[0]: 70, cams[1]: 30}, "part_overrides": [],
                 "kind_overrides": {}, "song_overrides": [], "hero_drops": True, "strobe": False, "pace_from_energy": True, "role_rules": True}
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
    s = client.patch(url(pid, "/settings"), json={"kind_overrides": {"breakdown": {"rate": 32}}}).json()["settings"]
    assert s["kind_overrides"] == {"breakdown": {"rate": 32, "ramp": None, "ratios": None}}
    assert s["song_overrides"] == [{"t": 30.0, "rate": 16, "ratios": None}]
    s = client.patch(url(pid, "/settings"), json={"song_overrides": []}).json()["settings"]
    assert s["song_overrides"] == [] and "breakdown" in s["kind_overrides"]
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


def test_a_section_keeps_its_own_rate_and_motion_when_its_edge_moves_past_them(client, rig):
    pid, _ = rig
    bar = 4 * 60 / 128

    def parts():
        return client.get(f"/api/projects/{pid}/analysis").json()["parts"]

    ps = parts()
    i = next(i for i, p in enumerate(ps) if i > 0 and p["end"] - p["start"] >= 8 * bar)
    p = ps[i]
    mid = (p["start"] + p["end"]) / 2
    assert client.patch(url(pid, "/settings"), json={"part_overrides": [{"t": mid, "rate": 32}]}).status_code == 200
    assert client.patch(url(pid, "/effects"), json={"parts": [{"t": mid, "effects": {"motion": {"on": False}}}]}).status_code == 200
    # the section's left edge moves past the time its settings were kept by
    r = client.patch(f"/api/projects/{pid}/analysis/overrides",
                     json={"ops": [{"op": "move_part_edge", "t": p["start"], "to": mid + 2 * bar}]})
    assert r.status_code == 200, r.text
    now = parts()[i]
    assert now["start"] > mid
    proj = client.get(f"/api/projects/{pid}").json()
    for t in (proj["edit_settings"]["part_overrides"][0]["t"], proj["effect_settings"]["parts"][0]["t"]):
        assert now["start"] <= t < now["end"]  # still the same section's, not the neighbour's


def test_stale_after_analysis_override(client, rig):
    pid, _ = rig
    gen(client, pid)
    r = client.patch(f"/api/projects/{pid}/analysis/overrides", json={"ops": [{"op": "remove_drop", "t": 33 * 4 * 60 / 128 - 4 * 60 / 128}]})
    assert r.status_code == 200, r.text
    assert client.get(url(pid)).json()["status"] == "stale"


def test_with_auto_update_a_changed_song_map_brings_the_edit_up_to_date_keeping_its_seed_and_locks(client, rig, monkeypatch):
    pid, _ = rig
    v = gen(client, pid)
    seed = v["edit"]["seed"]
    target = shots(v)[3]
    assert ops(client, pid, {"op": "lock", "start": target["start"], "end": target["end"]}).status_code == 200
    r = client.patch(f"/api/projects/{pid}/analysis/overrides", json={"ops": [{"op": "remove_drop", "t": 33 * 4 * 60 / 128 - 4 * 60 / 128}]})
    assert r.status_code == 200
    assert client.get(url(pid)).json()["status"] == "stale"  # off: as before
    monkeypatch.setenv("BOOTHSYNC_AUTO_UPDATE", "1")
    v = client.get(url(pid)).json()
    assert v["status"] == "ready" and v["edit"]["seed"] == seed
    kept = [s for s in shots(v) if s["locked"]]
    assert len(kept) == 1 and kept[0]["start"] == target["start"] and kept[0]["camera_id"] == target["camera_id"]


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


def _no_black(v):
    """Every cut plays picture or holds a frame: nothing is flagged no_footage."""
    assert not [x for x in shots(v) if "no_footage" in x["flags"]]



def test_a_lock_whose_recording_no_longer_covers_it_keeps_its_span_and_hands_over(client, rig):
    """A sync change that leaves a locked cut past its recording's end: the lock keeps its camera and
    edges up to the recording's end, the rest is handed to a camera with picture, still locked, never
    black; on Update and on undo."""
    pid, cams = rig
    v = gen(client, pid)
    target = next(s for s in shots(v) if s["camera_id"] == cams[0] and s["start"] > 20)
    assert ops(client, pid, {"op": "lock", "start": target["start"], "end": target["end"]}).status_code == 200
    snap = client.get(url(pid)).json()["edit"]

    def shorten(p):
        rec = next(c for c in p.cameras if c.id == cams[0]).recordings[0]
        # offset -1: ends 3 s into the locked cut (its last half second is stop frames, never on screen)
        rec.duration_s = target["start"] + 1.0 + 3.0

    client.app.state.services.mutate(pid, shorten)

    def check(v):
        _no_black(v)
        locked = [s for s in shots(v) if s["locked"]]
        # the camera handed over to may carry on past the lock's end (only it has picture there): one shot, locked
        assert locked[0]["start"] == target["start"] and locked[-1]["end"] >= target["end"]
        assert locked[0]["camera_id"] == cams[0] and locked[0]["end"] == pytest.approx(target["start"] + 2.5)
        assert all(s["camera_id"] != cams[0] and s["cut"] == "handover" for s in locked[1:]) and len(locked) > 1

    v = gen(client, pid, keep_seed=True)
    check(v)
    v = ops(client, pid, _undo_restore(v["edit"], snap)).json()  # undo back to the edit made before the sync change
    check(v)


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
    # with two cameras both neighbours are on the other camera: the three are one shot now
    assert sh[2]["camera_id"] == sh[4]["camera_id"] == other
    n = shots(v)[2]
    assert (n["camera_id"], n["recording_id"], n["locked"]) == (other, f"{other}-r", True)
    assert "no_footage" not in n["flags"] and n["alive"] > 0
    assert (n["start"], n["end"]) == (sh[2]["start"], sh[4]["end"]) and len(shots(v)) == len(sh) - 2
    shares = {c["camera_id"]: c["actual"] for c in v["edit"]["stats"]["shares"]}
    assert sum(shares.values()) == pytest.approx(1.0, abs=0.02)


def test_set_camera_where_it_has_only_some_picture_hands_the_rest_over(client, rig):
    pid, cams = rig
    sh = shots(gen(client, pid))
    # long enough that the phone's part (from mid-shot + its half second of start-up frames) is over a beat:
    # a 3-beat shot would leave it a sliver, which the engine rightly gives to another camera instead
    s = next(x for x in sh if x["start"] > 60 and x["end"] - x["start"] > 3.5)
    mid = (s["start"] + s["end"]) / 2
    short = new_camera(client, pid, label="Phone")
    add_recording(client, pid, short, "short-r", offset=mid, duration=1000.0)  # starts mid-shot
    v = ops(client, pid, {"op": "set_camera", "t": s["start"] + 0.01, "camera_id": short}).json()
    _no_black(v)
    inside = [x for x in shots(v) if x["end"] > s["start"] and x["start"] < s["end"]]
    # the stretch before the phone starts goes to a camera with picture, part of the cut before when it is on it
    assert all(x["locked"] for x in inside) and inside[0]["start"] <= s["start"] and inside[-1]["end"] >= s["end"]
    assert inside[0]["camera_id"] != short  # no picture from the phone yet: another camera, not black
    assert inside[-1]["camera_id"] == short and inside[-1]["recording_id"] == "short-r"
    # from the phone's first good frame (its first half second is start-up frames)
    assert inside[-1]["start"] == pytest.approx(mid + 0.5) and inside[-1]["cut"] == "handover"
    first = sh[1]  # ends well before the phone starts
    v = ops(client, pid, {"op": "set_camera", "t": first["start"] + 0.01, "camera_id": short}).json()
    _no_black(v)
    m = next(x for x in shots(v) if x["start"] <= first["start"] < x["end"])
    assert m["camera_id"] != short and m["recording_id"] is not None and m["locked"]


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
        assert r.json() == {"error": "invalid_op", "index": 1, "detail": detail, "reason": None}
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
    from boothsync.api.edit_service import EditService
    from boothsync.edit.models import EditNote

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
    t0 = time.process_time()  # the engine's work on any thread: a busy Mac doesn't slow this clock
    v = gen(client, pid, reroll="all")
    dt = time.process_time() - t0
    assert dt < 3.0  # 0.2 on a quiet Mac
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
    assert saved == {"energy": 2, "plan": "club", "ratios": {cams[0]: 60, "ghost": 40}, "part_overrides": [],
                     "kind_overrides": {}, "song_overrides": [], "hero_drops": True, "strobe": False, "pace_from_energy": True, "role_rules": True}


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
    assert "flash" not in v["effects"]
    with_cam = [s for s in shots(v) if s["camera_id"]]
    assert with_cam and all([e["kind"] for e in s["effects"] if e["kind"] == "motion"] == ["motion"] for s in with_cam)
    assert not fx_events(v, "flash") and v["edit"]["effects_hash"]
    assert client.get(url(pid)).json()["effects"] == v["effects"]


def test_changing_effects_moves_only_effects(client, rig):
    pid, _ = rig
    before = gen(client, pid)
    r = patch_fx(client, pid, {"motion": {"on": True, "intensity": 100}})
    assert r.status_code == 200, r.text
    after = r.json()
    assert after["status"] == before["status"] == "ready"
    assert after["edit"]["inputs_hash"] == before["edit"]["inputs_hash"]
    assert after["edit"]["seed"] == before["edit"]["seed"]
    assert cut_of(after) == cut_of(before)  # camera and edges unchanged
    assert fx_events(after, "motion")[0]["amount"] == pytest.approx(2 * fx_events(before, "motion")[0]["amount"])
    assert client.get(f"/api/projects/{pid}").json()["effect_settings"]["motion"]["intensity"] == 100
    off = patch_fx(client, pid, {"motion": {"on": False, "intensity": 100}}).json()
    assert not fx_events(off, "motion")


def test_a_patch_naming_flash_is_ignored(client, rig):
    pid, _ = rig
    before = gen(client, pid)
    r = patch_fx(client, pid, {"flash": {"on": True, "intensity": 80}})
    assert r.status_code == 200 and "flash" not in r.json()["effects"] and not fx_events(r.json(), "flash")
    assert r.json()["effects"] == before["effects"]


def test_changing_effects_keeps_a_stale_edit_stale_and_without_an_edit_just_saves(client, rig):
    pid, cams = rig
    r = patch_fx(client, pid, {"motion": {"on": False, "intensity": 70}})
    assert r.status_code == 200 and r.json()["status"] == "none" and not r.json()["effects"]["motion"]["on"]
    gen(client, pid)
    client.app.state.services.mutate(
        pid, lambda p: p.sync.__setitem__(f"{cams[0]}-r", p.sync[f"{cams[0]}-r"].model_copy(update={"nudge_s": 0.2})))
    assert patch_fx(client, pid, {"motion": {"on": True, "intensity": 20}}).json()["status"] == "stale"


def test_effect_parts_replace_the_list_and_override_one_part(client, rig):
    pid, _ = rig
    gen(client, pid)
    v = patch_fx(client, pid, {"parts": [{"t": T33 + 1, "effects": {"motion": {"on": False, "intensity": 60}}}]}).json()
    assert v["effects"]["parts"][0]["t"] == T33 + 1
    assert fx_events(v, "motion") and len(fx_events(v, "motion")) < len(fx_events(patch_fx(client, pid, {"parts": []}).json(), "motion"))
    v = patch_fx(client, pid, {"parts": []}).json()
    assert v["effects"]["parts"] == []


@pytest.mark.parametrize("bad", [{"motion": {"on": True, "intensity": 101}}, {"motion": {"on": True, "intensity": -1}},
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
    r = patch_fx(client, pid, {"motion": {"on": False, "intensity": 50}}, headers=EVIL)
    assert r.status_code == 403 and r.json() == {"error": "forbidden_origin"}
    assert client.get(url(pid)).json() == before
    assert patch_fx(client, "nope", {}).status_code == 404


def test_effects_do_not_change_inputs_hash_or_staleness(client, rig):
    pid, _ = rig
    v = gen(client, pid)
    client.app.state.services.mutate(pid, lambda p: p.effect_settings.motion.__setattr__("on", False))
    w = client.get(url(pid)).json()
    assert w["status"] == "ready" and w["edit"]["inputs_hash"] == v["edit"]["inputs_hash"]
    assert fx_events(v, "motion") and not fx_events(w, "motion")  # re-placed on read


def test_a_moved_or_removed_drop_keeps_motion_on_a_stale_edit(client, rig):
    pid, _ = rig
    gen(client, pid)
    client.patch(f"/api/projects/{pid}/analysis/overrides", json={"ops": [{"op": "remove_drop", "t": T33}]})
    v = client.get(url(pid)).json()
    assert v["status"] == "stale" and fx_events(v, "motion") and not fx_events(v, "flash")


def test_locks_and_set_camera_keep_their_effects(client, rig):
    pid, cams = rig
    gen(client, pid)
    base = client.get(url(pid)).json()
    v = ops(client, pid, {"op": "lock", "start": 0, "end": 5}).json()
    assert fx_events(v) == fx_events(base) and fx_events(v)
    # a cut set to the camera it is already on (another camera would join it to its neighbours: one shot)
    k = next(k for k, s in enumerate(base["edit"]["shots"]) if k >= 3 and s["camera_id"] == cams[0])
    t = base["edit"]["shots"][k]["start"] + 0.01
    v2 = ops(client, pid, {"op": "set_camera", "t": t, "camera_id": cams[0]}).json()
    assert fx_events(v2) == fx_events(base)
    # the hash moves with the lock only: a locked cut keeps the direction it was placed with
    s3 = v2["edit"]["shots"][k]
    assert s3["locked"] and s3["zoom_dir"] in ("in", "out")
    assert all(s["zoom_dir"] is None for s in v2["edit"]["shots"] if not s["locked"] and s["motion"] is None)


def test_set_camera_on_a_shot_with_no_camera_gives_it_exactly_one_motion_event(client, rig):
    pid, cams = rig
    gen(client, pid)
    pdir = client.app.state.store.project_dir(pid)
    cur, _ = store_read(pdir)
    last = cur.shots[-1].model_copy(update={"camera_id": None, "recording_id": None, "flags": ["no_footage"]})
    store_save(pdir, cur.model_copy(update={"shots": [*cur.shots[:-1], last]}))
    v = client.get(url(pid)).json()  # viewed: the trailing shot with no camera is given one that has picture
    t = shots(v)[-1]["start"] + 0.01
    assert shots(v)[-1]["camera_id"] is not None and "no_footage" not in shots(v)[-1]["flags"]
    v = ops(client, pid, {"op": "set_camera", "t": t, "camera_id": cams[0]}).json()
    assert [e["kind"] for e in shots(v)[-1]["effects"]] == ["motion"]
    assert shots(client.get(url(pid)).json())[-1]["effects"] == shots(v)[-1]["effects"]


def test_restore_replaces_effects_whose_hash_does_not_match(client, rig):
    pid, _ = rig
    gen(client, pid)
    cur = client.get(url(pid)).json()["edit"]
    bad = Edit.model_validate(cur)
    bad.shots[0].effects.append(ShotEffect(kind="motion", start=0.0, end=0.1, amount=1.0))
    bad.effects_hash = "old"
    v = ops(client, pid, {"op": "restore", "edit": bad.model_dump(mode="json")}).json()
    assert all(e["amount"] != 1.0 for e in fx_events(v, "motion"))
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
    assert [e for s in shots(v) for e in s["effects"]] == [e.model_dump(mode="json") for s in cur.shots for e in s.effects]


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


def test_a_2c_project_json_loads_with_motion_defaulted_and_flash_dropped(client, rig):
    pid, _ = rig
    path = client.app.state.store.project_dir(pid) / "project.json"
    raw = json.loads(path.read_text())
    raw["effect_settings"] = old_effects_json()
    path.write_text(json.dumps(raw))
    p = client.app.state.store.load(pid)
    assert p.effect_settings.motion.on and p.effect_settings.motion.intensity == 50
    assert "flash" not in p.effect_settings.model_dump()
    assert p.effect_settings.parts == []  # the part held only removed kinds (punch_in, flash)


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
    assert fx.model_dump() == {"motion": {"on": True, "intensity": 50}, "parts": [], "kinds": {}, "songs": [],
                               "aim_at_dj": True, "pan_wides": True, "snap_on_drop": False, "beat_pulse": False,
                               "drop_in": "off", "keep_sharp": True}


# ------------------------------------------------------------------ shot ops and cut reasons (Phase 4b)

BP = 60 / 128  # the rig's beat: 512 beats from 0, the second song from beat 256 (120 s)
NBEATS = 512
BEATS = [round(k * BP, 4) for k in range(NBEATS)]  # as make_stored rounds them
SONG2 = 256 * BP


def nbeats(s):
    """Grid beats in [start, end)."""
    return sum(1 for b in BEATS if s["start"] - 1e-6 <= b < s["end"] - 1e-6)


def contiguous(sh):
    assert sh[0]["start"] == 0 and sh[-1]["end"] == pytest.approx(DUR)
    assert all(a["end"] == b["start"] and a["end"] > a["start"] for a, b in zip(sh, sh[1:]))


def on_beat(t):
    return any(abs(t - b) < 1e-6 for b in BEATS)


def pick(sh, lo=30, hi=100, min_beats=4):
    """Index of a shot inside [lo, hi) s whose own and next shot have at least `min_beats` beats."""
    return next(i for i, s in enumerate(sh[:-1]) if lo <= s["start"] and sh[i + 1]["end"] <= hi
                and nbeats(s) >= min_beats and nbeats(sh[i + 1]) >= min_beats)


def refused(r, index, reason):
    assert r.status_code == 400, r.text
    body = r.json()
    assert body["error"] == "invalid_op" and body["index"] == index and body["reason"] == reason, body


def test_set_length_moves_the_end_edge_to_a_beat_and_locks_both_neighbours(client, rig):
    pid, _ = rig
    sh = shots(gen(client, pid))
    i = pick(sh)
    s, nxt = sh[i], sh[i + 1]
    n = nbeats(s)
    v = ops(client, pid, {"op": "set_length", "t": s["start"] + 0.01, "beats": n + 1}).json()
    new = shots(v)
    contiguous(new)
    a, b = new[i], new[i + 1]
    assert a["start"] == s["start"] and nbeats(a) == n + 1 and on_beat(a["end"])
    assert b["end"] == nxt["end"] and nbeats(b) == nbeats(nxt) - 1
    assert a["locked"] and b["locked"] and a["cut"] == s["cut"] and (a["rate"], a["level"]) == (s["rate"], s["level"])
    assert (b["cut"], b["rate"], b["level"]) == ("hand", None, None)
    assert b["camera_id"] == nxt["camera_id"] and len(new) == len(sh)
    v = ops(client, pid, {"op": "set_length", "t": s["start"] + 0.01, "beats": 2}).json()
    assert nbeats(shots(v)[i]) == 2 and shots(v)[i + 1]["end"] == nxt["end"]
    contiguous(shots(v))
    # never a sliver by hand: a cut is at least 2 beats
    refused(ops(client, pid, {"op": "set_length", "t": s["start"] + 0.01, "beats": 1}), 0, "A cut is at least 2 beats.")


def _edge_at_song2(client, pid):
    """Make sure a cut lands on the second song's start; the index of the shot that ends there."""
    sh = shots(client.get(url(pid)).json())
    k = next((i for i, s in enumerate(sh) if s["start"] < SONG2 - 1e-6 < SONG2 + 1e-6 < s["end"]), None)
    if k is not None:
        sh = shots(ops(client, pid, {"op": "split", "t": SONG2}).json())
    return next(i for i, s in enumerate(sh) if abs(s["end"] - SONG2) < 1e-6)


def test_set_length_refusals_say_why_and_change_nothing(client, rig):
    pid, _ = rig
    gen(client, pid)
    i = _edge_at_song2(client, pid)
    before = client.get(url(pid)).json()["edit"]
    sh = before["shots"]
    last = sh[-1]
    refused(ops(client, pid, {"op": "set_length", "t": last["start"] + 0.01, "beats": 1}), 0, "That's the last cut.")
    s = sh[i]
    refused(ops(client, pid, {"op": "set_length", "t": s["start"] + 0.01, "beats": nbeats(s) + 1}),
            0, "A cut can't cross into the next song.")
    j = pick(sh)
    a, b = sh[j], sh[j + 1]
    refused(ops(client, pid, {"op": "set_length", "t": a["start"] + 0.01, "beats": nbeats(a) + nbeats(b)}),
            0, "The next cut would be shorter than 2 beats.")
    r = ops(client, pid, {"op": "set_length", "t": a["start"] + 0.01, "beats": 0})
    assert r.status_code == 400 and r.json()["error"] == "invalid_op"
    assert client.get(url(pid)).json()["edit"] == before


def test_shortening_onto_a_song_start_is_fine(client, rig):
    pid, _ = rig
    gen(client, pid)
    i = _edge_at_song2(client, pid)
    sh = shots(client.get(url(pid)).json())
    s = sh[i + 1]  # the second song's first shot
    v = ops(client, pid, {"op": "set_length", "t": s["start"] + 0.01, "beats": 2})
    assert v.status_code == 200 and shots(v.json())[i + 1]["end"] == pytest.approx(SONG2 + 2 * BP, abs=1e-3)


def test_move_edge_snaps_to_the_nearest_beat_and_keeps_both_neighbours(client, rig):
    pid, _ = rig
    sh = shots(gen(client, pid))
    i = pick(sh)
    a, b = sh[i], sh[i + 1]
    edge = b["start"]
    v = ops(client, pid, {"op": "move_edge", "t": edge + 0.1, "to": edge + BP * 1.2}).json()
    new = shots(v)
    contiguous(new)
    assert new[i + 1]["start"] == pytest.approx(edge + BP, abs=1e-3) and on_beat(new[i + 1]["start"])
    assert new[i]["locked"] and new[i + 1]["locked"] and new[i + 1]["cut"] == "hand"
    assert new[i + 1]["rate"] is None and new[i + 1]["level"] is None
    assert new[i]["cut"] == a["cut"] and len(new) == len(sh)


def test_move_edge_refusals(client, rig):
    pid, _ = rig
    gen(client, pid)
    i = _edge_at_song2(client, pid)
    before = client.get(url(pid)).json()["edit"]
    sh = before["shots"]
    refused(ops(client, pid, {"op": "move_edge", "t": SONG2, "to": SONG2 + BP}), 0, "A cut can't cross into the next song.")
    refused(ops(client, pid, {"op": "move_edge", "t": SONG2, "to": SONG2 - BP}), 0, "A cut can't cross into the next song.")
    j = pick(sh)
    a, b = sh[j], sh[j + 1]
    refused(ops(client, pid, {"op": "move_edge", "t": b["start"], "to": b["end"]}),
            0, "The next cut would be shorter than 2 beats.")
    refused(ops(client, pid, {"op": "move_edge", "t": b["start"], "to": a["start"]}),
            0, "The cut before would be shorter than 2 beats.")
    refused(ops(client, pid, {"op": "move_edge", "t": 0, "to": 3 * BP}), 0, "There's no cut there.")
    refused(ops(client, pid, {"op": "move_edge", "t": DUR, "to": DUR - 3 * BP}), 0, "There's no cut there.")
    mid = (a["start"] + a["end"]) / 2  # pick: a has at least 4 beats, so no edge within half a beat
    refused(ops(client, pid, {"op": "move_edge", "t": mid, "to": mid + BP}), 0, "There's no cut there.")
    refused(ops(client, pid, {"op": "move_edge", "t": b["start"], "to": DUR - 0.1}), 0, "There's no beat there.")
    after = client.get(url(pid)).json()["edit"]
    assert after == before  # nothing written
    assert after["shots"][i]["end"] == pytest.approx(SONG2)  # the song-start edge did not move
    assert [x["start"] for x in after["shots"]] == [x["start"] for x in sh]


def test_split_makes_two_locked_halves_on_a_beat(client, rig):
    pid, _ = rig
    sh = shots(gen(client, pid))
    i = pick(sh)
    s = sh[i]
    n = nbeats(s)
    t = s["start"] + (n // 2) * BP + 0.1
    v = ops(client, pid, {"op": "split", "t": t}).json()
    new = shots(v)
    contiguous(new)
    a, b = new[i], new[i + 1]
    # the part after the split goes to the other camera (the same camera never jumps), and with two cameras
    # that is the next cut's: it runs on into it, one shot
    assert len(new) == len(sh) and a["start"] == s["start"] and b["end"] == sh[i + 1]["end"]
    assert on_beat(b["start"]) and nbeats(a) == n // 2 and b["start"] == pytest.approx(s["start"] + (n // 2) * BP, abs=1e-3)
    assert a["locked"] and b["locked"] and a["cut"] == s["cut"]
    assert (b["cut"], b["rate"], b["level"]) == ("hand", None, None)
    assert a["camera_id"] == s["camera_id"] != b["camera_id"]
    for x in new:  # effects were placed again for the new shots
        assert all(x["start"] - 1e-6 <= e["start"] and e["end"] <= x["end"] + 1e-6 for e in x["effects"])


def test_split_refusals(client, rig):
    pid, _ = rig
    sh = shots(gen(client, pid))
    i = pick(sh)
    s = sh[i]
    ops(client, pid, {"op": "set_length", "t": s["start"] + 0.01, "beats": 3})
    before = client.get(url(pid)).json()["edit"]
    refused(ops(client, pid, {"op": "split", "t": s["start"] + 0.1}), 0, "Too short to split.")  # two halves of 2 beats
    nxt = before["shots"][i + 1]
    assert nbeats(nxt) >= 2
    refused(ops(client, pid, {"op": "split", "t": nxt["start"] + 0.05}), 0, "There's no beat there.")  # its own start
    refused(ops(client, pid, {"op": "split", "t": DUR - 0.5}), 0, "There's no beat there.")  # after the last beat
    assert client.get(url(pid)).json()["edit"] == before


def test_merge_next_absorbs_the_next_shot_and_keeps_its_camera(client, rig):
    pid, _ = rig
    sh = shots(gen(client, pid))
    i = pick(sh)
    a, b = sh[i], sh[i + 1]
    new = shots(ops(client, pid, {"op": "merge_next", "t": a["start"] + 0.01}).json())
    contiguous(new)
    # with two cameras the cut after the next is on the merged cut's camera: it joins too (the same camera never jumps)
    assert len(new) == len(sh) - 2
    m = new[i]
    assert (m["start"], m["end"], m["camera_id"], m["cut"]) == (a["start"], sh[i + 2]["end"], a["camera_id"], a["cut"])
    assert sh[i + 2]["camera_id"] == a["camera_id"]
    assert m["locked"] and new[i + 1] == {**sh[i + 3], "effects": new[i + 1]["effects"]}
    before = client.get(url(pid)).json()["edit"]
    refused(ops(client, pid, {"op": "merge_next", "t": DUR - 0.01}), 0, "That's the last cut.")
    assert client.get(url(pid)).json()["edit"] == before


def test_shot_ops_are_all_or_nothing_with_index_and_reason(client, rig):
    pid, _ = rig
    sh = shots(gen(client, pid))
    before = client.get(url(pid)).json()["edit"]
    i = pick(sh)
    r = ops(client, pid, {"op": "split", "t": sh[i]["start"] + 2 * BP + 0.01},
            {"op": "merge_next", "t": DUR - 0.01})
    refused(r, 1, "That's the last cut.")
    assert r.json()["detail"] == "That's the last cut."
    assert client.get(url(pid)).json()["edit"] == before
    r = ops(client, pid, {"op": "set_length", "t": 1.0, "beats": 1.5})
    assert r.status_code == 400 and r.json()["error"] == "invalid_op"


def test_rerolls_keep_hand_edited_cuts(client, rig):
    pid, _ = rig
    sh = shots(gen(client, pid))
    i = pick(sh)
    s = sh[i]
    new = shots(ops(client, pid, {"op": "split", "t": s["start"] + 2 * BP + 0.01}).json())
    halves = [(x["start"], x["end"], x["camera_id"], x["cut"]) for x in new[i:i + 2]]

    def kept(v):
        return [(x["start"], x["end"], x["camera_id"], x["cut"]) for x in shots(v) if x["locked"]]

    assert kept(gen(client, pid, reroll="all")) == halves
    assert kept(gen(client, pid, reroll={"start": s["start"] - 10, "end": s["end"] + 10})) == halves
    assert kept(gen(client, pid, keep_seed=True)) == halves


def test_generated_cuts_carry_rate_and_level(client, rig):
    pid, _ = rig
    sh = shots(gen(client, pid))
    beat = [x for x in sh if x["cut"] == "beat"]
    assert beat and all(x["level"] == "set" and isinstance(x["rate"], int) for x in beat)
    assert all(x["rate"] is None and x["level"] is None for x in sh if x["cut"] in ("start", "drop", "lock"))
    # a kick cut keeps a reason iff the rate placed it (a forced drop on a kick has none): both or neither
    assert all((x["rate"] is None) == (x["level"] is None) for x in sh if x["cut"] == "kick")
    client.patch(url(pid, "/settings"), json={"song_overrides": [{"t": 10.0, "rate": 4}]})
    sh = shots(client.get(url(pid)).json())
    assert {(x["level"], x["rate"]) for x in sh if x["cut"] == "beat" and x["end"] < SONG2 - 20} == {("song", 4)}


def test_an_edit_saved_before_cut_reasons_opens_ready_with_none(client, rig):
    pid, _ = rig
    gen(client, pid)
    path = edit_path(client.app.state.store.project_dir(pid))
    doc = json.loads(path.read_text())
    for s in doc["shots"]:
        s.pop("rate", None)
        s.pop("level", None)
    path.write_text(json.dumps(doc))
    v = client.get(url(pid)).json()
    assert v["status"] == "ready" and all(s["rate"] is None and s["level"] is None for s in shots(v))


def test_empty_or_reset_overrides_do_not_change_the_hash(client, rig):
    pid, cams = rig
    h0 = gen(client, pid)["edit"]["inputs_hash"]
    v = client.patch(url(pid, "/settings"), json={"kind_overrides": {"drop": {}, "breakdown": {"rate": None}}}).json()
    assert v["settings"]["kind_overrides"] == {} and v["edit"]["inputs_hash"] == h0 and v["status"] == "ready"
    v = client.patch(url(pid, "/settings"), json={"kind_overrides": {"drop": {"ratios": {"ghost": 100}}}}).json()
    assert v["settings"]["kind_overrides"] == {} and v["edit"]["inputs_hash"] == h0
    v = client.patch(url(pid, "/settings"), json={"kind_overrides": {}, "song_overrides": [{"t": 3.0, "ratios": {}}]}).json()
    assert v["settings"]["song_overrides"] == [{"t": 3.0, "rate": None, "ratios": None}]


def test_a_ramp_on_a_kind_that_is_not_a_build_is_invalid(client, rig):
    pid, _ = rig
    r = client.patch(url(pid, "/settings"), json={"kind_overrides": {"drop": {"ramp": [8, 2]}}})
    assert r.status_code == 400 and r.json()["error"] == "invalid_settings"
    assert "build" in r.json()["detail"]


def test_merge_next_refuses_to_remove_a_song_start(client, rig):
    pid, _ = rig
    gen(client, pid)
    i = _edge_at_song2(client, pid)
    before = client.get(url(pid)).json()["edit"]
    s = before["shots"][i]
    refused(ops(client, pid, {"op": "merge_next", "t": s["start"] + 0.01}), 0, "A cut can't cross into the next song.")
    assert client.get(url(pid)).json()["edit"] == before


def test_a_moved_start_takes_the_part_it_now_starts_in(client, rig):
    pid, _ = rig
    sh = shots(gen(client, pid))
    parts = client.get(f"/api/projects/{pid}/analysis").json()["parts"]
    # a build never holds a shot over its start, so one is made to: the cut before it takes the next one in
    p = next(p for p in parts[1:] if p["start"] < SONG2 - 10 and not any(d["t"] == p["start"] for d in
             client.get(f"/api/projects/{pid}/analysis").json()["drops"]))
    left = next(x for x in sh if abs(x["end"] - p["start"]) < 1e-6)
    assert ops(client, pid, {"op": "merge_next", "t": left["start"]}).status_code == 200
    new = shots(ops(client, pid, {"op": "split", "t": p["start"]}).json())
    right = next(x for x in new if abs(x["start"] - p["start"]) < 1e-3)
    assert right["part_id"] == p["id"] and right["cut"] == "hand"


def _phone_over(client, pid, start, end):
    """A camera whose only recording covers exactly [start, end]."""
    cam = new_camera(client, pid, label="Phone")
    add_recording(client, pid, cam, "phone-r", offset=start, duration=end - start)
    return cam


def test_the_left_neighbour_of_an_edge_op_gets_its_footage_refitted(client, rig):
    pid, _ = rig
    sh = shots(gen(client, pid))
    i = pick(sh)
    a = sh[i]
    # its last half second is stop frames: good picture to a's end + 0.01
    phone = _phone_over(client, pid, a["start"] - 1.0, a["end"] + 0.51)
    v = ops(client, pid, {"op": "set_camera", "t": a["start"] + 0.01, "camera_id": phone}).json()
    assert "no_footage" not in shots(v)[i]["flags"] and shots(v)[i]["recording_id"] == "phone-r"
    snap = client.get(url(pid)).json()["edit"]
    v = ops(client, pid, {"op": "set_length", "t": a["start"] + 0.01, "beats": nbeats(a) + 2}).json()
    _no_black(v)
    grown, after = shots(v)[i], shots(v)[i + 1]
    assert grown["camera_id"] == phone and grown["end"] == pytest.approx(a["end"] + 0.01)  # the phone's picture ends
    assert after["camera_id"] != phone and after["cut"] == "handover"
    ops(client, pid, {"op": "restore", "edit": snap})
    v = ops(client, pid, {"op": "move_edge", "t": a["end"], "to": a["end"] + 2 * BP}).json()
    _no_black(v)
    moved, after = shots(v)[i], shots(v)[i + 1]
    assert moved["camera_id"] == phone and moved["locked"] and moved["end"] == pytest.approx(a["end"] + 0.01)
    # the camera handed over to runs on into the next cut when that is on it too: one shot
    assert after["locked"] and after["cut"] == "handover" and after["end"] >= a["end"] + 2 * BP - 1e-3
    back = shots(ops(client, pid, {"op": "restore", "edit": snap}).json())[i]
    assert (back["end"], back["recording_id"]) == (a["end"], "phone-r")


def test_restore_after_an_edge_op_brings_back_the_shots_and_their_reasons(client, rig):
    pid, _ = rig
    first = gen(client, pid)["edit"]
    i = pick(first["shots"])
    s = first["shots"][i]
    ops(client, pid, {"op": "split", "t": s["start"] + 2 * BP + 0.01},
        {"op": "set_length", "t": s["start"] + 0.01, "beats": 1})
    v = ops(client, pid, {"op": "restore", "edit": first}).json()
    assert v["status"] == "ready"
    assert [(x["start"], x["end"], x["cut"], x["rate"], x["level"], x["locked"], x["camera_id"]) for x in shots(v)] == [
        (x["start"], x["end"], x["cut"], x["rate"], x["level"], x["locked"], x["camera_id"]) for x in first["shots"]]


def test_a_saved_non_build_ramp_loads_and_is_ignored(client, rig):
    pid, _ = rig
    gen(client, pid)
    from boothsync.project.models import KindOverride
    client.app.state.services.mutate(pid, lambda p: p.edit_settings.kind_overrides.__setitem__(
        "drop", KindOverride(ramp=(8, 2))))
    v = client.get(url(pid))
    assert v.status_code == 200 and v.json()["settings"]["kind_overrides"] == {}
    assert client.get(f"/api/projects/{pid}").status_code == 200
    assert gen(client, pid)["status"] == "ready"


def test_a_saved_project_with_flash_settings_and_flash_events_opens_and_is_re_placed(client, rig):
    pid, _ = rig
    v = gen(client, pid)
    d = client.app.state.store.project_dir(pid)
    raw = json.loads((d / "project.json").read_text())
    m = {"on": True, "intensity": 50}
    raw["effect_settings"] = {"motion": m, "flash": {"on": True, "intensity": 80},
                              "parts": [{"t": T33 + 1, "effects": {"motion": m, "flash": {"on": False, "intensity": 80}}}]}
    (d / "project.json").write_text(json.dumps(raw))
    path = edit_path(d)
    e = json.loads(path.read_text())
    for s in e["shots"]:
        s["effects"].append({"kind": "flash", "start": s["start"], "end": s["start"] + 0.1, "amount": 0.8, "decay_s": 0.1})
    e["effects_hash"] = "effects-v4-hash"
    path.write_text(json.dumps(e))
    w = client.get(url(pid))
    assert w.status_code == 200 and w.json()["warning"] is None, w.text
    w = w.json()
    assert w["status"] == "ready" and cut_of(w) == cut_of(v)
    assert "flash" not in w["effects"] and [p["t"] for p in w["effects"]["parts"]] == [T33 + 1]
    assert not fx_events(w, "flash") and w["edit"]["effects_hash"] != "effects-v4-hash"


# ---------------------------------------------------------------- Phase 4c: the Motion ladder

def _mid(s):
    return (s["start"] + s["end"]) / 2


def test_set_motion_locks_the_cut_and_re_places_its_motion(client, rig):
    pid, _ = rig
    sh = shots(gen(client, pid))
    i = next(k for k, s in enumerate(sh) if s["camera_id"] and not s["locked"] and k > 2)
    before = sh[i]
    r = ops(client, pid, {"op": "set_motion", "t": _mid(before), "motion": {"on": True, "intensity": 100}})
    assert r.status_code == 200, r.text
    n = shots(r.json())[i]
    assert n["locked"] and n["motion"] == {"on": True, "intensity": 100}
    # a cut's own Motion takes its part's factor, as every level does
    assert len(n["effects"]) >= 1 and n["effects"][0]["amount"] == pytest.approx(0.12 * before["effects"][0]["amount"] / 0.06)
    assert (n["start"], n["end"], n["camera_id"]) == (before["start"], before["end"], before["camera_id"])
    assert shots(client.get(url(pid)).json())[i] == n
    off = shots(ops(client, pid, {"op": "set_motion", "t": _mid(before),
                                  "motion": {"on": False, "intensity": 100}}).json())[i]
    assert off["effects"] == [] and off["locked"]
    cleared = shots(ops(client, pid, {"op": "set_motion", "t": _mid(before), "motion": None}).json())[i]
    assert cleared["motion"] is None and cleared["locked"] and cleared["effects"]  # it was locked: stays locked
    # clearing a Motion on a cut that was never locked leaves it unlocked
    j = next(k for k, s in enumerate(sh) if s["camera_id"] and not s["locked"] and k > i)
    again = shots(ops(client, pid, {"op": "set_motion", "t": _mid(sh[j]), "motion": None}).json())[j]
    assert again["motion"] is None and not again["locked"]
    assert cleared["effects"][0]["amount"] == pytest.approx(before["effects"][0]["amount"])


def test_set_motion_survives_rerolls_and_restore_round_trips_it(client, rig):
    pid, _ = rig
    first = gen(client, pid)["edit"]
    s = first["shots"][3]
    mine = {"on": True, "intensity": 35}
    after = ops(client, pid, {"op": "set_motion", "t": _mid(s), "motion": mine}).json()["edit"]

    def kept(v):
        return [(x["start"], x["end"], x["motion"]) for x in shots(v) if x["locked"]]

    want = [(s["start"], s["end"], mine)]
    assert kept(gen(client, pid, reroll="all")) == want
    assert kept(gen(client, pid, keep_seed=True)) == want
    assert kept(gen(client, pid, reroll={"start": s["start"] - 5, "end": s["end"] + 5})) == want
    assert kept(client.patch(url(pid, "/settings"), json={"energy": 2}).json()) == want
    undone = ops(client, pid, {"op": "restore", "edit": first}).json()
    assert all(x["motion"] is None for x in shots(undone)) and not any(x["locked"] for x in shots(undone))
    redone = ops(client, pid, {"op": "restore", "edit": after}).json()
    assert shots(redone)[3]["motion"] == mine and shots(redone)[3]["locked"]


def test_set_motion_refusals_are_all_or_nothing(client, rig):
    pid, _ = rig
    gen(client, pid)
    before = client.get(url(pid)).json()["edit"]
    good = {"op": "set_motion", "t": 1.0, "motion": {"on": False, "intensity": 50}}
    r = ops(client, pid, good, {"op": "set_motion", "t": DUR + 50, "motion": None})
    refused(r, 1, "There's no cut there.")
    assert client.get(url(pid)).json()["edit"] == before
    for bad in ({"op": "set_motion", "t": 1.0}, {"op": "set_motion", "t": 1.0, "motion": {"on": True, "intensity": 101}}):
        r = ops(client, pid, bad)
        assert r.status_code == 400 and r.json()["error"] == "invalid_op", bad
    assert client.get(url(pid)).json()["edit"] == before


def test_an_edit_saved_without_shot_motion_opens_with_none(client, rig):
    pid, _ = rig
    gen(client, pid)
    path = edit_path(client.app.state.store.project_dir(pid))
    doc = json.loads(path.read_text())
    for s in doc["shots"]:
        s.pop("motion", None)
    path.write_text(json.dumps(doc))
    v = client.get(url(pid)).json()
    assert v["status"] == "ready" and all(s["motion"] is None for s in shots(v))


def test_effect_kinds_and_songs_round_trip_replace_whole_and_re_place(client, rig):
    pid, _ = rig
    before = gen(client, pid)
    assert before["effects"]["kinds"] == {} and before["effects"]["songs"] == []
    v = patch_fx(client, pid, {"kinds": {"drop": {"on": True, "intensity": 100}, "groove": {"on": False, "intensity": 50}}}).json()
    assert v["effects"]["kinds"] == {"drop": {"on": True, "intensity": 100}, "groove": {"on": False, "intensity": 50}}
    assert v["effects"]["motion"] == before["effects"]["motion"] and cut_of(v) == cut_of(before)
    assert v["edit"]["effects_hash"] != before["edit"]["effects_hash"]
    v = patch_fx(client, pid, {"kinds": {"build": {"on": True, "intensity": 20}}}).json()
    assert v["effects"]["kinds"] == {"build": {"on": True, "intensity": 20}}  # the dict is replaced
    songs = [{"t": 1.0, "motion": {"on": False, "intensity": 50}}]
    v = patch_fx(client, pid, {"kinds": {}, "songs": songs}).json()
    assert v["effects"]["songs"] == songs and v["effects"]["kinds"] == {}
    assert len(fx_events(v, "motion")) < len(fx_events(before, "motion"))  # the first song is off
    v = patch_fx(client, pid, {"songs": []}).json()
    assert v["effects"]["songs"] == [] and fx_events(v, "motion") == fx_events(before, "motion")
    assert client.get(f"/api/projects/{pid}").json()["effect_settings"]["songs"] == []


@pytest.mark.parametrize("bad", [{"kinds": {"chorus": {"on": True, "intensity": 50}}}, {"kinds": []},
                                 {"songs": [{"t": 1.0}]}, {"songs": [{"t": 1.0, "motion": {"on": True, "intensity": 200}}]}])
def test_invalid_kinds_or_songs_are_400_and_change_nothing(client, rig, bad):
    pid, _ = rig
    before = gen(client, pid)
    r = patch_fx(client, pid, bad)
    assert r.status_code == 400 and r.json()["error"] == "invalid_body", r.text
    assert client.get(url(pid)).json() == before


def test_changing_the_edit_reads_the_kept_song_map_and_never_changes_it(client, rig, monkeypatch):
    """Working the song map out takes about half a second on a two-hour set; every edit request did it
    twice. They share the one `Services.effective` keeps, so none of them may write to it."""
    from boothsync.analysis.effective import effective_analysis
    from boothsync.api import services as services_mod

    pid, cams = rig
    gen(client, pid)
    calls = []

    def counted(*a, **k):
        calls.append(1)
        return effective_analysis(*a, **k)

    monkeypatch.setattr(services_mod, "effective_analysis", counted)
    r = client.patch(url(pid, "/effects"), json={"motion": {"on": True, "intensity": 80}})
    assert r.status_code == 200, r.text
    assert ops(client, pid, {"op": "lock", "start": 0, "end": 10}, {"op": "set_camera", "t": 20, "camera_id": cams[1]}).status_code == 200
    assert client.patch(url(pid, "/settings"), json={"energy": 2}).status_code == 200
    gen(client, pid, reroll="all")
    client.get(url(pid))
    assert calls == []
    svc = client.app.state.services
    p, stored = svc.load(pid), svc.stored_analysis(pid)
    kept = svc.effective(pid, stored, p.analysis_overrides, p.tracklist)
    assert calls == [] and kept.model_dump() == effective_analysis(stored, p.analysis_overrides, p.tracklist).model_dump()


@pytest.mark.parametrize("no, status, code", [(errno.ENOSPC, 507, "disk_full"), (errno.EROFS, 403, "read_only")])
def test_a_disk_that_refuses_the_cuts_is_said(client, rig, monkeypatch, no, status, code):
    pid, _ = rig
    before = gen(client, pid)

    def refuse(*_a):
        raise OSError(no, os.strerror(no))

    monkeypatch.setattr("boothsync.edit.store.save_edit", refuse)
    s = shots(before)[1]
    r = client.patch(url(pid, "/shots"), json={"ops": [{"op": "lock", "start": s["start"], "end": s["end"]}]})
    assert (r.status_code, r.json()["error"]) == (status, code)
    assert "disk" in r.json()["detail"]


def test_a_camera_that_filmed_only_after_the_music_makes_no_frozen_edit(client, media, fake):
    pid = with_master(client, media[0])
    wait_status(client, pid, "ready")
    cam = new_camera(client, pid, label="Wide")
    add_recording(client, pid, cam, f"{cam}-r", offset=100000.0)
    assert client.get(url(pid)).json()["blocked_reason"] == "no_synced_camera"
    r = client.post(url(pid, "/generate"), json={})
    assert (r.status_code, r.json()["error"]) == (409, "no_synced_camera")
