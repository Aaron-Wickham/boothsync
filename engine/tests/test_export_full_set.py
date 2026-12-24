from datetime import datetime

import pytest

from boothsync.analysis.effective import EffectiveAnalysis, EffectiveDrop, EffectivePart, EffectiveSong
from boothsync.edit.models import Shot, ShotEffect
from boothsync.export.fades import fade_plan, master_gain, room_gain
from boothsync.export.full_set import (
    default_room_camera,
    effective,
    full_set_sequence,
    limits,
    room_cameras,
)
from boothsync.project.models import (
    Camera,
    ExportSettings,
    Fps,
    MediaInfo,
    Project,
    ProjectSettings,
    Recording,
    SyncResult,
)
from boothsync.sync.service import to_recording

FPS = 25
SPAN = (100.0, 400.0)  # music
S, E = 85.0, 415.0  # default 15 s handles


def _media(name, dur, w=3840, h=2160, audio=True, profile="standard", fps=FPS):
    return MediaInfo(
        path=f"/v/{name}", duration_s=dur, width=w, height=h, fps=Fps(num=fps, den=1), video_codec="h264",
        bit_depth=8, aspect_label="16:9", color_profile=profile, color_confidence=1.0, has_audio=audio,
        audio_sample_rate=48000, creation_time=None, camera_model=None, is_gopro=False, variable_fps=False,
    )


def _rec(rid, files, **kw):
    media = [_media(n, d, **kw) for n, d in files]
    return Recording(id=rid, files=[m.path for m in media], media=media, duration_s=sum(d for _, d in files))


def _sync(offset, drift=0.0, status="ok"):
    return SyncResult(offset_s=offset, drift_ppm=drift, confidence=0.9, status=status)


def _project(cams, sync, master_dur=2000.0, **settings):
    return Project(
        id="p", name="Set", created_at=datetime(2026, 1, 1), cameras=cams, sync=sync,
        master_audio=_media("master.wav", master_dur), settings=ProjectSettings(width=3840, height=2160, fps=Fps(num=FPS, den=1)),
        **settings,
    )


def _shot(a, b, cam="c1", rec="r1", **kw):
    return Shot(start=a, end=b, camera_id=cam, recording_id=rec, cut="beat", **kw)


def _analysis(songs=(), parts=(), drops=(), span=SPAN):
    return EffectiveAnalysis.model_construct(music_span=span, songs=list(songs), parts=list(parts), drops=list(drops))


def _basic(offset=0.0, dur=2000.0):
    cam = Camera(id="c1", label="GOPRO 1", recordings=[_rec("r1", [("a.mp4", dur)])])
    return _project([cam], {"r1": _sync(offset)})


def _seq(p, shots, a=None, settings=None, db=(0.0, 0.0)):
    return full_set_sequence(p, shots, a or _analysis(), settings or ExportSettings(), db)


def f(t, start=S, fps=FPS):
    return round((t - start) * fps)


def test_frames_shared_edges():
    p = _basic()
    shots = [_shot(100.0, 120.3), _shot(120.3, 150.7), _shot(150.7, 400.0)]
    seq = _seq(p, shots)
    v1 = seq.video[0]
    assert v1[0].start == 0
    assert all(a.end == b.start for a, b in zip(v1, v1[1:]))
    assert v1[1].start == f(120.3) and v1[2].start == f(150.7)
    assert v1[-1].end == seq.duration == round((E - S) * FPS)
    assert all(i.src_out - i.src_in == i.end - i.start for i in v1)
    assert seq.name == "Set · full set"
    assert (seq.width, seq.height) == (3840, 2160) and seq.rate.timebase == 25
    assert v1[0].name == "a.mp4"


def test_drift_in_point():
    fps = 30
    cam = Camera(id="c1", label="c", recordings=[_rec("r1", [("a.mp4", 3000.0)], fps=fps)])
    sync = _sync(-64.68, drift=-17.8)
    p = _project([cam], {"r1": sync})
    p.settings.fps = Fps(num=30, den=1)
    # master 1500 s is far outside the music span; make the span cover it
    a = _analysis(span=(1400.0, 1600.0))
    seq = full_set_sequence(p, [_shot(1400.0, 1500.0), _shot(1500.0, 1600.0)], a, ExportSettings(), (0.0, 0.0))
    item = seq.video[0][1]
    assert item.src_in == round(to_recording(sync, 1500.0) * fps)
    start = 1400.0 - 15  # the sequence start; the in-point follows the rounded start frame
    assert item.start == round((1500.0 - start) * fps)
    assert item.src_in == round((start + item.start / fps + 64.68) / (1 - 17.8e-6) * fps)


