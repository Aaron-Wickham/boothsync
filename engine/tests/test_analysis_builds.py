"""Builds into drops, drop intensity and songs' keys (boothsync.analysis.builds / key), read from the
stored features and shown on the effective analysis."""
from __future__ import annotations

import numpy as np
import pytest

from boothsync.analysis import features as F
from boothsync.analysis.builds import SetLevels, bar_index, build_at, intensity_at
from boothsync.analysis.effective import effective_analysis
from boothsync.analysis.key import camelot_distance, key_of_chroma, song_key
from boothsync.analysis.structure import Drop, parts
from boothsync.project.models import AnalysisOverrides

from test_analysis_effective import BAR, bar_t, make_stored


def with_extras(stored, *, snare=None, tilt=None, loud=None, low_db=None, riser=None):
    """The stored analysis with the 4.1 per-bar fields set from {bar: value} maps (else a groove)."""
    feats = []
    for f in stored.features:
        b = f.bar
        feats.append(f.model_copy(update={
            "snare": (snare or {}).get(b, 2.0), "tilt": (tilt or {}).get(b, -10.0),
            "loud_db": (loud or {}).get(b, -10.0 if f.low > 0.5 else -20.0),
            "low_db": (low_db or {}).get(b, -12.0 if f.low > 0.5 else -40.0),
            "riser": (riser or {}).get(b, f.riser)}))
    return stored.model_copy(update={"features": feats})


def test_a_snare_roll_doubling_into_the_drop_is_a_build_that_starts_where_the_roll_does():
    st = make_stored()  # breakdown bars 25-32, drop at bar 33
    roll = {25: 2.0, 26: 2.0, 27: 2.0, 28: 2.0, 29: 4.0, 30: 4.0, 31: 8.0, 32: 8.0}
    st = with_extras(st, snare=roll, loud={32: -22.0})
    i = bar_index(st.features, bar_t(33))
    b = build_at(st.features, i)
    assert b.roll == pytest.approx(1.0)  # 2 a beat -> 8 a beat
    assert b.bars == 4 and b.start == pytest.approx(bar_t(29))
    assert b.gap > 0.5  # the bar before it fell quiet
    flat = build_at(with_extras(make_stored()).features, i)
    assert flat.roll == 0.0 and flat.bars is None and flat.strength < b.strength


def test_a_steady_brightness_sweep_counts_and_a_jumpy_one_does_not():
    st = make_stored()
    sweep = {27 + k: -20.0 + 3.0 * k for k in range(6)}  # 3 dB a bar, a straight line
    b = build_at(with_extras(st, tilt=sweep).features, bar_index(st.features, bar_t(33)))
    assert b.sweep == pytest.approx(1.0) and b.bars is not None
    jumpy = {27 + k: (-20.0 if k % 2 else 0.0) for k in range(6)}
    assert build_at(with_extras(st, tilt=jumpy).features, bar_index(st.features, bar_t(33))).sweep < 0.2


def test_without_the_41_features_only_the_riser_counts():
    st = make_stored()
    feats = [f.model_copy(update={"riser": 1.0}) if 29 <= f.bar <= 32 else f for f in st.features]
    b = build_at(feats, bar_index(feats, bar_t(33)))
    assert b.roll == b.sweep == b.gap == 0.0 and b.riser == 1.0 and b.bars == 4


def test_intensity_ranks_a_loud_drop_with_a_big_low_end_above_a_quiet_one():
    st = with_extras(make_stored(), loud={33: -6.0, 34: -6.0, 35: -6.0, 36: -6.0})
    lv = SetLevels(st.features)
    i = bar_index(st.features, bar_t(33))
    big = intensity_at(st.features, i, build_at(st.features, i, lv), 8, lv)
    quiet = with_extras(make_stored(), loud={33: -16.0, 34: -16.0, 35: -16.0, 36: -16.0},
                        low_db={33: -30.0, 34: -30.0, 35: -30.0, 36: -30.0})
    lq = SetLevels(quiet.features)
    small = intensity_at(quiet.features, i, build_at(quiet.features, i, lq), 8, lq)
    assert 0.0 <= small.value < big.value <= 1.0
    assert big.post == pytest.approx(1.0) and big.low_gain == pytest.approx(1.0)
    # the crowd's answer joins in when there is one
    assert intensity_at(st.features, i, build_at(st.features, i, lv), 8, lv, crowd=0.0).value < big.value
    assert intensity_at(st.features, i, build_at(st.features, i, lv), 8, lv, crowd=1.0).crowd == 1.0


