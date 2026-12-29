"""The same camera never jumps (boothsync.edit.picture.one_camera_shots, the walk, hand edits, effects): no two
shots in a row on one camera, a stretch only one camera has picture for is one long shot, and inside a shot
(across a drop inside it, across the camera's next file) the zoom and the window never jump."""
from __future__ import annotations

import pytest
from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import _undo_restore, add_recording, gen, ops, rig, shots, url  # noqa: F401
from test_edit_cadence import P
from test_edit_generate import FULL, check_valid, long_set
from test_edit_generate import rig as gen_rig

from boothsync.edit.effects import effect_drops, place_effects
from boothsync.edit.generate import generate
from boothsync.edit.models import Shot
from boothsync.edit.picture import ensure_picture, one_camera_shots, whole_shots
from boothsync.project.models import EditSettings, EffectSetting, EffectSettings, Framing

A = long_set(1600)  # ~13 min at 120 bpm, a drop every 256 beats


def camera_shots(shots):
    return [s for s in shots if s.hold is None and s.recording_id is not None and "no_footage" not in s.flags]


def assert_no_jump(shots):
    """(a) no two shots in a row on one camera but a "continue" (the same shot on the camera's next file)."""
    for x, y in zip(shots, shots[1:]):
        if x.hold is None and y.hold is None and x.camera_id is not None and x.camera_id == y.camera_id:
            assert y.cut == "continue" and y.recording_id != x.recording_id, (x, y)
        if y.cut == "continue":
            assert x.camera_id == y.camera_id


def _state(e, end: bool):
    if e.keys:
        k = e.keys[-1] if end else e.keys[0]
        return k.scale, k.x, k.y
    return (e.scale_to if end else e.scale_from), 0.5, 0.5


def assert_continuous(shots):
    """(b) inside every shot (a record and its "continue" records) scale and window never jump."""
    runs, k = [], 0
    for b0, b1 in whole_shots(shots):
        n = 0
        while k + n < len(shots) and shots[k + n].end <= b1 + 1e-9:
            n += 1
        runs.append((b0, b1, [e for s in shots[k:k + n] for e in s.effects
                               if e.kind == "motion" and e.style != "flash"]))
        k += n
    rest = (1.0, 0.5, 0.5)
    for b0, b1, evs in runs:
        evs = sorted(evs, key=lambda e: e.start)
        for x, y in zip(evs, evs[1:]):
            assert y.start >= x.end - 1e-6
            if y.start - x.end <= 1e-6:
                assert _state(x, True) == pytest.approx(_state(y, False), abs=1e-6), (b0, x, y)
            else:  # no event between: the picture is at rest there
                assert _state(x, True) == pytest.approx(rest, abs=1e-6) and _state(y, False) == pytest.approx(rest, abs=1e-6)
        if evs and evs[0].start > b0 + 1e-6:
            assert _state(evs[0], False) == pytest.approx(rest, abs=1e-6)
        if evs and evs[-1].end < b1 - 1e-6:
            assert _state(evs[-1], True) == pytest.approx(rest, abs=1e-6)


# ------------------------------------------------------------------ one camera has picture: one long shot


def test_a_minute_only_one_camera_has_picture_is_one_shot():
    # b has picture up to 100 s and again from 160 s: from 100 to 160 only a does
    tracks, recs = gen_rig(A, [("a", "wide", FULL), ("b", "decks", [("b-1", -1.0, 101.0), ("b-2", 160.0, A.duration_s)])])
    for seed in (1, 2, 3, 4, 5):
        e = generate(A, tracks, recs, EditSettings(plan="even"), seed, A.duration_s)
        check_valid(e, A.duration_s)
        assert_no_jump(e.shots)
        inside = [s for s in e.shots if s.end > 100.5 and s.start < 159.5]
        assert len(inside) == 1 and inside[0].camera_id == "a", [(s.start, s.end, s.camera_id) for s in inside]
        assert inside[0].start <= 100.5 and inside[0].end >= 159.5


def test_one_camera_with_a_short_restart_is_still_one_shot_per_file_and_never_cut_on_the_beat():
    # the #013 case: the camera on screen's file runs on 0.6 s past where the cut placed the next camera, whose
    # file only starts then: the stretch goes to the camera on screen, part of its shot (no cut onto itself)
    t, q = 64 * P, 96 * P
    recs = {"a-r": (-1.0, t + 0.6), "b-r": (t + 0.6, 500.0)}
    owner = {"a-r": "a", "b-r": "b"}
    shots = [Shot(start=0.0, end=t, camera_id="a", recording_id="a-r", cut="start"),
             Shot(start=t, end=q, camera_id="b", recording_id="b-r", cut="beat", flags=["no_footage"])]
    out = ensure_picture(shots, recs, owner)
    assert [(s.camera_id, s.start, s.end) for s in out] == [("a", 0.0, pytest.approx(t + 0.6)), ("b", pytest.approx(t + 0.6), q)]
    assert out[0].cut == "start" and out[1].cut == "handover"
    assert ensure_picture(out, recs, owner) == out  # checked again: nothing moves


