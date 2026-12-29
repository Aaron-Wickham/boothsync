"""A clip's own edit through the edit service: copy from the set, span and framing ops, isolation from the set."""
from __future__ import annotations

import pytest

from boothsync.edit.store import clip_edit_path, edit_path, read_edit

from test_analysis_effective import bar_t
from test_api_edit import add_recording, rig  # noqa: F401  (fixture)
from test_api import client, media, new_camera  # noqa: F401
from test_api_analysis import fake  # noqa: F401

BEAT = 60 / 128


def url(pid, cid, tail=""):
    return f"/api/projects/{pid}/clips/{cid}/edit{tail}"


def set_url(pid, tail=""):
    return f"/api/projects/{pid}/edit{tail}"


def add_clip(client, pid, op):
    r = client.patch(f"/api/projects/{pid}/clips", json={"ops": [op]})
    assert r.status_code == 200, r.text
    return r.json()["added"]


@pytest.fixture
def clip(client, rig, monkeypatch):
    """The rig plus a drop clip: 2 bars before the drop at bar 33 to 16 bars after (33.75 s), whatever the
    music would pick (test_clips has that)."""
    monkeypatch.setattr("boothsync.clips.drop_clip_bars", lambda a, drop: (2, 16))
    pid, cams = rig
    return pid, cams, add_clip(client, pid, {"op": "add_drop", "t": bar_t(33)})


def gen(client, pid, cid=None, **body):
    r = client.post(url(pid, cid, "/generate") if cid else set_url(pid, "/generate"), json=body)
    assert r.status_code == 200, r.text
    return r.json()


def ops(client, pid, cid, *items):
    return client.patch(url(pid, cid, "/shots") if cid else set_url(pid, "/shots"), json={"ops": list(items)})


def ok(r):
    assert r.status_code == 200, r.text
    return r.json()


def refused(r, reason):
    assert r.status_code == 400, r.text
    assert r.json()["error"] == "invalid_op" and r.json()["reason"] == reason, r.json()


def pdir(client, pid):
    return client.app.state.store.project_dir(pid)


def project_clip(client, pid, cid):
    return next(c for c in client.get(f"/api/projects/{pid}").json()["clips"] if c["id"] == cid)


def contiguous(sh, start, end):
    assert sh[0]["start"] == pytest.approx(start) and sh[-1]["end"] == pytest.approx(end)
    assert all(a["end"] == b["start"] for a, b in zip(sh, sh[1:]))


def at(sh, t):
    return next(s for s in sh if s["start"] <= t < s["end"])


def test_view_before_making_is_none_with_the_clip(client, clip):
    pid, _, cid = clip
    v = ok(client.get(url(pid, cid)))
    assert v["status"] == "none" and v["edit"] is None
    assert v["clip"] == {"id": cid, "start": pytest.approx(bar_t(31)), "end": pytest.approx(bar_t(49)),
                         "seconds": pytest.approx(33.75), "in_range": True}
    assert v["settings"] == ok(client.get(set_url(pid)))["settings"]


def test_unknown_clip_is_404(client, clip):
    pid, _, _ = clip
    for r in (client.get(url(pid, "0123456789ab")), client.post(url(pid, "0123456789ab", "/generate"), json={}),
              client.patch(url(pid, "0123456789ab", "/settings"), json={"energy": 2}),
              client.patch(url(pid, "0123456789ab", "/effects"), json={}),
              ops(client, pid, "0123456789ab", {"op": "split", "t": 60})):
        assert r.status_code == 404 and r.json()["error"] == "unknown_clip", r.text


