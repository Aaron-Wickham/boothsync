import numpy as np
import pytest

from setcut.analysis.features import BarFeatures
from setcut.analysis.grid import Grid, GridBeat
from setcut.analysis.structure import (
    Drop, Part, Song, energy_curve, find_drops, mix_spans, music_span, parts, songs,
)

FULL = dict(kick=0.9, bass=0.9, low=0.9, loudness=0.9, riser=0.0)
BREAK = dict(kick=0.05, bass=0.05, low=0.05, loudness=0.35, riser=0.0)


def make(bars, bpm=140.0, unsure=(), contested=()):
    """Grid + per-bar features from a list of feature dicts (one per bar, bar numbers from 1).
    `bpm` is a number or a per-bar list. Lead-in: one bar 0 beat."""
    bpms = [bpm] * len(bars) if np.isscalar(bpm) else list(bpm)
    t = 1.0
    beats = [GridBeat(t=t - 60 / bpms[0], bar=0, beat_in_bar=4, confidence=0.9)]
    tempo, feats = [], []
    for i, f in enumerate(bars):
        p = 60.0 / bpms[i]
        start = t
        for k in range(4):
            beats.append(GridBeat(t=round(t, 6), bar=i + 1, beat_in_bar=k + 1, confidence=0.9))
            t += p
        tempo.append((round(start, 6), bpms[i]))
        feats.append(dict(bar=i + 1, start=round(start, 6), end=round(t, 6), vocal=0.0, **f))
    grid = Grid(beats=beats, tempo=tempo, unsure=list(unsure), contested=list(contested))
    feats = [BarFeatures(**f, unsure=any(a < f["end"] and b > f["start"] for a, b in unsure),
                         contested=any(a < f["end"] and b > f["start"] for a, b in contested))
             for f in feats]
    return grid, feats


def build_drop(pre_full=32, breakdown=16, post=32, riser=True):
    bars = [dict(FULL) for _ in range(pre_full)]
    for k in range(breakdown):
        b = dict(BREAK)
        if riser and k >= breakdown - 8:
            b["riser"] = 0.9
            b["loudness"] = 0.35 + 0.05 * (k - breakdown + 8)
        bars.append(b)
    bars += [dict(FULL) for _ in range(post)]
    return bars


def kinds(ps):
    return [(p.kind, p.start, p.end) for p in ps]


def assert_contiguous(ps, feats):
    assert ps[0].start == pytest.approx(feats[0].start)
    assert ps[-1].end == pytest.approx(feats[-1].end)
    for a, b in zip(ps, ps[1:]):
        assert a.end == pytest.approx(b.start)
        assert a.kind != b.kind or a.song_id != b.song_id  # adjacent same-kind parts are merged


# ---------------------------------------------------------------- drops

def test_classic_build_then_drop_is_a_visible_full_drop():
    grid, feats = make(build_drop())
    drops = find_drops(feats, grid)
    assert len(drops) == 1
    d = drops[0]
    assert isinstance(d, Drop)
    assert (d.kind, d.confidence, d.bar) == ("full", "high", 49)
    assert d.t == pytest.approx(feats[48].start)
    assert d.visible and not d.beat_unsure and not d.phase_contested
    assert d.id


def test_bass_only_return_is_a_possible_drop():
    bars = [dict(FULL) for _ in range(24)]
    bars += [dict(FULL, bass=0.05, low=0.45, loudness=0.7) for _ in range(8)]
    bars += [dict(FULL) for _ in range(24)]
    grid, feats = make(bars)
    drops = find_drops(feats, grid)
    assert [(d.kind, d.bar) for d in drops] == [("bass_only", 33)]
    assert not drops[0].visible


def test_kick_only_return_is_a_possible_drop():
    bars = [dict(FULL) for _ in range(24)]
    bars += [dict(FULL, kick=0.05, low=0.5, loudness=0.7) for _ in range(8)]
    bars += [dict(FULL) for _ in range(24)]
    grid, feats = make(bars)
    drops = find_drops(feats, grid)
    assert [(d.kind, d.bar) for d in drops] == [("kick_only", 33)]
    assert not drops[0].visible


def test_dj_eq_cut_and_restore_during_a_blend_is_not_a_visible_drop():
    # a 32-bar blend gliding 140 -> 142.5 BPM; the DJ kills the lows for 4 bars mid-blend and
    # brings them back. The mids/highs keep playing (loudness barely moves), no riser.
    n = 96
    bpm = [140.0] * 32 + list(np.linspace(140.0, 142.5, 32)) + [142.5] * 32
    bars = [dict(FULL) for _ in range(n)]
    for i in range(44, 48):
        bars[i] = dict(FULL, kick=0.05, bass=0.05, low=0.05, loudness=0.7)
    grid, feats = make(bars, bpm=bpm)
    drops = find_drops(feats, grid)
    assert not any(d.kind == "full" and d.confidence == "high" for d in drops)
    assert not any(d.visible for d in drops)
    spans = mix_spans(grid, feats)
    assert any(a <= feats[45].start and b >= feats[46].end for a, b in spans)


