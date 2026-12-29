"""What today's code answers for the same small inputs, beside the version its kept answers carry.

Answers worked out before are kept on people's Macs and used again while the version stays. test_kept.py watches the
code of four modules; this watches what comes out, whichever helper the change was in. If one fails:

- the new answer is meant: raise the version named in the message, then write the new version and answer here;
- it is not: the change broke something."""
from __future__ import annotations

import ast
import re
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

import boothsync
from boothsync import colour_samples, grade, light_changes, room
from boothsync.analysis import crowd
from boothsync.analysis import store as analysis_store
from boothsync.edit import dj_track
from boothsync.edit import store as edit_store
from boothsync.export import crowd_stem, graded_clips, mic_delay, room_mic
from boothsync.export.crowd_clean import Cleaner
from boothsync.export.timeline import Media
from boothsync.media import hdr, proxy, waveform
from boothsync.project import models
from boothsync.project.grading import Grade
from boothsync.project.models import ColourLook, Fps, Recording, SyncResult
from boothsync.sync.closer import line_up_closer
from conftest import make_camera, noise_bursts
from test_analysis_pipeline import run as analyze
from test_analysis_pipeline import synth_set  # noqa: F401
from test_dj_track import dj, friend
from test_edit_generate import gen, long_set
from test_edit_generate import rig as cameras
from test_export_crowd_clean import _master, _reader
from test_export_crowd_clean import room as pa_room  # noqa: F401
from test_export_full_set import _basic, _seq, _shot
from test_export_mic_distance import _rig as flashing
from test_export_room_mic import SPAN, _media, mic_scores
from test_export_room_mic import rig as mics  # noqa: F401
from test_sync_arrival import two_speakers
from test_sync_tighten import old

SRC = Path(boothsync.__file__).parent
COLORS = np.array([[0.1, 0.1, 0.1], [0.5, 0.4, 0.3], [0.2, 0.5, 0.8], [0.9, 0.85, 0.7]])


def levels(x: np.ndarray, parts: int = 6) -> list[float]:
    """How loud each part of a sound is, in dB."""
    return [20 * np.log10(np.sqrt(np.mean(np.square(p.astype(np.float64)))) + 1e-9) for p in np.array_split(x, parts)]


def check(module, name: str, version, got, want, within: float) -> None:
    assert getattr(module, name) == version, f"{module.__name__}.{name} changed: write the new version and answer here"
    got, want = np.asarray(got, dtype=float), np.asarray(want, dtype=float)
    assert got.shape == want.shape and np.allclose(got, want, rtol=0, atol=within), (
        f"the same input has another answer now: raise {module.__name__}.{name}, then write both here\n"
        f"now  {np.round(got, 4).tolist()}\nkept {want.tolist()}")


def test_the_dj_followed():
    # a friend crosses in front, the DJ is missed for a second, then walks off and comes back
    samples = [[friend(0.8 - 0.01 * i), dj(0.3 + 0.004 * i)] for i in range(50)] + [[friend(0.3)]] * 4
    samples += [[dj(0.5), friend(0.3)]] * 20 + [[friend(0.3)]] * 24 + [[dj(0.45), friend(0.3)]] * 20
    track = dj_track.dj_track(samples, 4.0, "dj_face")
    check(dj_track, "TRACK_VERSION", 2, [-1 if track[i] is None else track[i].hx for i in (0, 20, 30, 49, 52, 60, 80, 90, 110)],
          [0.3, 0.38, 0.42, 0.4952, 0.4984, 0.5, -1, -1, 0.45], 0.002)


def test_a_mics_delay(tmp_path):
    est = mic_delay.estimate_delay(flashing(tmp_path, 0.06, lights=True), "c", (0.0, 150.0))
    check(mic_delay, "DELAY_VERSION", 1, [est.delay_ms, est.distance_m, *(w["corr"] for w in est.windows)], [60.1, 20.6, 0.977, 0.976, 0.969], 0.15)


def test_the_mics_scores(mics):  # noqa: F811
    got = {s.camera_id: s for s in mic_scores(mics, SPAN, ["clip", "wind", "half", "good"])}
    check(room_mic, "SCORE_VERSION", 1, [[s.score, s.coverage, s.clipped, s.rumble, s.level_swing_db] for s in got.values()],
          [[0.723, 0.923, 0.315, 0.005, 0.19], [0.481, 0.923, 0.082, 0.968, 2.25], [0.758, 0.308, 0, 0.004, 0.58], [0.973, 0.923, 0, 0.005, 0.2]], 0.01)