def test_open_copies_set_cuts(client, clip):
    pid, _, cid = clip
    whole = gen(client, pid)["edit"]["shots"]
    v = gen(client, pid, cid, copy=True)
    assert v["status"] == "ready"
    assert all(n["code"] != "fresh_not_copied" for n in v["edit"]["notes"])
    sh = v["edit"]["shots"]
    t0, t1 = bar_t(31), bar_t(49)
    contiguous(sh, t0, t1)
    inside = [s for s in whole if s["end"] > t0 and s["start"] < t1]
    # every cut inside the clip is the set's, with the set's camera on either side
    set_edges = {s["start"] for s in whole}
    assert all(s["start"] in set_edges for s in sh[1:])
    for s in sh:
        mid = (s["start"] + s["end"]) / 2
        assert s["camera_id"] == at(inside, mid)["camera_id"] and s["locked"] == at(inside, mid)["locked"]
    assert len(sh) >= len(inside) - 2  # only a sliver at either end may be merged away
    # the clip's settings are now its own, copied from the project's
    c = project_clip(client, pid, cid)
    assert c["edit_settings"] == client.get(f"/api/projects/{pid}").json()["edit_settings"]
    assert c["effect_settings"] is not None
    assert ok(client.get(url(pid, cid)))["edit"] == v["edit"]


def test_copy_without_a_current_set_edit_is_fresh_with_a_note(client, clip):
    pid, _, cid = clip
    v = gen(client, pid, cid, copy=True)
    assert v["status"] == "ready"
    assert {"code": "fresh_not_copied", "text": "Your full set has no cuts here yet, so these cuts are fresh.",
            "camera_id": None} in v["edit"]["notes"]
    contiguous(v["edit"]["shots"], bar_t(31), bar_t(49))


def test_clip_ops_never_touch_set(client, clip):
    pid, cams, cid = clip
    gen(client, pid)
    set_file = edit_path(pdir(client, pid))
    before = set_file.read_bytes()
    gen(client, pid, cid, copy=True)
    gen(client, pid, cid)
    ok(client.patch(url(pid, cid, "/settings"), json={"energy": 2}))
    ok(client.patch(url(pid, cid, "/effects"), json={"motion": {"on": True, "intensity": 80}}))
    sh = ok(client.get(url(pid, cid)))["edit"]["shots"]
    s = max(sh, key=lambda s: s["end"] - s["start"])
    mid = (s["start"] + s["end"]) / 2
    ok(ops(client, pid, cid, {"op": "split", "t": mid}))
    ok(ops(client, pid, cid, {"op": "set_camera", "t": bar_t(40), "camera_id": cams[1]}))
    ok(ops(client, pid, cid, {"op": "set_motion", "t": bar_t(40), "motion": {"on": False, "intensity": 0}}))
    ok(ops(client, pid, cid, {"op": "set_framing", "t": bar_t(40), "framing": {"mode": "fixed", "x": 0.3}}))
    ok(ops(client, pid, cid, {"op": "set_span", "start": bar_t(31), "end": bar_t(45)}))
    assert set_file.read_bytes() == before
    assert client.get(f"/api/projects/{pid}").json()["edit_settings"]["energy"] == 1
    # and the reverse: set ops leave the clip's file alone
    clip_file = clip_edit_path(pdir(client, pid), cid)
    mine = clip_file.read_bytes()
    gen(client, pid)
    ok(client.patch(set_url(pid, "/settings"), json={"energy": 0.5}))
    ok(client.patch(set_url(pid, "/effects"), json={"motion": {"on": True, "intensity": 20}}))
    ok(ops(client, pid, None, {"op": "set_camera", "t": bar_t(40), "camera_id": cams[0]}))
    ok(ops(client, pid, None, {"op": "lock", "start": 0, "end": 10}))
    ok(client.get(url(pid, cid)))
    assert clip_file.read_bytes() == mine


def test_set_span_snaps_and_limits(client, clip):
    pid, _, cid = clip
    gen(client, pid, cid)
    t0 = bar_t(31)
    v = ok(ops(client, pid, cid, {"op": "set_span", "start": t0 + 0.1, "end": t0 + 20.1}))
    assert v["clip"]["start"] == pytest.approx(t0) and v["clip"]["end"] == pytest.approx(t0 + 43 * BEAT)
    contiguous(v["edit"]["shots"], t0, t0 + 43 * BEAT)
    c = project_clip(client, pid, cid)
    assert (c["start"], c["end"]) == (pytest.approx(t0), pytest.approx(t0 + 43 * BEAT))
    assert v["status"] == "ready"
    refused(ops(client, pid, cid, {"op": "set_span", "start": t0, "end": t0 + 14}), "A clip is 15 to 60 seconds.")
    refused(ops(client, pid, cid, {"op": "set_span", "start": t0, "end": t0 + 61}), "A clip is 15 to 60 seconds.")
    assert project_clip(client, pid, cid)["end"] == pytest.approx(t0 + 43 * BEAT)  # nothing changed