def test_chapter_split():
    cam = Camera(id="c1", label="c", recordings=[_rec("r1", [("c1.mp4", 150.0), ("c2.mp4", 150.0)])])
    p = _project([cam], {"r1": _sync(0.0)})
    seq = _seq(p, [_shot(100.0, 140.0), _shot(140.0, 160.0), _shot(160.0, 400.0)])
    v1 = seq.video[0]
    names = [i.name for i in v1]
    assert names == ["c1.mp4", "c1.mp4", "c2.mp4", "c2.mp4"]
    a, b = v1[1], v1[2]
    assert a.end == b.start == f(150.0)
    assert b.src_in == 0
    assert (b.end - b.start) + (a.end - a.start) == f(160.0) - f(140.0)
    assert len({m.id for m in seq.media}) == len(seq.media) == 3  # two chapters + master
    dur = {m.id: m.duration for m in seq.media}
    assert all(i.src_out <= dur[i.media_id] and i.src_in >= 0 for i in v1)


def test_start_before_master():
    # master file starts at 0; music at 10 s, so S = -5 s
    cam = Camera(id="c1", label="c", recordings=[_rec("r1", [("a.mp4", 1000.0)])])
    p = _project([cam], {"r1": _sync(-100.0)})
    span = (10.0, 300.0)
    s = ExportSettings(lead_s=15)
    seq = full_set_sequence(p, [_shot(10.0, 300.0)], _analysis(span=span), s, (0.0, 0.0))
    start = 10.0 - 15
    a1 = seq.audio[0][0]
    assert a1.start == round((0 - start) * FPS) == 125 and a1.src_in == 0
    assert seq.video[0][0].start == 0
    assert seq.audio[1][0].start == 0
    for track in seq.video + seq.audio:
        for it in track:
            assert it.start >= 0 and it.src_in >= 0
            assert all(k.frame >= it.start for prm in it.params for k in prm.keys)


def test_first_and_last_cut_extended():
    # camera 1 picture only [100, 400]; camera 2 covers the whole thing
    c1 = Camera(id="c1", label="c1", recordings=[_rec("r1", [("a.mp4", 300.0)])])
    c2 = Camera(id="c2", label="c2", recordings=[_rec("r2", [("b.mp4", 1000.0)])])
    p = _project([c1, c2], {"r1": _sync(100.0), "r2": _sync(0.0)})
    seq = _seq(p, [_shot(100.0, 200.0), _shot(200.0, 400.0)])
    v1 = seq.video[0]
    assert [i.name for i in v1] == ["b.mp4", "a.mp4", "a.mp4", "b.mp4"]
    assert v1[0].start == 0 and v1[0].end == v1[1].start == f(100.0)
    assert v1[0].src_in == round(S * FPS)
    assert v1[1].src_in == 0
    assert v1[-1].start == f(400.0) and v1[-1].end == seq.duration


def test_first_cut_on_covering_camera_starts_at_zero():
    p = _basic()
    seq = _seq(p, [_shot(100.0, 200.0), _shot(200.0, 400.0)])
    assert seq.video[0][0].start == 0 and seq.video[0][0].src_in == round(S * FPS)
    assert seq.video[0][-1].end == seq.duration


def test_no_footage_gap():
    p = _basic()
    gap = Shot(start=200.0, end=230.0, camera_id=None, recording_id=None, cut="beat", flags=["no_footage"])
    seq = _seq(p, [_shot(100.0, 200.0), gap, _shot(230.0, 400.0)])
    v1 = seq.video[0]
    assert len(v1) == 2
    assert v1[0].end == f(200.0) and v1[1].start == f(230.0)
    m = [m for m in seq.markers if m.name == "No footage here"]
    assert [x.frame for x in m] == [f(200.0)]


def test_fit_scale_and_motion_keys():
    cam = Camera(id="c1", label="c", recordings=[_rec("r1", [("a.mp4", 2000.0)], w=5312, h=2988)])
    p = _project([cam], {"r1": _sync(0.0)})
    mo = ShotEffect(kind="motion", start=150.0, end=200.0, amount=0.12, scale_from=1.0, scale_to=1.12)
    seq = _seq(p, [_shot(100.0, 150.0), _shot(150.0, 200.0, effects=[mo]), _shot(200.0, 400.0)])
    plain, moved = seq.video[0][0], seq.video[0][1]
    fit = 3840 / 5312 * 100
    assert fit == pytest.approx(72.289, abs=1e-3)
    sp = next(x for x in plain.params if x.name == "scale")
    assert sp.keys == [] and sp.value == pytest.approx(fit)
    mp = next(x for x in moved.params if x.name == "scale")
    assert [k.frame for k in mp.keys] == [moved.start, moved.end - 1]
    assert [round(k.value, 2) for k in mp.keys] == [72.29, 80.96]

    wide = Camera(id="c1", label="c", recordings=[_rec("r1", [("a.mp4", 2000.0)], w=2704, h=2366)])
    p2 = _project([wide], {"r1": _sync(0.0)})
    it = _seq(p2, [_shot(100.0, 400.0)]).video[0][0]
    assert next(x for x in it.params if x.name == "scale").value == pytest.approx(3840 / 2704 * 100)


def _keys(item, name):
    return next(x for x in item.params if x.name == name).keys


