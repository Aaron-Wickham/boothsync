"""Motion's numbers (project.models.MotionParams): what each does to the keys, which level wins, the presets,
settings from before them, and how they reach the exports."""
from __future__ import annotations

import json
import subprocess

import numpy as np
import pytest
import test_export_clip as clip_tests
from pydantic import ValidationError
from test_api import client, media  # noqa: F401
from test_api_analysis import EVIL, fake  # noqa: F401
from test_api_edit import patch_fx, rig, url  # noqa: F401
from test_edit_cadence import P, make
from test_export_render import _clip, src  # noqa: F401

from boothsync.edit import motion_presets as mp
from boothsync.edit.effects import FLASH_GAP, MAX_SCALE, effects_hash, eased, place_effects, shake_at, zoom_table
from boothsync.edit.models import MotionKey, Shot, ShotEffect
from boothsync.export.common import MediaTable, flash_items, lights_of, motion_frames, motion_of, not_carried, zoom_at
from boothsync.export.extras import slice_sequence
from boothsync.export.fcpxml import write_fcpxml
from boothsync.export.render import light_filters, piecewise, render_mp4
from boothsync.export.timeline import ClipItem, ExportSequence, Light, Media, Param, Rate, Transition
from boothsync.export.xmeml import write_xmeml
from boothsync.paths import app_dir
from boothsync.project.models import Camera, EffectSetting, EffectSettings, MotionParams, camera_zoom

A = make(160, parts=[("build", 0, 64), ("drop", 64, 160)], drops=[dict(beat=64)])
ROLES = {"w": "wide", "d": "dj_face", "c": "crowd"}


def shots():
    """Two cuts in the build, the drop's own cut (index 2), then three in the drop."""
    return [
        Shot(start=0.0, end=32 * P, camera_id="c", recording_id="c-r", cut="start"),
        Shot(start=32 * P, end=64 * P, camera_id="d", recording_id="d-r", cut="beat"),
        Shot(start=64 * P, end=80 * P, camera_id="d", recording_id="d-r", cut="drop"),
        Shot(start=80 * P, end=96 * P, camera_id="c", recording_id="c-r", cut="beat"),
        Shot(start=96 * P, end=98 * P, camera_id="d", recording_id="d-r", cut="beat"),
        Shot(start=98 * P, end=160 * P, camera_id="w", recording_id="w-r", cut="beat"),
    ]


def fx(**params):
    return EffectSettings(motion=EffectSetting(on=True, params=MotionParams(**({"zoom_pct": 10, "pan_pct": 0} | params))))


def place(settings, cams=None, src_=None, **kw):
    return place_effects(src_ or shots(), A, [], settings, cams or {}, roles=ROLES, **kw)


def moves(s):
    return [e for e in s.effects if e.style not in ("flash", "light", "split")]


def of(s, style):
    return [e for e in s.effects if e.style == style]


def at(e, t):
    """An event's scale at `t`, as the preview reads it."""
    if e.keys:
        return float(np.interp(t, [k.t for k in e.keys], [k.scale for k in e.keys]))
    return e.scale_from + (e.scale_to - e.scale_from) * (t - e.start) / (e.end - e.start)


def ends(s):
    e = moves(s)[0]
    return e.scale_from, e.scale_to


# ------------------------------------------------------------------ each number


def test_a_zoom_percent_is_what_the_cut_zooms():
    out = place(fx(zoom_pct=12.5))
    assert max(ends(out[0])) == pytest.approx(1.125) and min(ends(out[0])) == 1.0
    assert moves(out[0])[0].keys is None  # nothing but a zoom: a plain one
    assert max(ends(out[4])) == pytest.approx(1 + 0.125 / 2)  # 2 beats of the 4 a whole zoom takes


def test_a_zoom_per_section_type_wins_over_the_one_number():
    out = place(fx(zoom_pct=4, zoom={"drop": 20}))
    assert max(ends(out[0])) == pytest.approx(1.04) and max(ends(out[3])) == pytest.approx(1.2)


def test_direction():
    d = {}
    for name in ("in", "out", "alternate"):
        d[name] = ["in" if b > a else "out" for a, b in (ends(s) for s in place(fx(direction=name)))]
    assert set(d["in"]) == {"in"} and set(d["out"]) == {"out"}
    assert d["alternate"][3] != d["alternate"][4] != d["alternate"][5]