def test_a_stored_long_clip_may_shorten_toward_the_range(client, rig):
    pid, _ = rig
    cid = add_clip(client, pid, {"op": "add_span", "start": bar_t(10), "end": bar_t(10) + 80})
    c = project_clip(client, pid, cid)
    assert c["end"] - c["start"] > 70
    v = gen(client, pid, cid)
    assert v["clip"]["in_range"] is False
    v = ok(ops(client, pid, cid, {"op": "set_span", "start": c["start"], "end": c["start"] + 70}))
    assert v["clip"]["seconds"] == pytest.approx(70, abs=BEAT)
    contiguous(v["edit"]["shots"], c["start"], v["clip"]["end"])
    refused(ops(client, pid, cid, {"op": "set_span", "start": c["start"], "end": c["start"] + 72}),
            "A clip is 15 to 60 seconds.")
    refused(ops(client, pid, cid, {"op": "set_span", "start": c["start"], "end": c["start"] + 10}),
            "A clip is 15 to 60 seconds.")


def test_set_span_lengthens_from_the_set_when_it_is_current(client, clip):
    pid, _, cid = clip
    whole = gen(client, pid)["edit"]["shots"]
    gen(client, pid, cid, copy=True)
    t0, t1 = bar_t(29), bar_t(51)
    v = ok(ops(client, pid, cid, {"op": "set_span", "start": t0, "end": t1}))
    sh = v["edit"]["shots"]
    contiguous(sh, t0, t1)
    # the set's cuts, plus the clip's old ends (its kept shots keep their edges)
    edges = {s["start"] for s in whole} | {bar_t(31), bar_t(49)}
    assert all(s["start"] in edges for s in sh[1:])
    for s in sh:
        if s["start"] >= bar_t(49) or s["end"] <= bar_t(31):  # added time: the set's cameras
            assert s["camera_id"] == at(whole, (s["start"] + s["end"]) / 2)["camera_id"]
    assert v["status"] == "ready"


def test_set_span_lengthens_with_fresh_cuts_without_a_set_edit(client, clip):
    pid, _, cid = clip
    first = gen(client, pid, cid)["edit"]["shots"]
    t0, t1 = bar_t(29), bar_t(51)
    v = ok(ops(client, pid, cid, {"op": "set_span", "start": t0, "end": t1}))
    sh = v["edit"]["shots"]
    contiguous(sh, t0, t1)
    inner = {(s["start"], s["end"]) for s in first[1:-1]}
    assert inner <= {(s["start"], s["end"]) for s in sh}  # the old cuts inside are kept
    assert not edit_path(pdir(client, pid)).exists()


def test_set_span_shorten_then_restore(client, clip):
    pid, _, cid = clip
    gen(client, pid, cid)
    sh = ok(client.get(url(pid, cid)))["edit"]["shots"]
    last = sh[-1]
    before = ok(ops(client, pid, cid, {"op": "lock", "start": last["start"], "end": last["end"]}))
    t0, t1 = bar_t(31), bar_t(49)
    n = len(before["edit"]["shots"])
    v = ok(ops(client, pid, cid, {"op": "set_span", "start": t0, "end": bar_t(41)}))
    assert v["clip"]["end"] == pytest.approx(bar_t(41))
    assert {"code": "cut_dropped", "text": f"Cut {n} was set by hand and is now outside the clip. Undo to keep it.",
            "camera_id": None} in v["edit"]["notes"]
    cur, snap = v["edit"], before["edit"]
    undo = {**cur, **{k: snap[k] for k in ("shots", "settings", "seed", "inputs_hash")}}
    v = ok(ops(client, pid, cid, {"op": "restore", "edit": undo}))
    assert v["clip"]["start"] == pytest.approx(t0) and v["clip"]["end"] == pytest.approx(t1)
    assert v["edit"]["shots"] == snap["shots"] and v["status"] == "ready"
    c = project_clip(client, pid, cid)
    assert (c["start"], c["end"]) == (pytest.approx(t0), pytest.approx(t1))