def test_fades_on_tracks():
    c1 = Camera(id="c1", label="c1", recordings=[_rec("r1", [("a.mp4", 2000.0)])])
    c2 = Camera(id="c2", label="c2", recordings=[_rec("r2", [("room.mp4", 2000.0)])])
    p = _project([c1, c2], {"r1": _sync(0.0), "r2": _sync(0.0)})
    s = ExportSettings(room_camera_id="c2")
    seq = _seq(p, [_shot(100.0, 250.0), _shot(250.0, 400.0)], settings=s, db=(6.0, -6.0))
    plan = fade_plan(s, SPAN, 15, 15)

    v1 = seq.video[0]
    up = _keys(v1[0], "opacity")
    assert up[0].frame == 0 and up[0].value == pytest.approx(0)
    assert up[-1].frame == f(S + 1.0) and up[-1].value == pytest.approx(100)
    down = _keys(v1[-1], "opacity")
    assert down[0].frame == f(E - 1.0) and down[0].value == pytest.approx(100)
    assert down[-1].frame == seq.duration - 1 and down[-1].value == pytest.approx(0, abs=0.5)

    master, room = seq.audio
    assert len(master) == 1 and master[0].name == "master.wav"
    mk = _keys(master[0], "level")
    ups = [k for k in mk if k.frame <= f(SPAN[0] + 2.0)]
    assert ups[0].frame == f(SPAN[0]) and ups[0].value == pytest.approx(0)
    assert ups[-1].value == pytest.approx(1.0)
    downs = [k for k in mk if k.frame >= f(SPAN[1] - 2.0)]
    assert downs[0].frame == f(SPAN[1] - 2.0) and downs[-1].frame == f(SPAN[1])
    assert downs[-1].value == pytest.approx(0)
    mid = next(k for k in mk if k.frame == f(SPAN[0] + 1.0))
    assert mid.value == pytest.approx(master_gain(SPAN[0] + 1.0, plan), abs=1e-6)

    assert len(room) == 2 and {i.name for i in room} == {"room.mp4"}
    intro, outro = room
    # each fade's last key (0) needs a frame of its own: one extra frame over the window's far edge
    assert (intro.start, intro.end) == (0, f(SPAN[0] + 2.0) + 1)
    assert (outro.start, outro.end) == (f(SPAN[1] - 2.0) - 1, seq.duration)
    for item, db in ((intro, 6.0), (outro, -6.0)):
        for k in _keys(item, "level"):
            t = S + k.frame / FPS
            assert k.value == pytest.approx(10 ** (db / 20) * room_gain(t, plan), abs=0.07)
    assert max(k.value for k in _keys(intro, "level")) == pytest.approx(10 ** (6 / 20))
    assert _keys(intro, "level")[0].value == pytest.approx(0)
    assert _keys(outro, "level")[-1].value == pytest.approx(0, abs=1e-6)


def test_unequal_fades_per_track():
    c1 = Camera(id="c1", label="c1", recordings=[_rec("r1", [("a.mp4", 2000.0)])])
    p = _project([c1], {"r1": _sync(0.0)})
    s = ExportSettings(picture_fade_s=2.0, room_fade_s=1.0, crossfade_s=3.0, lead_s=15, tail_s=15)
    seq = _seq(p, [_shot(100.0, 400.0)], settings=s)
    pic = [k for k in _keys(seq.video[0][0], "opacity") if k.frame <= 2 * FPS]
    assert pic[-1].frame - pic[0].frame == 2 * FPS
    room = seq.audio[1][0]
    rk = _keys(room, "level")
    first = [k for k in rk if k.frame <= 1 * FPS]
    assert first[-1].frame == 1 * FPS and first[-1].value == pytest.approx(1.0)
    mk = _keys(seq.audio[0][0], "level")
    rising = [k for k in mk if k.frame <= f(SPAN[0] + 3.0)]
    assert rising[-1].frame - rising[0].frame == 3 * FPS