def test_every_ease_starts_and_ends_the_same_and_goes_its_own_way_between():
    mid = {}
    for ease in ("linear", "ease_in", "ease_out", "ease_in_out", "snap"):
        e = moves(place(fx(direction="in", ease=ease))[0])[0]
        assert (e.scale_from, e.scale_to) == (1.0, pytest.approx(1.1))
        mid[ease] = (at(e, e.start + (e.end - e.start) * 0.1), at(e, (e.start + e.end) / 2))
        vals = [at(e, t) for t in np.linspace(e.start, e.end, 50)]
        assert all(b >= a - 1e-9 for a, b in zip(vals, vals[1:]))
    assert mid["ease_in"][1] < mid["linear"][1] < mid["ease_out"][1]
    assert mid["ease_in_out"][0] < mid["linear"][0] and mid["ease_in_out"][1] == pytest.approx(mid["linear"][1])
    assert mid["snap"][0] == pytest.approx(1.1)  # there within a beat (of 32), then still
    assert [eased(k, 1.0) for k in ("linear", "ease_in", "ease_out", "ease_in_out", "snap")] == [1] * 5


def test_punch_hits_the_drops_cut_and_eases_back_over_its_beats():
    out = place(fx(zoom_pct=0, punch_pct=20, punch_beats=2))
    e = moves(out[2])[0]
    assert e.style == "snap" and at(e, e.start) == pytest.approx(1.2)
    assert 1 < at(e, e.start + P) < 1.2 and at(e, e.start + 2 * P) == pytest.approx(1.0)
    assert not any(moves(s) for i, s in enumerate(out) if i != 2)


def test_beat_pulse_peaks_on_the_beats_it_is_asked_for_in_the_sections_it_is_asked_for():
    out = place(fx(zoom_pct=0, pulse_pct=6, pulse_every=4, pulse_kinds=["drop"]))
    assert not moves(out[0])
    e = moves(out[3])[0]
    assert at(e, 84 * P) == pytest.approx(1.06) and at(e, 83 * P) == pytest.approx(1.0, abs=0.002)
    every = moves(place(fx(zoom_pct=0, pulse_pct=6, pulse_kinds=["build"]))[0])[0]
    assert all(at(every, k * P) == pytest.approx(1.06) for k in range(1, 31))


def test_shake_moves_the_window_the_same_way_every_time_and_stays_in_the_picture():
    e = moves(place(fx(zoom_pct=0, shake=100, shake_speed=2))[0])[0]
    assert e.style == "shake" and len(e.keys) > 100
    xs = [k.x for k in e.keys]
    assert max(xs) - min(xs) > 0.02
    for k in e.keys:
        assert 0.5 / k.scale - 1e-9 <= k.x <= 1 - 0.5 / k.scale + 1e-9 and 0.5 / k.scale - 1e-9 <= k.y <= 1 - 0.5 / k.scale + 1e-9
    assert moves(place(fx(zoom_pct=0, shake=100, shake_speed=2))[0])[0] == e
    slow = moves(place(fx(zoom_pct=0, shake=100, shake_speed=0.5))[0])[0]
    assert len(slow.keys) < len(e.keys)
    half = [k.x for k in moves(place(fx(zoom_pct=0, shake=50, shake_speed=2))[0])[0].keys]
    assert max(half) - min(half) == pytest.approx((max(xs) - min(xs)) / 2, rel=0.05)
    assert all(abs(v) <= 1 for t in np.linspace(0, 60, 500) for v in shake_at(t, 0.8))


def test_a_pan_goes_at_the_speed_asked_for_on_wides_only():
    out = place(fx(pan_pct=0.5))
    e = moves(out[5])[0]
    assert e.style == "pan"
    travel = abs(e.keys[-1].x - e.keys[0].x)
    assert travel <= 0.005 * (e.end - e.start) + 1e-9
    fast = moves(place(fx(pan_pct=3))[5])[0]
    assert abs(fast.keys[-1].x - fast.keys[0].x) > travel
    assert not of(out[0], "pan") and not of(place(fx(pan_pct=0))[5], "pan")


def test_aim_at_the_dj_or_the_middle():
    dj = {"d-r": (0.7, 0.35)}
    e = moves(place(fx(aim="dj"), dj=dj)[2])[0]
    assert e.style == "aim" and max(k.x for k in e.keys) > 0.5
    assert moves(place(fx(aim="centre"), dj=dj)[2])[0].keys is None


