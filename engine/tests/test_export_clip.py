"""The vertical clip sequence (export/clip.py), and the full set's file staying as it was."""
from datetime import datetime
from pathlib import Path

import hashlib
import re

import pytest

from boothsync.analysis.effective import EffectiveAnalysis, EffectiveDrop, EffectivePart, EffectiveSong
from boothsync.analysis.grid import Grid
from boothsync.clips_framing import clamp_x, fit, offset_px
from boothsync.edit.models import Edit, EditStats, Shot, ShotEffect
from boothsync.edit.people import Box, PeopleAnalysis
from boothsync.export.clip import clip_fingerprint, clip_sequence, sequence_fingerprint
from boothsync.export.fades import rise
from boothsync.export.full_set import full_set_sequence
from boothsync.export.xmeml import write_xmeml
from boothsync.project.models import Camera, Clip, EditSettings, ExportSettings, Framing
from boothsync.sync.service import to_master, to_recording

from test_export_full_set import FPS, _analysis, _project, _rec, _shot, _sync

FULL_SET_GOLDEN = Path(__file__).parent / "data" / "export" / "full_set.xml"


# ------------------------------------------------------------------ the full set's file


def _rich_full_set() -> str:
    """A full set touching every helper the clip export shares: chapters, drift, Motion, a gap,
    stand-ins, room sound with matched gains, songs, sections and drops."""
    c1 = Camera(id="c1", label="GOPRO 1", recordings=[_rec("r1", [("a1.mp4", 150.0), ("a2.mp4", 200.0)])])
    c2 = Camera(id="c2", label="GOPRO 2", recordings=[_rec("r2", [("b.mp4", 800.0)], profile="gp_log")])
    c3 = Camera(id="c3", label="PHONE", recordings=[_rec("r3", [("c.mp4", 2000.0)], audio=False, w=2704, h=1520)])
    p = _project([c1, c2, c3], {"r1": _sync(95.0, drift=-17.8), "r2": _sync(50.0), "r3": _sync(0.0)})
    songs = [EffectiveSong(id="s1", start=100.0, end=250.0, bpm=128.0, name="Opener"),
             EffectiveSong(id="s2", start=250.0, end=400.0, bpm=128.0)]
    parts = [EffectivePart(id="p1", kind="breakdown", start=100.0, end=200.0, name="Warm-up"),
             EffectivePart(id="p2", kind="drop", start=200.0, end=300.0),
             EffectivePart(id="p3", kind="groove", start=300.0, end=400.0)]
    drops = [EffectiveDrop.model_construct(id="d1", t=200.0, visible=True),
             EffectiveDrop.model_construct(id="d2", t=330.0, visible=True)]
    mo = ShotEffect(kind="motion", start=230.0, end=260.0, amount=0.1, scale_from=1.0, scale_to=1.1)
    gap = Shot(start=300.0, end=310.0, camera_id=None, recording_id=None, cut="beat", flags=["no_footage"])
    shots = [_shot(100.0, 160.3), _shot(160.3, 200.0, cam="c2", rec="r2"), _shot(200.0, 230.0, cam="c3", rec="r3"),
             _shot(230.0, 260.0, effects=[mo]), _shot(260.0, 300.0, cam="c2", rec="r2"), gap,
             _shot(310.0, 400.0, cam="c2", rec="r2")]
    seq = full_set_sequence(p, shots, _analysis(songs, parts, drops), ExportSettings(), (3.5, -2.0),
                            channels=lambda path: 1 if path.endswith("b.mp4") else 2)
    return write_xmeml([seq])


def _to_ten_places(xml):
    """The last digits of a sine differ between processors: 80.90169943749422 on one, …423 on another."""
    return re.sub(r"-?\d+\.\d{11,}", lambda m: f"{float(m[0]):.10f}", xml)


def test_full_set_export_unchanged():
    assert _to_ten_places(_rich_full_set()) == _to_ten_places(FULL_SET_GOLDEN.read_text())


# ------------------------------------------------------------------ the clip sequence