def test_set_framing_locks(client, clip):
    pid, _, cid = clip
    gen(client, pid, cid)
    sh = ok(client.get(url(pid, cid)))["edit"]["shots"]
    s = next(s for s in sh if not s["locked"])
    mid = (s["start"] + s["end"]) / 2
    v = ok(ops(client, pid, cid, {"op": "set_framing", "t": mid, "framing": {"mode": "follow", "x": 0.4}}))
    got = at(v["edit"]["shots"], mid)
    assert got["locked"] and got["framing"] == {"mode": "follow", "x": 0.4}
    v = ok(ops(client, pid, cid, {"op": "set_framing", "t": mid, "framing": None}))
    assert at(v["edit"]["shots"], mid)["framing"] is None
    r = ops(client, pid, cid, {"op": "set_framing", "t": bar_t(60), "framing": None})
    assert r.status_code == 400 and r.json()["error"] == "invalid_op"


def test_clip_stale_when_inside_changes(client, clip):
    pid, _, cid = clip
    gen(client, pid, cid)
    ov = f"/api/projects/{pid}/analysis/overrides"
    r = client.patch(ov, json={"ops": [{"op": "add_drop", "t": bar_t(100)}]})
    assert r.status_code == 200, r.text
    assert ok(client.get(url(pid, cid)))["status"] == "ready"
    r = client.patch(ov, json={"ops": [{"op": "move_drop", "t": bar_t(33), "to": bar_t(35)}]})
    assert r.status_code == 200, r.text
    assert ok(client.get(url(pid, cid)))["status"] == "stale"


def test_removing_an_earlier_drop_leaves_a_later_clip_current(client, clip):
    """Drop ids are list places (d1, d2...): removing an earlier drop renumbers the later ones, which
    must not stale a clip whose own stretch did not change."""
    pid, _, cid = clip
    ov = f"/api/projects/{pid}/analysis/overrides"
    assert client.patch(ov, json={"ops": [{"op": "add_drop", "t": bar_t(9)}]}).status_code == 200
    gen(client, pid, cid)
    before = {d["t"]: d["id"] for d in client.get(f"/api/projects/{pid}/analysis").json()["drops"]}
    r = client.patch(ov, json={"ops": [{"op": "remove_drop", "t": bar_t(9)}]})
    assert r.status_code == 200, r.text
    after = {d["t"]: d["id"] for d in client.get(f"/api/projects/{pid}/analysis").json()["drops"]}
    drop = next(t for t in after if abs(t - bar_t(33)) < 1e-6)
    assert after[drop] != before[drop]  # the clip's drop was renumbered
    assert ok(client.get(url(pid, cid)))["status"] == "ready"
    listed = next(x for x in ok(client.get(f"/api/projects/{pid}/clips"))["clips"] if x["id"] == cid)
    assert listed["stale"] is False


@pytest.mark.parametrize("which", [0, 1], ids=["before the people checks", "before the ids left"])
def test_an_edit_saved_with_the_legacy_hash_reads_current_and_is_upgraded(client, clip, which):
    """An edit saved by an earlier BoothSync is not stale; viewing it saves it with the new hash."""
    from boothsync.edit.store import save_edit

    pid, _, cid = clip
    gen(client, pid, cid)
    c = client.app.state.edit.context(pid, cid)
    assert c.legacy[which] != c.hash
    edit, _ = read_edit(pdir(client, pid), cid)
    save_edit(pdir(client, pid), edit.model_copy(update={"inputs_hash": c.legacy[which]}), cid)
    assert ok(client.get(url(pid, cid)))["status"] == "ready"  # viewing it saves the new hash
    assert read_edit(pdir(client, pid), cid)[0].inputs_hash == c.hash
    save_edit(pdir(client, pid), edit.model_copy(update={"inputs_hash": c.legacy[which]}), cid)
    listed = next(x for x in ok(client.get(f"/api/projects/{pid}/clips"))["clips"] if x["id"] == cid)
    assert listed["stale"] is False  # so does listing it, before any drop is removed
    assert read_edit(pdir(client, pid), cid)[0].inputs_hash == c.hash


