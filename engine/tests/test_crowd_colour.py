"""Crowd sound under the music and matched camera colour (spec 2026-11-18-multicut-crowd-and-colour)."""
import xml.etree.ElementTree as ET

import numpy as np
import pytest

from boothsync.colour_match import (
    MODEL, Sample, apply, default_reference, describe, frame_stats, is_small, match_cameras, solve, to_display,
    to_linear, CameraMatch,
)
from boothsync.export.clip import ClipExtras, _crowd_items
from boothsync.export.fades import fade_plan, master_gain, room_gain, room_level
from boothsync.export.timeline import LEVEL_MAX, ClipItem, ExportSequence, Lumetri, Media, Param, Rate
from boothsync.export.xmeml import write_xmeml
from boothsync.project.models import Camera, ClipCrowd, ColourMatch, ExportSettings, Project

from test_export_full_set import FPS, S, E, SPAN, _basic, _media, _project, _rec, _seq, _shot, _sync, f


# -- the level function -------------------------------------------------------------------------------


def _plan():
    return fade_plan(ExportSettings(), SPAN, 15, 15)


def test_room_level_without_crowd_is_the_room_sound():
    p = _plan()
    t = np.linspace(S, E, 2001)
    want = room_gain(t, p) * np.where(t < p.music_end - p.cross, 2.0, 3.0)
    assert np.allclose(room_level(t, p, 2.0, 3.0, 0.0), want)


def test_room_level_with_crowd_holds_the_crowd_under_the_music_and_never_jumps():
    p = _plan()
    t = np.linspace(S, E, 20001)
    lv = room_level(t, p, 1.0, 1.0, 0.25)
    mid = (t > p.music_start + p.cross) & (t < p.music_end - p.cross)
    assert np.allclose(lv[mid], 0.25)
    assert room_level(S + 5.0, p, 1.0, 1.0, 0.25) == pytest.approx(1.0)  # the intro room sound as before
    assert np.max(np.abs(np.diff(lv))) < 0.04  # continuous: no step at any handover (fades move < 0.03 a step)
    assert np.all(lv >= np.maximum(room_gain(t, p), master_gain(t, p) * 0.25) - 1e-9)


# -- the full set ---------------------------------------------------------------------------------------


def test_crowd_off_keeps_two_room_items():
    seq = _seq(_basic(), [_shot(100.0, 400.0)])
    assert len(seq.audio[1]) == 2


def test_crowd_on_runs_the_room_camera_through_the_set_at_the_crowd_gain():
    from boothsync.export.full_set import full_set_sequence
    from test_export_full_set import _analysis
    p = _basic()
    seq = full_set_sequence(p, [_shot(100.0, 400.0)], _analysis(), ExportSettings(), (0.0, 0.0), crowd_db=-12.0)
    room = seq.audio[1]
    assert len(room) == 1
    item = room[0]
    assert item.start == 0 and item.end == f(E)
    level = item.params[0]
    crowd = 10 ** (-12 / 20)
    # constant between the crossfades: the last key of the first and the first of the second hold the crowd
    inner = [k for k in level.keys if f(102.0) <= k.frame <= f(398.0)]
    assert [k.frame for k in inner] == [f(102.0), f(398.0)]
    assert all(k.value == pytest.approx(crowd, abs=1e-6) for k in inner)
    assert max(k.value for k in level.keys) <= LEVEL_MAX


def test_the_crowd_is_one_rendered_stem_from_frame_zero_not_the_cameras_files():
    """The camera's own files drift against the master and can sit half a frame off: the bed is a stem
    rendered on the master's clock, one item from the sequence's first frame to its last."""
    from boothsync.export.crowd_stem import Stem
    from boothsync.export.full_set import full_set_sequence
    from test_export_full_set import _analysis
    cam = Camera(id="c1", label="GOPRO 1", recordings=[_rec("r1", [("a.mp4", 150.0), ("b.mp4", 1850.0)])])
    p = _project([cam], {"r1": _sync(0.0, drift=25.0)})
    stem = Stem(path="/x/exports/crowd/Set full set abc.wav", channels=1)
    seq = full_set_sequence(p, [_shot(100.0, 400.0)], _analysis(), ExportSettings(), (0.0, 0.0), crowd_db=-12.0,
                            crowd_stem=stem)
    (item,) = seq.audio[1]  # the chapter split at 150 s no longer splits the bed
    media = {m.id: m for m in seq.media}[item.media_id]
    assert (media.path, media.audio_channels, media.duration) == (stem.path, 1, seq.duration)
    assert (item.start, item.end, item.src_in, item.src_out) == (0, seq.duration, 0, seq.duration)
    assert item.name == "Set full set abc.wav"
    # only named when no stem is given (fingerprints): still one item, never the camera's files
    named = full_set_sequence(p, [_shot(100.0, 400.0)], _analysis(), ExportSettings(), (0.0, 0.0), crowd_db=-12.0)
    assert [{m.id: m for m in named.media}[i.media_id].path for i in named.audio[1]] == ["crowd/crowd.wav"]


