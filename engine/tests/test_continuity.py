"""The continuity check (boothsync.edit.continuity) and the rules it checks: slivers, start-up and stop frames,
bad picture, held frames, sync confidence, zoom caps, odd-shaped cameras, frame rates, the opening shot.

The property test makes the edit over hundreds of seeds x settings x coverage patterns (gaps, one-camera
stretches, chapter splits, short restart clips, bad-picture stretches) and checks the result finds nothing
but the frozen frames no camera could avoid."""
from __future__ import annotations

import random
from datetime import datetime

import numpy as np
import pytest
from test_edit_cadence import make

from boothsync.edit import guard
from boothsync.edit.continuity import check_edit
from boothsync.edit.effects import place_effects
from boothsync.edit.footage import footage_tracks, recording_owner, recording_spans
from boothsync.edit.generate import generate
from boothsync.edit.models import Edit, EditStats, Shot, ShotEffect
from boothsync.edit.picture import ensure_picture, is_sliver, whole_shots
from boothsync.edit.video import VideoAnalysis
from boothsync.project.models import (
    Camera,
    EditSettings,
    EffectSettings,
    Fps,
    MediaInfo,
    Project,
    ProjectSettings,
    Recording,
    SyncResult,
    camera_zoom,
)

NOW = datetime(2026, 1, 1)


def media(w=3840, h=2160, fps=(30000, 1001)):
    return MediaInfo(path="x.mp4", duration_s=1.0, width=w, height=h, fps=Fps(num=fps[0], den=fps[1]),
                     video_codec="h264", bit_depth=8, aspect_label="16:9", color_profile="standard",
                     color_confidence=1.0, has_audio=True, audio_sample_rate=48000, creation_time=None,
                     camera_model=None, is_gopro=False, variable_fps=False)


def project(cams, *, seq=(1920, 1080), status=None, size=None, fps=None):
    """cams: [(camera_id, role, [(rec_id, master_offset, duration_s)])]; `status` / `size` / `fps`: per rec id."""
    cameras, sync = [], {}
    status, size, fps = status or {}, size or {}, fps or {}
    for cid, role, recs in cams:
        cameras.append(Camera(id=cid, label=cid.upper(), role=role, recordings=[
            Recording(id=r, files=[], media=[media(*size.get(r, (3840, 2160)), fps=fps.get(r, (30000, 1001)))],
                      duration_s=d) for r, _, d in recs]))
        for r, off, _ in recs:
            sync[r] = SyncResult(offset_s=off, drift_ppm=0.0, confidence=0.9, status=status.get(r, "ok"))
    return Project(id="p", name="p", created_at=NOW, cameras=cameras, sync=sync,
                   settings=ProjectSettings(width=seq[0], height=seq[1], fps=Fps(num=30000, den=1001)))


def video(rid, dur, bad=(), seed=0):
    """A footage check of `dur` s with the recording-time stretches in `bad` unusable."""
    n = int(dur * 2) + 1
    rng = np.random.default_rng(seed)
    usable = [not any(a <= i / 2 < b for a, b in bad) for i in range(n)]
    return VideoAnalysis(rec_id=rid, proxy_mtime_ns=0, usable=usable, motion=list(rng.random(n) * 0.05),
                         shake=list(rng.random(n) * 2.0))


def make_edit(a, p, videos, settings, seed, *, fx=None, fixed=()):
    """The automatic edit as the app makes it (api.clip_edit_ops.make_cuts), with its effects placed."""
    recs = recording_spans(p)
    allowed = guard.auto_recordings(p)
    auto = {r: v for r, v in recs.items() if r in allowed}
    for s in fixed:
        if s.locked and s.recording_id in recs:
            auto[s.recording_id] = recs[s.recording_id]
    bt = np.array([b.t for b in a.grid.beats], float)
    tracks = footage_tracks(p, videos, bt, allowed=allowed)
    edit = generate(a, tracks, auto, settings, seed, a.duration_s, fixed, owner=recording_owner(p),
                    bad=guard.bad_spans(p, videos, recs), cut_recs=guard.trimmed(p, auto), edges=guard.edges(p, recs))
    if fx is not None:
        shots = place_effects(edit.shots, a, [], fx, camera_zoom(p.cameras), caps=guard.zoom_caps(p))
        edit = edit.model_copy(update={"shots": shots})
    return edit


A = make(900, parts=[("intro", 0, 64), ("build", 64, 128), ("drop", 128, 384), ("breakdown", 384, 512),
                     ("build", 512, 576), ("drop", 576, 832), ("outro", 832, 900)],
         drops=[dict(beat=128), dict(beat=576)])
D = A.duration_s