def test_markers():
    c1 = Camera(id="c1", label="GOPRO 1", recordings=[_rec("r1", [("a.mp4", 2000.0)])])
    c2 = Camera(id="c2", label="GOPRO 2", recordings=[_rec("r2", [("b.mp4", 2000.0)], profile="gp_log")])
    c3 = Camera(id="c3", label="PHONE", recordings=[_rec("r3", [("c.mp4", 2000.0)], profile="hdr_hlg")])
    c4 = Camera(id="c4", label="DRONE", recordings=[_rec("r4", [("d.mp4", 2000.0)], profile="hdr_pq")])
    p = _project([c1, c2, c3, c4], {f"r{i}": _sync(0.0) for i in range(1, 5)})
    songs = [
        EffectiveSong(id="s1", start=100.0, end=250.0, bpm=128.0, name="Opener"),
        EffectiveSong(id="s2", start=250.0, end=400.0, bpm=128.0),
    ]
    kinds = ["intro", "build", "drop", "groove", "drop", "mix"]
    parts = [
        EffectivePart(id=f"p{i}", kind=k, start=100.0 + i * 50, end=150.0 + i * 50) for i, k in enumerate(kinds)
    ]
    drops = [
        EffectiveDrop.model_construct(id="d1", t=200.0, visible=True),
        EffectiveDrop.model_construct(id="d2", t=300.0, visible=True),
        EffectiveDrop.model_construct(id="d3", t=350.0, visible=False),
    ]
    seq = _seq(p, [_shot(100.0, 400.0)], _analysis(songs, parts, drops))
    by = {(m.name, m.frame) for m in seq.markers}
    assert ("Opener", f(100.0)) in by and ("Song 2", f(250.0)) in by
    # drops are named as the app names them: per song, "{song} · Drop {k}"; a drop section starting on a
    # drop is that one marker
    for name, t in [("Intro", 100), ("Build", 150), ("Opener · Drop 1", 200), ("Groove", 250),
                    ("Song 2 · Drop 1", 300), ("Mix", 350)]:
        assert (name, f(float(t))) in by
    drop_markers = [m for m in seq.markers if "Drop" in m.name]
    assert len(drop_markers) == 2  # one marker per drop, no hidden drop
    frames = [m.frame for m in drop_markers]
    assert len(frames) == len(set(frames))
    colour = next(m for m in seq.markers if m.name == "Colour")
    assert colour.frame == 0
    assert "GOPRO 1: no LUT" in colour.comment
    assert "GOPRO 2: filmed in GP-Log, add its colour file (saved beside this export)" in colour.comment
    assert "PHONE: HDR: tone-map to Rec.709" in colour.comment
    assert "DRONE: HDR: tone-map to Rec.709" in colour.comment
    assert all(m.frame >= 0 for m in seq.markers)


def _two_cams():
    # c1: picture + sound from 50 s; c2: sound from 95 s (starts 5 s before the music); c3: no sound
    c1 = Camera(id="c1", label="c1", recordings=[_rec("r1", [("a.mp4", 2000.0)])])
    c2 = Camera(id="c2", label="c2", recordings=[_rec("r2", [("b.mp4", 800.0)])])
    c3 = Camera(id="c3", label="c3", recordings=[_rec("r3", [("c.mp4", 2000.0)], audio=False)])
    return _project([c1, c2, c3], {"r1": _sync(50.0), "r2": _sync(95.0), "r3": _sync(0.0)})


def test_limits_follow_room_camera():
    p = _two_cams()
    rc = {c.camera_id: c for c in room_cameras(p, SPAN)}
    assert rc["c1"].has_sound and rc["c1"].lead_max_s == 50 and rc["c1"].tail_max_s == 1650
    assert rc["c2"].lead_max_s == 5 and rc["c2"].tail_max_s == 495
    assert not rc["c3"].has_sound and rc["c3"].lead_max_s == 0 and rc["c3"].tail_max_s == 0
    assert default_room_camera(p, SPAN) == "c1"

    # picture from c3 starts at 0 so the picture is never the limit; the room camera is
    lim = limits(p, ExportSettings(room_camera_id="c2"), SPAN)
    assert (lim.lead_min, lim.tail_min) == (1, 1)
    assert lim.lead_max == 5 and lim.tail_max == 495
    lim1 = limits(p, ExportSettings(room_camera_id="c1"), SPAN)
    assert lim1.lead_max == 50
    # no room camera chosen: default one
    assert limits(p, ExportSettings(), SPAN).lead_max == 50
    # fades round up into the minimum
    lim2 = limits(p, ExportSettings(picture_fade_s=2.5, room_fade_s=1.0), SPAN)
    assert lim2.lead_min == 3 == lim2.tail_min
    # min wins over a too-early camera
    lim3 = limits(p, ExportSettings(room_camera_id="c2", picture_fade_s=10.0, room_fade_s=10.0), SPAN)
    assert lim3.lead_max == 10 == lim3.lead_min


def test_default_room_camera_falls_back():
    c2 = Camera(id="c2", label="c2", recordings=[_rec("r2", [("b.mp4", 800.0)])])
    c3 = Camera(id="c3", label="c3", recordings=[_rec("r3", [("c.mp4", 2000.0)], audio=False)])
    p = _project([c3, c2], {"r2": _sync(95.0), "r3": _sync(0.0)})
    assert default_room_camera(p, SPAN) == "c2"
    p2 = _project([c3], {"r3": _sync(0.0)})
    assert default_room_camera(p2, SPAN) is None