def test_the_stem_item_ramps_at_a_gap_in_the_cameras_sound():
    from boothsync.export.full_set import full_set_sequence
    from test_export_full_set import _analysis
    cam = Camera(id="c1", label="GOPRO 1", recordings=[_rec("r1", [("a.mp4", 200.0)]), _rec("r2", [("b.mp4", 1000.0)])])
    p = _project([cam], {"r1": _sync(0.0), "r2": _sync(260.0)})  # no sound over master [200, 260]
    seq = full_set_sequence(p, [_shot(100.0, 400.0)], _analysis(), ExportSettings(), (0.0, 0.0), crowd_db=-12.0)
    (item,) = seq.audio[1]
    crowd = 10 ** (-12 / 20)
    at = {k.frame: k.value for k in item.params[0].keys}
    assert at[f(199.0)] == pytest.approx(crowd) and at[f(200.0)] == pytest.approx(0.0, abs=1e-9)
    assert at[f(260.0)] == pytest.approx(0.0, abs=1e-9) and at[f(261.0)] == pytest.approx(crowd)
    assert 0 < at[f(199.5)] < crowd and 0 < at[f(260.5)] < crowd
    assert not [k for k in item.params[0].keys if f(200.0) < k.frame < f(260.0)]  # silent through the gap


def test_crowd_gain_is_capped_at_premieres_ceiling():
    from boothsync.export.full_set import full_set_sequence
    from test_export_full_set import _analysis
    seq = full_set_sequence(_basic(), [_shot(100.0, 400.0)], _analysis(), ExportSettings(), (0.0, 0.0), crowd_db=20.0)
    assert all(k.value <= LEVEL_MAX + 1e-9 for k in seq.audio[1][0].params[0].keys)


def test_colour_puts_a_lumetri_on_the_cameras_cuts_only():
    from boothsync.export.full_set import full_set_sequence
    from test_export_full_set import _analysis
    cams = [Camera(id="c1", label="GOPRO 1", recordings=[_rec("r1", [("a.mp4", 2000.0)])]),
            Camera(id="c2", label="GOPRO 2", recordings=[_rec("r2", [("b.mp4", 2000.0)])])]
    p = _project(cams, {"r1": _sync(0.0), "r2": _sync(0.0)})
    shots = [_shot(100.0, 200.0), _shot(200.0, 400.0, cam="c2", rec="r2")]
    lum = Lumetri(temperature=-8.0, tint=0.0, exposure=0.15)
    seq = full_set_sequence(p, shots, _analysis(), ExportSettings(), colour={"c1": lum})
    by_rec = {i.rec_id: i.lumetri for i in seq.video[0]}
    assert by_rec["r1"] == lum and by_rec["r2"] is None


# -- the XML --------------------------------------------------------------------------------------------


def test_writer_emits_premieres_lumetri_form():
    seq = ExportSequence(
        name="s", width=1920, height=1080, rate=Rate(timebase=25, ntsc=False), duration=50,
        video=[[ClipItem(name="a", media_id="m", start=0, end=50, src_in=0, src_out=50,
                         lumetri=Lumetri(temperature=25.0, tint=-15.0, exposure=0.15))]],
        media=[Media(id="m", path="/v/a.mp4", duration=100, width=1920, height=1080)],
    )
    root = ET.fromstring(write_xmeml([seq]).split("\n", 2)[2])
    eff = next(e for e in root.iter("effect") if e.findtext("effectid") == "Lumetri")
    params = {p.findtext("name"): (p.get("authoringApp"), p.findtext("parameterid"), p.findtext("value"))
              for p in eff.iter("parameter")}
    assert params == {
        "Temperature": ("PremierePro", "7", "-91445760000000000,25.,0,0,0,0,0,0"),
        "Tint": ("PremierePro", "8", "-91445760000000000,-15.,0,0,0,0,0,0"),
        "Exposure": ("PremierePro", "11", "-91445760000000000,0.15,0,0,0,0,0,0"),
    }


def test_writer_has_no_lumetri_without_one():
    seq = ExportSequence(
        name="s", width=1920, height=1080, rate=Rate(timebase=25, ntsc=False), duration=50,
        video=[[ClipItem(name="a", media_id="m", start=0, end=50, src_in=0, src_out=50)]],
        media=[Media(id="m", path="/v/a.mp4", duration=100, width=1920, height=1080)],
    )
    assert "Lumetri" not in write_xmeml([seq])