def patterns():
    """(name, cams, videos, status) coverage patterns over A."""
    whole = D + 2.0
    out = []
    three = [("a", "wide", [("a1", -1.0, whole)]), ("b", "decks", [("b1", -1.0, whole)]),
             ("c", "dj_face", [("c1", -1.0, whole)])]
    out.append(("full", three, {}, {}))
    out.append(("gaps", [three[0], ("b", "decks", [("b1", -1.0, 151.0), ("b2", 180.0, D - 178.0)]),
                         ("c", "dj_face", [("c1", -1.0, 241.0), ("c2", 260.0, D - 258.0)])], {}, {}))
    out.append(("one_camera_stretch", [three[0], ("b", "decks", [("b1", -1.0, 101.0), ("b2", 160.0, D - 158.0)]),
                                       ("c", "crowd", [("c1", -1.0, 101.3), ("c2", 160.0, D - 158.0)])], {}, {}))
    out.append(("chapters", [("a", "wide", [("a1", -1.0, 121.0), ("a2", 120.0, 120.0), ("a3", 240.0, D - 238.0)]),
                             ("b", "decks", [("b1", -1.0, 200.0), ("b2", 199.0, D - 197.0)])], {}, {}))
    out.append(("restart", [three[0], ("b", "decks", [("b1", -1.0, 201.0), ("b2", 201.5, 2.4), ("b3", 205.0, D - 203.0)]),
                            three[2]], {}, {}))
    out.append(("bad_frames", three, {"a1": video("a1", whole, [(50.0, 58.0), (300.0, 300.6)], 1),
                                      "b1": video("b1", whole, [(120.0, 140.0)], 2),
                                      "c1": video("c1", whole, [(10.0, 11.0), (400.0, 404.0)], 3)}, {}))
    out.append(("needs_review", three, {}, {"c1": "needs_review"}))
    out.append(("nobody", [("a", "wide", [("a1", -1.0, 301.0), ("a2", 310.0, D - 308.0)]),
                           ("b", "decks", [("b1", -1.0, 300.0), ("b2", 312.0, D - 310.0)])], {}, {}))
    out.append(("two_cameras_bad", [three[0], three[1]],
                {"a1": video("a1", whole, [(30.0, 34.0)], 4), "b1": video("b1", whole, [(200.0, 202.0)], 5)}, {}))
    return out


SETTINGS = [EditSettings(), EditSettings(plan="even"), EditSettings(strobe=True), EditSettings(hero_drops=True),
            EditSettings(pace_from_energy=True, role_rules=False)]
FX = [None, EffectSettings(), EffectSettings(snap_on_drop=True, beat_pulse=True, drop_in="whip")]


def _case(i: int):
    rng = random.Random(i)
    name, cams, videos, status = rng.choice(patterns())
    return name, cams, videos, status, rng.choice(SETTINGS), rng.randrange(1 << 30), rng.choice(FX)


@pytest.mark.parametrize("i", range(600))
def test_property_every_edit_passes_the_continuity_check(i):
    name, cams, videos, status, settings, seed, fx = _case(i)
    size = {"a1": (1920, 1080)}  # a 1080p camera in a 1080p set: no zoom; the 4K ones zoom up to 2x
    p = project(cams, status=status, size=size)
    e = make_edit(A, p, videos, settings, seed, fx=fx)
    assert abs(e.shots[0].start) < 1e-9 and abs(e.shots[-1].end - D) < 1e-6
    issues = check_edit(e, p, A, videos=videos)
    left = [x for x in issues if x.kind != "held_frame"]
    assert not left, (name, seed, [(round(x.t, 2), x.kind, x.text) for x in left])
    if name != "nobody":
        assert not issues, (name, issues)


# ------------------------------------------------------------------ the rules one by one


def _three(**kw):
    whole = D + 2.0
    return project([("a", "wide", [("a1", -1.0, whole)]), ("b", "decks", [("b1", -1.0, whole)]),
                    ("c", "dj_face", [("c1", -1.0, whole)])], **kw)


def _edit(shots):
    return Edit(created_at=NOW, seed=0, inputs_hash="", settings=EditSettings(), shots=shots,
                stats=EditStats(alive=0, shots=len(shots), median_shot_beats=0, shares=[]), notes=[])


def sh(t0, t1, cam, rid, **kw):
    return Shot(start=t0, end=t1, camera_id=cam, recording_id=rid, cut=kw.pop("cut", "beat"), **kw)