def test_into_the_drop():
    assert not [e for s in place(fx(drop_in="cut")) for e in of(s, "flash") + of(s, "whip")]
    out = place(fx(drop_in="flash", drop_in_s=0.5))
    e = of(out[2], "flash")[0]
    assert (e.start, e.end, e.amount) == (64 * P, pytest.approx(64 * P + 0.5), 1.0)
    out = place(fx(zoom_pct=0, drop_in="whip", drop_in_s=0.4))
    a, b = moves(out[1])[0], moves(out[2])[0]
    assert a.style == b.style == "whip"
    assert a.keys[-1].x >= 0.6 and b.keys[0].x <= 0.4 and a.keys[-1].scale == pytest.approx(1.25)
    assert next(k.t for k in a.keys if k.scale > 1.001) > 64 * P - 0.4 - 1e-6 and at(a, 64 * P - 0.41) == pytest.approx(1.0)


def test_lights_on_the_drop():
    out = place(fx(light="flash", light_pct=40, light_beats=2))
    got = [e for s in out for e in of(s, "light")]
    assert [(e.start, e.end, e.amount) for e in got] == [(64 * P, pytest.approx(66 * P), 0.4)]
    out = place(fx(light="strobe", light_pct=80, light_beats=4))
    got = [e for s in out for e in of(s, "light")]
    assert [round(e.start / P, 3) for e in got] == [64, 65, 66, 67] and all(e.end - e.start == pytest.approx(P / 2) for e in got)
    assert not [e for s in place(fx(light="off", light_pct=100)) for e in of(s, "light")]


def test_a_strobe_never_flashes_more_than_three_times_a_second():
    # the same music at 280 BPM: a flash on every beat would be 4.7 a second
    grid = A.grid.model_copy(update={"beats": [b.model_copy(update={"t": b.t / 2}) for b in A.grid.beats]})
    a = A.model_copy(update={"grid": grid, "parts": [p.model_copy(update={"start": p.start / 2, "end": p.end / 2}) for p in A.parts],
                             "drops": [d.model_copy(update={"t": d.t / 2}) for d in A.drops]})
    t = a.drops[0].t
    s = [Shot(start=0, end=t, camera_id="d", recording_id="d-r", cut="start"),
         Shot(start=t, end=t + 10, camera_id="d", recording_id="d-r", cut="drop")]
    out = place_effects(s, a, [], fx(light="strobe", light_beats=8, drop_in="flash"), {})
    on = sorted(e.start for x in out for e in x.effects if e.style in ("light", "flash"))
    assert len(on) > 2 and min(y - x for x, y in zip(on, on[1:])) >= FLASH_GAP - 2e-3 and FLASH_GAP >= 1 / 3


def test_colour_split_is_on_the_drop_and_only_the_mp4_carries_it():
    out = place(fx(split_pct=60))
    got = [e for s in out for e in of(s, "split")]
    assert [(e.start, e.amount) for e in got] == [(64 * P, 0.6)]
    assert not_carried(out) == [{"effect": "split", "name": "Color split", "count": 1}] and not_carried(shots()) == []


def test_everything_together_stays_under_the_most_a_picture_is_enlarged():
    out = place(fx(zoom_pct=30, punch_pct=30, pulse_pct=10, shake=100, drop_in="whip"))
    assert max(k.scale for s in out for e in moves(s) for k in e.keys or []) <= MAX_SCALE + 1e-9


# ------------------------------------------------------------------ cameras and sharpness


def test_a_cameras_own_percent_scales_all_its_motion():
    assert camera_zoom([Camera(id="a", label="A", zoom="half", motion_pct=30), Camera(id="b", label="B", zoom="half")]) == {"a": 0.3, "b": 0.5}
    out = place(fx(zoom_pct=10, punch_pct=20), {"c": 0.3, "d": 0.5})
    assert max(ends(out[0])) == pytest.approx(1.03) and at(moves(out[2])[0], 64 * P) <= 1.05 * 1.1 + 1e-9
    assert not moves(place(fx(shake=80), {"c": 0.0})[0])


def test_a_camera_is_held_to_its_own_pixels():
    out = place(fx(zoom_pct=20, direction="in"), caps={"c": 1.05, "d": 1.0})
    assert max(ends(out[0])) == pytest.approx(1.05) and not moves(out[2])
    # aimed (so drawn from keys), it still moves over its whole length and does not stop on the way
    e = moves(place(fx(zoom_pct=20, direction="in", aim="dj"), caps={"c": 1.05}, dj={"c-r": (0.7, 0.4)})[0])[0]
    assert e.keys and all(x.scale < y.scale for x, y in zip(e.keys, e.keys[1:])) and e.keys[-1].scale == pytest.approx(1.05)