def test_the_crowds_answer(tmp_path):
    sr, rng = 16000, np.random.default_rng(4)
    music = 0.1 * rng.standard_normal(sr * 40)
    heard = 0.5 * music + np.repeat([0.02, 0.05, 0.02, 0.2], sr * 10) * rng.standard_normal(sr * 40)
    for name, x in (("master", music), ("room", heard)):
        sf.write(str(tmp_path / f"{name}.wav"), x.astype(np.float32), sr, subtype="FLOAT")
    rec = Recording(id="r", files=[str(tmp_path / "room.wav")], media=[room.read_room_file(tmp_path / "room.wav").info], duration_s=40.0)
    sync = SyncResult(offset_s=0.0, drift_ppm=0.0, confidence=1.0, status="ok")
    check(crowd, "CROWD_VERSION", 1, [crowd.crowd_at(tmp_path / "master.wav", rec, sync, t) for t in (9.7, 15.0, 19.7, 29.7)],
          [0.3916, 0, 0, 1], 0.005)


def test_a_grades_colors():
    look = grade.Look(mood=ColourLook(name="warm", strength=70), grades=(
        Grade(exposure=0.4, contrast=20, highlights=-30, shadows=15, saturation=120, curves={"light": [(0.0, 0.05), (1.0, 0.95)]}),))
    check(grade, "VERSION", 8, grade.values(look, COLORS),
          [[0.156, 0.1436, 0.1242], [0.5994, 0.4485, 0.2844], [0.2911, 0.6277, 0.8782], [0.9386, 0.8917, 0.6909]], 0.002)


def test_where_the_light_changes():
    rng = np.random.default_rng(2)
    lights = {"red": (0.5, 0.1, 0.1), "white": (0.6, 0.6, 0.58), "blue": (0.1, 0.12, 0.4)}
    seen = [light_changes.measured(np.clip(np.array(lights[n]) * rng.uniform(0.4, 1.2, (400, 1)), 0, 1))
            for n in ["red"] * 12 + ["white"] * 9 + ["blue"] * 14]
    check(light_changes, "VERSION", 1, [*light_changes.stretches({"a": np.array(seen)}), *np.mean(seen, axis=0)],
          [12, 21, 25.3254, 36.1069, 0.2571, 19.93, -5.7894], 0.05)


def test_what_is_kept_of_a_moment():
    rng = np.random.default_rng(6)
    frame = np.clip(np.concatenate([np.full((60, 160, 3), 0.42), np.tile([0.55, 0.38, 0.3], (60, 160, 1))]) + rng.normal(0, 0.02, (120, 160, 3)), 0, 1)
    m = colour_samples.seen_in(np.stack([frame, frame]), grade.Look(), lambda rgb: [(0.3, 0.5, 0.3, 0.4)])
    check(colour_samples, "VERSION", 1, [[len(x), *x.mean(axis=0)] for x in (m.raw, m.face, m.wall)],
          [[198, 0.4839, 0.4029, 0.3598], [40, 0.5541, 0.3893, 0.3049], [200, 0.4665, 0.422, 0.382]], 0.001)


def test_an_hdr_picture():
    check(hdr, "VERSION", 1, [hdr.from_normal(COLORS, white) for white in (1.0, 4.0, 12.0)], [
        [[0.1335, 0.1335, 0.1335], [0.4223, 0.3764, 0.3007], [0.3228, 0.4439, 0.6453], [0.697, 0.6857, 0.6151]],
        [[0.1335, 0.1335, 0.1335], [0.4223, 0.3764, 0.3007], [0.3162, 0.4441, 0.6796], [0.7839, 0.7503, 0.6326]],
        [[0.1335, 0.1335, 0.1335], [0.4223, 0.3764, 0.3007], [0.3144, 0.4441, 0.6864], [0.8076, 0.7656, 0.637]]], 0.0005)