def test_check_finds_each_kind():
    p = _three(size={"b1": (1080, 1920)}, fps={"c1": (25, 1)})
    videos = {"a1": video("a1", D + 2, [(41.0, 43.0)])}
    shots = [sh(0, 10, "a", "a1", cut="start"), sh(10, 20, "a", "a1"),  # the same camera twice
             sh(20, 20.3, "c", "c1"),  # a sliver
             sh(20.3, 40, "b", "b1"),  # odd-shaped (portrait) camera in the full set
             sh(40, 50, "a", "a1",  # bad picture at 40-42 (recording time 41-43)
                effects=[ShotEffect(kind="motion", start=40, end=45, amount=0.1, scale_from=1.0, scale_to=1.1),
                         ShotEffect(kind="motion", start=45, end=50, amount=0.1, scale_from=1.0, scale_to=1.2)]),
             sh(50, 60, None, None, cut="hold", flags=["no_footage"]),
             sh(60, D, "c", "c1")]
    kinds = {x.kind for x in check_edit(_edit(shots), p, A, videos=videos)}
    assert {"same_camera", "sliver", "odd_aspect", "bad_frames", "jump", "held_frame", "frame_rate"} <= kinds


def test_soft_zoom_and_unsynced():
    p = _three(seq=(3840, 2160), size={"a1": (1920, 1080)}, status={"b1": "needs_review"})
    shots = [sh(0, 100, "a", "a1", cut="start",
                effects=[ShotEffect(kind="motion", start=0, end=100, amount=0.1, scale_from=1.0, scale_to=1.1)]),
             sh(100, D, "b", "b1")]
    kinds = [x.kind for x in check_edit(_edit(shots), p, A)]
    assert "soft_zoom" in kinds and "unsynced" in kinds
    locked = [shots[0], shots[1].model_copy(update={"locked": True})]  # a hand pick may use it
    assert "unsynced" not in [x.kind for x in check_edit(_edit(locked), p, A)]


def test_sync_confidence_leaves_unconfirmed_and_short_recordings_out():
    p = project([("a", "wide", [("a1", -1.0, D + 2)]),
                 ("b", "decks", [("b1", -1.0, D + 2), ("b2", 100.0, 2.4)]),
                 ("c", "dj_face", [("c1", -1.0, D + 2)])], status={"c1": "needs_review"})
    assert guard.auto_recordings(p) == {"a1", "b1"}
    assert guard.waiting(p) == 2
    p.sync["b2"].decision_rev = 1  # accepted by hand
    assert "b2" in guard.auto_recordings(p)
    for seed in range(5):
        e = make_edit(A, p, {}, EditSettings(), seed)
        assert not {s.camera_id for s in e.shots} & {"c"}


def test_zoom_caps_never_past_the_cameras_pixels():
    p = _three(seq=(3840, 2160), size={"a1": (1920, 1080), "b1": (3840, 2160)})
    caps = guard.zoom_caps(p)
    assert caps["a"] == 1.0  # already enlarged: no zoom
    assert caps["b"] == pytest.approx(1 + guard.SMALL_ZOOM)  # just enough pixels: a little
    p2 = _three(seq=(1920, 1080), size={"a1": (1920, 1080), "b1": (3840, 2160)})
    assert guard.zoom_caps(p2)["b"] == pytest.approx(2.0) and guard.zoom_caps(p2)["a"] == pytest.approx(1.04)
    assert guard.zoom_caps(p2, guard.SEQ_SIZE_CLIP)["b"] == pytest.approx(2160 / 1920)
    e = make_edit(A, p, {}, EditSettings(), 3, fx=EffectSettings(snap_on_drop=True, beat_pulse=True))
    top = {c: [max([ev.scale_from or 1, ev.scale_to or 1, *(k.scale for k in ev.keys or [])]) for s in e.shots if s.camera_id == c
               for ev in s.effects if ev.kind == "motion"] for c in ("a", "b")}
    assert not top["a"] and max(top["b"]) == pytest.approx(1 + guard.SMALL_ZOOM)
    assert not [i for i in check_edit(e, p, A) if i.kind == "soft_zoom"]


def test_odd_aspect_camera_is_left_out_of_the_full_set_until_switched_on():
    p = _three(size={"c1": (1080, 1920)})
    assert guard.odd_aspect(p, p.cameras[2]) and not guard.in_full_set(p, p.cameras[2])
    assert not guard.odd_aspect(p, p.cameras[0])
    assert "c1" not in guard.auto_recordings(p) and "c1" in guard.auto_recordings(p, full_set=False)
    p.cameras[2].full_set = True
    assert "c1" in guard.auto_recordings(p)


