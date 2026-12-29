import functools
import math
import tracemalloc

import numpy as np
import pytest
from scipy.signal import resample_poly

from conftest import bass_note, make_drum_loop, make_wav
from boothsync.analysis import grid as G
from boothsync.analysis.beats import RawBeats

RATE = G.ENV_RATE
SYNTH_SR = 22050  # ghost_loop's audio rate (its envelopes only need < 200 Hz, the align bands < 11 kHz)
MODE = {"full": False}
_SYNTH: dict | None = None  # synthetic fixtures made during one both_modes test, reused by its second run


def both_modes(fn):
    """Tests whose grids have made-up beats (gaps, lock-ups, tempo steps, seams) -- the attack
    fixtures -- run their body twice: on build_grid's output, then on the whole chain build_grid ->
    refine_grid (kick envelope of the drums part of the same synthetic audio) -> align_grid (its
    kick and master band envelopes). Refinement may only make unsure beats confident and alignment
    may only move whole stretches or make beats unsure, so every safety assertion must still hold.
    The synthetic audio and envelopes are made once for both runs. Every other test runs once, on
    build_grid's output."""

    @functools.wraps(fn)
    def run(*args, **kwargs):
        global _SYNTH
        _SYNTH = {}
        try:
            for full in (False, True):
                MODE["full"] = full
                try:
                    fn(*args, **kwargs)
                except AssertionError as e:
                    raise AssertionError(f"[{'build -> refine -> align' if full else 'build'}] {e}") from e
        finally:
            MODE["full"], _SYNTH = False, None

    return run


def reused(make):
    """Within a both_modes test, the second call with the same arguments returns a copy of the
    first call's fixture (an Env may be zeroed in place by the test)."""

    @functools.wraps(make)
    def get(*args, **kwargs):
        if _SYNTH is None:
            return make(*args, **kwargs)
        key = (make.__name__, repr(args), repr(sorted(kwargs.items())))
        if key not in _SYNTH:
            _SYNTH[key] = make(*args, **kwargs)
        env, *rest = _SYNTH[key]
        return (env.copy(), *rest)

    return get


class Env(np.ndarray):
    """A master low-band onset envelope carrying the drums-stem kick envelope of the same audio
    (`.kick`, same frames) and the audio itself (`.src`, for `align_envs`). Zeroing frames (no
    evidence there) zeroes the kick envelope too, and the same seconds of the align envelopes;
    copy() copies all of it."""

    def __new__(cls, master, kick, src=None):
        obj = np.array(master, dtype=float).view(cls)
        obj.kick = np.array(kick, dtype=float)
        obj.src, obj.blind = src, []
        assert len(obj.kick) == len(obj)
        return obj

    def __array_finalize__(self, obj):
        self.kick = getattr(obj, "kick", None)
        self.src = getattr(obj, "src", None)
        self.blind = list(getattr(obj, "blind", []))

    def copy(self):
        out = Env(np.asarray(self), self.kick, self.src)
        out.blind = list(self.blind)
        return out

    def __setitem__(self, key, value):
        super().__setitem__(key, value)
        self.kick[key] = value
        assert isinstance(key, slice) and value == 0.0
        self.blind.append((key.start / RATE, key.stop / RATE))

    def align_envs(self):
        """(kick envelope, master band envelopes) at G.ALIGN_RATE, blind where this one is; all
        zero (nothing to align against) for an envelope built without audio."""
        n = len(self) * G.ALIGN_RATE // RATE
        if self.src is None:
            return np.zeros(n), {"hats": np.zeros(n), "mids": np.zeros(n)}
        audio, drums, sr = self.src
        kick = G.kick_onset_from_signal(drums, sr, G.ALIGN_RATE)[:n]
        bands = G.band_onsets_from_signal(resample(audio, sr, G.ALIGN_SR), G.ALIGN_SR, G.ALIGN_RATE)
        bands = {k: v[:n] for k, v in bands.items()}
        for a, b in self.blind:
            for e in (kick, *bands.values()):
                e[int(a * G.ALIGN_RATE) : int(b * G.ALIGN_RATE)] = 0.0
        return kick, bands