def test_set_span_rejected_on_set(client, clip):
    pid, _, _ = clip
    gen(client, pid)
    for op in ({"op": "set_span", "start": bar_t(31), "end": bar_t(45)},
               {"op": "set_framing", "t": bar_t(40), "framing": None}):
        r = ops(client, pid, None, op)
        assert r.status_code == 400 and r.json()["error"] == "invalid_op" and r.json()["index"] == 0, r.text


def test_copy_is_only_for_a_clip(client, clip):
    pid, _, _ = clip
    r = client.post(set_url(pid, "/generate"), json={"copy": True})
    assert r.status_code == 400 and r.json()["error"] == "invalid_body"


def test_a_stretched_shot_is_refitted_and_flagged_when_it_loses_picture(client, clip):
    """A copied or trimmed shot that now runs past its recording (a sliver merged into it) is
    flagged no_footage with no alive, never left looking covered; a moved start takes its part."""
    from boothsync.api import clip_edit_ops

    pid, _, cid = clip
    gen(client, pid, cid)
    es = client.app.state.edit
    c = es.context(pid, cid)
    s = c.span[0]
    phone = new_camera(client, pid, label="Phone")
    add_recording(client, pid, phone, "phone-r", offset=s, duration=8 * BEAT)
    c = es.context(pid, cid)
    tracks = es._tracks(c)
    by_cam = {t.camera_id: t for t in tracks}
    edit, _ = read_edit(pdir(client, pid), cid)
    shot = edit.shots[0].model_copy(update={"camera_id": phone, "recording_id": "phone-r", "end": s + 8 * BEAT})
    fitted = clip_edit_ops.fit_footage(shot, s, s + 8 * BEAT, c, by_cam)
    assert "no_footage" not in fitted.flags and fitted.recording_id == "phone-r"
    stretched = shot.model_copy(update={"end": s + 16 * BEAT})
    (out,) = clip_edit_ops.refit_changed([stretched], [shot], c, by_cam)
    assert "no_footage" in out.flags and out.alive == 0 and out.locked == shot.locked
    moved = shot.model_copy(update={"start": bar_t(41), "end": bar_t(42), "part_id": "stale"})
    (out,) = clip_edit_ops.refit_changed([moved], [shot], c, by_cam)
    assert out.part_id != "stale"


def move_in_bank(client, pid, moved):
    """Remove the clip, then bring it back moved: a restore keeps a present clip's own span, so a clip
    moves in the bank only by coming back (its edit file comes back with it)."""
    for op in ({"op": "remove", "id": moved["id"]}, {"op": "restore", "clips": [moved]}):
        r = client.patch(f"/api/projects/{pid}/clips", json={"ops": [op]})
        assert r.status_code == 200, r.text


def test_a_clip_moved_in_the_bank_is_stale_and_only_restore_or_set_span_apply(client, clip):
    pid, _, cid = clip
    gen(client, pid, cid)
    c = project_clip(client, pid, cid)
    move_in_bank(client, pid, {**c, "start": bar_t(32)})
    assert ok(client.get(url(pid, cid)))["status"] == "stale"
    r = ops(client, pid, cid, {"op": "split", "t": bar_t(40)})
    assert r.status_code == 409 and r.json()["error"] == "edit_stale"
    v = ok(ops(client, pid, cid, {"op": "set_span", "start": bar_t(32), "end": bar_t(49)}))
    contiguous(v["edit"]["shots"], bar_t(32), bar_t(49))
    assert v["status"] == "stale"  # made for another range: Update edit makes it current
    assert gen(client, pid, cid, keep_seed=True)["status"] == "ready"