def test_a_waveforms_summary(tmp_path):
    waveform._summaries.clear()
    t = np.arange(8000 * 130) / 8000
    x = 0.5 * np.sin(2 * np.pi * 60 * t) * (t < 60) + 0.25 * np.sin(2 * np.pi * 900 * t) * (t > 40)
    sf.write(str(tmp_path / "x.wav"), x.astype(np.float32), 8000, subtype="FLOAT")
    pk, bands = waveform.summary(tmp_path / "x.wav").view(0.0, 130.0, 5, True)
    check(waveform, "SUMMARY_VERSION", 1, [*pk, *(v for b in bands.values() for v in b)], [
        -0.5, 0.5, -0.7388, 0.7388, -0.7388, 0.7388, -0.25, 0.25, -0.25, 0.25,
        1, 1, 0.5547, 0, 0.0004, 0.0024, 0.3397, 0.5, 0.5, 0.5, 0, 0, 0, 0, 0.0003], 0.005)


def test_a_rooms_sound(tmp_path):
    sr = 48000
    t = np.arange(sr * 2) / sr
    x = np.stack([0.01 * np.sin(2 * np.pi * 440 * t), 0.004 * np.sin(2 * np.pi * 1000 * t)], axis=1)
    sf.write(str(tmp_path / "x.wav"), x.astype(np.float32), sr, subtype="FLOAT")
    path, gain = room.make_room_audio(room.take_recording([room.read_room_file(tmp_path / "x.wav")]), tmp_path / "p", lambda *a: None)
    got = sf.read(str(path))[0]
    check(room, "AUDIO_VERSION", 1, [gain, *levels(got[:, 0], 2), *levels(got[:, 1], 2)], [39, -4.01, -4.01, -11.969, -11.969], 0.05)


def test_a_crowd_stem(mics, tmp_path):  # noqa: F811
    got = crowd_stem.render_stem(mics, "good", -1.0, 6.0, tmp_path / "s.wav")
    x = sf.read(got.path)[0]
    check(crowd_stem, "STEM_VERSION", 1, [len(x) / 48000, got.peak * 100, *levels(x)],
          [6, 49.008, -180, -20.203, -20.214, -20.207, -20.14, -20.16], 0.05)


def test_the_pa_taken_out(pa_room):  # noqa: F811
    music, pa, people = pa_room
    sr = 48000
    got = Cleaner(_reader(pa + people), _master(music), sr).read(4 * sr, 12 * sr)[:, 0]
    check(crowd_stem, "CLEAN_VERSION", 1, levels(got), [-19.988, -19.096, -22.378, -18.566, -21.235, -20.031], 0.05)


def test_a_file_with_its_color(tmp_path):
    """What ffmpeg is told. Raise VERSION when the file would look different for it, then write the new words here."""
    seq = _seq(_basic(), [_shot(100.0, 110.0)])
    m = Media(id="m", path="/v/a.mp4", duration=500, width=1920, height=1080)
    clip = graded_clips.GradedClip(tmp_path / "a.mov", m, grade.Look(mood=ColourLook(name="mono")), 25, 100, 960, 540)
    cmd = " ".join(graded_clips._command(clip, seq, tmp_path, ["-c:v", "x"], tmp_path / "a.mov")).replace(str(tmp_path), "/t")
    cmd = re.sub(r"grade-\w+", "grade", cmd)  # named after what is in it, which test_a_grades_colors watches
    assert (graded_clips.VERSION, cmd) == (1, (
        "-hwaccel videotoolbox -ss 1.000000 -t 5.000000 -i /v/a.mp4 -filter_complex [0:v]fps=25:start_time=0,tpad=stop_mode=clone:stop=100,"
        "trim=end_frame=100,setpts=PTS-STARTPTS,scale=w=960:h=540:flags=bicubic:out_range=tv,format=gbrp10,lut3d=file='/t/grade.cube',"
        "format=yuv422p10,setparams=color_primaries=bt709:color_trc=bt709,setsar=1[out] -map [out] -frames:v 100 -an -r 25 "
        "-video_track_timescale 25 -c:v x -color_range tv -colorspace bt709 /t/a.mov"))


def test_a_cameras_small_picture():
    """What ffmpeg is told for the copy every camera is shown from: raise PARAMS_VERSION when it would look or sound different."""
    info = _media("/v/a.mp4", 60.0).model_copy(update={"fps": Fps(num=30000, den=1001)})
    rec = Recording(id="r", files=["/v/a.mp4"], media=[info], duration_s=60.0)
    assert (proxy.PARAMS_VERSION, " ".join(proxy.build_proxy_command(rec, Path("/t/o.mp4"), Path("/t/l.txt")))) == (2, (
        "-copyts -f concat -safe 0 -i /t/l.txt -map 0:v:0 -vf scale=960:-2,format=yuv420p -c:v h264_videotoolbox -b:v 4M -g 15 "
        "-map 0:a:0 -af aresample=async=1:min_hard_comp=0.001:first_pts=0 -c:a aac -ar 48000 -ac 2 -f mp4 /t/o.mp4"))