def test_frame_rate_mismatch():
    ntsc = Fps(num=30000, den=1001)
    assert guard.rate_mismatch(Fps(num=25, den=1), ntsc)
    assert not guard.rate_mismatch(Fps(num=60000, den=1001), ntsc)
    assert not guard.rate_mismatch(ntsc, ntsc)
    assert guard.rate_mismatch(Fps(num=24, den=1), Fps(num=25, den=1))
    rec = Recording(id="r", files=[], media=[media(fps=(25, 1))], duration_s=10)
    assert guard.rate_warning(rec, ntsc) == "Runs at 25 fps, the set at 29.97: its motion may stutter."


def test_start_up_and_stop_frames_go_to_the_neighbour():
    # b starts at 100 s: its first half second is never on screen; a runs on over it
    p = project([("a", "wide", [("a1", -1.0, D + 2)]), ("b", "decks", [("b1", 100.0, D - 98)])])
    for seed in range(8):
        e = make_edit(A, p, {}, EditSettings(), seed)
        for s in e.shots:
            if s.recording_id == "b1":
                assert s.start >= 100.5 - 1e-6
        assert not [x for x in check_edit(e, p, A) if x.kind == "edge_frames"]


def test_bad_picture_cuts_away_and_back():
    p = _three()
    videos = {"a1": video("a1", D + 2, [(0.0, D + 2)])}  # a is black all set long
    videos["b1"] = video("b1", D + 2, [(100.0, 120.0)])
    e = make_edit(A, p, videos, EditSettings(), 2)
    for s in e.shots:
        assert s.recording_id != "a1" or s.hold is not None
        if s.recording_id == "b1":
            assert s.end <= 99.0 + 1e-6 or s.start >= 119.0 - 1e-6
    assert not check_edit(e, p, A, videos=videos)


def test_bad_picture_with_no_other_camera_is_kept_and_reported():
    p = project([("a", "wide", [("a1", -1.0, D + 2)])])
    videos = {"a1": video("a1", D + 2, [(50.0, 52.0)])}
    e = make_edit(A, p, videos, EditSettings(), 1)
    assert len(whole_shots(e.shots)) == 1
    kinds = [x.kind for x in check_edit(e, p, A, videos=videos)]
    assert kinds == ["bad_frames"]


def test_no_slivers_from_a_hand_over():
    # b's file ends 0.3 s after a beat cut onto it: no 0.3 s shot is left
    recs = {"a1": (-1.0, D + 1), "b1": (-1.0, 100.3), "b2": (101.0, D + 1)}
    owner = {"a1": "a", "b1": "b", "b2": "b"}
    shots = [sh(0, 99.0, "a", "a1", cut="start"), sh(99.0, 100.3, "b", "b1"), sh(100.3, D, "a", "a1", cut="handover")]
    bt = np.array([b.t for b in A.grid.beats], float)
    out = ensure_picture(shots, recs, owner, bad={}, beats=bt)
    assert all(not is_sliver(bt, a, b) for a, b in whole_shots(out))


def test_the_opening_is_the_steadiest_wide_camera_for_eight_bars():
    p = project([("a", "decks", [("a1", -1.0, D + 2)]), ("b", "wide", [("b1", -1.0, D + 2)]),
                 ("c", "dj_face", [("c1", -1.0, D + 2)])])
    for seed in range(6):
        e = make_edit(A, p, {}, EditSettings(), seed)
        assert e.shots[0].camera_id == "b"
        assert e.shots[0].end >= A.grid.beats[32].t - 1e-6  # 8 bars
    # no wide camera: the least shaky
    p2 = project([("a", "decks", [("a1", -1.0, D + 2)]), ("c", "dj_face", [("c1", -1.0, D + 2)])])
    still = VideoAnalysis(rec_id="c1", proxy_mtime_ns=0, usable=[True] * 1000, motion=[0.01] * 1000, shake=[0.1] * 1000)
    shaky = VideoAnalysis(rec_id="a1", proxy_mtime_ns=0, usable=[True] * 1000, motion=[0.01] * 1000, shake=[4.0] * 1000)
    e = make_edit(A, p2, {"a1": shaky, "c1": still}, EditSettings(), 1)
    assert e.shots[0].camera_id == "c"


def test_held_frames_only_where_no_camera_has_picture():
    p = project([("a", "wide", [("a1", -1.0, 301.0), ("a2", 310.0, D - 308.0)]),
                 ("b", "decks", [("b1", -1.0, 300.0), ("b2", 312.0, D - 310.0)])])
    e = make_edit(A, p, {}, EditSettings(), 4)
    held = [x for x in check_edit(e, p, A) if x.kind == "held_frame"]
    # b stops at 299, a at 300 (its last half second is stop frames); a is back at 310 (after its start-up frames)
    assert held and all(x.t >= 299.5 - 1e-6 and x.end <= 310.5 + 1e-6 for x in held)
