import numpy as np
import pytest

from conftest import make_wav
from boothsync.analysis.features import BarFeatures, bar_features
from boothsync.analysis.grid import Grid, GridBeat
from boothsync.analysis.stems import Stems

SR = 22050
BPM = 140.0
P = 60.0 / BPM
LEAD = 2  # bar-0 lead-in beats before the first downbeat
BARS = 16
KICK_BARS = set(range(1, 7)) | set(range(11, 17))  # 1-based; kick absent in bars 7-10
BASS_BARS = set(range(1, 9)) | set(range(13, 17))  # bass absent in bars 9-12
VOCAL_BARS = {3, 4}
RISER_BARS = range(7, 11)  # noise in "other" rising 6 dB per bar across bars 7-10


def beat_times():
    return [0.3 + i * P for i in range(LEAD + BARS * 4)]


def bar_of(i):  # beat index -> 1-based bar (0 for lead-in)
    return 0 if i < LEAD else (i - LEAD) // 4 + 1


def synth_stems(tmp_path, gain=1.0):
    tmp_path.mkdir(parents=True, exist_ok=True)
    t_all = beat_times()
    n = int((t_all[-1] + P + 0.5) * SR)
    drums, bass, other, vocals = (np.zeros(n) for _ in range(4))
    rng = np.random.default_rng(0)
    kt = np.arange(int(0.12 * SR)) / SR
    kick = np.sin(2 * np.pi * 60 * kt) * np.exp(-kt * 30)
    for i, bt in enumerate(t_all):
        a = int(bt * SR)
        b = min(n, a + int(P * SR))
        bar = bar_of(i)
        if bar in KICK_BARS:
            drums[a : a + len(kick)] += 0.8 * kick[: n - a]
        drums[a : a + 200] += 0.05 * rng.standard_normal(min(200, n - a))  # hats every beat
        if bar in BASS_BARS:
            tt = np.arange(b - a) / SR
            bass[a:b] += 0.4 * np.sin(2 * np.pi * 55 * tt)
        if bar in VOCAL_BARS:
            tt = np.arange(b - a) / SR
            vocals[a:b] += 0.3 * np.sin(2 * np.pi * 440 * tt)
        level = 0.002
        if bar in RISER_BARS:  # +6 dB per bar
            level = 0.002 * 2.0 ** (bar - RISER_BARS[0] + (i - LEAD) % 4 / 4)
        other[a:b] += level * rng.standard_normal(b - a)
    paths = {}
    for name, x in (("drums", drums), ("bass", bass), ("other", other), ("vocals", vocals)):
        paths[name] = make_wav(tmp_path, f"{name}.wav", np.clip(gain * x, -1, 1), sr=SR)
    return Stems(paths=paths, sr=SR)


def synth_grid(unsure=(), contested=()):
    beats = [GridBeat(t=t, bar=bar_of(i), beat_in_bar=(i - LEAD) % 4 + 1, confidence=0.9)
             for i, t in enumerate(beat_times())]
    return Grid(beats=beats, unsure=list(unsure), contested=list(contested))


def by_bar(feats):
    return {f.bar: f for f in feats}


def test_bars_follow_downbeats_and_skip_lead_in(tmp_path):
    feats = bar_features(synth_stems(tmp_path), synth_grid())
    assert [f.bar for f in feats] == list(range(1, BARS + 1))
    t = beat_times()
    assert feats[0].start == pytest.approx(t[LEAD], abs=1e-3)
    assert feats[0].end == pytest.approx(t[LEAD + 4], abs=1e-3)
    assert feats[-1].end == pytest.approx(t[-1] + P, abs=1e-3)
    assert all(isinstance(f, BarFeatures) for f in feats)
    for f in feats:
        for k in ("kick", "bass", "low", "riser", "vocal", "loudness", "other"):
            assert 0.0 <= getattr(f, k) <= 1.0


def test_kick_and_bass_presence_toggle_where_expected(tmp_path):
    f = by_bar(bar_features(synth_stems(tmp_path), synth_grid()))
    for b in range(1, BARS + 1):
        if b in KICK_BARS:
            assert f[b].kick > 0.7, (b, f[b].kick)
        else:
            assert f[b].kick < 0.2, (b, f[b].kick)
        if b in BASS_BARS:
            assert f[b].bass > 0.7, (b, f[b].bass)
        else:
            assert f[b].bass < 0.2, (b, f[b].bass)
    # low band: lowest where both are gone (bars 9-10), highest where both play
    assert max(f[b].low for b in (9, 10)) < min(f[b].low for b in (1, 2, 13, 14))
    assert f[3].vocal > 0.7 and f[4].vocal > 0.7
    assert all(f[b].vocal < 0.2 for b in range(1, BARS + 1) if b not in VOCAL_BARS)
    assert f[1].loudness > f[9].loudness


def test_riser_marks_the_build(tmp_path):
    f = by_bar(bar_features(synth_stems(tmp_path), synth_grid()))
    assert f[10].riser > 0.8 and f[9].riser > 0.5
    assert all(f[b].riser < 0.2 for b in (2, 3, 4, 5, 14, 15, 16))