# ------------------------------------------------------------------ levels


def test_each_number_comes_from_the_most_specific_level_that_sets_it():
    s = fx(zoom_pct=10, direction="in", ease="ease_in")
    s.kinds = {"drop": EffectSetting(on=True, params=MotionParams(zoom_pct=20))}
    src_ = shots()
    src_[3].motion = EffectSetting(on=True, inherit_zoom=True, params=MotionParams(shake=50))
    out = place(s, src_=src_)
    a, b, c = moves(out[0])[0], moves(out[5])[0], moves(out[3])[0]
    assert a.scale_to == pytest.approx(1.1) and b.scale_to == pytest.approx(1.2)
    assert at(b, (b.start + b.end) / 2) < 1.1  # the whole set's ease reaches the drop's own zoom
    assert c.style == "shake" and c.scale_to > 1.2  # its own shake on the drops' zoom
    src_[3].motion = EffectSetting(on=False)
    assert not moves(place(s, src_=src_)[3])


def test_a_song_and_a_section_take_numbers_too():
    from boothsync.project.models import PartEffects, SongEffects

    s = fx()
    s.parts = [PartEffects(t=100 * P, effects={"motion": EffectSetting(on=True, params=MotionParams(zoom_pct=25, direction="in"))})]
    assert moves(place(s)[5])[0].scale_to == pytest.approx(1.25)
    s.parts, s.songs = [], [SongEffects(t=P, motion=EffectSetting(on=True, params=MotionParams(zoom_pct=7)))]
    assert max(ends(place(s)[0])) == pytest.approx(1.07)


def test_the_hash_moves_with_a_number_anywhere():
    a = effects_hash(A, [], fx(), shots(), {})
    s = shots()
    s[0].motion = EffectSetting(on=True, params=MotionParams(shake=10))
    s2 = shots()
    s2[0].motion = EffectSetting(on=True, params=MotionParams(shake=11))
    assert len({a, effects_hash(A, [], fx(ease="snap"), shots(), {}), effects_hash(A, [], fx(), s, {}), effects_hash(A, [], fx(), s2, {})}) == 4


# ------------------------------------------------------------------ settings from before


def test_old_settings_load_and_save_as_they_were():
    old = {"motion": {"on": True, "intensity": 75}, "parts": [], "kinds": {"drop": {"on": True, "intensity": 25}}, "songs": [],
           "aim_at_dj": True, "pan_wides": False, "snap_on_drop": True, "beat_pulse": True, "drop_in": "whip"}
    s = EffectSettings.model_validate(old)
    assert s.motion.params is None and s.model_dump(mode="json") == old | {"keep_sharp": True}
    assert "motion_pct" not in Camera(id="a", label="A").model_dump()


def test_numbers_round_to_their_step_and_out_of_range_is_refused():
    assert MotionParams(zoom_pct=7.26, zoom={"drop": 3.3}).model_dump() == {"zoom": {"drop": 3.5}, "zoom_pct": 7.5}
    for bad in ({"zoom_pct": 31}, {"zoom": {"drop": -1}}, {"zoom": {"chorus": 3}}, {"ease": "bounce"}, {"shake": 101}, {"light_beats": 9}):
        with pytest.raises(ValidationError):
            MotionParams(**bad)
    assert EffectSetting(on=True, params=MotionParams()).params is None


# ------------------------------------------------------------------ presets


def test_eight_presets_each_whole_and_each_its_own():
    ids = [p.id for p in mp.BUILTIN]
    assert ids == ["still", "subtle", "cinematic", "club", "bounce", "hype", "handheld", "strobe"]
    keys = set(MotionParams.model_fields) - {"zoom_pct"}
    looks = []
    for p in mp.BUILTIN[1:]:
        assert set(p.setting.params.model_dump()) == keys, p.id
        looks.append(json.dumps([s.model_dump(mode="json") for s in place(EffectSettings(motion=p.setting))]))
    assert len(set(looks)) == 7
    assert {f["key"] for f in mp.FIELDS} == keys - {"zoom"} | {"zoom_pct"}