def codes(v, code):
    return [n for n in v["edit"]["notes"] if n["code"] == code]


def test_cut_dropped_notes_last_only_for_the_op_that_made_them(client, clip):
    pid, _, cid = clip
    sh = gen(client, pid, cid)["edit"]["shots"]
    ok(ops(client, pid, cid, {"op": "lock", "start": sh[-1]["start"], "end": sh[-1]["end"]}))
    v = ok(ops(client, pid, cid, {"op": "set_span", "start": bar_t(31), "end": bar_t(41)}))
    assert len(codes(v, "cut_dropped")) == 1
    s = max(v["edit"]["shots"], key=lambda s: s["end"] - s["start"])
    v = ok(ops(client, pid, cid, {"op": "split", "t": (s["start"] + s["end"]) / 2}))
    assert codes(v, "cut_dropped") == []  # its cut number no longer names the right cut
    v = ok(ops(client, pid, cid, {"op": "lock", "start": bar_t(40), "end": bar_t(41)},
              {"op": "set_span", "start": bar_t(31), "end": bar_t(39)},
              {"op": "set_span", "start": bar_t(31), "end": bar_t(40)}))
    assert codes(v, "cut_dropped") == []  # a later op in the same batch drops it too


def test_fresh_note_goes_when_a_later_set_span_copies_the_set(client, clip):
    pid, _, cid = clip
    v = gen(client, pid, cid, copy=True)
    assert len(codes(v, "fresh_not_copied")) == 1
    v = ok(ops(client, pid, cid, {"op": "set_span", "start": bar_t(31), "end": bar_t(45)}))
    assert len(codes(v, "fresh_not_copied")) == 1  # trimmed only: still fresh cuts
    gen(client, pid)
    v = ok(ops(client, pid, cid, {"op": "set_span", "start": bar_t(29), "end": bar_t(45)}))
    assert codes(v, "fresh_not_copied") == []


def test_a_lock_left_outside_a_moved_clip_says_it_is_outside(client, clip):
    pid, _, cid = clip
    sh = gen(client, pid, cid)["edit"]["shots"]
    ok(ops(client, pid, cid, {"op": "lock", "start": sh[0]["start"], "end": sh[0]["end"]}))
    move_in_bank(client, pid, {**project_clip(client, pid, cid), "start": sh[0]["start"] + BEAT})
    v = gen(client, pid, cid, keep_seed=True)
    assert codes(v, "lock_dropped") == []
    assert codes(v, "cut_dropped") == [{"code": "cut_dropped", "camera_id": None,
                                        "text": "Cut 1 was set by hand and is now outside the clip. Undo to keep it."}]


def test_a_refused_reroll_leaves_the_clip_settings_unset(client, clip):
    pid, _, cid = clip
    r = client.post(url(pid, cid, "/generate"), json={"reroll": {"start": bar_t(32), "end": bar_t(34)}})
    assert r.status_code == 409 and r.json()["error"] == "no_edit"
    c = project_clip(client, pid, cid)
    assert c["edit_settings"] is None and c["effect_settings"] is None


def test_clip_list_states_ready_stale_and_unreadable(client, clip):
    pid, _, cid = clip
    states = client.app.state.edit.clip_edit_states
    other = add_clip(client, pid, {"op": "add_span", "start": bar_t(60), "end": bar_t(70), "name": "B"})
    assert states(pid) == {}  # no edit files yet
    gen(client, pid, cid)
    assert states(pid) == {cid: (True, False)}
    ov = f"/api/projects/{pid}/analysis/overrides"
    r = client.patch(ov, json={"ops": [{"op": "move_drop", "t": bar_t(33), "to": bar_t(35)}]})
    assert r.status_code == 200, r.text
    assert states(pid) == {cid: (True, True)}
    path = clip_edit_path(pdir(client, pid), other)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("not json")
    assert states(pid)[other] == (True, False)  # unreadable: it has an edit, not known stale
    listed = {c["id"]: c for c in client.get(f"/api/projects/{pid}/clips").json()["clips"]}
    assert (listed[cid]["has_edit"], listed[cid]["stale"]) == (True, True)
    assert (listed[other]["has_edit"], listed[other]["stale"]) == (True, False)