def test_effective_clamps_but_keeps_stored():
    p = _two_cams()
    s = ExportSettings(lead_s=40, tail_s=15, room_camera_id="c2")
    lim = limits(p, s, SPAN)
    eff = effective(s, lim, SPAN)
    assert (eff.lead_s, eff.lead_clamped) == (5, True)
    assert (eff.tail_s, eff.tail_clamped) == (15, False)
    assert eff.start == 95.0 and eff.end == 415.0
    assert s.lead_s == 40  # stored value untouched
    # and the sequence uses the clamped start
    seq = full_set_sequence(p, [_shot(100.0, 400.0, cam="c1", rec="r1")], _analysis(), s, (0.0, 0.0))
    assert seq.duration == round((415.0 - 95.0) * FPS)
    s2 = ExportSettings(lead_s=0, tail_s=15, room_camera_id="c2")
    assert effective(s2, limits(p, s2, SPAN), SPAN).lead_s == 1


def test_music_shorter_than_two_crossfades_is_refused():
    p = _two_cams()
    s = ExportSettings(crossfade_s=2.0)
    with pytest.raises(ValueError, match="crossfade"):
        limits(p, s, (100.0, 103.0))
    with pytest.raises(ValueError, match="crossfade"):
        effective(s, limits(p, ExportSettings(), SPAN), (100.0, 103.0))


def test_chapter_split_fuzz_never_runs_past_file_or_gaps():
    import random

    rnd = random.Random(7)
    for _ in range(40):
        lens = [rnd.uniform(150.3, 260.9) for _ in range(3)]
        off = rnd.uniform(-60.0, -0.3)
        drift = rnd.uniform(-30, 30)
        cam = Camera(id="c1", label="c", recordings=[_rec("r1", [(f"f{i}.mp4", d) for i, d in enumerate(lens)])])
        p = _project([cam], {"r1": _sync(off, drift)})
        cuts = sorted(rnd.uniform(100.0, 400.0) for _ in range(25))
        edges = [100.0] + cuts + [400.0]
        shots = [_shot(a, b) for a, b in zip(edges, edges[1:])]
        seq = _seq(p, shots)
        dur = {m.id: m.duration for m in seq.media}
        v1 = seq.video[0]
        assert v1[0].start == 0 and v1[-1].end == seq.duration
        assert all(a.end == b.start for a, b in zip(v1, v1[1:]))
        for track in seq.video + seq.audio:
            assert all(0 <= i.src_in and i.src_out <= dur[i.media_id] for i in track)
            assert all(i.src_out - i.src_in == i.end - i.start for i in track)  # always 100% speed


def test_stand_in_prefers_same_camera_and_chains():
    c1 = Camera(id="c1", label="c1", recordings=[
        _rec("a", [("pre.mp4", 100.0)]), _rec("b", [("main.mp4", 280.0)]),
        _rec("c", [("post1.mp4", 20.0)]), _rec("d", [("post2.mp4", 100.0)]),
    ])
    c2 = Camera(id="c2", label="c2", recordings=[_rec("r2", [("other.mp4", 1000.0)])])
    p = _project([c1, c2], {"a": _sync(0.0), "b": _sync(100.0), "c": _sync(380.0), "d": _sync(400.0), "r2": _sync(0.0)})
    seq = _seq(p, [_shot(100.0, 250.0, rec="b"), _shot(250.0, 380.0, rec="b")])
    v1 = seq.video[0]
    assert [i.name for i in v1] == ["pre.mp4", "main.mp4", "main.mp4", "post1.mp4", "post2.mp4"]
    assert v1[0].start == 0 and v1[0].end == v1[1].start == f(100.0)
    assert all(a.end == b.start for a, b in zip(v1, v1[1:])) and v1[-1].end == seq.duration
    assert not [m for m in seq.markers if m.name == "No footage here"]


def test_stand_in_falls_back_to_another_camera():
    c1 = Camera(id="c1", label="c1", recordings=[_rec("r1", [("a.mp4", 300.0)])])
    c2 = Camera(id="c2", label="c2", recordings=[_rec("r2", [("b.mp4", 1000.0)])])
    p = _project([c1, c2], {"r1": _sync(100.0), "r2": _sync(0.0)})
    seq = _seq(p, [_shot(100.0, 400.0)])
    assert [i.name for i in seq.video[0]] == ["b.mp4", "a.mp4", "b.mp4"]


def test_partly_covered_cut_marks_its_gap():
    cam = Camera(id="c1", label="c1", recordings=[_rec("r1", [("a.mp4", 250.0)])])
    p = _project([cam], {"r1": _sync(0.0)})  # picture [0, 250]
    seq = _seq(p, [_shot(100.0, 200.0), _shot(200.0, 400.0)])
    v1 = seq.video[0]
    assert v1[-1].end == f(250.0) < seq.duration
    assert [m.frame for m in seq.markers if m.name == "No footage here"] == [f(250.0)]


def test_channels_parameter_sets_master_and_room_channel_counts():
    p = _basic()
    seq = full_set_sequence(p, [_shot(100.0, 400.0)], _analysis(), ExportSettings(), (0.0, 0.0),
                            channels=lambda path: 1 if path.endswith("master.wav") else 2)
    by_name = {m.path.rsplit("/", 1)[-1]: m for m in seq.media}
    assert by_name["master.wav"].audio_channels == 1
    assert by_name["a.mp4"].audio_channels == 2
    default = _seq(p, [_shot(100.0, 400.0)])
    assert {m.audio_channels for m in default.media if m.path.endswith("master.wav")} == {2}