def test_the_effective_drops_carry_shape_intensity_and_build_and_the_build_part_follows_the_roll():
    roll = {k: 2.0 for k in range(17, 29)} | {29: 4.0, 30: 4.0, 31: 8.0, 32: 8.0}
    st = with_extras(make_stored(drops=[Drop(id="d1", t=bar_t(33), bar=33, confidence="high", kind="full",
                                              absence_bars=16, shape="roll")]), snare=roll, loud={32: -25.0})
    eff = effective_analysis(st, AnalysisOverrides())
    d = eff.drops[0]
    assert d.shape == "roll" and d.intensity is not None and d.build.roll == pytest.approx(1.0)
    assert d.build_bars == 8  # a 4-bar roll still gets the usual 8 (on the phrase)
    build = next(p for p in eff.parts if p.kind == "build")
    assert build.start == pytest.approx(bar_t(25)) and build.end == pytest.approx(bar_t(33))
    # without a heard build the absence rule stands: 16 bars of absence -> a 16-bar build
    plain = effective_analysis(make_stored(drops=[Drop(id="d1", t=bar_t(33), bar=33, confidence="high", kind="full",
                                                       absence_bars=16)]), AnalysisOverrides())
    b2 = next(p for p in plain.parts if p.kind == "build")
    assert b2.start == pytest.approx(bar_t(17)) and plain.drops[0].build_bars is None


def test_parts_take_a_drops_build_bars_over_its_absence():
    st = make_stored()
    d = Drop(id="d1", t=bar_t(33), bar=33, confidence="high", kind="full", absence_bars=16, build_bars=12)
    ps = parts(st.features, st.grid, [d])
    build = next(p for p in ps if p.kind == "build")
    assert build.end - build.start == pytest.approx(12 * BAR)


def test_a_user_drop_gets_intensity_but_keeps_its_score():
    from boothsync.project.models import DropRef

    st = with_extras(make_stored())
    eff = effective_analysis(st, AnalysisOverrides(drops_added=[DropRef(t=bar_t(100))]))
    user = next(d for d in eff.drops if d.source == "user")
    assert user.score == 1.0 and user.intensity is not None


# ------------------------------------------------------------------ the 4.1 measurements

def test_snare_hits_count_a_roll_and_ignore_a_bar_of_quiet_noise():
    sr = F.FEAT_SR
    x = np.zeros(sr * 2, dtype=np.float32)
    rng = np.random.default_rng(1)
    for k in range(16):  # 16 hits over 2 s
        a = int(k * sr / 8)
        x[a: a + 200] += rng.standard_normal(200).astype(np.float32) * np.exp(-np.arange(200) / 40)
    hits = F._snare_hits(x)
    n = F._hits_in(hits, 0, len(x) // F.SNARE_HOP)
    assert 14 <= n <= 16


def test_features_from_levels_stores_the_raw_levels_tilt_and_snare_rate():
    st = make_stored(bars=8)
    edges = [(f.bar, f.start, f.end) for f in st.features]
    n = len(edges)
    levels = {k: np.full(n, -10.0) for k in ("vocal", "loudness", "kick", "bass", "low", "other", "mid")}
    levels["hi"] = np.full(n, -16.0)
    levels["snare"] = np.full(n, 3.0)
    levels["mid"][0] = -80.0  # that band silent in bar 1: no hits counted there
    out = F.features_from_levels(levels, np.zeros((n, 25)), edges, st.grid)
    assert out[1].loud_db == -10.0 and out[1].tilt == -6.0 and out[1].snare == 3.0 and out[0].snare == 0.0
    old = F.features_from_levels({k: v for k, v in levels.items() if k not in ("snare", "mid")}, np.zeros((n, 25)), edges, st.grid)
    assert old[1].snare is None and old[1].loud_db is None  # measured before 4.1


# ------------------------------------------------------------------ keys

def _key_chroma(tonic: int, minor: bool) -> np.ndarray:
    from boothsync.analysis.key import MAJOR, MINOR

    return np.roll(MINOR if minor else MAJOR, tonic)


@pytest.mark.parametrize("tonic,minor,camelot,name", [(9, True, "8A", "A minor"), (0, False, "8B", "C major"),
                                                      (7, False, "9B", "G major"), (4, True, "9A", "E minor"),
                                                      (3, True, "2A", "Eb minor")])
def test_key_of_a_profile_is_its_camelot_key(tonic, minor, camelot, name):
    k = key_of_chroma(_key_chroma(tonic, minor))
    assert (k.camelot, k.name) == (camelot, name)


def test_camelot_distance():
    assert camelot_distance("8A", "8A") == 0
    assert camelot_distance("8A", "8B") == 1
    assert camelot_distance("12A", "1A") == 1
    assert camelot_distance("3B", "9A") == 7


def test_each_song_gets_its_key_from_its_own_bars():
    st = make_stored()
    am, g = _key_chroma(9, True), _key_chroma(7, False)
    feats = []
    for f in st.features:
        c = am if f.start < bar_t(65) else g
        c = c / c.max() + 0.01 * (f.bar % 3)
        feats.append(f.model_copy(update={"tone": list(c) + [0.0] * 13}))
    st = st.model_copy(update={"features": feats})
    eff = effective_analysis(st, AnalysisOverrides())
    assert [s.key for s in eff.songs] == ["8A", "9B"]
    assert eff.songs[0].key_name == "A minor" and 0 <= eff.songs[0].key_confidence <= 1
    assert song_key(st.features, 0.0, 2 * BAR) is None  # too few bars to tell


def test_a_song_without_tone_has_no_key():
    eff = effective_analysis(make_stored(), AnalysisOverrides())
    assert all(s.key is None for s in eff.songs)
