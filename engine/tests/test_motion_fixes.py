"""Motion fixes: drops a frame off a cut, drops inside a cut, camera zoom, presets that mean the same at
every level, kept directions on locked cuts, and the export's Scale keys for a cut split at a drop."""
from __future__ import annotations

import pytest
from test_edit_cadence import P, make
from test_edit_effects import bars_for, fx, mshots, shots_for

from fastapi.testclient import TestClient

from conftest import TEST_HOSTS
from boothsync.app import create_app
from boothsync.edit.effects import DROP_SNAP, effects_hash, place_effects
from boothsync.edit.models import Shot
from boothsync.export.common import motion_frames, motion_of, zoom_at
from boothsync.project.models import Camera, EffectSetting, EffectSettings, PartEffects, camera_zoom

ON = EffectSetting(on=True)  # Medium (50)


def shots_at(edges, cam="c1"):
    return [Shot(start=a, end=b, camera_id=cam, recording_id="r1", cut="beat") for a, b in zip(edges[:-1], edges[1:])]


def is_out(e):
    return e.scale_from > e.scale_to


# ---- 4a: a drop about a frame off a cut's start still anchors it ----

@pytest.mark.parametrize("off", [0.006, -0.006, 0.03, -0.03])
def test_a_drop_within_a_frame_of_a_cut_start_anchors_that_cut(off):
    drop = 40 * P
    a = make(200, parts=[("build", 24, 40), ("drop", 40, 200)], drops=[dict(beat=40, t=drop + off)])
    edges = [k * 4 * P for k in range(51)]
    out = place_effects(shots_at(edges), a, bars_for(200), fx(motion=ON))
    i = 10  # the cut starting at beat 40
    m = mshots(out)
    assert len(m[i]) == 1 and is_out(m[i][0]) and not is_out(m[i - 1][0])
    assert m[i][0].amount == pytest.approx(0.03)  # the drop part's full Medium, at a 4-beat shot's share of it


def test_snap_is_about_a_frame():
    assert 1 / 30 <= DROP_SNAP <= 0.05


# ---- 4b: a drop inside a cut splits its Motion at the drop ----

def test_a_drop_inside_a_long_cut_splits_its_motion_at_the_drop():
    # one 40-beat cut from beat 24 (the build) to 64, the drop at beat 56 (~13.7 s in)
    drop = 56 * P
    a = make(200, parts=[("build", 24, 56), ("drop", 56, 200)], drops=[dict(beat=56)])
    edges = [0, 8 * P, 16 * P, 24 * P, 64 * P, 72 * P, 80 * P, 200 * P]
    out = place_effects(shots_at(edges), a, bars_for(200), fx(motion=ON))
    m = mshots(out)
    before, after = m[3]
    assert (before.start, before.end) == (pytest.approx(24 * P), pytest.approx(drop))
    assert (after.start, after.end) == (pytest.approx(drop), pytest.approx(64 * P))
    # before: the build's Medium (0.06 x 0.85) over 32 beats (twice it, the most), pushing in; from the drop:
    # pulling back from where that left off, so the picture never jumps inside the cut
    assert before.amount == pytest.approx(0.06 * 0.85 * 2) and not is_out(before)
    assert before.scale_to == pytest.approx(1 + 0.06 * 0.85 * 2)
    assert is_out(after) and after.scale_from == pytest.approx(before.scale_to) and after.scale_to == pytest.approx(1.0)
    assert not is_out(m[4][0]) and m[4][0].scale_from == pytest.approx(after.scale_to)


def test_a_drop_0_87_s_into_a_cut_is_inside_it_not_snapped():
    drop = 40 * P + 0.87
    a = make(200, parts=[("drop", 40, 200)], drops=[dict(beat=40, t=drop)])
    edges = [k * 8 * P for k in range(26)]
    out = place_effects(shots_at(edges), a, bars_for(200), fx(motion=ON))
    i = 5
    m = mshots(out)
    assert [round(e.start, 3) for e in m[i]] == [round(40 * P, 3), round(drop, 3)]
    assert is_out(m[i][1])