def test_back_to_back_shots_on_one_camera_merge_keeping_the_first_ones_start_cut_and_any_lock():
    a = Shot(start=0.0, end=4.0, camera_id="a", recording_id="a-r", cut="drop", alive=0.5)
    b = Shot(start=4.0, end=6.0, camera_id="a", recording_id="a-r", cut="beat", locked=True, alive=1.0)
    c = Shot(start=6.0, end=8.0, camera_id="b", recording_id="b-r", cut="beat")
    out = one_camera_shots([a, b, c])
    assert [(s.start, s.end, s.cut, s.locked) for s in out] == [(0.0, 6.0, "drop", True), (6.0, 8.0, "beat", False)]
    assert out[0].alive == pytest.approx((0.5 * 4 + 1.0 * 2) / 6, abs=1e-4)
    # a held frame (no camera has picture) is no camera cut: left as it is
    held = Shot(start=8.0, end=9.0, camera_id="b", recording_id="b-r", cut="hold", hold=3.0, flags=["held_frame"])
    nxt = Shot(start=9.0, end=10.0, camera_id="b", recording_id="b-r", cut="hold")
    assert one_camera_shots([c, held, nxt]) == [c, held, nxt]


def test_shots_made_one_keep_the_framing_either_had():
    own = Framing(x=0.2)
    a = Shot(start=0.0, end=4.0, camera_id="a", recording_id="a-1", cut="drop")
    b = Shot(start=4.0, end=6.0, camera_id="a", recording_id="a-1", cut="beat", framing=own)
    c = Shot(start=6.0, end=8.0, camera_id="a", recording_id="a-2", cut="beat")
    out = one_camera_shots([a, b, c])
    assert [(s.end, s.cut, s.framing) for s in out] == [(6.0, "drop", own), (8.0, "continue", own)]
    first = one_camera_shots([a.model_copy(update={"framing": Framing(x=0.8)}), b])
    assert first[0].framing == Framing(x=0.8)  # the first one's own wins


def test_the_cameras_next_file_carries_the_shot_on_as_one_with_one_continuous_move():
    # a's chapters meet at 120 s; only a has picture from 60 to 200 s: one shot over both files
    tracks, recs = gen_rig(A, [("a", "wide", [("a-1", -1.0, 121.0), ("a-2", 120.0, A.duration_s)]),
                               ("b", "decks", [("b-1", -1.0, 61.0), ("b-2", 200.0, A.duration_s)])])
    owner = {"a-1": "a", "a-2": "a", "b-1": "b", "b-2": "b"}
    for seed in (1, 2, 3):
        e = generate(A, tracks, recs, EditSettings(plan="even"), seed, A.duration_s, owner=owner)
        assert_no_jump(e.shots)
        k = next(i for i, s in enumerate(e.shots) if s.cut == "continue")
        first, then = e.shots[k - 1], e.shots[k]
        assert (first.camera_id, first.recording_id, then.recording_id) == ("a", "a-1", "a-2")
        assert then.start == pytest.approx(120.0, abs=0.05) and first.start <= 61.0 and then.end >= 199.0
        assert e.stats.shots == len(e.shots) - 1  # the continue is no shot of its own
        placed = place_effects(e.shots, A, [], EffectSettings())
        assert_continuous(placed)
        m0, m1 = placed[k - 1].effects[-1], placed[k].effects[0]
        assert m0.scale_to == pytest.approx(m1.scale_from) and m0.end == pytest.approx(m1.start)


# ------------------------------------------------------------------ a drop inside a shot: no jump


def test_a_drop_inside_a_shot_pulls_back_from_where_it_pushed_in_to():
    d = effect_drops(A)[1].t
    s0, s1 = d - 16 * P, d + 16 * P
    sh = [Shot(start=0.0, end=s0, camera_id="b", recording_id="b-r", cut="start"),
          Shot(start=s0, end=s1, camera_id="a", recording_id="a-r", cut="lock", locked=True),
          Shot(start=s1, end=A.duration_s, camera_id="b", recording_id="b-r", cut="beat")]
    for fx in (EffectSettings(), EffectSettings(beat_pulse=True, snap_on_drop=True, aim_at_dj=True, drop_in="whip"),
               EffectSettings(pan_wides=True)):
        out = place_effects(sh, A, [], fx, dj={"a-r": (0.7, 0.3)}, roles={"a": "wide"})
        ev = [e for e in out[1].effects if e.kind == "motion"]
        assert len(ev) == 2 and ev[0].end == pytest.approx(d)
        assert_continuous(out)


