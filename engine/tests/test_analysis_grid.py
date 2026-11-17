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
    # ... every true beat is on the grid, and with the drums audible the lock-up is mostly
    # confirmed beat by beat (round 3: a bridged beat is confident only if its own onset peak
    # bounds its error to ERR_MAX whatever sound made it, so a few bass-only beats a couple of ms
    # off stay unsure -- by design, never confident-and-wrong)
    assert np.max(err) < 0.02
    lock = (gt > beats[81]) & (gt < beats[80] + 30.0)
    assert (conf[lock] >= 0.5).mean() >= 0.8
    downs_g = np.array([b.t for b in g.beats if b.beat_in_bar == 1])
    assert np.max(nearest_err(downs_g, downs)) < 0.02


@pytest.mark.parametrize("ratio", [1.25, 1.27, 2.0, 0.75])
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
    if ratio == 2.0:  # every true beat is still in the raw output: the beats are supported
        assert np.max(nearest_err(gt, beats)) < 0.02
        return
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


# ---------------------------------------------------------------- review fixes (C-1, I-1..3, M-*)


@pytest.mark.parametrize("bpm", range(120, 151))
def test_clean_constant_tempo_any_bpm(bpm):
    """C-1: a perfectly steady tempo has a very narrow IBI range; the mode must not crash/shift."""
    env, beats, downs, dur = loop((bpm, bpm), 24)
    g = build(q(beats), q(downs), env, (0.0, dur))
    assert_matches(g, beats, downs, tol=0.011)
    assert g.unsure == []
    assert all(abs(x - bpm) < 0.3 for _, x in g.tempo)


def test_mode_narrow_range_is_exact():
    vals = np.array([0.42, 0.44] * 50)
    assert abs(G._mode(vals) - 0.43) < 0.002
    assert abs(G._mode(np.full(20, 0.43)) - 0.43) < 0.001


def test_gap_without_onsets_is_unsure():
    """I-1: 12 missing raw beats and no low-band evidence there -> the bridge is not trusted."""
    env, beats, downs, dur = loop((140, 140), 40)
    keep = np.ones(len(beats), bool)
    keep[60:72] = False
    env = env.copy()
    env[int(beats[58] * RATE) : int(beats[74] * RATE)] = 0.0
    g = build(q(beats[keep]), q(downs), env, (0.0, dur))
    conf = np.array([b.confidence for b in g.beats])
    gt = times(g)
    inside = (gt > beats[61] - 0.01) & (gt < beats[70] + 0.01)
    assert inside.sum() >= 8 and np.all(conf[inside] < 0.5)
    assert any(s <= beats[62] and e >= beats[69] for s, e in g.unsure)


def step_curve(b0, b1):
    return lambda p: b0 if p < 0.5 else b1


@pytest.mark.parametrize("b1", [143, 146, 148])
def test_tempo_step_inside_gap_never_confident_and_wrong(b1):
    """I-1: the true tempo steps 140 -> b1 inside a 12-beat raw gap with no onsets there."""
    env, beats, downs, dur = loop(step_curve(140, b1), 40)
    keep = np.ones(len(beats), bool)
    keep[74:86] = False
    env = env.copy()
    env[int(beats[72] * RATE) : int(beats[88] * RATE)] = 0.0
    g = build(q(beats[keep]), q(downs), env, (0.0, dur))
    gt = times(g)
    conf = np.array([b.confidence for b in g.beats])
    near = np.array([np.min(np.abs(beats - t)) for t in gt])
    assert np.all(near[conf >= 0.5] < 0.02)


@pytest.mark.parametrize("b1", [143, 146, 148])
def test_instant_tempo_step_clean_raw(b1):
    """M-1: an instant tempo step with clean raw beats is followed, never confident-and-wrong."""
    env, beats, downs, dur = loop(step_curve(140, b1), 40)
    g = build(q(beats), q(downs), env, (0.0, dur))
    gt = times(g)
    conf = np.array([b.confidence for b in g.beats])
    near = np.array([np.min(np.abs(beats - t)) for t in gt])
    assert np.all(near[conf >= 0.5] < 0.02)
    assert np.max(nearest_err(gt, beats)) < 0.02  # every true beat is on the grid
    assert (conf >= 0.5).mean() > 0.9
    bpms = [x for _, x in g.tempo]
    assert abs(bpms[0] - 140) < 0.5 and abs(bpms[-1] - b1) < 0.5


