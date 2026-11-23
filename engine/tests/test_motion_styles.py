"""Motion styles (setcut.edit.effects) and their Basic Motion keys in the export (setcut.export.common):
punch-in crops, the aim at the DJ, pans on wides, the snap on a drop, the beat pulse, whip and flash."""
from __future__ import annotations

import pytest
from test_edit_cadence import P, make

from setcut.edit.effects import PULSE, anchors_of, effects_hash, place_effects
from setcut.edit.models import Shot
from setcut.edit.people import Box, PeopleAnalysis
from setcut.export.common import centre_at, motion_of, video_item, zoom_at
from setcut.project.models import EffectSetting, EffectSettings

A = make(160, parts=[("build", 0, 64), ("drop", 64, 160)], drops=[dict(beat=64)])


def shots():
    return [
        Shot(start=0.0, end=32 * P, camera_id="w", recording_id="w-r", cut="start"),
        Shot(start=32 * P, end=64 * P, camera_id="d", recording_id="d-r", cut="beat"),
        Shot(start=64 * P, end=80 * P, camera_id="w", recording_id="w-r", cut="drop"),
        Shot(start=80 * P, end=96 * P, camera_id="d", recording_id="d-r", cut="beat"),
        Shot(start=96 * P, end=112 * P, camera_id="d", recording_id="d-r", cut="beat", punch=1.2),
        Shot(start=112 * P, end=160 * P, camera_id="w", recording_id="w-r", cut="beat"),
    ]


def motion(s):
    return [e for e in s.effects if e.kind == "motion" and e.style != "flash"]


def inside(k):
    half = 0.5 / k.scale
    return k.scale >= 1 - 1e-9 and half - 1e-9 <= k.x <= 1 - half + 1e-9 and half - 1e-9 <= k.y <= 1 - half + 1e-9


def test_a_punch_in_holds_its_crop_under_its_motion_and_with_motion_off():
    out = place_effects(shots(), A, [], EffectSettings())
    ev = motion(out[4])
    assert ev and all(min(e.scale_from, e.scale_to) >= 1.2 - 1e-9 for e in ev)
    off = place_effects(shots(), A, [], EffectSettings(motion=EffectSetting(on=False)))
    flat = motion(off[4])
    assert len(flat) == 1 and flat[0].scale_from == flat[0].scale_to == pytest.approx(1.2) and flat[0].style == "punch"
    assert not motion(off[3])  # a cut without a punch has no Motion with Motion off
    m = motion_of(off[4], 0, 100, lambda t: int(t * 25))
    assert m is not None and zoom_at(m, 50) == pytest.approx(1.2)  # the export keeps the crop


def test_the_zoom_aims_at_where_the_dj_stands_and_the_window_stays_in_the_picture():
    dj = {"d-r": (0.7, 0.35)}
    out = place_effects(shots(), A, [], EffectSettings(pan_wides=False), dj=dj)
    ev = motion(out[3])[0]
    assert ev.style == "aim" and ev.keys and all(inside(k) for k in ev.keys)
    big = max(ev.keys, key=lambda k: k.scale)
    # the DJ's spot stays where it was on screen: (a - c) * s + 0.5 == a
    assert (0.7 - big.x) * big.scale + 0.5 == pytest.approx(0.7, abs=1e-6)
    assert (0.35 - big.y) * big.scale + 0.5 == pytest.approx(0.35, abs=1e-6)
    plain = place_effects(shots(), A, [], EffectSettings(aim_at_dj=False, pan_wides=False), dj=dj)
    assert motion(plain[3])[0].keys is None  # off: a straight zoom about the middle


def test_people_checks_give_the_dj_spot_per_recording():
    pa = PeopleAnalysis(rec_id="d-r", proxy_mtime_ns=1, samples=[[Box(x=0.6, w=0.2, h=0.5, conf=0.9, y=0.4),
                                                                  Box(x=0.2, w=0.05, h=0.1, conf=0.9, y=0.7)]] * 5)
    assert anchors_of({"d-r": pa}) == {"d-r": (0.6, 0.4)}


def test_a_wide_pans_slowly_sideways_and_stays_in_the_picture():
    roles = {"w": "wide", "d": "dj_face"}
    out = place_effects(shots(), A, [], EffectSettings(), roles=roles)
    ev = motion(out[5])[0]  # a wide, nowhere near a drop
    assert ev.style == "pan" and ev.keys and all(inside(k) for k in ev.keys)
    assert ev.keys[0].scale == ev.keys[-1].scale > 1
    dx = abs(ev.keys[-1].x - ev.keys[0].x)
    assert 0 < dx <= 0.012 * (ev.end - ev.start) + 1e-9  # slow: at most 1.2 % of the picture a second
    assert motion(out[2])[0].style != "pan"  # the drop's own cut keeps its pull back