def test_preset_of():
    assert mp.preset_of(EffectSettings()) == "subtle"  # the defaults from before there were presets
    assert mp.preset_of(EffectSettings(motion=EffectSetting(on=False))) == "still"
    assert mp.preset_of(EffectSettings(motion=EffectSetting(on=True, intensity=75))) == "custom"
    assert mp.preset_of(EffectSettings(snap_on_drop=True)) == "custom"
    for p in mp.BUILTIN:
        s = mp.with_motion(EffectSettings(beat_pulse=True, drop_in="flash"), p.setting)
        assert mp.preset_of(s) == p.id
        assert mp.preset_of(EffectSettings.model_validate(json.loads(s.model_dump_json()))) == p.id
    s = EffectSettings(motion=mp.find("club").setting.model_copy(deep=True))
    s.motion.params.light_beats = 2  # a length with no light to last: still the same look
    assert mp.preset_of(s) == "club"
    s.motion.params.punch_pct = 13
    assert mp.preset_of(s) == "custom"


def test_the_strengths_stand_for_numbers():
    assert zoom_table(50)["drop"] == 6 and zoom_table(25)["drop"] == 3 and zoom_table(75)["breakdown"] == 3.5
    n = mp.numbers_of(EffectSettings(snap_on_drop=True, drop_in="whip"))
    assert (n["punch_pct"], n["drop_in"], n["drop_in_s"], n["pan_pct"], n["zoom"]["drop"]) == (10, "whip", 0.15, 1.2, 6)


def test_presets_api(client):  # noqa: F811
    r = client.get("/api/motion").json()
    assert len(r["presets"]) == 8 and [f["key"] for f in r["fields"] if f["mp4_only"]] == ["split_pct"]
    mine = {"name": "  My   look ", "setting": {"on": True, "params": {"zoom_pct": 9, "shake": 20}}}
    p = client.post("/api/motion/presets", json=mine).json()
    assert p["name"] == "My look" and not p["builtin"] and p["setting"]["params"]["zoom"]["drop"] == 9
    again = client.post("/api/motion/presets", json={"name": "my look", "setting": {"on": True, "params": {"zoom_pct": 5}}}).json()
    assert again["id"] == p["id"] and len(client.get("/api/motion/presets").json()["presets"]) == 9
    assert (app_dir() / "motion_presets.json").is_file()
    for name in ("Hype", "   "):
        assert client.post("/api/motion/presets", json=mine | {"name": name}).status_code == 400
    assert client.post("/api/motion/presets", json={"name": "x", "setting": {"on": True, "params": {"zoom_pct": 99}}}).status_code == 422
    renamed = client.patch(f"/api/motion/presets/{p['id']}", json={"name": " Peak  hour "}).json()
    assert renamed == again | {"name": "Peak hour"} and client.get("/api/motion/presets").json()["presets"][-1] == renamed
    two = client.post("/api/motion/presets", json=mine | {"name": "Two"}).json()
    for name in ("hype", "PEAK HOUR", "  ", "x" * 41):
        assert client.patch(f"/api/motion/presets/{two['id']}", json={"name": name}).status_code in (400, 422)
    assert client.patch(f"/api/motion/presets/{two['id']}", json={"name": "TWO"}).json()["name"] == "TWO"
    assert client.patch("/api/motion/presets/hype", json={"name": "Mine"}).status_code == 400
    assert client.patch("/api/motion/presets/user-gone", json={"name": "Mine"}).status_code == 404
    assert client.delete("/api/motion/presets/hype").status_code == 400
    assert client.delete(f"/api/motion/presets/{p['id']}").json() == {"ok": True}
    assert client.delete(f"/api/motion/presets/{p['id']}").status_code == 404
    (app_dir() / "motion_presets.json").write_text("{not json")
    assert len(client.get("/api/motion").json()["presets"]) == 8