def test_room_fade_end_keys_land_inside_their_items():
    # a #012-like set: room camera covers all of it, fractional music edges
    cam = Camera(id="c1", label="c1", recordings=[_rec("r1", [("a.mp4", 2000.0)])])
    p = _project([cam], {"r1": _sync(0.0)})
    span = (100.37, 400.81)
    seq = _seq(p, [_shot(100.37, 400.81)], _analysis(span=span), ExportSettings(room_camera_id="c1"))
    room = seq.audio[1]
    intro, outro = room[0], room[-1]
    assert intro.start == 0 and _keys(intro, "level")[-1].value == 0.0
    assert _keys(intro, "level")[-1].frame <= intro.end - 1
    assert _keys(outro, "level")[0].value == 0.0
    assert _keys(outro, "level")[0].frame >= outro.start
    for it in room:
        assert it.src_out - it.src_in == it.end - it.start


def test_every_part_kind_has_a_marker_label():
    from boothsync.export.common import _LABEL
    from boothsync.project.models import PART_KINDS
    assert set(_LABEL) == set(PART_KINDS)
    assert _LABEL["breakdown"] == "Breakdown" and _LABEL["outro"] == "Outro"


def test_drop_markers_use_the_apps_names_and_never_collide():
    # five drops over two songs; drop sections start at drops 1 and 4
    p = _basic()
    songs = [
        EffectiveSong(id="s1", start=100.0, end=250.0, bpm=128.0, name="Opener"),
        EffectiveSong(id="s2", start=250.0, end=400.0, bpm=128.0),
    ]
    drops = [EffectiveDrop.model_construct(id=f"d{i}", t=t, visible=True)
             for i, t in enumerate([120.0, 160.0, 200.0, 280.0, 330.0], start=1)]
    parts = [
        EffectivePart(id="p1", kind="intro", start=100.0, end=120.0, name="Warm-up"),
        EffectivePart(id="p2", kind="drop", start=120.0, end=250.0),
        EffectivePart(id="p3", kind="build", start=250.0, end=280.0),
        EffectivePart(id="p4", kind="drop", start=280.0, end=400.0, name="Big one"),
    ]
    seq = _seq(p, [_shot(100.0, 400.0)], _analysis(songs, parts, drops))
    names = [m.name for m in seq.markers if m.name not in ("Colour",)]
    want = [("Opener · Drop 1", 120), ("Opener · Drop 2", 160), ("Opener · Drop 3", 200),
            ("Song 2 · Drop 1", 280), ("Song 2 · Drop 2", 330)]
    by = {(m.name, m.frame) for m in seq.markers}
    for name, t in want:
        assert (name, f(float(t))) in by
    drop_names = [n for n in names if "Drop" in n]
    assert drop_names == [n for n, _ in want]  # every drop once, no duplicate names
    assert len(set(names)) == len(names)
    assert ("Warm-up", f(100.0)) in by and ("Build", f(250.0)) in by
    assert not [m for m in seq.markers if m.frame in (f(120.0), f(280.0)) and "Drop" not in m.name]


def _scale_keys(item):
    return next(x for x in item.params if x.name == "scale").keys


def test_stretched_first_and_last_cut_motion_ramps_from_their_own_picture():
    # GOPRO 1's recording has picture [92, 405]: a stand-in (c2) covers [85, 92] and [405, 415]
    c1 = Camera(id="c1", label="c1", recordings=[_rec("r1", [("a.mp4", 313.0)])])
    c2 = Camera(id="c2", label="c2", recordings=[_rec("r2", [("b.mp4", 1000.0)])])
    p = _project([c1, c2], {"r1": _sync(92.0), "r2": _sync(0.0)})
    m_in = ShotEffect(kind="motion", start=100.0, end=200.0, amount=0.12, scale_from=1.0, scale_to=1.12)
    m_out = ShotEffect(kind="motion", start=200.0, end=400.0, amount=0.1, scale_from=1.1, scale_to=1.0)
    seq = _seq(p, [_shot(100.0, 200.0, effects=[m_in]), _shot(200.0, 400.0, effects=[m_out])])
    v1 = seq.video[0]
    assert [i.name for i in v1] == ["b.mp4", "a.mp4", "a.mp4", "b.mp4"]
    stand0, first, last, stand1 = v1
    assert _scale_keys(stand0) == [] and _scale_keys(stand1) == []
    # the stretched first cut runs [92, 200]: its Motion over that whole span (the app: 1.0 at 92, 1.12 at 200)
    k = _scale_keys(first)
    assert (first.start, first.end) == (f(92.0), f(200.0))
    assert [x.frame for x in k] == [f(92.0), f(200.0) - 1]
    assert [round(x.value, 3) for x in k] == [100.0, 112.0]
    # the stretched last cut runs [200, 405]
    k = _scale_keys(last)
    assert (last.start, last.end) == (f(200.0), f(405.0))
    assert [x.frame for x in k] == [f(200.0), f(405.0) - 1]
    assert [round(x.value, 3) for x in k] == [110.0, 100.0]
    # Premiere's straight line through those keys meets the app's eased curve halfway (smoothstep(0.5) = 0.5)
    mid = f(146.0)
    k0 = _scale_keys(first)
    v_mid = k0[0].value + (k0[1].value - k0[0].value) * (mid - k0[0].frame) / (k0[1].frame - k0[0].frame)
    assert v_mid == pytest.approx(106.0, abs=0.01)