def test_eq_cut_without_a_tempo_glide_is_still_not_high():
    # same lows-kill, steady tempo: a short absence with the rest of the mix still loud
    bars = [dict(FULL) for _ in range(40)]
    for i in range(20, 24):
        bars[i] = dict(FULL, kick=0.05, bass=0.05, low=0.05, loudness=0.72)
    grid, feats = make(bars)
    drops = find_drops(feats, grid)
    assert drops and all(d.confidence != "high" for d in drops)


def test_no_drop_where_energy_returns_gradually():
    bars = [dict(FULL) for _ in range(24)]
    ramp = np.linspace(0.3, 0.9, 12)
    bars += [dict(kick=k, bass=k, low=k, loudness=k, riser=0.0) for k in [0.3] * 8]
    bars += [dict(kick=k, bass=k, low=k, loudness=k, riser=0.0) for k in ramp]
    bars += [dict(FULL) for _ in range(24)]
    grid, feats = make(bars)
    assert find_drops(feats, grid) == []


def test_drop_at_unsure_downbeat_is_timed_at_its_own_kick_onset():
    bars = build_drop()
    grid0, feats0 = make(bars)
    t_down = feats0[48].start
    unsure = [(t_down - 3.0, t_down + 2.0)]
    grid, feats = make(bars, unsure=unsure)
    rate = 100
    env = np.zeros(int((feats[-1].end + 1) * rate), dtype=np.float32)
    p = 60 / 140
    t_on = t_down + 0.03  # the real downbeat is 30 ms after the (unsure) grid downbeat
    for k in range(32):  # kicks from the drop on, nothing during the breakdown
        env[int(round((t_on + k * p) * rate))] = 1.0
    d = find_drops(feats, grid, kick_env=env, env_rate=rate)[0]
    assert d.beat_unsure and d.bar == 49
    assert d.t == pytest.approx(t_on, abs=0.011)
    assert (d.kind, d.confidence) == ("full", "high")
    # without the kick envelope the drop can't be timed: kept, but never visible
    d2 = find_drops(feats, grid)[0]
    assert d2.beat_unsure and d2.confidence != "high" and d2.t == pytest.approx(t_down)


def test_drop_in_contested_span_takes_its_bar_phase_from_the_onset():
    bars = build_drop()
    _, feats0 = make(bars)
    p = 60 / 140
    t_down = feats0[48].start
    contested = [(t_down - 8 * p, t_down + 8 * p)]
    grid, feats = make(bars, contested=contested)
    rate = 100
    env = np.zeros(int((feats[-1].end + 1) * rate), dtype=np.float32)
    t_real = t_down - 2 * p  # kick + bass really come back on the grid's beat 3 of bar 48
    for k in range(40):
        env[int(round((t_real + k * p) * rate))] = 1.0
    d = find_drops(feats, grid, kick_env=env, env_rate=rate)[0]
    assert d.phase_contested and not d.beat_unsure
    assert d.t == pytest.approx(t_real, abs=1e-3)  # beat timing is trusted: the grid beat itself
    assert d.kind == "full"
    # without the envelope the phase stays uncertain: not visible
    d2 = find_drops(feats, grid)[0]
    assert d2.phase_contested and d2.confidence != "high"


def test_drops_need_four_sustained_bars():
    bars = [dict(FULL) for _ in range(16)] + [dict(BREAK) for _ in range(12)]
    bars += [dict(FULL) for _ in range(2)] + [dict(BREAK) for _ in range(12)]
    grid, feats = make(bars)
    assert find_drops(feats, grid) == []


def test_two_drops_get_distinct_ids_in_time_order():
    bars = build_drop(post=32) + build_drop(pre_full=0, post=16)
    grid, feats = make(bars)
    drops = find_drops(feats, grid)
    assert [d.bar for d in drops] == [49, 97]
    assert len({d.id for d in drops}) == 2


# ---------------------------------------------------------------- energy

def test_energy_curve_is_per_bar_smoothed_and_bounded():
    grid, feats = make(build_drop())
    e = energy_curve(feats)
    assert [b for b, _ in e] == [f.bar for f in feats]
    v = np.array([x for _, x in e])
    assert ((v >= 0) & (v <= 1)).all()
    assert v[10] > 0.8 and v[40] < 0.3 and v[70] > 0.8
    assert abs(v[48] - v[47]) < 0.5  # smoothed: no full-scale step in one bar


# ---------------------------------------------------------------- parts