# ---- 2: each camera's zoom (Full / Half / Off), defaults from the mount ----

def test_camera_zoom_scales_its_cuts_and_off_places_none():
    a = make(200, parts=[("drop", 0, 200)])
    sh = shots_for(200)
    full = place_effects(sh, a, bars_for(200), fx(motion=ON), {"c1": 1.0})
    half = place_effects(sh, a, bars_for(200), fx(motion=ON), {"c1": 0.5})
    off = place_effects(sh, a, bars_for(200), fx(motion=ON), {"c1": 0.0})
    assert all(h[0].amount == pytest.approx(f[0].amount / 2) for f, h in zip(mshots(full), mshots(half)))
    assert all(not s.effects for s in off)
    f = fx(motion=ON)
    assert effects_hash(a, bars_for(200), f, sh, {"c1": 1.0}) != effects_hash(a, bars_for(200), f, sh, {"c1": 0.5})


def test_camera_zoom_follows_the_mount_until_the_user_sets_it():
    cams = [Camera(id="a", label="A", motion="fixed"), Camera(id="b", label="B", motion="gimbal"),
            Camera(id="c", label="C", motion="mobile")]
    assert camera_zoom(cams) == {"a": 1.0, "b": 0.5, "c": 0.0}
    mine = Camera(id="c", label="C", motion="mobile", zoom="full")
    assert mine.zoom_level() == "full"
    mine.motion = "gimbal"  # a new mount keeps the user's own zoom
    assert camera_zoom([mine]) == {"c": 1.0}
    assert Camera.model_validate({"id": "x", "label": "X"}).zoom is None  # saved before: follows the mount


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    with TestClient(create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)) as c:
        yield c


def test_patch_camera_sets_zoom(client):
    pid = client.post("/api/projects", json={"name": "z"}).json()["id"]
    cam = client.post(f"/api/projects/{pid}/cameras", json={"label": "Cam"}).json()
    r = client.patch(f"/api/projects/{pid}/cameras/{cam['id']}", json={"zoom": "half"})
    assert r.status_code == 200 and r.json()["zoom"] == "half"
    r = client.patch(f"/api/projects/{pid}/cameras/{cam['id']}", json={"motion": "mobile"})
    assert r.json()["zoom"] == "half"  # the mount changed, the user's zoom stays
    assert client.patch(f"/api/projects/{pid}/cameras/{cam['id']}", json={"zoom": "max"}).status_code == 422


# ---- 3: a preset is the same zoom at every level ----

@pytest.mark.parametrize("kind,f", [("verse", 0.6), ("build", 0.85), ("intro", 0.45), ("drop", 1.0)])
def test_medium_on_a_type_a_section_or_a_cut_equals_medium_on_the_whole_set(kind, f):
    a = make(200, parts=[(kind, 0, 200)])
    sh = shots_for(200)
    whole = mshots(place_effects(sh, a, bars_for(200), fx(motion=ON)))
    by_kind = mshots(place_effects(sh, a, bars_for(200), EffectSettings(motion=EffectSetting(on=False), kinds={kind: ON})))
    by_part = mshots(place_effects(sh, a, bars_for(200), EffectSettings(
        motion=EffectSetting(on=False), parts=[PartEffects(t=1.0, effects={"motion": ON})])))
    own = [s.model_copy(update={"motion": ON}) for s in sh]
    by_cut = mshots(place_effects(own, a, bars_for(200), EffectSettings(motion=EffectSetting(on=False))))
    for m in (whole, by_kind, by_part, by_cut):
        assert all(x[0].amount == pytest.approx(0.06 * f) for x in m)


# ---- 5: a locked cut keeps its direction ----