def test_stretched_cut_without_stand_in_ramps_over_the_whole_stretch():
    p = _basic()
    mo = ShotEffect(kind="motion", start=100.0, end=400.0, amount=0.12, scale_from=1.0, scale_to=1.12)
    item = _seq(p, [_shot(100.0, 400.0, effects=[mo])]).video[0][0]
    k = _scale_keys(item)
    assert [x.frame for x in k] == [0, round((E - S) * FPS) - 1] and item.end == round((E - S) * FPS)
    assert [round(x.value, 3) for x in k] == [100.0, 112.0]


def test_no_footage_first_and_last_cut_get_stand_ins_for_the_stretch():
    c1 = Camera(id="c1", label="c1", recordings=[_rec("r1", [("a.mp4", 2000.0)])])
    p = _project([c1], {"r1": _sync(0.0)})
    gap0 = Shot(start=100.0, end=150.0, camera_id=None, recording_id=None, cut="beat", flags=["no_footage"])
    gap1 = Shot(start=350.0, end=400.0, camera_id=None, recording_id=None, cut="beat", flags=["no_footage"])
    seq = _seq(p, [gap0, _shot(150.0, 350.0), gap1])
    v1 = seq.video[0]
    assert [(i.start, i.end) for i in v1] == [(0, f(100.0)), (f(150.0), f(350.0)), (f(400.0), seq.duration)]
    assert [m.frame for m in seq.markers if m.name == "No footage here"] == [f(100.0), f(350.0)]
    assert all(_scale_keys(i) == [] for i in v1)


def test_room_sound_that_starts_after_the_start_fades_in_from_its_own_start():
    # the room camera's sound (and picture) runs [99.5, 400.5]: the 1 s minimum lead puts S at 99
    cam = Camera(id="c1", label="c1", recordings=[_rec("r1", [("a.mp4", 301.0)])])
    p = _project([cam], {"r1": _sync(99.5)})
    s = ExportSettings(room_camera_id="c1")
    a = _analysis()
    seq = full_set_sequence(p, [_shot(100.0, 400.0)], a, s, (0.0, 0.0))
    start = 99.0

    def fr(t):
        return round((t - start) * FPS)

    intro, outro = seq.audio[1][0], seq.audio[1][-1]
    assert intro.start == fr(99.5)
    k = _keys(intro, "level")
    assert k[0].frame == intro.start and k[0].value == pytest.approx(0.0)
    half = next(x for x in k if x.frame == fr(100.0))  # half way up its own 1 s ramp, the crossfade not yet begun
    assert half.value == pytest.approx(0.7071, abs=1e-3)
    assert next(x.value for x in intro.params if x.name == "level") == pytest.approx(0.0)
    assert outro.end == fr(400.5)
    k = _keys(outro, "level")
    assert k[-1].frame == outro.end - 1 and k[-1].value == pytest.approx(0.0, abs=1e-6)
    # keys are sampled every 0.1 s from the outro's first frame, so the one on 400.0 is a sample a hair earlier
    assert next(x for x in k if x.frame == fr(400.0)).value == pytest.approx(0.7071, abs=0.03)
    assert [x.value for x in k if x.frame >= fr(400.0)] == sorted((x.value for x in k if x.frame >= fr(400.0)), reverse=True)


def test_music_needs_a_few_frames_between_the_two_crossfades():
    p = _basic()
    s = ExportSettings(crossfade_s=2.0)
    with pytest.raises(ValueError, match="crossfade"):
        limits(p, s, (100.0, 104.14))
    span = (100.0, 104.15)
    seq = _seq(p, [_shot(100.0, 104.15)], _analysis(span=span), s)
    intro, outro = seq.audio[1]
    assert intro.end <= outro.start  # the two room items on one track never overlap


def test_a_camera_with_no_footage_is_not_a_room_choice():
    p = _two_cams()
    p.cameras.append(Camera(id="c4", label="Broken Card", recordings=[]))
    assert [c.camera_id for c in room_cameras(p, SPAN)] == ["c1", "c2", "c3"]