def test_sustained_rephase_switches_at_first_new_vote():
    """I-2: the next track's beat 1 is two beats later from bar 24 on (a 6-beat bar 23)."""
    env, beats, _, dur = loop((140, 140), 48)
    true_d = np.array([beats[i * 4] for i in range(24)] + [beats[i * 4 + 2] for i in range(24, 47)])
    g = build(q(beats), q(true_d), env, (0.0, dur))
    gt = times(g)
    downs_g = np.array([b.t for b in g.beats if b.beat_in_bar == 1 and b.t < true_d[-1] + 0.1])
    assert np.max(nearest_err(downs_g, true_d)) < 0.02  # every true downbeat is a grid downbeat
    # a grid downbeat that is not a true one may only sit in a contested span (the old phase's
    # next bar line, before the first raw downbeat of the new phase)
    extra = [x for x in downs_g if np.min(np.abs(true_d - x)) > 0.02]
    assert extra and all(any(s - 0.01 <= x <= e for s, e in g.contested) for x in extra)
    assert all(x > beats[92] for x in extra)  # no 1-beat bar right after the last old vote
    assert G.grid_stats(g, RawBeats(beats=q(beats), downbeats=q(true_d)))["phase_changes"] == [
        round(float(gt[np.argmin(np.abs(gt - beats[98]))]), 2)
    ]
    # the vote-free stretch between the two phases is contested
    assert any(s <= beats[92] + 0.05 and e >= beats[98] - 0.05 for s, e in g.contested)


def test_rephase_after_long_vote_free_stretch_is_contested_whole():
    """I-3 (round 2): at a bar-phase change the WHOLE vote-free stretch before the first
    new-phase vote is contested (the change could be anywhere in it), however long."""
    env, beats, _, dur = loop((140, 140), 80)
    raw_d = [beats[i * 4] for i in range(10)] + [beats[i * 4 + 2] for i in range(50, 79)]
    g = build(q(beats), q(raw_d), env, (0.0, dur))
    assert any(s <= beats[36] + 0.05 and e >= beats[202] - 0.05 for s, e in g.contested)


def test_sparse_disagreeing_votes_do_not_chain_beyond_16_bars():
    """I-3: disagreeing raw downbeats more than 16 bars apart never chain into one span."""
    env, beats, _, dur = loop((140, 140), 80)
    stray = {10, 30, 50, 70}
    raw_d = [beats[i * 4 + (2 if i in stray else 0)] for i in range(80)]
    g = build(q(beats), q(raw_d), env, (0.0, dur))
    assert g.contested == []
    downs_g = np.array([b.t for b in g.beats if b.beat_in_bar == 1])
    assert np.max(nearest_err(downs_g, beats[::4])) < 0.02


@pytest.mark.parametrize("b1", [146, 148])
@pytest.mark.parametrize("gap", [8, 12, 16, 20])
def test_tempo_step_inside_gap_with_onsets_never_confident_and_wrong(b1, gap):
    """I-1 (round 2): drums audible in the gap (raw beats missing, envelope intact) and the
    tempo steps inside it: every confident beat must be within 20 ms of a true beat."""
    env, beats, downs, dur = loop(step_curve(140, b1), 40)
    lo = 80 - gap // 2
    keep = np.ones(len(beats), bool)
    keep[lo : lo + gap] = False
    g = build(q(beats[keep]), q(downs), env, (0.0, dur))
    gt = times(g)
    conf = np.array([b.confidence for b in g.beats])
    near = np.array([np.min(np.abs(beats - t)) for t in gt])
    assert np.all(near[conf >= 0.5] < 0.02), (near[conf >= 0.5].max(), g.repaired)


@pytest.mark.parametrize("b1", [156, 158])
def test_large_instant_tempo_step_never_confident_and_wrong(b1):
    """An instant 11-13% tempo step (clean raw beats, ~6 min loop): beyond what the tracker
    follows smoothly; may become unsure but never confident-and-wrong."""
    env, beats, downs, dur = loop(step_curve(140, b1), 200)
    g = build(q(beats), q(downs), env, (0.0, dur))
    gt = times(g)
    conf = np.array([b.confidence for b in g.beats])
    near = np.array([np.min(np.abs(beats - t)) for t in gt])
    assert np.all(near[conf >= 0.5] < 0.02)


def test_half_beat_discontinuity_is_capped_and_unsure():
    """M-3: two long runs half a beat apart (with no onsets at the seam) -> seam unsure."""
    env, beats, downs, dur = loop((140, 140), 40)
    shift = (beats[1] - beats[0]) / 2
    raw = np.concatenate([beats[:80], beats[80:] + shift])
    g = build(q(raw), q(downs), np.zeros_like(env), (0.0, dur + shift))
    gt = times(g)
    conf = np.array([b.confidence for b in g.beats])
    seam = (gt > beats[79] - 0.01) & (gt < beats[80] + shift + 0.01)
    assert seam.sum() >= 2 and np.all(conf[seam] <= G.DISC_CONF)
    assert any(s <= beats[79] and e >= beats[80] + shift - 0.01 for s, e in g.unsure)