def test_a_locked_cut_keeps_its_direction_when_the_cuts_before_it_change():
    a = make(200, parts=[("groove", 0, 200)])
    sh = shots_for(200)
    sh[5] = sh[5].model_copy(update={"locked": True})
    first = place_effects(sh, a, bars_for(200), fx(motion=ON))
    d5 = first[5].zoom_dir
    assert d5 is not None and all(s.zoom_dir is None for k, s in enumerate(first) if k != 5)
    # a re-roll splits a cut before it: the parity moves, the locked cut does not
    split = [*first[:2], first[2].model_copy(update={"end": first[2].start + 4 * P}),
             first[2].model_copy(update={"start": first[2].start + 4 * P}), *first[3:]]
    again = place_effects(split, a, bars_for(200), fx(motion=ON))
    assert again[6].zoom_dir == d5 and (mshots(again)[6][0].scale_to > mshots(again)[6][0].scale_from) == (d5 == "in")
    unlocked = place_effects(split, a, bars_for(200), fx(motion=ON))
    free = place_effects([s.model_copy(update={"locked": False, "zoom_dir": None}) for s in unlocked], a, bars_for(200), fx(motion=ON))
    assert free[6].zoom_dir is None and (mshots(free)[6][0].scale_to > mshots(free)[6][0].scale_from) != (d5 == "in")


def test_a_locked_cut_placed_before_kept_directions_keeps_its_placed_direction():
    a = make(200, parts=[("groove", 0, 200)])
    sh = shots_for(200)
    placed = place_effects(sh, a, bars_for(200), fx(motion=ON))
    was_out = is_out(placed[4].effects[0])
    old = [s.model_copy(update={"zoom_dir": None, "locked": k == 4}) for k, s in enumerate(placed)]
    shifted = [old[0].model_copy(update={"end": old[0].start + 2 * P}), old[0].model_copy(update={"start": old[0].start + 2 * P}), *old[1:]]
    out = place_effects(shifted, a, bars_for(200), fx(motion=ON))
    assert is_out(out[5].effects[0]) == was_out and out[5].zoom_dir == ("out" if was_out else "in")


# ---- the export: Scale keys for a cut split at a drop ----

def test_export_keys_a_split_cut_on_its_ends_and_either_side_of_the_drop():
    drop = 56 * P
    a = make(200, parts=[("build", 24, 56), ("drop", 56, 200)], drops=[dict(beat=56)])
    edges = [0, 8 * P, 16 * P, 24 * P, 64 * P, 72 * P, 80 * P, 200 * P]
    shot = place_effects(shots_at(edges), a, bars_for(200), fx(motion=ON))[3]
    fps = 25
    frame = lambda t: round(t * fps)  # noqa: E731
    fa, fb = frame(shot.start), frame(shot.end)
    m = motion_of(shot, fa, fb, frame)
    assert m is not None and len(m) == 2
    fd = frame(drop)
    assert motion_frames(m, fa, fb - 1) == [fa, fd - 1, fd, fb - 1]
    e0, e1 = sorted((e for e in shot.effects), key=lambda e: e.start)
    assert zoom_at(m, fa) == pytest.approx(e0.scale_from) and zoom_at(m, fd - 1) == pytest.approx(e0.scale_to)
    assert zoom_at(m, fd) == pytest.approx(e1.scale_from) and zoom_at(m, fb - 1) == pytest.approx(e1.scale_to)


def test_export_keys_a_plain_cut_on_its_two_ends_only():
    a = make(200, parts=[("drop", 0, 200)])
    shot = place_effects(shots_for(200), a, bars_for(200), fx(motion=ON))[2]
    frame = lambda t: round(t * 25)  # noqa: E731
    fa, fb = frame(shot.start), frame(shot.end)
    m = motion_of(shot, fa, fb, frame)
    assert motion_frames(m, fa, fb - 1) == [fa, fb - 1]
    e = shot.effects[0]
    # straight between the keys: halfway is halfway (the app's curve is the same line)
    assert zoom_at(m, (fa + fb - 1) / 2) == pytest.approx((e.scale_from + e.scale_to) / 2)
