import numpy as np
import pytest

from conftest import make_drum_loop, make_wav
from setcut.analysis import grid as G
from setcut.analysis.beats import RawBeats

RATE = G.ENV_RATE


def q(times):
    """Quantise to beat_this's 50 fps frames (20 ms), as real raw beats are."""
    return [round(t * 50) / 50 for t in times]


def loop(bpm, bars, **kw):
    audio, sr, beats, downs = make_drum_loop(bpm, bars, **kw)
    env = G.low_onset_from_signal(audio, sr, RATE)
    return env, np.array(beats), np.array(downs), len(audio) / sr


def build(raw_beats, raw_downs, env, span):
    return G.build_grid(RawBeats(beats=list(raw_beats), downbeats=list(raw_downs)), env, RATE, span)


def times(grid):
    return np.array([b.t for b in grid.beats])


def nearest_err(grid_t, truth):
    return np.array([np.min(np.abs(grid_t - t)) for t in truth])


def assert_matches(grid, truth, true_downs, tol=0.012):
    gt = times(grid)
    assert len(gt) == len(truth)
    assert np.max(np.abs(gt - truth)) < tol
    downs = np.array([b.t for b in grid.beats if b.beat_in_bar == 1])
    assert len(downs) == len(true_downs)
    assert np.max(np.abs(downs - true_downs)) < tol


def test_clean_constant_tempo_is_identity():
    env, beats, downs, dur = loop((140, 140), 32)
    g = build(q(beats), q(downs), env, (0.0, dur))
    assert_matches(g, beats, downs, tol=0.006)  # smoothed: better than the 10 ms quantisation
    assert g.unsure == []
    assert all(b.confidence >= 0.8 for b in g.beats)
    assert [b.beat_in_bar for b in g.beats[:6]] == [1, 2, 3, 4, 1, 2]
    assert [b.bar for b in g.beats[:5]] == [1, 1, 1, 1, 2]
    assert all(abs(bpm - 140) < 0.2 for _, bpm in g.tempo)
    s = G.grid_stats(g, RawBeats(beats=q(beats), downbeats=q(downs)))
    assert s["downbeat_agreement"] == 1.0 and s["pct_unsure"] == 0.0
    assert abs(s["tempo_min"] - 140) < 0.2 and abs(s["tempo_max"] - 140) < 0.2


def test_glide_is_continuous_and_confident():
    env, beats, downs, dur = loop((139, 143), 64)
    g = build(q(beats), q(downs), env, (0.0, dur))
    # near 143 BPM a beat is ~21.0 frames, so the 20 ms quantisation error is coherent over many
    # beats and cannot be averaged out; still far below a video frame (33-40 ms)
    assert_matches(g, beats, downs, tol=0.011)
    assert g.unsure == []
    bpms = [bpm for _, bpm in g.tempo]
    assert abs(bpms[0] - 139) < 0.4 and abs(bpms[-1] - 143) < 0.4
    assert max(abs(np.diff(bpms))) < 0.5  # no jumps


def lockup_raw(beats, start_i, seconds, ratio=1.25):
    """Raw beats that lock onto ratio x tempo for `seconds` from beat `start_i`."""
    t0 = beats[start_i]
    period = (beats[start_i + 1] - beats[start_i]) / ratio
    fake = list(np.arange(t0, t0 + seconds, period))
    keep = [t for t in beats if t < t0 or t >= t0 + seconds]
    return np.sort(np.array(keep + fake))


@pytest.mark.parametrize("ratio", [1.25, 1.27, 2.0, 0.75])
def test_lockup_repaired_from_onsets(ratio):
    env, beats, downs, dur = loop((140, 140), 72)
    raw = lockup_raw(beats, 80, 30.0, ratio)
    g = build(q(raw), q(downs), env, (0.0, dur))
    gt = times(g)
    err = nearest_err(gt, beats)
    conf = np.array([b.confidence for b in g.beats])
    # every confident grid beat is a true beat (within 20 ms) ...
    near = np.array([np.min(np.abs(beats - t)) for t in gt])
    assert np.all(near[conf >= 0.5] < 0.02)
    # ... and with the drums audible the whole lock-up is repaired, not abandoned
    assert np.max(err) < 0.02 and g.unsure == []
    downs_g = np.array([b.t for b in g.beats if b.beat_in_bar == 1])
    assert np.max(nearest_err(downs_g, downs)) < 0.02


@pytest.mark.parametrize("ratio", [1.25, 1.27])
def test_lockup_without_onset_evidence_is_unsure_not_wrong(ratio):
    env, beats, downs, dur = loop((140, 140), 72)
    t0, t1 = beats[80], beats[80] + 30.0
    env = env.copy()
    env[int(t0 * RATE) : int(t1 * RATE)] = 0.0  # no low-band evidence in the lock-up
    raw = lockup_raw(beats, 80, 30.0, ratio)
    g = build(q(raw), q(downs), env, (0.0, dur))
    gt = times(g)
    near = np.array([np.min(np.abs(beats - t)) for t in gt])
    conf = np.array([b.confidence for b in g.beats])
    assert np.all(near[conf >= 0.5] < 0.02)  # never wrong-and-confident
    assert g.unsure, "a 30 s lock-up with no onset evidence must be flagged"
    covered = sum(min(e, t1) - max(s, t0) for s, e in g.unsure if e > t0 and s < t1)
    assert covered > 20.0