# ------------------------------------------------------------------ property: many seeds and settings


@pytest.mark.parametrize("plan,strobe,energy", [("even", False, 1), ("club", True, 2), ("dj", False, 0.5)])
def test_no_output_ever_jumps_the_same_camera(plan, strobe, energy):
    cams = [
        ("a", "wide", [("a-1", -1.0, 300.0), ("a-2", 299.0, 200.0), ("a-3", 520.0, A.duration_s)]),
        ("b", "decks", [("b-1", 30.0, 240.0), ("b-2", 400.0, 150.0)]),
        ("c", "dj_face", [("c-1", 150.0, 90.0), ("c-2", 600.0, A.duration_s)]),
    ]
    tracks, recs = gen_rig(A, cams)
    owner = {r: c for c, _, rs in cams for r, _, _ in rs}
    fxs = [EffectSettings(), EffectSettings(beat_pulse=True, snap_on_drop=True, drop_in="whip", aim_at_dj=True),
           EffectSettings(pan_wides=True, drop_in="flash"), EffectSettings(motion=EffectSetting(on=True, intensity=100))]
    drops = [d.t for d in effect_drops(A)]
    for seed in range(1, 9):
        s = EditSettings(plan=plan, strobe=strobe, energy=energy)
        e = generate(A, tracks, recs, s, seed, A.duration_s, owner=owner)
        check_valid(e, A.duration_s)
        assert_no_jump(e.shots)
        # locks over drops (a drop inside a shot) and next to their own camera: still no jump
        locks = []
        for d in drops[seed % 2::2]:
            hit = next(x for x in e.shots if x.start <= d < x.end)
            if hit.recording_id is not None and hit.hold is None:
                locks.append(hit.model_copy(update={"start": max(hit.start, d - 8 * P), "end": min(A.duration_s, d + 8 * P),
                                                    "locked": True, "cut": "lock", "effects": []}))
        locks = [x for x in locks if recs[x.recording_id][0] <= x.start and recs[x.recording_id][1] >= x.end]
        e2 = generate(A, tracks, recs, s, seed + 100, A.duration_s, fixed=locks, owner=owner)
        assert_no_jump(e2.shots)
        for fx in fxs:
            placed = place_effects(e2.shots, A, [], fx, dj={"a-1": (0.3, 0.4), "c-2": (0.6, 0.35)},
                                   roles={"a": "wide"})
            assert_continuous(placed)


# ------------------------------------------------------------------ hand edits


def _jumps(v):
    sh = [s for s in shots(v) if s["hold"] is None]
    return [(x["start"], y["start"]) for x, y in zip(sh, sh[1:])
            if x["camera_id"] == y["camera_id"] and y["cut"] != "continue"]


def test_setting_a_cut_to_its_neighbours_camera_makes_them_one_shot_and_undo_brings_it_back(client, rig):
    pid, cams = rig
    v = gen(client, pid)
    before = shots(v)
    k = 3
    s, prev = before[k], before[k - 1]
    assert s["camera_id"] != prev["camera_id"]
    v2 = ops(client, pid, {"op": "set_camera", "t": (s["start"] + s["end"]) / 2, "camera_id": prev["camera_id"]}).json()
    after = shots(v2)
    assert not _jumps(v2)
    merged = next(x for x in after if x["start"] == prev["start"])
    assert merged["camera_id"] == prev["camera_id"] and merged["end"] >= s["end"] and merged["locked"]
    assert len(after) < len(before) and v2["edit"]["stats"]["shots"] == len(after)
    v3 = ops(client, pid, _undo_restore(v2["edit"], v["edit"])).json()
    assert [(x["start"], x["camera_id"]) for x in shots(v3)] == [(x["start"], x["camera_id"]) for x in before]


def test_a_split_hands_the_part_after_it_to_another_camera_or_is_refused(client, rig):
    pid, cams = rig
    v = gen(client, pid)
    s = max(shots(v)[2:-2], key=lambda x: x["end"] - x["start"])
    t = (s["start"] + s["end"]) / 2
    v2 = ops(client, pid, {"op": "split", "t": t}).json()
    assert not _jumps(v2)
    a = next(x for x in shots(v2) if x["start"] == s["start"])
    b = next(x for x in shots(v2) if x["start"] == a["end"])
    assert a["camera_id"] == s["camera_id"] and b["camera_id"] != s["camera_id"] and a["locked"] and b["locked"]
    # with one camera only there is nothing to cut to
    def one(p):
        p.cameras = [c for c in p.cameras if c.id == cams[0]]
    client.app.state.services.mutate(pid, one)
    v = gen(client, pid)
    s = shots(v)[0]
    r = ops(client, pid, {"op": "split", "t": (s["start"] + s["end"]) / 2})
    assert r.status_code == 400 and r.json()["reason"] == "Only this camera has picture there: a cut would jump the same camera."
