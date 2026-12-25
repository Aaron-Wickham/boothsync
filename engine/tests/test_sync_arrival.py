"""Every check point on the same sound: several arrivals at one mic, none of them the strongest all through."""
from __future__ import annotations

from datetime import datetime

import numpy as np
import pytest
from scipy.signal import resample_poly

from conftest import make_camera, make_wav, noise_bursts
from boothsync.export.crowd_stem import Bed
from boothsync.media.probe import probe_file
from boothsync.project.models import Camera, Project, Recording
from boothsync.sync.arrival import one_arrival
from boothsync.sync.correlate import fine_offset
from boothsync.sync.service import sync_arrays, sync_recording

SR = 16000
START = 20.0
SECONDS = 600.0


def quiet(*_a) -> None:
    pass


@pytest.fixture(scope="module")
def music() -> np.ndarray:
    return noise_bursts(660, SR, seed=21)


def two_speakers(cam: np.ndarray, late_ms: float = 9.0) -> np.ndarray:
    """The nearer speaker first and, `late_ms` behind, the farther one: louder than it for the second half of the
    set and in two spots of the first (set #014's GoPro 2)."""
    late = round(late_ms * SR / 1000)
    t = np.arange(len(cam)) / SR
    far = np.where((t > 300) | ((t > 60) & (t < 100)) | ((t > 180) & (t < 220)), 1.0, 0.7)
    out = (1.7 - far) * cam
    out[late:] += far[late:] * cam[:-late]
    return out.astype(np.float32)


def slip(sync, at0: float, ppm: float, seconds: float = SECONDS) -> float:
    """The furthest the result is from the truth, anywhere in the recording, s."""
    return max(abs(sync.offset_s + t * sync.drift_ppm * 1e-6 - (at0 + t * ppm * 1e-6)) for t in (0.0, seconds / 2, seconds))


@pytest.mark.parametrize("ppm", [5.0, 50.0, 150.0, -50.0])
def test_a_second_speaker_louder_for_half_the_set_does_not_lean_the_line(music, ppm):
    cam = two_speakers(make_camera(music, start_s=START, seconds=SECONDS, drift_ppm=ppm))
    got = sync_arrays(music, cam, SR, 30.0, quiet)
    assert got.status == "ok", got.reasons
    assert slip(got, START, ppm) < 0.0005
    assert all(abs(w.offset_s - (START + w.rec_t * ppm * 1e-6)) < 0.001 for w in got.windows)


def test_a_clock_that_settles_as_the_camera_warms_up_stays_within_two_ms(music):
    """The camera's rate moves by 20 ppm over the recording: one line can't follow it, but it splits the difference."""
    cam = two_speakers(make_camera(music, start_s=START, seconds=SECONDS))
    t = np.arange(len(cam)) / SR
    true = lambda x: 0.5 * 20e-6 * x * x / SECONDS  # noqa: E731 (how much further the music is than the camera says)
    x = resample_poly(cam.astype(np.float64), 8, 1)
    warm = np.interp((t + true(t)) * SR * 8, np.arange(len(x)), x).astype(np.float32)
    got = sync_arrays(music, warm, SR, 30.0, quiet)
    assert max(abs(got.offset_s + s * got.drift_ppm * 1e-6 - START - true(s)) for s in np.linspace(0, SECONDS, 21)) < 0.002


def test_check_points_with_no_pattern_in_common_are_left_alone(music):
    other = noise_bursts(200, SR, seed=5)
    windows = [(t, START, 1.0) for t in (30.0, 60.0, 90.0, 120.0)]
    assert one_arrival(music, other, SR, windows, START, 0.0, 8.0, 0.05, 0.3) == windows
    assert one_arrival(music, other, SR, windows[:2], START, 0.0, 8.0, 0.05, 0.3) == windows[:2]