def test_a_camera_lined_up_closer():
    master = noise_bursts(200, 16000, seed=33)
    cam = two_speakers(make_camera(master, start_s=40.0, seconds=130.0))
    got = line_up_closer(master, cam, 16000, old(40.0 - 0.009, 130.0), 30.0)
    check(models, "SYNC_VERSION", 1, [got.offset_s * 1000, got.drift_ppm, len(got.windows)], [40000.007, 0.18, 5], 0.1)


def test_the_cuts_a_set_is_given():
    a = long_set(256, 128)
    tracks, recs = cameras(a, [("a", "dj_face", None), ("b", "booth", None), ("c", "crowd", None)])
    beat = a.grid.beats[1].t
    edit = gen(a, tracks, recs, seed=3)
    got = " ".join(f"{s.camera_id}{round(s.start / beat, 1):g}" for s in edit.shots)
    assert (edit_store.GENERATOR_VERSION, got) == (5, (
        "a0 b32 c36 b40 a44 c48 b50 c52 a54 c56 b58 c60 a62 c64 b72 a76 b78 c84 a90 b92 a96 c98 b102 c106 a108 b112 a116 c124 a126 b128 "
        "c144 a152 c160 b164 c168 a172 c176 b178 a180 c182 a184 b186 c188 a190 b192 c200 a204 c208 b210 a212 c220 a222 b224 c228 b236 "
        "a240 c244 b246 c250 a254")), "other cuts for the same set: raise GENERATOR_VERSION, then write both here"


def test_what_is_heard_in_a_set(synth_set):  # noqa: F811
    d, raw, _ = synth_set
    a = analyze(d, raw)
    assert analysis_store.ANALYSIS_VERSION == "4.1"
    assert [(p.kind, round(p.start), round(p.end)) for p in a.parts] == [("intro", 4, 49), ("build", 49, 64), ("drop", 64, 124)], "raise ANALYSIS_VERSION, then write both here"
    loud = [np.mean(part) for part in np.array_split([e for _, e in a.energy], 8)]
    check(analysis_store, "ANALYSIS_VERSION", "4.1", [*a.music_span, a.grid.beats[0].t, a.grid.beats[-1].t, *(x.t for x in a.drops), a.songs[0].bpm, *loud],
          [3.873, 123.99, 3.998, 123.533, 64, 128, 0.999, 0.999, 0.97, 0.177, 0.911, 0.999, 0.999, 0.999], 0.02)


# version constants with nothing above, and why
NO_ANSWER = {
    "analysis/beats.MODEL_VERSION": "the model's name",
    "analysis/stems.MODEL_VERSION": "the model's name",
    "analysis/stems.STORAGE_VERSION": "how stems are stored; another way of storing them can't be read as this one",
    "analysis/store.SCHEMA_VERSION": "a file's shape",
    "edit/video.SCHEMA_VERSION": "a file's shape",
    "project/store.SCHEMA_VERSION": "a file's shape",
    "export/fcpxml.VERSION": "the version of Final Cut's format",
}


def test_every_version_has_its_answer_here():
    """A new *_VERSION gets a test above, or a line in NO_ANSWER saying why not."""
    there = set()
    for f in SRC.rglob("*.py"):
        for node in ast.parse(f.read_text()).body:
            for t in node.targets if isinstance(node, ast.Assign) else [node.target] if isinstance(node, ast.AnnAssign) else []:
                if isinstance(t, ast.Name) and re.fullmatch(r"(\w+_)?VERSION", t.id):
                    there.add(f"{f.relative_to(SRC).with_suffix('')}.{t.id}")
    here = set()
    for node in ast.walk(ast.parse(Path(__file__).read_text())):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "check":
            here.add((node.args[0].id, node.args[1].value))
        elif isinstance(node, ast.Attribute) and isinstance(node.value, ast.Name) and node.attr.endswith("VERSION"):
            here.add((node.value.id, node.attr))
    named = {f"{Path(globals()[m].__file__).relative_to(SRC).with_suffix('')}.{name}" for m, name in here}
    assert there - named == set(NO_ANSWER)
    assert named <= there