# -- clips ----------------------------------------------------------------------------------------------


def test_clip_crowd_follows_the_masters_fades():
    from boothsync.export.common import Builder, MediaTable
    from boothsync.project.models import Clip, Fps
    from datetime import datetime
    from boothsync.export.timeline import Keyframe
    p = _basic()
    clip = Clip(id="a" * 12, start=200.0, end=230.0, source="span", created_at=datetime(2026, 1, 1))
    b = Builder(p, Fps(num=FPS, den=1), clip.start)
    media = MediaTable(b.fps)
    master = ClipItem(name="m", media_id="x", start=0, end=750, src_in=0, src_out=750, params=[
        Param(name="level", value=1.0, keys=[Keyframe(frame=0, value=0.0), Keyframe(frame=2, value=1.0),
                                              Keyframe(frame=700, value=1.0), Keyframe(frame=749, value=0.0)])])
    items, room = _crowd_items(b, clip, master, "c1", -6.0, media)
    assert room == []  # a camera's sound has no second track
    g = 10 ** (-6 / 20)
    assert len(items) == 1
    assert [k.value for k in items[0].params[0].keys] == pytest.approx([0.0, g, g, 0.0])
    # one stem item over the clip, not the camera's file
    path = {m.id: m for m in media.all()}[items[0].media_id].path
    assert path == "crowd/crowd.wav" and (items[0].start, items[0].end, items[0].src_in) == (0, 750, 0)


def test_clip_crowd_ramps_where_the_cameras_sound_starts_or_stops_inside_the_clip():
    """The room camera stops 12 s into the clip: the bed sinks over the room fade to that moment instead
    of cutting out (and comes up the same way where it starts)."""
    from boothsync.export.common import Builder, MediaTable
    from boothsync.project.models import Clip, Fps
    from datetime import datetime
    from boothsync.export.timeline import Keyframe
    cam = Camera(id="c1", label="GOPRO 1", recordings=[_rec("r1", [("a.mp4", 212.0)]), _rec("r2", [("b.mp4", 500.0)])])
    p = _project([cam], {"r1": _sync(0.0), "r2": _sync(220.0)})  # sound stops at 212 s, back at 220 s
    clip = Clip(id="a" * 12, start=200.0, end=230.0, source="span", created_at=datetime(2026, 1, 1))
    b = Builder(p, Fps(num=FPS, den=1), clip.start)
    master = ClipItem(name="m", media_id="x", start=0, end=750, src_in=0, src_out=750, params=[
        Param(name="level", value=1.0, keys=[Keyframe(frame=0, value=0.0), Keyframe(frame=2, value=1.0),
                                              Keyframe(frame=700, value=1.0), Keyframe(frame=749, value=0.0)])])
    ((item,), _) = _crowd_items(b, clip, master, "c1", -6.0, MediaTable(b.fps), ramp=1.0)
    g = 10 ** (-6 / 20)
    at = {k.frame: k.value for k in item.params[0].keys}
    fr = lambda t: round((t - 200.0) * FPS)  # noqa: E731
    assert at[fr(211.0)] == pytest.approx(g) and 0 < at[fr(211.5)] < g and at[fr(212.0)] == pytest.approx(0.0, abs=1e-9)
    assert at[fr(220.0)] == pytest.approx(0.0, abs=1e-9) and 0 < at[fr(220.5)] < g and at[fr(221.0)] == pytest.approx(g)
    assert at[0] == 0.0 and at[2] == pytest.approx(g) and at[749] == 0.0  # the master's own fades still shape it


# -- colour matching -----------------------------------------------------------------------------------


def _frame(rgb, n=64):
    """A grey card filmed under a cast: neutral pixels lit by `rgb` (display values)."""
    rng = np.random.default_rng(0)
    base = rng.uniform(0.3, 0.6, size=(n, n, 1))
    return np.clip(to_display(to_linear(base) * np.array(rgb)), 0, 1)


def test_solve_finds_the_known_lumetri():
    want = Lumetri(temperature=-20.0, tint=8.0, exposure=0.5)
    ref_img = _frame([1.0, 1.0, 1.0])
    gain = 2.0 ** (MODEL @ np.array([want.temperature, want.tint, want.exposure]))
    cam_img = np.clip(to_display(to_linear(ref_img) / gain), 0, 1)
    ref = [Sample(t, *frame_stats(ref_img)) for t in (1.0, 2.0, 3.0)]
    cam = [Sample(t, *frame_stats(cam_img)) for t in (1.0, 2.0, 3.0)]
    got = solve(ref, cam)
    assert got.temperature == pytest.approx(want.temperature, abs=1.5)
    assert got.tint == pytest.approx(want.tint, abs=1.5)
    assert got.exposure == pytest.approx(want.exposure, abs=0.05)
    # and the model applied to the camera lands on the reference
    assert np.abs(apply(cam_img, got) - ref_img).mean() < 0.02