def test_applying_a_preset_to_a_project(client, rig):  # noqa: F811
    pid, _ = rig
    client.post(url(pid, "/generate"), json={})
    v = client.get(url(pid)).json()
    assert v["motion"]["preset"] == {"id": "subtle", "name": "Subtle"} and v["motion"]["not_carried"] == []
    patch_fx(client, pid, {"kinds": {"drop": {"on": False, "intensity": 50}}})
    r = client.post(url(pid, "/effects/preset"), json={"preset_id": "strobe"})
    v = r.json()
    assert r.status_code == 200 and v["motion"]["preset"]["id"] == "strobe" and v["motion"]["overrides"]["kinds"] == 1
    assert v["effects"]["drop_in"] == "whip" and v["effects"]["snap_on_drop"] is True  # the older switches say the same
    v = client.post(url(pid, "/effects/preset"), json={"preset_id": "strobe", "clear_overrides": True}).json()
    assert v["effects"]["kinds"] == {} and v["motion"]["numbers"]["light"] == "strobe" and v["motion"]["not_carried"]
    assert any(e["style"] == "light" for s in v["edit"]["shots"] for e in s["effects"])
    assert client.get(url(pid)).json()["edit"]["shots"] == v["edit"]["shots"]  # nothing left to place again
    # an older switch, set by hand, takes over from the preset's number
    v = patch_fx(client, pid, {"drop_in": "off"}).json()
    assert v["motion"]["numbers"]["drop_in"] == "cut" and v["motion"]["preset"]["id"] == "custom"
    # and the settings of before go back whole (undo)
    v = patch_fx(client, pid, EffectSettings().model_dump(mode="json")).json()
    assert v["motion"]["preset"]["id"] == "subtle"
    assert client.post(url(pid, "/effects/preset"), json={"preset_id": "nope"}).status_code == 404
    assert client.post(url(pid, "/effects/preset"), json={}).status_code == 400


def test_a_cameras_percent_over_the_api(client, rig):  # noqa: F811
    pid, _ = rig
    cam = client.get(f"/api/projects/{pid}").json()["cameras"][0]["id"]
    path = f"/api/projects/{pid}/cameras/{cam}"
    assert client.patch(path, json={"motion_pct": 35}).json()["motion_pct"] == 35
    v = client.get(url(pid)).json()
    assert next(c for c in v["motion"]["cameras"] if c["id"] == cam)["motion_pct"] == 35
    assert "motion_pct" not in client.patch(path, json={"zoom": "half"}).json()
    # an undo of the first pick: null goes back to the zoom, then to the mount's own
    client.patch(path, json={"motion_pct": 20})
    back = client.patch(path, json={"motion_pct": None}).json()
    assert "motion_pct" not in back and back["zoom"] == "half"
    assert client.patch(path, json={"zoom": None, "motion_pct": None, "label": None}).json()["zoom"] is None
    assert client.patch(path, json={"motion_pct": 101}).status_code == 422


# ------------------------------------------------------------------ the exports


def test_the_export_follows_the_same_line_as_the_preview_with_one_key_each():
    e = moves(place(fx(ease="ease_in_out", shake=40, zoom_pct=15))[0])[0]
    fps = 30
    s = shots()[0].model_copy(update={"effects": [e]})
    last = round(s.end * fps)
    m = motion_of(s, 0, last, lambda t: round(t * fps))
    for f in range(0, last - 1, 7):
        assert zoom_at(m, f) == pytest.approx(at(e, f / fps), abs=2e-3)
    assert len(motion_frames(m, 0, last - 1)) <= len(e.keys) + 2


def test_a_hundred_keys_and_more_still_make_an_expression_ffmpeg_reads(tmp_path):
    pts = [(i, 100.0 + (i % 7)) for i in range(0, 3000, 2)]
    expr = piecewise(pts)
    depth = best = 0
    for ch in expr:
        depth += (ch == "(") - (ch == ")")
        best = max(best, depth)
    assert best < 40
    script = tmp_path / "f.txt"
    script.write_text(f"[0:v]scale=w='2*trunc(({expr})/2)':h=64:eval=frame,scale=64:64[o]")
    subprocess.run(["ffmpeg", "-loglevel", "error", "-f", "lavfi", "-i", "color=s=64x64:r=30:d=0.5", "-/filter_complex", str(script),
                    "-map", "[o]", "-f", "null", "-"], check=True, capture_output=True)


def _seq(lights, transitions=()):
    media_ = MediaTable(30.0)
    items = [ClipItem(name="a", media_id="file-1", start=0, end=30, src_in=10, src_out=40, params=[Param(name="scale", value=100)]),
             ClipItem(name="b", media_id="file-1", start=30, end=60, src_in=60, src_out=90, params=[Param(name="scale", value=100)])]
    media_.by_path["/x/a.mp4"] = Media(id="file-1", path="/x/a.mp4", duration=300, width=1920, height=1080)
    white = flash_items(lights, media_, None, 1920, 1080)
    return ExportSequence(name="S", width=1920, height=1080, rate=Rate(timebase=30, ntsc=False), duration=60,
                          video=[items, white] if white else [items], media=media_.all(), lights=lights, transitions=list(transitions))