def test_normalisation_is_robust_and_scale_free(tmp_path):
    a = bar_features(synth_stems(tmp_path / "a"), synth_grid())
    b = bar_features(synth_stems(tmp_path / "b", gain=0.1), synth_grid())
    for fa, fb in zip(a, b):
        for k in ("kick", "bass", "low", "vocal", "loudness", "riser"):
            assert getattr(fa, k) == pytest.approx(getattr(fb, k), abs=0.03), (fa.bar, k)
    # an absent stem is 0 everywhere, not normalised noise
    st = synth_stems(tmp_path / "c")
    silent = make_wav(tmp_path / "c", "silent.wav", np.zeros(int(3 * SR)), sr=SR)
    st.paths["vocals"] = silent
    assert all(f.vocal == 0.0 for f in bar_features(st, synth_grid()))


def test_unsure_and_contested_flags(tmp_path):
    t = beat_times()
    bar5 = (t[LEAD + 16] + 0.1, t[LEAD + 17])  # inside bar 5
    bar9_10 = (t[LEAD + 35], t[LEAD + 37])  # end of bar 9 into bar 10
    f = by_bar(bar_features(synth_stems(tmp_path), synth_grid(unsure=[bar5], contested=[bar9_10])))
    assert [b for b in f if f[b].unsure] == [5]
    assert [b for b in f if f[b].contested] == [9, 10]


def test_empty_grid_gives_no_bars(tmp_path):
    assert bar_features(synth_stems(tmp_path), Grid(unsure=[(0.0, 10.0)])) == []


def test_other_level_follows_the_other_stem(tmp_path):
    # "other" (synths, pads, fx) is the arrangement layer a DJ low-cut leaves alone: its level is
    # its own, broadband. Here it is loud only in the riser bars 7-10.
    f = by_bar(bar_features(synth_stems(tmp_path), synth_grid()))
    assert min(f[b].other for b in (9, 10)) > 0.6
    assert all(f[b].other < 0.2 for b in (2, 3, 4, 5, 14, 15, 16))
    assert all(0.0 <= f[b].other <= 1.0 for b in f)


# ---------------------------------------------------------------- audit N2, N5

def test_measuring_in_blocks_gives_the_whole_signals_numbers(tmp_path, monkeypatch):
    # N2: the tone was measured on the whole set at once (130 MB a minute); now block by block
    from boothsync.analysis import features as F

    st, grid = synth_stems(tmp_path), synth_grid()
    whole = bar_features(st, grid)
    monkeypatch.setattr(F, "BLOCK_S", 4.0)  # a couple of bars a block
    monkeypatch.setattr(F, "PAD_S", 1.0)
    blocks = bar_features(st, grid)
    assert len(blocks) == len(whole) == BARS
    for a, b in zip(whole, blocks):
        for k in ("kick", "bass", "low", "vocal", "loudness", "other", "riser"):
            assert getattr(a, k) == pytest.approx(getattr(b, k), abs=0.01), (a.bar, k)
        assert a.vocal_rel == pytest.approx(b.vocal_rel, abs=0.1)
        assert np.allclose(a.tone, b.tone, atol=0.02), a.bar


def test_blocks_are_whole_bars_of_bounded_length():
    from boothsync.analysis.features import BLOCK_S, _blocks

    edges = [(i + 1, i * 1.7, (i + 1) * 1.7) for i in range(400)]
    blocks = _blocks(edges)
    assert blocks[0][0] == 0 and blocks[-1][1] == 400
    assert all(a[1] == b[0] for a, b in zip(blocks, blocks[1:]))
    assert all(edges[j - 1][2] - edges[i][1] <= BLOCK_S for i, j in blocks)
    assert len(blocks) > 5


def test_a_level_is_the_same_db_whatever_else_the_set_holds():
    # N5: a set's levels were stretched over its own p5-p95, so "gone" meant 19 dB under in a set with
    # many breakdowns and 4 dB under in one with few, and one loud track moved every other track
    from boothsync.analysis.features import LEVEL_RANGE_DB, _level

    def track(level, gap_db, n=200):
        v = np.full(n, float(level))
        v[100:108] = level - gap_db
        return v

    few = _level(track(-10.0, 12.0))  # one 12 dB cut in a set that never breaks down
    many = track(-10.0, 12.0)
    many[20:90] = -60.0  # the same cut in a set full of breakdowns
    many = _level(many)
    want = 1.0 - 12.0 / LEVEL_RANGE_DB
    assert few[104] == pytest.approx(want, abs=0.01) and many[104] == pytest.approx(want, abs=0.01)
    assert few[50] == pytest.approx(1.0) and many[150] == pytest.approx(1.0)
    # a quieter track after a loud one is read against its own level, not the loud one's
    both = _level(np.concatenate([track(-10.0, 30.0), track(-18.0, 30.0)]))
    assert both[350] == pytest.approx(1.0, abs=0.01) and both[304] == 0.0
    assert both[50] == pytest.approx(1.0, abs=0.01) and both[104] == 0.0
    # but a stem that only whispers for minutes is not "present" against its own whisper
    quiet = _level(np.concatenate([np.full(300, -10.0), np.full(300, -45.0)]))
    assert quiet[500] == 0.0