def test_unsure_spans_merge_and_edges():
    """M-3: spans < 2 bars apart merge; spans clip to the music span; uncovered edges unsure."""
    t = np.arange(0, 40) * 0.5
    p = np.full(len(t), 0.5)
    bad = np.zeros(len(t), bool)
    bad[[0, 1]] = True  # touches the start
    bad[10] = True
    bad[14] = True  # 2 s after beat 10 (< 2 bars = 4 s): merged
    bad[30] = True  # 8 s later: separate
    assert G._spans(t, p, bad, 0.1, 19.6) == [(0.1, 0.75), (4.75, 7.25), (14.75, 15.25)]
    assert G._merge([(0, 1), (2, 3), (10, 11)], 4.0) == [(0, 3), (10, 11)]
    env, beats, downs, dur = loop((140, 140), 16)
    g = build(q(beats + 5.0), q(downs + 5.0), np.concatenate([np.zeros(500), env]), (0.0, dur + 5.0))
    assert g.unsure and g.unsure[0][0] == 0.0 and abs(g.unsure[0][1] - (5.0 - 0.214)) < 0.02


def test_grid_stats_empty_and_no_confident_tempo_is_consistent(recwarn):
    """M-4: same keys for empty and non-empty grids, and no NaN warnings."""
    env, beats, downs, dur = loop((140, 140), 16)
    full = G.grid_stats(build(q(beats), q(downs), env, (0.0, dur)), RawBeats(beats=q(beats), downbeats=q(downs)))
    empty = G.grid_stats(G.Grid(unsure=[(0.0, 10.0)]), RawBeats(beats=[], downbeats=[]))
    assert set(empty) == set(full)
    g = build(q(beats), q(downs), env, (0.0, dur))
    for b in g.beats:
        b.confidence = 0.1
    s = G.grid_stats(g, RawBeats(beats=q(beats), downbeats=q(downs)))
    assert s["tempo_min"] is None and s["downbeat_agreement"] is None
    assert not [w for w in recwarn if issubclass(w.category, RuntimeWarning)]


def test_bar_zero_before_first_downbeat():
    """M-5: beats before the first downbeat belong to bar 0."""
    env, beats, downs, dur = loop((140, 140), 16)
    g = build(q(beats[2:]), q(downs[1:]), env, (0.0, dur))
    assert [(b.bar, b.beat_in_bar) for b in g.beats[:3]] == [(0, 3), (0, 4), (1, 1)]


def test_half_beat_discontinuity_with_onsets_keeps_confirmed_beats():
    """A seam between runs half a beat apart: fill beats the onsets confirm (within SNAP_TOL of
    their onset peaks) are not blanket-capped; anything confident is on an onset."""
    env, beats, downs, dur = loop((140, 140), 40)
    shift = (beats[1] - beats[0]) / 2
    audio_beats = np.concatenate([beats[:80], beats[80:] + shift])
    # rebuild an envelope whose onsets follow the shifted beats
    e = np.zeros(int((dur + 1) * RATE))
    for x in audio_beats:
        e[int(round(x * RATE))] = 1.0
    raw = np.delete(audio_beats, [78, 79, 80, 81])  # no raw beats right at the seam
    g = build(q(raw), q(downs), e, (0.0, dur + shift))
    gt = times(g)
    conf = np.array([b.confidence for b in g.beats])
    near = np.array([np.min(np.abs(audio_beats - t)) for t in gt])
    assert np.all(near[conf >= 0.5] < 0.02)
    seam = (gt > audio_beats[77] + 0.01) & (gt < audio_beats[82] - 0.01)
    assert (conf[seam] >= 0.5).any()  # onset-confirmed seam beats are usable


# ---------------------------------------------------------------- review round 3 (B-1, B-2, >15%)