def test_snap_on_the_drop_hit_and_a_beat_pulse_of_at_most_two_percent():
    out = place_effects(shots(), A, [], EffectSettings(snap_on_drop=True, aim_at_dj=False, pan_wides=False))
    ev = motion(out[2])[0]
    assert ev.style == "snap" and ev.keys[0].scale > ev.keys[1].scale  # tighter on the hit, then back
    plain = place_effects(shots(), A, [], EffectSettings())
    assert ev.keys[0].scale == pytest.approx(plain[2].effects[0].scale_from * 1.1)
    pul = place_effects(shots(), A, [], EffectSettings(beat_pulse=True, aim_at_dj=False, pan_wides=False))
    ev = motion(pul[3])[0]
    assert ev.style == "pulse"
    base = motion(plain[3])[0]

    def lin(t):
        return base.scale_from + (base.scale_to - base.scale_from) * (t - base.start) / (base.end - base.start)

    beats = [round(k.t / P) for k in ev.keys if abs(k.t / P - round(k.t / P)) < 1e-6]
    assert len(beats) >= 15  # every beat of the 16-beat cut
    for k in ev.keys:
        assert 1.0 <= k.scale / lin(k.t) <= 1 + PULSE + 1e-9
    assert not [e for e in pul[1].effects if e.style == "pulse"]  # the build before the drop: no pulse


def test_whip_and_flash_into_the_drop():
    whip = place_effects(shots(), A, [], EffectSettings(drop_in="whip", aim_at_dj=False, pan_wides=False))
    out_ev, in_ev = motion(whip[1])[-1], motion(whip[2])[0]
    assert out_ev.style == "whip" and in_ev.style == "whip"
    assert out_ev.keys[-1].scale > out_ev.keys[0].scale * 1.2 and out_ev.keys[-1].x > 0.5  # away to one side
    assert in_ev.keys[0].x < 0.5 and in_ev.keys[0].scale > in_ev.keys[-1].scale  # in from the other
    assert all(inside(k) for k in out_ev.keys + in_ev.keys)
    assert out_ev.keys[-2].t == pytest.approx(64 * P - 0.15)  # a fast move: the last 0.15 s
    flash = place_effects(shots(), A, [], EffectSettings(drop_in="flash"))
    fl = [e for e in flash[2].effects if e.style == "flash"]
    assert len(fl) == 1 and fl[0].start == pytest.approx(64 * P) and fl[0].end - fl[0].start == pytest.approx(0.25)
    assert fl[0].scale_from is None
    m = motion_of(flash[2], 0, 100, lambda t: int((t - 64 * P) * 25))
    assert m is not None and all(seg[2] is not None for seg in m)  # the flash is no Motion in the export
    assert not [e for x in place_effects(shots(), A, [], EffectSettings()) for e in x.effects if e.style in ("whip", "flash")]


def test_the_effects_hash_moves_with_the_dj_spot_roles_and_punch():
    base = effects_hash(A, [], EffectSettings(), shots())
    assert effects_hash(A, [], EffectSettings(), shots(), dj={"d-r": (0.6, 0.4)}) != base
    assert effects_hash(A, [], EffectSettings(), shots(), roles={"w": "wide"}) != base
    sh = shots()
    sh[4] = sh[4].model_copy(update={"punch": 1.25})
    assert effects_hash(A, [], EffectSettings(), sh) != base


class _Media:
    path, width, height = "/x.mp4", 3840, 2160


class _Rec:
    id, media = "d-r", [_Media()]


class _Piece:
    rec, file, start, end, src_in, src_out = _Rec(), 0, 0, 100, 0, 100


def test_the_export_keys_scale_and_position_so_the_window_centre_sits_mid_frame():
    out = place_effects(shots(), A, [], EffectSettings(pan_wides=False), dj={"d-r": (0.7, 0.35)})
    t0 = out[3].start
    m = motion_of(out[3], 0, 100, lambda t: int(round((t - t0) * 100 / (out[3].end - t0))))
    item = video_item(_Piece(), "file-1", 50.0, m)
    scale = next(p for p in item.params if p.name == "scale")
    pos = next(p for p in item.params if p.name == "position")
    assert [k.frame for k in pos.keys] == [k.frame for k in scale.keys] and len(pos.keys) >= 3
    for k in pos.keys:
        x, y = centre_at(m, k.frame)
        z = 0.5 * zoom_at(m, k.frame)
        assert k.point == pytest.approx(((0.5 - x) * 3840 * z, (0.5 - y) * 2160 * z), abs=1e-2)
        assert abs(k.point[0]) <= (zoom_at(m, k.frame) - 1) / 2 * 3840 * 0.5 + 1e-2  # never past the picture's edge
    plain = place_effects(shots(), A, [], EffectSettings(aim_at_dj=False, pan_wides=False))
    item = video_item(_Piece(), "file-1", 50.0, motion_of(plain[3], 0, 100, lambda t: 0))
    assert [p.name for p in item.params] == ["scale"]  # a zoom about the middle needs no Position