def test_lights_reach_the_editors_as_a_white_still_that_fades():
    lights = [Light(frame=30, frames=8, amount=1, kind="drop_in"), Light(frame=44, frames=6, amount=0.5, kind="light"),
              Light(frame=30, frames=14, amount=0.7, kind="split")]
    seq = _seq(lights, [Transition(frame=30, frames=8)])
    white = seq.video[1]
    assert [(i.start, i.end, i.params[1].value) for i in white] == [(30, 38, 100), (44, 50, 50)]
    assert white[0].params[1].keys[-1].value == pytest.approx(12.5)
    xml = write_xmeml([seq])
    assert "Dip to White" in xml and xml.count("<name>Flash</name>") == 1  # the drop's flash is the transition
    assert write_xmeml([seq.model_copy(update={"transitions": []})]).count("<name>Flash</name>") == 2
    f = write_fcpxml([seq])
    assert f.count('name="Flash"') == 2 and 'lane="2"' in f and "adjust-blend" in f
    part = slice_sequence(seq, 46, 60, "part")
    assert [(x.frame, x.frames, round(x.amount, 3)) for x in part.lights] == [(0, 4, 0.333)]


def test_lights_of_the_cuts_on_the_sequences_frames():
    s = [Shot(start=0, end=2, camera_id="a", recording_id="r", cut="start", effects=[
        ShotEffect(kind="motion", start=1, end=1.5, amount=0.5, style="light"),
        ShotEffect(kind="motion", start=0, end=0.5, amount=1, style="flash")])]
    assert [(x.frame, x.frames, x.kind) for x in lights_of(s, lambda t: round(t * 30), 40)] == [(0, 15, "drop_in"), (30, 10, "light")]


def _levels(path, w, h):
    raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(path), "-f", "rawvideo", "-pix_fmt", "gray", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(-1, h, w).mean(axis=(1, 2))


def test_the_mp4_draws_the_flash(src, tmp_path):  # noqa: F811
    """It was in the XML and the preview, and missing here."""
    _d, path, _ = src
    item = ClipItem(name="a", media_id="file-1", start=0, end=40, src_in=0, src_out=40, params=[Param(name="scale", value=180)])
    lights = [Light(frame=10, frames=8, amount=1, kind="drop_in"), Light(frame=25, frames=8, amount=0.5, kind="light")]
    seq = _clip(path, [item], 40).model_copy(update={"lights": lights})
    render_mp4(seq, tmp_path / "f.mp4", lambda i: None, software=True)
    v = _levels(tmp_path / "f.mp4", seq.width, seq.height)
    assert v[9] < 5 and v[10] > 245 and v[14] == pytest.approx(128, abs=12) and v[19] < 5
    assert v[25] == pytest.approx(128, abs=8) and v[29] == pytest.approx(64, abs=8) and v[34] < 5


def test_a_light_that_began_before_the_piece_goes_on_where_it_was():
    out = light_filters([Light(frame=-4, frames=8, amount=1, kind="light")], 1920, 20)
    assert len(out) == 4 and "eq(n,0)" in out[0] and "val*0.50000+117.500" in out[0] and "eq(n,3)" in out[3]
    assert light_filters([Light(frame=0, frames=12, amount=1, kind="split")], 1920, 20)[0].startswith("chromashift=")
    assert light_filters([], 1920, 20) == []


def test_a_vertical_clips_item_has_one_position():
    """The 9:16 window's own: a cut aimed at the DJ carried two, and the first (the wrong one) was drawn."""
    aimed = ShotEffect(kind="motion", start=100.0, end=110.0, amount=0.2, scale_from=1.0, scale_to=1.2, style="aim",
                       keys=[MotionKey(t=100.0, scale=1.0, x=0.5, y=0.5), MotionKey(t=110.0, scale=1.2, x=0.55, y=0.45)])
    shot = clip_tests._shot(clip_tests.C0, clip_tests.C1).model_copy(update={"effects": [aimed]})
    item = clip_tests._seq(clip_tests._cams(), [shot]).video[0][0]
    assert [p.name for p in item.params] == ["scale", "position"]
    assert all(k.point[1] == 0.0 for k in item.params[1].keys) and len(item.params[0].keys) > 1