def ghost_loop(b1, offs, gain, kind, bars=40, sr=44100):
    """Drum loop (140 -> b1 at the midpoint) plus an off-beat low-band hit (`kind` 'kick' or
    'bass' stab) at each fraction in `offs` of every beat, at `gain`."""
    total = bars * 4
    times, t = [], 0.0
    for i in range(total):
        times.append(t)
        t += 60.0 / (140 if i / total < 0.5 else b1)
    end_t = t
    out = np.zeros(int(round((end_t + 0.6) * sr)))
    rng = np.random.default_rng(1)

    def add(at, sig):
        i = int(round(at * sr))
        n = min(len(sig), len(out) - i)
        if n > 0:
            out[i : i + n] += sig[:n]

    kt = np.arange(int(0.18 * sr)) / sr
    kick = np.sin(2 * np.pi * (50 * kt + 100 * (1 - np.exp(-kt * 30)) / 30)) * np.exp(-kt * 22)
    st = np.arange(int(0.15 * sr)) / sr
    snare = rng.standard_normal(len(st)) * np.exp(-st * 28) * 0.45
    bt_ = np.arange(int(0.09 * sr)) / sr
    stab = np.sin(2 * np.pi * 65 * bt_) * np.exp(-bt_ * 25)
    extra = {"kick": kick, "bass": stab}[kind]
    for i, bt in enumerate(times):
        nxt = times[i + 1] if i + 1 < total else end_t
        if i % 2 == 0:
            add(bt, kick * 0.9)
        if i % 4 in (1, 3):
            add(bt, snare)
        tt = np.arange(int((nxt - bt) * sr)) / sr
        add(bt, np.sin(2 * np.pi * 55 * tt) * (0.35 if i % 4 == 0 else 0.2) * np.exp(-tt * 3))
        for f in offs:
            add(bt + f * (nxt - bt), extra * gain)
    audio = np.clip(out, -1, 1).astype(np.float32)
    return G.low_onset_from_signal(audio, sr, RATE), np.array(times), np.array(times[::4]), len(audio) / sr


@pytest.mark.parametrize("b1", [140, 146])
@pytest.mark.parametrize("kind", ["kick", "bass"])
@pytest.mark.parametrize("off", [0.125, 0.875, 0.75])
@pytest.mark.parametrize("gain", [0.3, 0.5, 1.0])
def test_ghost_hits_in_gap_never_confident_and_wrong(b1, kind, off, gain):
    """B-1: off-beat low-band hits (ghost kicks, bass stabs) near the beats of a 12-beat raw gap
    must never turn a made-up beat into a confident off-beat one."""
    env, beats, downs, dur = ghost_loop(b1, [off], gain, kind)
    keep = np.ones(len(beats), bool)
    keep[74:86] = False
    g = build(q(beats[keep]), q(downs), env, (0.0, dur))
    gt = times(g)
    conf = np.array([b.confidence for b in g.beats])
    near = np.array([np.min(np.abs(beats - t)) for t in gt])
    assert np.all(near[conf >= 0.5] < 0.02), (near[conf >= 0.5].max(), gt[(conf >= 0.5) & (near >= 0.02)])


def test_made_up_beat_without_onset_peak_is_unsure():
    """B-2: a long raw gap across a 140 -> 155 step: made-up beats with no significant onset peak
    near them are unsure, whatever raw support their neighbours have."""
    env, beats, downs, dur = loop(step_curve(140, 155), 60)
    keep = np.ones(len(beats), bool)
    keep[88:152] = False
    g = build(q(beats[keep]), q(downs), env, (0.0, dur))
    gt = times(g)
    conf = np.array([b.confidence for b in g.beats])
    near = np.array([np.min(np.abs(beats - t)) for t in gt])
    assert np.all(near[conf >= 0.5] < 0.02)
    pk = G._onset_peaks(env.astype(float), RATE, gt, 0.3 * float(np.median(env[env > 0])))
    assert np.all(conf[np.isnan(pk) & (gt > beats[88]) & (gt < beats[151])] < 0.5)


@pytest.mark.parametrize("b1", [161, 162])
def test_step_beyond_15_percent_is_unsure(b1):
    """A tempo step of more than 15%: the transition between the two confident stretches is
    unsure, nothing is confident-and-wrong, and no two adjacent confident tempi differ by > 15%."""
    env, beats, downs, dur = loop(step_curve(140, b1), 100)
    g = build(q(beats), q(downs), env, (0.0, dur))
    gt = times(g)
    conf = np.array([b.confidence for b in g.beats])
    near = np.array([np.min(np.abs(beats - t)) for t in gt])
    assert np.all(near[conf >= 0.5] < 0.02)
    step_t = beats[200]
    assert any(s <= step_t + 0.5 and e >= step_t - 0.5 for s, e in g.unsure)
    ok = [x for (tt, x) in g.tempo if conf[np.argmin(np.abs(gt - tt))] >= 0.5]
    assert all(max(a, b) / min(a, b) <= 1.15 for a, b in zip(ok[:-1], ok[1:]))