C0, C1 = 100.0, 130.0  # the clip's span (master time)
W, H = 5312, 2988  # GOPRO 1's picture


def f(t):
    return round((t - C0) * FPS)


def _a(songs=(), parts=(), drops=()):
    return EffectiveAnalysis.model_construct(music_span=(0.0, 1000.0), songs=list(songs), parts=list(parts),
                                             drops=list(drops), grid=Grid(), duration_s=1000.0)


def _clip(start=C0, end=C1, name="Peak", fade=2.0):
    return Clip(id="0123456789ab", start=start, end=end, name=name, source="span", created_at=datetime(2026, 1, 1),
                fade_out_s=fade)


def _edit(shots):
    return Edit(created_at=datetime(2026, 1, 1), seed=1, inputs_hash="h", settings=EditSettings(), shots=shots,
                stats=EditStats(alive=0, shots=len(shots), median_shot_beats=0.0, shares=[]), notes=[])


def _cams(sync1=None, sync2=None, files1=(("a.mp4", 2000.0),)):
    c1 = Camera(id="c1", label="GOPRO 1", recordings=[_rec("r1", list(files1), w=W, h=H)])
    c2 = Camera(id="c2", label="GOPRO 2", recordings=[_rec("r2", [("b.mp4", 3000.0)])])
    return _project([c1, c2], {"r1": sync1 or _sync(0.0), "r2": sync2 or _sync(0.0)})


def _seq(p, shots, a=None, clip=None, people=None):
    return clip_sequence(p, clip or _clip(), _edit(shots), a or _a(), people or (lambda _rid: None))


def _param(item, name):
    return next((x for x in item.params if x.name == name), None)


def _motion(a, z):
    return [ShotEffect(kind="motion", start=0.0, end=1.0, amount=abs(z - a), scale_from=a, scale_to=z)]


def test_clip_sequence_size_and_edges():
    drift = _sync(-64.68, drift=-17.8)
    p = _cams(sync2=drift)
    seq = _seq(p, [_shot(C0, 110.3), _shot(110.3, C1, cam="c2", rec="r2")])
    assert (seq.width, seq.height) == (1080, 1920) and seq.name == "Peak" and seq.rate.timebase == FPS
    assert seq.duration == f(C1) == 750
    v1 = seq.video[0]
    assert [i.name for i in v1] == ["a.mp4", "b.mp4"]
    assert v1[0].start == 0 and v1[0].end == v1[1].start == f(110.3) and v1[1].end == seq.duration
    assert v1[0].src_in == round(C0 * FPS)
    # the in-point follows the rounded start frame through the sync model, as the full set's does
    assert v1[1].src_in == round(to_recording(drift, C0 + v1[1].start / FPS) * FPS)
    assert all(i.src_out - i.src_in == i.end - i.start for i in v1)
    assert len(seq.video) == 1 and len(seq.audio) == 1


def test_clip_chapters_gaps_and_no_stand_ins():
    # GOPRO 1's recording starts 2 s into the clip and splits into two files at master 115 s
    p = _cams(sync1=_sync(102.0), files1=(("a1.mp4", 13.0), ("a2.mp4", 500.0)))
    gap = Shot(start=120.0, end=125.0, camera_id=None, recording_id=None, cut="beat", flags=["no_footage"])
    seq = _seq(p, [_shot(C0, 120.0), gap, _shot(125.0, C1, cam="c2", rec="r2")])
    v1 = seq.video[0]
    assert [(i.name, i.start, i.end) for i in v1] == [
        ("a1.mp4", f(102.0), f(115.0)), ("a2.mp4", f(115.0), f(120.0)), ("b.mp4", f(125.0), f(C1))]
    assert v1[1].src_in == 0
    assert [m.frame for m in seq.markers if m.name == "No footage here"] == [0, f(120.0)]