def test_parts_build_and_drop_around_a_drop():
    grid, feats = make(build_drop(pre_full=32, breakdown=24, post=32))
    drops = find_drops(feats, grid)
    ps = parts(feats, grid, drops)
    assert all(isinstance(p, Part) for p in ps)
    assert_contiguous(ps, feats)
    k = kinds(ps)
    # 24-bar breakdown: the last 16 bars are the build, the 8 before it are calm
    assert [x[0] for x in k] == ["drop", "calm", "build", "drop"]
    assert k[2][1] == pytest.approx(feats[40].start) and k[2][2] == pytest.approx(feats[56].start)
    assert k[3][1] == pytest.approx(drops[0].t)
    assert len({p.id for p in ps}) == len(ps)


def test_short_breakdown_still_gets_an_eight_bar_build():
    grid, feats = make(build_drop(pre_full=32, breakdown=6, post=32))
    drops = find_drops(feats, grid)
    ps = parts(feats, grid, drops)
    b = [p for p in ps if p.kind == "build"]
    assert len(b) == 1 and b[0].start == pytest.approx(feats[30].start) and b[0].end == pytest.approx(feats[38].start)


def test_techno_without_drops_gets_energy_parts_only():
    rng = np.random.default_rng(1)
    bars = []
    for i in range(96):
        lvl = 0.85 + 0.05 * rng.standard_normal()
        if 40 <= i < 56:  # a long low-energy stretch: kick thins, bass and loudness down, no gap
            lvl = 0.3 + 0.05 * rng.standard_normal()
        if 56 <= i < 64:  # energy comes back gradually
            lvl = 0.3 + (i - 55) * 0.07
        lvl = float(np.clip(lvl, 0, 1))
        bars.append(dict(kick=max(lvl, 0.5), bass=lvl, low=lvl, loudness=lvl, riser=0.0))
    grid, feats = make(bars)
    drops = find_drops(feats, grid)
    assert drops == []
    ps = parts(feats, grid, drops)
    assert_contiguous(ps, feats)
    assert {p.kind for p in ps} <= {"calm", "drop"}
    calm = [p for p in ps if p.kind == "calm"]
    assert len(calm) == 1
    assert calm[0].start <= feats[41].start and calm[0].end >= feats[54].end


def test_short_dips_are_not_calm_parts():
    bars = [dict(FULL) for _ in range(20)] + [dict(FULL, low=0.2, loudness=0.3, bass=0.4) for _ in range(4)]
    bars += [dict(FULL) for _ in range(20)]
    grid, feats = make(bars)
    ps = parts(feats, grid, find_drops(feats, grid))
    assert [p.kind for p in ps] == ["drop"]


def test_tempo_glide_is_a_mix_part():
    bpm = [140.0] * 48 + list(np.linspace(140.0, 143.0, 24)) + [143.0] * 48
    grid, feats = make([dict(FULL) for _ in range(120)], bpm=bpm)
    ps = parts(feats, grid, [])
    mix = [p for p in ps if p.kind == "mix"]
    assert len(mix) == 1
    assert mix[0].start <= feats[50].start and mix[0].end >= feats[70].end
    assert mix[0].end - mix[0].start < 48 * 4 * 60 / 140  # the glide and its edges, not the whole set


def test_parts_carry_song_ids_and_split_at_song_boundaries():
    bpm = [140.0] * 64 + list(np.linspace(140.0, 143.0, 16)) + [143.0] * 64
    grid, feats = make([dict(FULL) for _ in range(144)], bpm=bpm)
    mix = mix_spans(grid, feats)
    ss = songs(grid, feats, mix)
    ps = parts(feats, grid, [], songs=ss)
    assert {p.song_id for p in ps} == {s.id for s in ss}
    for p in ps:
        s = next(s for s in ss if s.id == p.song_id)
        assert s.start - 1e-6 <= p.start and p.end <= s.end + 1e-6


# ---------------------------------------------------------------- songs

def test_tempo_change_is_a_song_boundary():
    bpm = [140.0] * 64 + list(np.linspace(140.0, 143.0, 16)) + [143.0] * 64
    grid, feats = make([dict(FULL) for _ in range(144)], bpm=bpm)
    ss = songs(grid, feats, mix_spans(grid, feats))
    assert len(ss) == 2 and all(isinstance(s, Song) for s in ss)
    assert ss[0].bpm == pytest.approx(140.0, abs=0.2) and ss[1].bpm == pytest.approx(143.0, abs=0.2)
    assert feats[63].start <= ss[1].start <= feats[81].start  # inside the transition
    assert ss[0].end == ss[1].start
    assert ss[0].start == pytest.approx(feats[0].start) and ss[-1].end == pytest.approx(feats[-1].end)
    assert any(f.start == pytest.approx(ss[1].start) for f in feats)  # on a downbeat