@pytest.mark.parametrize("ppm", [5.0, 50.0, 150.0])
def test_the_crowd_sound_of_a_camera_in_chapters_is_on_the_music_to_the_end(tmp_path, video_factory, music, ppm):
    """Three files of one recording, matched and then played back on the music's clock as the exports do."""
    cam = two_speakers(make_camera(music, start_s=START, seconds=SECONDS, drift_ppm=ppm)) * 0.3
    frames = [6000, 6000, 5982]  # 29.97: whole frames, so sound and picture end together
    cuts = np.cumsum([0] + [round(n * 1001 / 30000 * SR) for n in frames])
    files = [str(video_factory(f"ch{i}.mp4", w=64, h=36, seconds=n * 1001 / 30000, audio=cam[a:b], sr=SR))
             for i, (n, a, b) in enumerate(zip(frames, cuts, cuts[1:]))]
    media = [probe_file(f) for f in files]
    rec = Recording(id="r1", files=files, media=media, duration_s=sum(m.duration_s for m in media))
    master = make_wav(tmp_path, "music.wav", music, sr=SR)
    p = Project(id="p", name="p", created_at=datetime(2026, 1, 1), cameras=[Camera(id="c", label="c", recordings=[rec])],
                master_audio=probe_file(master))
    p.sync["r1"] = sync_recording(p, rec, master, quiet)
    assert p.sync["r1"].status == "ok", p.sync["r1"].reasons
    with Bed(p, "c", sr=SR) as bed:
        for t in (40.0, 210.0, 330.0, 430.0, 600.0):  # each chapter, and close to the end
            heard = bed.mono(t - 6.0, 12 * SR)
            off, score = fine_offset(music, heard, SR, 6.0, t - 6.0, search_s=0.005)
            assert score > 0.3 and off == pytest.approx(t - 6.0, abs=0.001), t


# -- clips too short for check points to compare ---------------------------


def echoing(cam: np.ndarray, direct: float = 0.8) -> np.ndarray:
    """The direct sound, and a wall 9 ms behind it that is louder all through."""
    late = round(0.009 * SR)
    out = direct * cam
    out[late:] += cam[:-late]
    return out.astype(np.float32)


@pytest.mark.parametrize("at", [37.3, 251.8, 480.1])
@pytest.mark.parametrize("seconds", [4.0, 8.0, 12.0, 20.0, 45.0])
@pytest.mark.parametrize("direct", [0.9, 0.8])  # at 0.7 of the echo's level it is the echo
def test_a_short_clip_lands_on_the_direct_sound_not_the_louder_echo(music, seconds, at, direct):
    got = sync_arrays(music, echoing(make_camera(music, start_s=at, seconds=seconds, drift_ppm=30.0), direct), SR, 30.0, quiet)
    assert slip(got, at, 30.0, seconds) < 0.0015
    assert got.status == "needs_review"  # one or two check points: still the user's to look at
    assert {r.code for r in got.reasons} <= {"few_check_points", "low_agreement"}


def test_a_clip_of_a_bar_that_repeats_says_so(music):
    looped = music.copy()
    looped[400 * SR : 420 * SR] = looped[100 * SR : 120 * SR]
    got = sync_arrays(looped, make_camera(looped, start_s=405.0, seconds=6.0), SR, 30.0, quiet)
    assert got.status == "needs_review" and "ambiguous_match" in {r.code for r in got.reasons}


@pytest.mark.parametrize("at", [402.0, 409.0, 416.5])
def test_a_loop_with_something_new_on_top_is_told_apart_by_it(music, at):
    """Eight bars of the same drums, four seconds apart, with a quieter line over them that doesn't repeat."""
    looped = 0.25 * music
    for k in range(8):
        looped[(400 + 4 * k) * SR : (404 + 4 * k) * SR] += music[100 * SR : 104 * SR]
    got = sync_arrays(looped, make_camera(looped, start_s=at, seconds=4.0), SR, 30.0, quiet)
    assert slip(got, at, 0.0, 4.0) < 0.003
    assert "ambiguous_match" not in {r.code for r in got.reasons}


def test_a_clip_from_before_the_music_starts_is_not_put_anywhere(music):
    late = music.copy()
    late[: 30 * SR] = 1e-5 * np.random.default_rng(0).standard_normal(30 * SR)  # dither: a file's own silence
    got = sync_arrays(late, noise_bursts(8, SR, seed=5), SR, 30.0, quiet)
    assert got.status == "manual_required" and got.offset_s == 0.0
    assert [r.code for r in got.reasons] == ["music_not_heard"]


def test_a_clip_with_other_sound_is_never_ok(music):
    got = sync_arrays(music, noise_bursts(8, SR, seed=77), SR, 30.0, quiet)
    assert got.status in ("needs_review", "manual_required")