def test_fresh_clip_cuts_and_lengthened_clips_use_the_bar_energy(client, clip, monkeypatch):
    """Both of a clip's own generate calls (fresh cuts, and the time a set_span adds without a set
    edit) are handed the analysis' bars, as the set's are, so the pace follows the energy."""
    from boothsync.api import clip_edit_ops

    seen: list[int] = []
    real = clip_edit_ops.generate

    def spy(*args, **kw):
        seen.append(len(kw.get("bars") or ()))
        return real(*args, **kw)

    monkeypatch.setattr(clip_edit_ops, "generate", spy)
    pid, _, cid = clip
    gen(client, pid, cid, copy=True)
    ok(ops(client, pid, cid, {"op": "set_span", "start": bar_t(29), "end": bar_t(51)}))
    assert len(seen) == 2 and all(n > 0 for n in seen), seen


def test_several_clips_are_made_one_length_at_once_with_their_own_cuts_or_without(client, clip):
    """One has cuts of its own (they are filled from the set's), one never was opened; both keep their start."""
    pid, _, cid = clip
    gen(client, pid)
    gen(client, pid, cid, copy=True)
    plain = add_clip(client, pid, {"op": "add_span", "start": bar_t(5), "end": bar_t(13)})
    r = ok(client.post(f"/api/projects/{pid}/clips/length", json={"ids": [cid, plain, "0123456789ab"], "seconds": 60}))
    assert sorted(r["changed"]) == sorted([cid, plain])
    assert r["refused"] == [{"id": "0123456789ab", "detail": "That clip is no longer in the bank."}]
    by = {c["id"]: c for c in r["clips"]}
    assert (by[cid]["start"], by[plain]["start"]) == (pytest.approx(bar_t(31)), pytest.approx(bar_t(5)))
    for c in by.values():
        assert 58 < c["end"] - c["start"] <= 60 + 1e-6
    assert not by[cid]["stale"] and by[cid]["has_edit"] and not by[plain]["has_edit"]
    contiguous(ok(client.get(url(pid, cid)))["edit"]["shots"], by[cid]["start"], by[cid]["end"])
    # taken back: both are where they were
    back = ok(client.post(f"/api/projects/{pid}/clips/length", json={"spans": r["before"]}))
    again = {c["id"]: c for c in back["clips"]}
    assert (again[cid]["end"], again[plain]["end"]) == (pytest.approx(bar_t(49)), pytest.approx(bar_t(13)))
    contiguous(ok(client.get(url(pid, cid)))["edit"]["shots"], bar_t(31), bar_t(49))
    assert client.post(f"/api/projects/{pid}/clips/length", json={"spans": r["before"], "seconds": 30}).status_code == 400
    # shorter again, and the same length twice changes nothing
    r = ok(client.post(f"/api/projects/{pid}/clips/length", json={"ids": [cid, plain], "seconds": 30}))
    assert all(28 < c["end"] - c["start"] <= 30 + 1e-6 for c in r["clips"])
    assert ok(client.post(f"/api/projects/{pid}/clips/length", json={"ids": [cid, plain], "seconds": 30}))["changed"] == []
    for bad in ({"ids": [cid], "seconds": 10}, {"ids": [], "seconds": 30}, {"ids": [cid]}):
        assert client.post(f"/api/projects/{pid}/clips/length", json=bad).status_code == 400


def test_a_clip_for_every_drop_can_be_asked_for_at_a_length(client, rig):
    pid, _ = rig
    r = ok(client.patch(f"/api/projects/{pid}/clips", json={"ops": [{"op": "add_every_drop", "seconds": 60}]}))
    assert r["clips"] and all(58 < c["end"] - c["start"] <= 60 + 1e-6 for c in r["clips"])