def test_clip_scale_fit():
    assert fit(W, H) * 100 == pytest.approx(64.257, abs=1e-3)
    p = _cams()
    plain, moved = _seq(p, [_shot(C0, 115.0), _shot(115.0, C1, effects=_motion(1.0, 1.2))]).video[0]
    sp = _param(plain, "scale")
    assert sp.keys == [] and sp.value == pytest.approx(64.257, abs=1e-3)
    mp = _param(moved, "scale")
    assert [k.frame for k in mp.keys] == [moved.start, moved.end - 1]
    assert [k.value for k in mp.keys] == pytest.approx([64.257 * 1.0, 64.257 * 1.2], abs=1e-2)


def test_clip_position_fixed_holds_window():
    p = _cams()
    p.vertical_framing = {"c1": Framing(mode="fixed", x=0.3)}
    own = Framing(mode="fixed", x=0.7)
    plain, moved, framed = _seq(p, [_shot(C0, 110.0), _shot(110.0, 120.0, effects=_motion(1.0, 1.2)),
                                    _shot(120.0, C1, framing=own)]).video[0]
    pos = _param(plain, "position")
    assert pos.keys == [] and pos.point == pytest.approx((offset_px(0.3, W, H, 1.0), 0.0))
    # a cut's own framing wins over the camera's
    assert _param(framed, "position").point == pytest.approx((offset_px(0.7, W, H, 1.0), 0.0))
    # with Motion: Position keys on the Scale keys' frames, the offset growing with the zoom, so the
    # window's centre stays on the same place in the picture
    sk, pk = _param(moved, "scale").keys, _param(moved, "position").keys
    assert [k.frame for k in pk] == [k.frame for k in sk] == [moved.start, moved.end - 1]
    for s_key, p_key in zip(sk, pk):
        zoom = s_key.value / (fit(W, H) * 100)
        dx, dy = p_key.point
        assert dy == 0 and dx == pytest.approx(offset_px(0.3, W, H, zoom))
        assert 0.5 - dx / (W * fit(W, H) * zoom) == pytest.approx(0.3)
    assert pk[1].point[0] / pk[0].point[0] == pytest.approx(sk[1].value / sk[0].value)


def _people(rate=4.0, n=1000, where=lambda t: 0.2):
    return PeopleAnalysis(rec_id="r1", proxy_mtime_ns=0, rate=rate,
                          samples=[[Box(x=where(i / rate), w=0.1, h=0.3, conf=0.9)] for i in range(n)])


def test_clip_position_follow_keys():
    sync = _sync(50.0)  # recording time = master - 50
    p = _cams(sync1=sync)
    p.vertical_framing = {"c1": Framing(mode="follow", x=0.5)}
    pa = _people(where=lambda t: 0.1 if t < 60.0 else 0.95)  # far left, then far right (both past the clamp)
    (item,) = _seq(p, [_shot(C0, C1)], people=lambda rid: pa if rid == "r1" else None).video[0]
    keys = _param(item, "position").keys
    frames = [k.frame for k in keys]
    assert frames[0] == item.start and frames[-1] == item.end - 1
    assert frames == sorted(set(frames))
    xs = [0.5 - k.point[0] / (W * fit(W, H)) for k in keys]
    assert all(clamp_x(x, W, H, 1.0) == pytest.approx(x) for x in xs)  # every key inside the picture
    assert xs[0] == pytest.approx(clamp_x(0.1, W, H, 1.0)) and xs[-1] == pytest.approx(clamp_x(0.95, W, H, 1.0))
    steps = zip(zip(frames, xs), zip(frames[1:], xs[1:]))
    moving = [(f0, f1) for (f0, x0), (f1, x1) in steps if abs(x1 - x0) > 0.001]  # over 3 px
    assert len(moving) >= 3
    assert moving[0][0] < f(to_master(sync, 60.0)) < moving[-1][1]  # already on its way as the DJ goes
    assert moving[-1][1] - moving[0][0] < 3 * FPS
    assert _param(item, "scale").keys == []  # no Motion: Scale holds