def test_a_held_frame_is_a_still_image_not_black():
    p = _basic(dur=300.0)  # r1 has picture 0-300 s
    held = Shot(start=300.0, end=400.0, camera_id="c1", recording_id="r1", cut="hold", hold=299.95, flags=["held_frame"])
    seq = _seq(p, [_shot(100.0, 300.0), held])
    v1 = seq.video[0]
    assert [x.start for x in v1] == [0, f(300.0)] and v1[-1].end == seq.duration  # no empty frames, tail included
    still = v1[-1]
    media = {m.id: m for m in seq.media}[still.media_id]
    assert media.path.endswith("r1-299950.png") and media.audio_channels == 0
    assert (still.src_in, still.src_out) == (0, seq.duration - f(300.0))
    assert not [m for m in seq.markers if m.name == "No footage here"]
    assert [m.frame for m in seq.markers if m.name == "Held frame: no camera has picture"] == [f(300.0)]


def test_a_held_frame_writes_its_still_once(tmp_path, monkeypatch):
    import boothsync.export.common as common
    calls = []

    def fake_run(cmd, **kw):
        calls.append(cmd)
        open(cmd[-1], "wb").write(b"png")

    monkeypatch.setattr(common.subprocess, "run", fake_run)
    p = _basic(dur=300.0)
    held = Shot(start=300.0, end=400.0, camera_id="c1", recording_id="r1", cut="hold", hold=299.95, flags=["held_frame"])
    for _ in range(2):
        full_set_sequence(p, [_shot(100.0, 300.0), held], _analysis(), ExportSettings(), (0.0, 0.0), stills=tmp_path)
    assert len(calls) == 1 and (tmp_path / "r1-299950.png").exists()
    assert calls[0][calls[0].index("-ss") + 1] == "299.950"


def test_a_held_frame_that_cannot_be_saved_is_not_referenced_and_is_reported(tmp_path, monkeypatch):
    """ffmpeg fails on the still: the XML must not point at a PNG that isn't there, and the export says so."""
    import subprocess

    import boothsync.export.common as common

    def fail(cmd, **kw):
        raise subprocess.CalledProcessError(1, cmd)

    monkeypatch.setattr(common.subprocess, "run", fail)
    p = _basic(dur=300.0)
    held = Shot(start=300.0, end=400.0, camera_id="c1", recording_id="r1", cut="hold", hold=299.95, flags=["held_frame"])
    problems: list[str] = []
    seq = full_set_sequence(p, [_shot(100.0, 300.0), held], _analysis(), ExportSettings(), (0.0, 0.0),
                            stills=tmp_path, problems=problems)
    assert not [m for m in seq.media if m.path.endswith(".png")]
    assert len(problems) == 1 and "held frame" in problems[0].lower() and "couldn't be saved" in problems[0]
    assert [m.frame for m in seq.markers if m.name == "No footage here"] == [f(300.0)]
    assert not [m for m in seq.markers if m.name.startswith("Held frame")]


def test_the_sequence_starts_on_a_master_frame_so_the_master_audio_is_not_half_a_frame_off():
    """S = M0 - lead is rarely on a frame of the master. The master's in-point can only be a whole frame, so
    the sequence starts on one: frame 0 is exactly the master's in-point, and the picture follows that."""
    span = (100.013, 400.0)  # S = 85.013 s: frame 2125.325 of the master
    p = _basic()
    seq = full_set_sequence(p, [_shot(100.013, 250.0), _shot(250.0, 400.0)], _analysis(span=span), ExportSettings(), (0.0, 0.0))
    master = seq.audio[0][0]
    assert (master.start, master.src_in) == (0, 2125)
    start = master.src_in / FPS  # the master moment at sequence frame 0
    first, second = seq.video[0]
    assert first.start == 0 and first.src_in == round(start * FPS)  # the camera (offset 0) at that same moment
    assert second.start == round((250.0 - start) * FPS) and second.src_in == round((start + second.start / FPS) * FPS)
    assert seq.duration == round((415.0 - start) * FPS)
    from boothsync.export.full_set import sequence_window
    assert sequence_window(p, ExportSettings(), span) == (start, seq.duration / FPS)


def test_a_flash_into_a_drop_is_a_dip_to_white_on_its_cut_in_the_xml():
    import xml.etree.ElementTree as ET

    from boothsync.export.xmeml import write_xmeml

    cam = Camera(id="c1", label="c", recordings=[_rec("r1", [("a.mp4", 2000.0)])])
    p = _project([cam], {"r1": _sync(0.0)})
    flash = ShotEffect(kind="motion", start=150.0, end=150.25, amount=1.0, style="flash")
    seq = _seq(p, [_shot(100.0, 150.0), _shot(150.0, 200.0, effects=[flash]), _shot(200.0, 400.0)])
    (tr,) = seq.transitions
    assert (tr.frame, tr.frames) == (f(150.0), f(150.25) - f(150.0))
    assert not any(x.name == "scale" and x.keys for x in seq.video[0][1].params)  # no Motion for a flash
    item = ET.fromstring(write_xmeml([seq])).find(".//transitionitem")
    assert (int(item.findtext("start")), int(item.findtext("end"))) == (tr.frame - tr.frames, tr.frame + tr.frames)