def test_solve_needs_three_shared_moments_and_clamps():
    s = [Sample(1.0, np.zeros(3), 0.0)]
    assert solve(s, s) is None
    ref = [Sample(t, np.array([0.0, 0.0, 0.0]), 0.0) for t in (1, 2, 3)]
    cam = [Sample(t, np.array([0.0, 0.0, 0.0]), -9.0) for t in (1, 2, 3)]
    assert solve(ref, cam).exposure == 1.5


def test_exposure_is_measured_on_what_is_lit_not_the_black_around_it():
    # the same lit subject at the same exposure: a wide shot (mostly the dark room) and a close-up
    # (mostly the subject). Whole-frame medians sat 6 stops apart, so the close-up was "matched"
    # the full 1.5 stops (audit E6); measured on the mid-tones they agree.
    def shot(lit_share: float, n: int = 100) -> np.ndarray:
        rng = np.random.default_rng(1)
        img = np.full((n, n, 3), 0.03)  # the dark room
        img[: int(n * lit_share)] = rng.uniform(0.4, 0.6, size=(int(n * lit_share), n, 1))
        return img

    wide, close = shot(0.15), shot(0.85)
    ref = [Sample(t, *frame_stats(wide)) for t in (1.0, 2.0, 3.0)]
    cam = [Sample(t, *frame_stats(close)) for t in (1.0, 2.0, 3.0)]
    got = solve(ref, cam)
    assert abs(got.exposure) < 0.1
    assert is_small(got)
    # a camera that really is a stop under still reads as one
    under = np.clip(to_display(to_linear(close) / 2.0), 0, 1)
    dark = [Sample(t, *frame_stats(under)) for t in (1.0, 2.0, 3.0)]
    assert solve(ref, dark).exposure == pytest.approx(1.0, abs=0.1)


def test_frame_stats_needs_neutral_pixels():
    red = np.zeros((64, 64, 3))
    red[..., 0] = 0.8
    assert frame_stats(red) is None


def test_match_cameras_reference_log_and_matched():
    cams = [Camera(id="c1", label="A", recordings=[_rec("r1", [("a.mp4", 2000.0)])]),
            Camera(id="c2", label="B", recordings=[_rec("r2", [("b.mp4", 2000.0)])]),
            Camera(id="c3", label="C", recordings=[_rec("r3", [("c.mp4", 2000.0)], profile="gp_log")])]
    for c in cams:
        c.recordings[0].proxy_path = f"/p/{c.id}.mp4"
    p = _project(cams, {"r1": _sync(0.0), "r2": _sync(0.0), "r3": _sync(0.0)})
    spans = {"r1": (0.0, 2000.0), "r2": (0.0, 2000.0), "r3": (0.0, 2000.0)}
    warm = _frame([1.25, 1.0, 0.75])
    grey = _frame([1.0, 1.0, 1.0])
    frames = lambda path, t: grey if "c1" in str(path) else warm
    out = {m.camera_id: m for m in match_cameras(p, "c1", SPAN, spans, frames)}
    assert out["c1"].status == "reference"
    assert out["c3"].status == "matched"  # a log camera is matched too (after its conversion)
    assert out["c2"].status == "matched" and out["c2"].lumetri.temperature < -10
    assert describe(out["c2"]).startswith("Cooler")


def test_default_reference_is_the_camera_with_most_picture():
    cams = [Camera(id="c1", label="A", recordings=[_rec("r1", [("a.mp4", 2000.0)])]),
            Camera(id="c2", label="B", recordings=[_rec("r2", [("b.mp4", 2000.0)])])]
    p = _project(cams, {"r1": _sync(0.0), "r2": _sync(0.0)})
    shots = [_shot(100.0, 150.0), _shot(150.0, 400.0, cam="c2", rec="r2")]
    assert default_reference(p, shots) == "c2"
    assert default_reference(p, []) == "c1"


def test_describe_and_small():
    assert is_small(Lumetri(temperature=1.0, tint=-1.0, exposure=0.02))
    assert describe(CameraMatch("c", "matched", Lumetri(temperature=12.0, tint=0.0, exposure=-0.5))) == "Warmer, darker"
    assert describe(CameraMatch("c", "reference")) == "The reference: unchanged"


def test_settings_defaults_are_off():
    assert ExportSettings().crowd_level == "off"
    assert ClipCrowd().level == "off" and ClipCrowd().camera_id is None
    assert ColourMatch().on is False and ColourMatch().reference_id is None