def test_clip_follow_with_motion_samples_scale_on_the_position_frames():
    p = _cams()
    p.vertical_framing = {"c1": Framing(mode="follow", x=0.5)}
    pa = _people(where=lambda t: 0.2 if t < 110.0 else 0.8)
    (item,) = _seq(p, [_shot(C0, C1, effects=_motion(1.0, 1.2))], people=lambda _rid: pa).video[0]
    pk, sk = _param(item, "position").keys, _param(item, "scale").keys
    assert [k.frame for k in sk] == [k.frame for k in pk]
    span = item.end - 1 - item.start
    for k in sk:
        assert k.value == pytest.approx(fit(W, H) * 100 * (1.0 + 0.2 * (k.frame - item.start) / span))


def test_clip_follow_without_people_is_framed_fixed():
    p = _cams()
    p.vertical_framing = {"c1": Framing(mode="follow", x=0.4)}
    (item,) = _seq(p, [_shot(C0, C1)]).video[0]
    pos = _param(item, "position")
    assert pos.keys == [] and pos.point == pytest.approx((offset_px(0.4, W, H, 1.0), 0.0))


def test_clip_master_fade():
    p = _cams()
    seq = _seq(p, [_shot(C0, C1)])
    (master,) = seq.audio[0]
    assert (master.start, master.end, master.src_in) == (0, seq.duration, round(C0 * FPS))
    keys = _param(master, "level").keys
    assert (keys[0].frame, keys[0].value) == (0, 0.0) and (keys[1].frame, keys[1].value) == (2, 1.0)
    last = seq.duration - 1
    assert keys[-1].frame == last and keys[-1].value == pytest.approx(0.0)
    fade = keys[2:]
    t_end = C0 + last / FPS
    assert fade[0].frame == round((t_end - 2.0 - C0) * FPS) and fade[0].value == pytest.approx(1.0)
    assert all(b.frame - a.frame in (2, 3) for a, b in zip(fade, fade[1:]))  # 0.1 s apart at 25 fps
    for k in fade:
        u = (C0 + k.frame / FPS - (t_end - 2.0)) / 2.0
        assert k.value == pytest.approx(rise(1 - u, "equal_power"), abs=0.03)
    assert all(a.value >= b.value for a, b in zip(fade, fade[1:]))


def test_clip_markers():
    p = _cams()
    songs = [EffectiveSong(id="s1", start=50.0, end=200.0, bpm=128.0, name="Opener")]
    parts = [EffectivePart(id="p1", kind="build", start=90.0, end=105.0),
             EffectivePart(id="p2", kind="drop", start=105.0, end=150.0),
             EffectivePart(id="p3", kind="groove", start=120.0, end=150.0, name="Ride")]
    drops = [EffectiveDrop.model_construct(id="d0", t=60.0, visible=True),
             EffectiveDrop.model_construct(id="d1", t=105.0, visible=True),
             EffectiveDrop.model_construct(id="d2", t=180.0, visible=True)]
    seq = _seq(p, [_shot(C0, C1)], _a(songs, parts, drops))
    assert [(m.frame, m.name) for m in seq.markers] == [(0, "Color"), (f(105.0), "Opener · Drop 2"),
                                                        (f(120.0), "Ride")]
    assert "GOPRO 1: no LUT" in seq.markers[0].comment


def test_clip_fingerprint_is_the_sequence_files_hash():
    p = _cams()
    args = (p, _clip(), _edit([_shot(C0, C1)]), _a(), lambda _rid: None)
    assert clip_fingerprint(*args) == hashlib.sha256(write_xmeml([clip_sequence(*args)]).encode()).hexdigest()


def test_clip_fingerprint_leaves_channel_counts_out():
    p = _cams()
    args = (p, _clip(), _edit([_shot(C0, C1)]), _a(), lambda _rid: None)
    four = clip_sequence(*args, channels=lambda _path: 4)  # read from the file while its drive is online
    assert any(m.audio_channels == 4 for m in four.media)
    assert sequence_fingerprint(four) == clip_fingerprint(*args, channels=lambda _path: 2)  # offline fallback