def test_small_or_slow_tempo_moves_are_not_song_boundaries():
    n = 400
    bpm = list(139.0 + 2.0 * np.arange(n) / n + 0.3 * np.sin(np.arange(n) / 3))  # slow ramp + wobble
    bpm[200:240] = [b + 1.0 for b in bpm[200:240]]  # a 1 BPM bump: under the 1.5 BPM bar
    grid, feats = make([dict(FULL) for _ in range(n)], bpm=bpm)
    assert len(songs(grid, feats, mix_spans(grid, feats))) == 1


def test_brief_tempo_excursion_is_not_a_song_boundary():
    bpm = [140.0] * 200
    bpm[100:108] = [178.0] * 8  # a lock-up / nudge, not sustained
    grid, feats = make([dict(FULL) for _ in range(200)], bpm=bpm)
    assert len(songs(grid, feats, [])) == 1


def test_tempo_inside_unsure_spans_is_ignored():
    bpm = [140.0] * 60 + [175.0] * 40 + [140.0] * 60  # the middle is a tracking failure
    _, f0 = make([dict(FULL) for _ in range(160)], bpm=bpm)
    grid, feats = make([dict(FULL) for _ in range(160)], bpm=bpm, unsure=[(f0[60].start, f0[99].end)])
    ss = songs(grid, feats, [])
    assert len(ss) == 1 and ss[0].bpm == pytest.approx(140.0)


def test_novelty_needs_a_mix_region_to_split_songs():
    grid, feats = make([dict(FULL) for _ in range(160)])
    nov = np.zeros(160)
    nov[50] = 1.0
    nov[110] = 1.0
    mix = [(feats[105].start, feats[115].end)]
    ss = songs(grid, feats, mix, novelty=nov)
    assert len(ss) == 2 and ss[1].start == pytest.approx(feats[110].start)
    assert len(songs(grid, feats, [], novelty=nov)) == 1


def test_songs_are_never_shorter_than_a_minimum():
    bpm = [140.0] * 64 + [143.0] * 20 + [146.0] * 64
    grid, feats = make([dict(FULL) for _ in range(148)], bpm=bpm)
    ss = songs(grid, feats, mix_spans(grid, feats))
    assert all(sum(1 for f in feats if s.start <= f.start < s.end) >= 32 for s in ss)


# ---------------------------------------------------------------- music span

SR = 11025


def _kick_music(seconds, rng, bpm=140.0):
    n = int(seconds * SR)
    x = np.zeros(n)
    kt = np.arange(int(0.12 * SR)) / SR
    kick = np.sin(2 * np.pi * 60 * kt) * np.exp(-kt * 30)
    p = 60 / bpm
    for k in range(int(seconds / p)):
        a = int(k * p * SR)
        m = min(len(kick), n - a)
        x[a : a + m] += 0.8 * kick[:m]
    tt = np.arange(n) / SR
    x += 0.2 * np.sin(2 * np.pi * 55 * tt) + 0.05 * rng.standard_normal(n)
    return x


def _talking(seconds, rng):
    """Speech-like: irregular syllable bursts of band-limited noise with a voiced 120-200 Hz buzz."""
    n = int(seconds * SR)
    x = np.zeros(n)
    t = 0.0
    while t < seconds - 0.5:
        d = rng.uniform(0.08, 0.3)
        a, b = int(t * SR), int((t + d) * SR)
        tt = np.arange(b - a) / SR
        f0 = rng.uniform(110, 200)
        env = np.sin(np.pi * np.arange(b - a) / (b - a))
        x[a:b] += 0.5 * env * (np.sign(np.sin(2 * np.pi * f0 * tt)) * 0.5 + 0.3 * rng.standard_normal(b - a))
        t += d + rng.uniform(0.02, 0.6) * (1 + (rng.random() < 0.15) * 3)
    return x


def test_music_span_skips_silent_intro_and_talking_outro():
    rng = np.random.default_rng(3)
    x = np.concatenate([1e-4 * rng.standard_normal(20 * SR), _kick_music(60, rng), _talking(25, rng)])
    s, e = music_span(x, SR)
    assert s == pytest.approx(20.0, abs=0.5)
    assert e == pytest.approx(80.0, abs=1.0)


def test_music_span_skips_talking_intro():
    rng = np.random.default_rng(4)
    x = np.concatenate([_talking(30, rng), _kick_music(60, rng)])
    s, e = music_span(x, SR)
    assert s == pytest.approx(30.0, abs=1.0)
    assert e == pytest.approx(90.0, abs=0.5)


def test_music_span_of_all_music_is_the_whole_file():
    rng = np.random.default_rng(5)
    x = _kick_music(45, rng)
    assert music_span(x, SR) == pytest.approx((0.0, 45.0), abs=0.5)


def test_music_span_of_silence_is_empty():
    s, e = music_span(np.zeros(10 * SR), SR)
    assert e <= s