def test_missing_beats_filled():
    env, beats, downs, dur = loop((140, 140), 40)
    rng = np.random.default_rng(3)
    keep = rng.random(len(beats)) > 0.15
    keep[50:53] = False  # a run of 3
    keep[0] = keep[-1] = True
    g = build(q(beats[keep]), q(downs), env, (0.0, dur))
    assert_matches(g, beats, downs, tol=0.012)
    assert g.unsure == []


def test_spurious_extra_beats_ignored():
    env, beats, downs, dur = loop((140, 140), 40, breakdown_bars=range(16, 24))
    halves = (beats[64:96] + beats[65:97]) / 2  # hats on the "and" in the breakdown
    raw = np.sort(np.concatenate([beats, halves]))
    g = build(q(raw), q(downs), env, (0.0, dur))
    assert_matches(g, beats, downs, tol=0.012)


def test_downbeat_phase_flip_in_breakdown_corrected():
    bars = 48
    env, beats, downs, dur = loop((140, 140), bars, breakdown_bars=range(20, 28))
    raw_downs = [beats[i * 4 + (1 if 20 <= i < 28 else 0)] for i in range(bars)]  # off by one
    # a few stray downbeats elsewhere, as beat_this produces
    raw_downs += [beats[9], beats[150]]
    g = build(q(beats), q(sorted(raw_downs)), env, (0.0, dur))
    assert_matches(g, beats, downs)
    # the disagreement is reported, not hidden
    assert len(g.contested) == 1
    s, e = g.contested[0]
    assert abs(s - beats[20 * 4 + 1]) < 0.05 and abs(e - beats[27 * 4 + 2]) < 0.05


def test_short_offbeat_stretch_does_not_shift_grid():
    """beat_this briefly locks onto the offbeat (or the other deck, half a beat out) for 12
    beats: the grid must stay on the beat with no phase change."""
    env, beats, downs, dur = loop((140, 140), 40)
    raw = beats.copy()
    raw[60:72] = (beats[60:72] + beats[61:73]) / 2
    g = build(q(raw), q(downs), env, (0.0, dur))
    gt = times(g)
    conf = np.array([b.confidence for b in g.beats])
    near = np.array([np.min(np.abs(beats - t)) for t in gt])
    assert np.all(near[conf >= 0.5] < 0.02)
    assert np.max(nearest_err(gt, beats)) < 0.02
    downs_g = np.array([b.t for b in g.beats if b.beat_in_bar == 1])
    assert np.max(nearest_err(downs_g, downs)) < 0.02
    assert G.grid_stats(g, RawBeats(beats=q(raw), downbeats=q(downs)))["phase_changes"] == []


def test_beats_outside_music_span_dropped():
    env, beats, downs, _ = loop((140, 140), 32)
    junk_before = 0.2 + 0.43 * np.arange(10)  # steady "beats" in a talking intro
    end = 5.0 + beats[-1] + 0.3
    junk_after = end + 0.5 + 0.43 * np.arange(10)  # and in applause after the music
    raw = np.concatenate([junk_before, beats + 5.0, junk_after])
    pad = np.zeros(int(5.0 * RATE))
    env2 = np.concatenate([pad, env, pad])
    span = (5.0, end)
    g = build(q(raw), q(np.concatenate([[0.2], downs + 5.0, [end + 1.0]])), env2, span)
    gt = times(g)
    assert gt[0] >= span[0] - 0.01 and gt[-1] <= span[1]
    assert np.max(nearest_err(gt, beats + 5.0)) < 0.012
    assert len(gt) == len(beats)


def test_empty_or_tiny_input_gives_empty_grid():
    env = np.zeros(1000)
    g = build([], [], env, (0.0, 10.0))
    assert g.beats == [] and g.tempo == []
    g = build([1.0, 1.5], [1.0], env, (0.0, 10.0))
    assert g.beats == []
    assert g.unsure == [(0.0, 10.0)]


def test_low_onset_envelope_from_file(tmp_path):
    audio, sr, beats, _ = make_drum_loop((140, 140), 8)
    path = make_wav(tmp_path, "m.wav", audio, sr=sr)
    env, rate = G.low_onset_envelope(path)
    assert rate == RATE and abs(len(env) / rate - len(audio) / sr) < 0.05
    # kick/bass onsets land on the beats
    peaks = [np.argmax(env[int(b * rate) - 3 : int(b * rate) + 4]) - 3 for b in beats[1:-1]]
    assert np.median(np.abs(peaks)) <= 1