def resample(x, sr, to):
    g = math.gcd(int(sr), int(to))
    return x if sr == to else resample_poly(np.asarray(x, dtype=np.float64), to // g, sr // g)


def envs(audio, drums, sr):
    return Env(G.low_onset_from_signal(audio, sr, RATE), G.kick_onset_from_signal(drums, sr, RATE), (audio, drums, sr))


def check_refined(g, r):
    """refine_grid changes confidences only, never downwards, and only shrinks unsure spans."""
    assert [(b.t, b.bar, b.beat_in_bar) for b in r.beats] == [(b.t, b.bar, b.beat_in_bar) for b in g.beats]
    assert r.tempo == g.tempo and r.contested == g.contested and r.repaired == g.repaired
    c0 = np.array([b.confidence for b in g.beats])
    c1 = np.array([b.confidence for b in r.beats])
    assert np.all(c1 >= c0)
    assert all(any(s0 <= s and e <= e0 for s0, e0 in g.unsure) for s, e in r.unsure)
    check_backstop(r)


def check_backstop(g):
    t = np.array([b.t for b in g.beats])
    c = np.array([b.confidence for b in g.beats])
    inside = np.array([any(s <= x <= e for s, e in g.unsure) for x in t])
    assert np.all(c[inside] < G.CONF_THRESHOLD)


def check_aligned(r, a):
    """align_grid keeps bars, never raises a confidence, only grows unsure spans, and moves beats
    only as whole recorded stretches, by at most ALIGN_SHIFT_MAX of a beat."""
    assert [(b.bar, b.beat_in_bar) for b in a.beats] == [(b.bar, b.beat_in_bar) for b in r.beats]
    assert a.contested == r.contested
    t0, t1 = np.array([b.t for b in r.beats]), np.array([b.t for b in a.beats])
    assert np.all(np.array([b.confidence for b in a.beats]) <= np.array([b.confidence for b in r.beats]))
    assert all(any(s <= s0 and e0 <= e for s, e in a.unsure) for s0, e0 in r.unsure)
    moved = np.abs(t1 - t0) > 1e-6
    assert np.all(np.abs(t1 - t0) <= G.ALIGN_SHIFT_MAX * G._periods(t0) + 1e-3)
    assert np.all([any(s - 1e-3 <= x <= e + 1e-3 for s, e, _ in a.shifted) for x in t1[moved]])
    check_backstop(a)


def q(times):
    """Quantise to beat_this's 50 fps frames (20 ms), as real raw beats are."""
    return [round(t * 50) / 50 for t in times]


@reused
def loop(bpm, bars, **kw):
    audio, sr, beats, downs, stems = make_drum_loop(bpm, bars, return_stems=True, **kw)
    return envs(audio, stems["drums"], sr), np.array(beats), np.array(downs), len(audio) / sr


def build(raw_beats, raw_downs, env, span):
    raw = RawBeats(beats=list(raw_beats), downbeats=list(raw_downs))
    g = G.build_grid(raw, env, RATE, span)
    if not MODE["full"] or not g.beats:
        return g
    assert getattr(env, "kick", None) is not None, "full mode needs an Env (master + kick envelope)"
    r = G.refine_grid(g, raw, env.kick, RATE)
    check_refined(g, r)
    kick, bands = env.align_envs()
    a = G.align_grid(r, kick, G.ALIGN_RATE, bands)
    check_aligned(r, a)
    return a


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


@both_modes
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


@both_modes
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


# seconds of the 30 s lock-up that merged unsure spans may cover (what downstream sees). At x1.25 /
# x0.75 the lock-up's raw beats land on a true beat only every 4 beats; the bridged beats
# between them are judged one by one and a few bass-only ones (2-3 ms off) fail the ERR_MAX bound,
# scattered < 2 bars apart, so their spans merge into ~16 s plus ~4 s (measured 19.7 s, round 4).
LOCKUP_MAX_UNSURE_S = {1.25: 21.0, 1.27: 2.0, 2.0: 1.0, 0.75: 21.0}


@both_modes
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
    t0, t1 = beats[80], beats[80] + 30.0
    covered = sum(min(e, t1) - max(s, t0) for s, e in g.unsure if e > t0 and s < t1)
    assert covered <= LOCKUP_MAX_UNSURE_S[ratio], covered
    # what downstream sees agrees with the beats: confident lock-up beats are exactly those outside
    # the unsure spans, so the confident share is at least the uncovered share of the lock-up
    lock = (gt > beats[81]) & (gt < t1)
    inside = np.array([any(s <= x <= e for s, e in g.unsure) for x in gt])
    assert np.all(conf[lock & inside] < 0.5)
    assert (conf[lock] >= 0.5).mean() >= (30.0 - LOCKUP_MAX_UNSURE_S[ratio]) / 30.0 - 0.05
    downs_g = np.array([b.t for b in g.beats if b.beat_in_bar == 1])
    assert np.max(nearest_err(downs_g, downs)) < 0.02


@both_modes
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


@both_modes
def test_missing_beats_filled():
    env, beats, downs, dur = loop((140, 140), 40)
    rng = np.random.default_rng(3)
    keep = rng.random(len(beats)) > 0.15
    keep[50:53] = False  # a run of 3
    keep[0] = keep[-1] = True
    g = build(q(beats[keep]), q(downs), env, (0.0, dur))
    assert_matches(g, beats, downs, tol=0.012)
    assert g.unsure == []


@both_modes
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


@both_modes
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
    env2 = Env(np.concatenate([pad, env, pad]), np.concatenate([pad, env.kick, pad]))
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


@both_modes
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


def _step(b0, b1, p):
    return b0 if p < 0.5 else b1


def step_curve(b0, b1):
    return functools.partial(_step, b0, b1)  # same repr for the same step: `reused` can match it


@both_modes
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


@both_modes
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


@both_modes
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


@both_modes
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


@both_modes
def test_half_beat_discontinuity_is_capped_and_unsure():
    """M-3: two long runs half a beat apart (with no onsets at the seam) -> seam unsure."""
    env, beats, downs, dur = loop((140, 140), 40)
    shift = (beats[1] - beats[0]) / 2
    raw = np.concatenate([beats[:80], beats[80:] + shift])
    g = build(q(raw), q(downs), Env(np.zeros(len(env)), np.zeros(len(env))), (0.0, dur + shift))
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
    pad = np.zeros(500)
    g = build(q(beats + 5.0), q(downs + 5.0), Env(np.concatenate([pad, env]), np.concatenate([pad, env.kick])),
              (0.0, dur + 5.0))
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


@both_modes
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
    g = build(q(raw), q(downs), Env(e, e), (0.0, dur + shift))  # the onsets are kicks
    gt = times(g)
    conf = np.array([b.confidence for b in g.beats])
    near = np.array([np.min(np.abs(audio_beats - t)) for t in gt])
    assert np.all(near[conf >= 0.5] < 0.02)
    seam = (gt > audio_beats[77] + 0.01) & (gt < audio_beats[82] - 0.01)
    assert (conf[seam] >= 0.5).any()  # onset-confirmed seam beats are usable


# ---------------------------------------------------------------- review round 3 (B-1, B-2, >15%)


@reused
def ghost_loop(b1, offs, gain, kind, bars=40, sr=None):
    """Drum loop (140 -> b1 at the midpoint) plus an off-beat low-band hit (`kind` 'kick' or
    'bass' stab) at each fraction in `offs` of every beat, at `gain`."""
    sr = sr or SYNTH_SR
    total = bars * 4
    times, t = [], 0.0
    for i in range(total):
        times.append(t)
        t += 60.0 / (140 if i / total < 0.5 else b1)
    end_t = t
    drums = np.zeros(int(round((end_t + 0.6) * sr)))
    bass = np.zeros_like(drums)
    rng = np.random.default_rng(1)

    def add(at, sig, out=drums):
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
    extra, extra_out = {"kick": (kick, drums), "bass": (stab, bass)}[kind]
    for i, bt in enumerate(times):
        nxt = times[i + 1] if i + 1 < total else end_t
        if i % 2 == 0:
            add(bt, kick * 0.9)
        if i % 4 in (1, 3):
            add(bt, snare)
        add(bt, bass_note(int((nxt - bt) * sr), sr) * (0.35 if i % 4 == 0 else 0.2), bass)
        for f in offs:
            add(bt + f * (nxt - bt), extra * gain, extra_out)
    audio = np.clip(drums + bass, -1, 1).astype(np.float32)
    return envs(audio, drums, sr), np.array(times), np.array(times[::4]), len(audio) / sr


@both_modes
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


@both_modes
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
    none = np.ones(len(gt), dtype=bool)  # no significant onset peak in any envelope used
    for e in [np.asarray(env)] + ([env.kick] if MODE["full"] else []):
        none &= np.isnan(G._onset_peaks(e, RATE, gt, 0.3 * float(np.median(e[e > 0]))))
    assert np.all(conf[none & (gt > beats[88]) & (gt < beats[151])] < 0.5)


@both_modes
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
    # 161 / 140 is exactly 1.15: allow the fit's ~0.02 BPM measurement noise (139.96 -> 160.98)
    assert all(max(a, b) / min(a, b) <= 1.15 + 0.0005 for a, b in zip(ok[:-1], ok[1:]))


# ---------------------------------------------------------------- review round 4 (bridge drift)


@reused
def zone_loop(b1, bars, zone, offs, gain, kind, kick_in_zone=0.9, bass_in_zone=1.0, sr=22050):
    """Drum loop, 140 -> b1 at the midpoint. Inside beat indices `zone` = [lo, hi): the on-beat
    kick / bass at the given gains, plus an off-beat low-band hit (`kind`) at each fraction in
    `offs` of every beat, at `gain`."""
    total = bars * 4
    times, t = [], 0.0
    for i in range(total):
        times.append(t)
        t += 60.0 / (140 if i / total < 0.5 else b1)
    end_t = t
    drums = np.zeros(int(round((end_t + 0.6) * sr)))
    bass = np.zeros_like(drums)
    rng = np.random.default_rng(1)

    def add(at, sig, out=drums):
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
    extra, extra_out = {"kick": (kick, drums), "bass": (stab, bass)}[kind]
    for i, bt in enumerate(times):
        nxt = times[i + 1] if i + 1 < total else end_t
        inz = zone[0] <= i < zone[1]
        kg = kick_in_zone if inz else 0.9
        if i % 2 == 0 and kg > 0:
            add(bt, kick * kg)
        if i % 4 in (1, 3):
            add(bt, snare)
        bg = bass_in_zone if inz else 1.0
        if bg > 0:
            add(bt, bg * bass_note(int((nxt - bt) * sr), sr) * (0.35 if i % 4 == 0 else 0.2), bass)
        if inz:
            for f in offs:
                add(bt + f * (nxt - bt), extra * gain, extra_out)
    audio = np.clip(drums + bass, -1, 1).astype(np.float32)
    return envs(audio, drums, sr), np.array(times), np.array(times[::4]), len(audio) / sr


def drift_case(b1, gap, off, kind, gain, kz, bz, bars):
    """A `gap`-beat raw gap centred on a 140 -> b1 step, off-beat hits at `off` inside it: the
    bridge's linear period interpolation drifts mid-gap by ~gap * dp / 8 (~190 ms for 148 / 80)."""
    mid = bars * 2
    lo, hi = mid - gap // 2, mid + gap // 2
    env, beats, downs, dur = zone_loop(b1, bars, (lo, hi), [off], gain, kind, kz, bz)
    keep = np.ones(len(beats), bool)
    keep[lo:hi] = False
    g = build(q(beats[keep]), q(downs), env, (0.0, dur))
    gt = times(g)
    conf = np.array([b.confidence for b in g.beats])
    near = np.array([np.min(np.abs(beats - t)) for t in gt])
    return g, gt, conf, near


@both_modes
@pytest.mark.parametrize("case", [
    (148, 80, 0.62, "kick", 0.6, 0.9, 1.0),  # reviewer diag.py: 4 beats conf 0.55-0.65, 152-170 ms off
    (146, 64, 0.66, "kick", 1.2, 0.9, 1.0),  # diag.py: 1 beat conf 0.58, 142 ms off
])
def test_bridge_drift_across_tempo_step_never_confident_and_wrong(case):
    g, gt, conf, near = drift_case(*case, bars=48)
    assert np.all(near[conf >= 0.5] < 0.02), [(round(t, 2), round(e * 1000), c) for t, e, c in
                                              zip(gt, near, conf) if c >= 0.5 and e >= 0.02]


@both_modes
@pytest.mark.parametrize("case", [  # subset of the reviewer's sweep3.py (all failed, up to 214 ms)
    (146, 104, 0.5, "kick", 1.0, 0.0, 0.0),
    (146, 120, 0.46, "bass", 1.0, 0.0, 0.0),
    (148, 64, 0.58, "kick", 1.0, 0.9, 1.0),
    (148, 88, 0.46, "bass", 1.0, 0.9, 1.0),
    (150, 112, 0.5, "kick", 1.0, 0.9, 1.0),
    (150, 96, 0.54, "bass", 1.0, 0.0, 0.0),
])
def test_bridge_drift_sweep_never_confident_and_wrong(case):
    g, gt, conf, near = drift_case(*case, bars=56)
    assert np.all(near[conf >= 0.5] < 0.02), [(round(t, 2), round(e * 1000), c) for t, e, c in
                                              zip(gt, near, conf) if c >= 0.5 and e >= 0.02]


def test_bridge_drift_bound():
    """A made-up beat k of an N-beat bridge between anchor periods pa, pb may be off by up to
    k (N - k) / N * |pa - pb| (instant step anywhere in the gap); above DRIFT_MAX it is capped."""
    assert G._drift_bound(40, 80, 0.4286, 0.4054) == pytest.approx(40 * 40 / 80 * 0.0232)
    assert G._drift_bound(0, 80, 0.4286, 0.4054) == 0.0
    assert G._drift_bound(5, 10, 0.43, 0.43) == 0.0


@both_modes
def test_beats_inside_unsure_spans_are_never_confident():
    """Contract backstop: whatever the per-beat score, no beat inside a final (merged) unsure span
    is reported at or above CONF_THRESHOLD."""
    for case in [(148, 80, 0.62, "kick", 0.6, 0.9, 1.0), (146, 64, 0.66, "kick", 1.2, 0.9, 1.0)]:
        g, gt, conf, near = drift_case(*case, bars=48)
        assert g.unsure
        inside = np.array([any(s <= t <= e for s, e in g.unsure) for t in gt])
        assert np.all(conf[inside] < 0.5)


@both_modes
def test_tempo_jump_guard_is_symmetric_in_bpm():
    """140 -> 162 BPM is a 15.7% tempo change but only a 13.6% period change: the >15% guard must
    judge it in BPM (max / min), and the old-tempo run's last beats -- smoothed against matches it
    carried past the step -- must not stay confident (reviewer r2_161.py: a beat 46 ms off at 0.82)."""
    env, beats, downs, dur = loop(step_curve(140, 162), 200)
    g = build(q(beats), q(downs), env, (0.0, dur))
    gt = times(g)
    conf = np.array([b.confidence for b in g.beats])
    near = np.array([np.min(np.abs(beats - t)) for t in gt])
    assert np.all(near[conf >= 0.5] < 0.02), [(round(t, 3), round(e * 1000), c) for t, e, c in
                                              zip(gt, near, conf) if c >= 0.5 and e >= 0.02]


# ---------------------------------------------------------------- refine_grid (kick stem, R8)


def smeared(env, lo_t, hi_t):
    """The master envelope with no usable evidence between lo_t and hi_t (as a smeared real-mix
    low band); the kick envelope of the drums stem is left intact."""
    m = np.asarray(env).copy()
    m[int(lo_t * RATE) : int(hi_t * RATE)] = 0.0
    return m


def refine_case(env, raw, downs, dur, lo_t, hi_t):
    rb = RawBeats(beats=q(raw), downbeats=q(downs))
    g = G.build_grid(rb, smeared(env, lo_t, hi_t), RATE, (0.0, dur))
    r = G.refine_grid(g, rb, env.kick, RATE)
    check_refined(g, r)
    return g, r


@pytest.mark.parametrize("gap", [12, 24, 40])
def test_refine_confirms_made_up_beats_from_kick_stem(gap):
    """A raw gap where the master's low band says nothing but the drums stem has a clean kick on
    every beat: build_grid leaves it unsure, refine_grid confirms it beat by beat."""
    env, beats, downs, dur = loop((140, 140), 40, kick_on_1=False)
    keep = np.ones(len(beats), bool)
    keep[60 : 60 + gap] = False
    g, r = refine_case(env, beats[keep], downs, dur, beats[58], beats[62 + gap])
    assert g.unsure and r.unsure == []
    c1 = np.array([b.confidence for b in r.beats])
    near = nearest_err(beats, times(r))  # every true beat on the grid ...
    assert np.max(near) < 0.02
    err = np.array([np.min(np.abs(beats - t)) for t in times(r)])
    assert np.all(err[c1 >= 0.5] < 0.02) and np.all(c1 >= 0.5)  # ... and confident where right


@pytest.mark.parametrize("off", [0.125, 0.75, 0.875])
@pytest.mark.parametrize("gain", [0.3, 1.0])
@pytest.mark.parametrize("b1", [140, 146])
def test_refine_ghost_kicks_in_stem_never_confident_and_wrong(b1, off, gain):
    """B-1 against the kick stem: off-beat ghost kicks in the drums stem, master envelope blind in
    a 12-beat raw gap (across a tempo step for b1=146)."""
    env, beats, downs, dur = ghost_loop(b1, [off], gain, "kick")
    keep = np.ones(len(beats), bool)
    keep[74:86] = False
    g, r = refine_case(env, beats[keep], downs, dur, beats[72], beats[88])
    gt, c1 = times(r), np.array([b.confidence for b in r.beats])
    err = np.array([np.min(np.abs(beats - t)) for t in gt])
    assert np.all(err[c1 >= 0.5] < 0.02), (err[c1 >= 0.5].max(), gt[(c1 >= 0.5) & (err >= 0.02)])


def test_refine_needs_the_build_state_and_same_raw():
    env, beats, downs, dur = loop((140, 140), 16)
    rb = RawBeats(beats=q(beats), downbeats=q(downs))
    g = G.build_grid(rb, env, RATE, (0.0, dur))
    with pytest.raises(ValueError):
        G.refine_grid(G.Grid.model_validate(g.model_dump()), rb, env.kick, RATE)  # reloaded: no state
    with pytest.raises(ValueError):
        G.refine_grid(g, RawBeats(beats=q(beats[1:]), downbeats=q(downs)), env.kick, RATE)
    empty = G.build_grid(RawBeats(beats=[], downbeats=[]), env, RATE, (0.0, dur))
    assert G.refine_grid(empty, RawBeats(beats=[], downbeats=[]), env.kick, RATE) == empty
    assert G.refine_grid(g, rb, env.kick, RATE) == g  # nothing unsure: nothing to do


def test_grid_equality_ignores_working_state():
    env, beats, downs, dur = loop((140, 140), 8)
    g = build(q(beats), q(downs), env, (0.0, dur))
    assert g == G.Grid.model_validate(g.model_dump())


def test_discontinuity_fill_drift_bound():
    """Second defence on the discontinuity path: the k-th beat extrapolated from its anchor
    carries a drift bound of k |pa - pb| (the tempo may have stepped right after the anchor)."""
    pa, pb = 0.43, 0.40
    ka = np.arange(40)
    ta = ka * pa
    tb0 = ta[-1] + 10.5 * (pa + pb) / 2  # ambiguous beat count across the gap
    kb = np.arange(40)
    t, sup, sw, disc, drift = G._assemble([(ka, ta), (kb, tb0 + kb * pb)])
    fill = np.flatnonzero((t > ta[-1] + 0.01) & (t < tb0 - 0.01))
    assert len(fill) >= 8 and np.all(disc[fill])
    k_fwd = np.round((t[fill] - ta[-1]) / pa)
    k_bwd = np.round((tb0 - t[fill]) / pb)
    fwd = np.abs(t[fill] - (ta[-1] + k_fwd * pa)) < 1e-6
    expect = np.where(fwd, k_fwd, k_bwd) * abs(pa - pb)
    assert np.allclose(drift[fill], expect, atol=1e-3)
    assert drift[np.flatnonzero(t >= tb0 - 1e-6)[0]] == 0.0  # the seam beat is tracked


@pytest.mark.parametrize("synth_sr", [11025, 16000, 22050, 32000])
def test_tempo_jump_at_production_envelope_rate_never_confident_and_wrong(synth_sr):
    """Reviewer c4.py / c4b.py: the 140 -> 162 fixture synthesised at these rates and decoded at
    8 kHz as in production left the old run's bent last beats (171.38 s, 46 ms off) confident:
    the first new-tempo beat carried a half-transitioned smoothed period (< 15% off) and was taken
    as the last old-tempo beat. Checked through build -> refine -> align."""
    audio, sr, beats, downs, parts = make_drum_loop(step_curve(140, 162), 200, sr=synth_sr, return_stems=True)
    beats = np.array(beats)
    raw = RawBeats(beats=q(beats), downbeats=q(downs))
    x, d = resample(audio, sr, G.ENV_SR), resample(parts["drums"], sr, G.ENV_SR)
    g = G.build_grid(raw, G.low_onset_from_signal(x, G.ENV_SR, RATE), RATE, (0.0, len(audio) / sr))
    r = G.refine_grid(g, raw, G.kick_onset_from_signal(d, G.ENV_SR, RATE), RATE)
    bands = G.band_onsets_from_signal(resample(audio, sr, G.ALIGN_SR), G.ALIGN_SR, G.ALIGN_RATE)
    a = G.align_grid(r, G.kick_onset_from_signal(d, G.ENV_SR, G.ALIGN_RATE), G.ALIGN_RATE, bands)
    for name, grid in (("build", g), ("refine", r), ("align", a)):
        gt, conf = times(grid), np.array([b.confidence for b in grid.beats])
        near = np.array([np.min(np.abs(beats - t)) for t in gt])
        assert np.all(near[conf >= 0.5] < 0.02), (name, [(round(t, 2), round(e * 1e3), c) for t, e, c in
                                                          zip(gt, near, conf) if c >= 0.5 and e >= 0.02])


# ---------------------------------------------------------------- a set that changes tempo for good


def tempo_steps(*bpms):
    return functools.partial(_steps, bpms)


def _steps(bpms, p):
    return bpms[min(int(p * len(bpms)), len(bpms) - 1)]


def sure_and_wrong(g, beats):
    gt, conf = times(g), np.array([b.confidence for b in g.beats])
    return [round(t, 2) for t, c in zip(gt, conf) if c >= 0.5 and np.min(np.abs(beats - t)) >= 0.02]


@pytest.mark.parametrize("bpms", [(128, 174), (174, 128), (120, 144), (100, 128, 150, 174)], ids=str)
def test_every_tempo_of_a_set_keeps_its_beats(bpms):
    """A set that goes from 128 to 174 BPM: both halves have sure beats at their own tempo, and only the changes
    between them are unsure (all but the most common tempo used to end up with no beats at all)."""
    env, beats, downs, dur = loop(tempo_steps(*bpms), 130 * len(bpms), sr=11025)
    g = build(q(beats), q(downs), env, (0.0, dur))
    assert sure_and_wrong(g, beats) == []
    assert sum(e - s for s, e in g.unsure) < 35.0 * (len(bpms) - 1)
    for i, bpm in enumerate(bpms):
        mid = beats[int((i + 0.5) / len(bpms) * len(beats))]
        assert np.interp(mid, *zip(*g.tempo)) == pytest.approx(bpm, abs=0.5)
        assert not any(s < mid < e for s, e in g.unsure)


def test_a_slow_climb_far_past_the_usual_tempo_is_followed_all_the_way():
    env, beats, downs, dur = loop((120, 169), 500, sr=11025)
    g = build(q(beats), q(downs), env, (0.0, dur))
    assert g.unsure == [] and sure_and_wrong(g, beats) == []
    assert g.tempo[0][1] == pytest.approx(120, abs=1) and g.tempo[-1][1] == pytest.approx(169, abs=1)


@pytest.mark.parametrize("ratio", [0.667, 0.75, 0.8, 1.25, 1.333, 1.5])
def test_a_tracker_locked_onto_the_wrong_tempo_for_minutes_is_not_taken_for_another_track(ratio):
    """Three minutes of raw beats at a steady wrong tempo look like another track by their spacing alone; the
    music under them still repeats at its own beat, so none of them becomes a sure beat."""
    env, beats, downs, dur = loop((130, 130), 200, sr=11025)
    raw = lockup_raw(beats, 160, 180.0, ratio)
    g = build(q(raw), q(downs), env, (0.0, dur))
    assert sure_and_wrong(g, beats) == []
    ok = [bpm for t, bpm in g.tempo if not any(s <= t <= e for s, e in g.unsure)]
    assert ok and all(abs(bpm - 130) < 2 for bpm in ok)


# ---------------------------------------------------------------- a long set, a minute at a time


def test_a_long_sets_envelopes_are_the_same_a_minute_at_a_time(monkeypatch):
    """The signal is worked through in blocks. Cut up or in one piece it gives the same envelopes, and so the same grid."""
    audio, sr, beats, downs, parts = make_drum_loop((126, 131), 330, sr=11025, return_stems=True)
    x, d = resample(audio, sr, G.ENV_SR).astype(np.float32), resample(parts["drums"], sr, G.ENV_SR).astype(np.float32)
    assert len(x) > 5 * G.BLOCK_S * G.ENV_SR

    def heard():
        low, kick, fine = G.low_onset_from_signal(x, G.ENV_SR), G.kick_onset_from_signal(d, G.ENV_SR), G.kick_onset_from_signal(d, G.ENV_SR, G.ALIGN_RATE)
        g = G.build_grid(RawBeats(beats=q(beats), downbeats=q(downs)), low, RATE, (0.0, len(x) / G.ENV_SR))
        return low, kick, fine, G.refine_grid(g, RawBeats(beats=q(beats), downbeats=q(downs)), kick, RATE)

    low, kick, fine, grid = heard()
    monkeypatch.setattr(G, "BLOCK_S", 3600)
    low1, kick1, fine1, grid1 = heard()
    assert np.array_equal(kick, kick1) and np.array_equal(fine, fine1)
    assert np.allclose(low, low1, rtol=0, atol=1e-6)
    assert len(grid.beats) > 600 and grid == grid1


@pytest.mark.parametrize("envelope", [G.low_onset_from_signal, G.kick_onset_from_signal])
def test_a_long_sets_envelope_takes_little_memory(envelope):
    """It took eight times the signal's own size: 1.9 GB for a two-hour set."""
    x = np.random.default_rng(0).standard_normal(G.ENV_SR * 1200).astype(np.float32)
    envelope(x[: G.ENV_SR], G.ENV_SR)  # what scipy brings with it
    tracemalloc.start()
    try:
        envelope(x, G.ENV_SR)
        peak = tracemalloc.get_traced_memory()[1]
    finally:
        tracemalloc.stop()
    assert peak < x.nbytes
