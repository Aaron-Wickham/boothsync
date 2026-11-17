"""align_grid (ruling R11): stretch-level kick alignment guard."""
import numpy as np
import pytest
from scipy.signal import butter, sosfilt

from conftest import make_wav
from setcut.analysis import grid as G
from setcut.analysis.beats import RawBeats

SR = 22050
RATE = G.ALIGN_RATE
BPM = 140.0
P = 60.0 / BPM
ZONE = (32, 64)  # beat indices [lo, hi): 8 bars


def synth(bars=24, zone=None, shift=0.06, parts=("kick", "hats", "mids"), kick_pattern=None, seed=0, extra=None):
    """Techno-ish loop at 140 BPM, beats at 0.5 + k P. Inside beat indices `zone` the listed parts
    play `shift` s late (all of them: the grid is off; only some: something else is going on).
    `kick_pattern` (beat_in_bar -> list of offsets in beats) replaces the on-beat kick in `zone`.
    `extra` (beat index -> s): beats outside `zone` where every part plays that late.
    Returns (master, drums stem, nominal beats)."""
    beats = 0.5 + P * np.arange(bars * 4)
    n = int((beats[-1] + 1.0) * SR)
    drums, rest = np.zeros(n), np.zeros(n)
    rng = np.random.default_rng(seed)

    def add(at, sig, out):
        i = int(round(at * SR))
        m = min(len(sig), n - i)
        if m > 0 and i >= 0:
            out[i : i + m] += sig[:m]

    kt = np.arange(int(0.25 * SR)) / SR
    kick = np.sin(2 * np.pi * (48 * kt + 150 * (1 - np.exp(-kt * 35)) / 35)) * np.exp(-kt * 10)
    kick += rng.standard_normal(len(kt)) * np.exp(-kt * 400) * 0.2  # click
    ht = np.arange(int(0.05 * SR)) / SR
    hat = sosfilt(butter(4, 5000, "highpass", fs=SR, output="sos"), rng.standard_normal(len(ht))) * np.exp(-ht * 90)
    ct = np.arange(int(0.12 * SR)) / SR
    clap = rng.standard_normal(len(ct)) * np.exp(-ct * 30) * 0.3
    pt = np.arange(int(0.1 * SR)) / SR
    pluck = np.sin(2 * np.pi * 700 * pt) * np.exp(-pt * 35) * 0.15
    for i, bt in enumerate(beats):
        inz = zone is not None and zone[0] <= i < zone[1]

        def d(part):
            return shift if inz and part in parts else (extra or {}).get(i, 0.0)

        if inz and kick_pattern is not None:
            for f in kick_pattern[i % 4]:
                add(bt + f * P, 0.8 * kick, drums)
        else:
            add(bt + d("kick"), 0.8 * kick, drums)
        add(bt + d("hats"), 0.15 * hat, drums)
        add(bt + P / 2 + d("hats"), 0.25 * hat, drums)  # louder off-beat hat
        if i % 2 == 1:
            add(bt + d("mids"), clap, drums)
        add(bt + d("mids"), pluck, rest)
        tt = np.arange(int(P * 0.8 * SR)) / SR  # bass on the 8th after the kick
        add(bt + P / 2 + d("kick"), 0.3 * np.sin(2 * np.pi * 55 * tt) * np.minimum(1, tt / 0.005), rest)
    master = np.clip(drums + rest, -1, 1)
    return master, drums, beats


def envs(master, drums):
    return G.kick_onset_from_signal(drums, SR, RATE), G.band_onsets_from_signal(master, SR, RATE)


def grid_of(beats, conf=0.8):
    bs = [G.GridBeat(t=round(float(t), 4), bar=i // 4 + 1, beat_in_bar=i % 4 + 1, confidence=conf)
          for i, t in enumerate(beats)]
    return G.Grid(beats=bs, tempo=[(b.t, BPM) for b in bs if b.beat_in_bar == 1])


def arr(g, f="t"):
    return np.array([getattr(b, f) for b in g.beats])


@pytest.mark.parametrize("shift", [0.06, -0.055])
def test_stretch_with_every_band_late_is_shifted_and_stays_confident(shift):
    master, drums, beats = synth(zone=ZONE, shift=shift)
    kick, bands = envs(master, drums)
    g = grid_of(beats)
    a = G.align_grid(g, kick, RATE, bands)
    t = arr(a)
    truth = beats.copy()
    truth[ZONE[0] : ZONE[1]] += shift
    z = slice(*ZONE)
    assert np.max(np.abs(t[z] - truth[z])) < 0.005, np.round((t[z] - truth[z]) * 1e3, 1)
    out = np.ones(len(t), bool)
    out[z] = False
    assert np.array_equal(t[out], arr(g)[out])  # nothing else moves
    assert np.all(arr(a, "confidence") == 0.8) and a.unsure == []
    assert [(b.bar, b.beat_in_bar) for b in a.beats] == [(b.bar, b.beat_in_bar) for b in g.beats]
    assert len(a.shifted) == 1
    s, e, ms = a.shifted[0]
    assert abs(s - truth[ZONE[0]]) < 0.005 and abs(e - truth[ZONE[1] - 1]) < 0.005
    assert abs(ms - shift * 1e3) < 5
    # tempo keys follow their downbeats, bpm unchanged
    downs = [b.t for b in a.beats if b.beat_in_bar == 1]
    assert [x for x, _ in a.tempo] == downs and all(bpm == BPM for _, bpm in a.tempo)
    # contract: every confident beat within 20 ms of a true beat
    near = np.array([np.min(np.abs(truth - x)) for x in t])
    assert np.all(near[arr(a, "confidence") >= 0.5] < 0.02)


@pytest.mark.parametrize("parts", [("kick",), ("kick", "mids"), ("kick", "hats")])
def test_kick_shift_not_corroborated_by_master_bands_is_unsure(parts):
    master, drums, beats = synth(zone=ZONE, shift=0.06, parts=parts)
    kick, bands = envs(master, drums)
    g = grid_of(beats)
    a = G.align_grid(g, kick, RATE, bands)
    assert np.array_equal(arr(a), arr(g)) and a.shifted == []
    c = arr(a, "confidence")
    z = slice(*ZONE)
    assert np.all(c[z] < G.CONF_THRESHOLD)
    assert any(s <= beats[ZONE[0]] and e >= beats[ZONE[1] - 1] for s, e in a.unsure)
    # well away from the stretch nothing changes
    far = (arr(g) < beats[ZONE[0]] - 2.5 * 4 * P) | (arr(g) > beats[ZONE[1] - 1] + 2.5 * 4 * P)
    assert far.sum() > 30 and np.all(c[far] == 0.8)
    inside = np.array([any(s <= x <= e for s, e in a.unsure) for x in arr(a)])
    assert np.all(c[inside] < G.CONF_THRESHOLD)


BROKEN = {0: [0.0], 1: [-0.25], 2: [], 3: [0.25]}  # broken beat: kicks on 16ths around the beat
OFFBEAT = {0: [0.5], 1: [0.5], 2: [0.5], 3: [0.5]}  # off-beat kick bar
SHUFFLE = {0: [0.0], 1: [0.0, 0.75], 2: [0.0], 3: [0.25]}


@pytest.mark.parametrize("pattern", [BROKEN, OFFBEAT, SHUFFLE])
def test_syncopated_kick_is_neither_shifted_nor_flagged(pattern):
    master, drums, beats = synth(zone=ZONE, kick_pattern=pattern)
    kick, bands = envs(master, drums)
    g = grid_of(beats)
    assert G.align_grid(g, kick, RATE, bands) == g


def test_clean_grid_is_unchanged():
    master, drums, beats = synth()
    kick, bands = envs(master, drums)
    g = grid_of(beats)
    a = G.align_grid(g, kick, RATE, bands)
    assert a == g and a.shifted == []


def test_works_on_a_json_round_tripped_grid_and_is_idempotent():
    master, drums, beats = synth(zone=ZONE, shift=0.06)
    kick, bands = envs(master, drums)
    raw = RawBeats(beats=[round(x * 50) / 50 for x in beats], downbeats=[round(x * 50) / 50 for x in beats[::4]])
    low = G.low_onset_from_signal(master, SR, G.ENV_RATE)
    g = G.build_grid(raw, low, G.ENV_RATE, (0.0, len(master) / SR))
    a = G.align_grid(g, kick, RATE, bands)
    rt = G.Grid.model_validate_json(g.model_dump_json())
    assert G.align_grid(rt, kick, RATE, bands) == a
    assert a.shifted and G.Grid.model_validate_json(a.model_dump_json()) == a  # stored and reloaded
    assert G.align_grid(a, kick, RATE, bands) == a  # nothing left to do


def test_never_raises_confidence_of_unsure_beats():
    master, drums, beats = synth(zone=ZONE, shift=0.06)
    kick, bands = envs(master, drums)
    g = grid_of(beats)
    for b in g.beats[40:44]:
        b.confidence = 0.3
    g.unsure = [(round(beats[40] - P / 2, 3), round(beats[43] + P / 2, 3))]
    a = G.align_grid(g, kick, RATE, bands)
    c = arr(a, "confidence")
    assert np.all(c[40:44] == 0.3) and np.all(c <= arr(g, "confidence"))
    assert a.shifted  # the stretch still moves as one piece, unsure beats with it
    assert np.allclose(arr(a)[40:44] - beats[40:44], 0.06, atol=0.005)


def test_ramp_into_a_shifted_stretch_is_unsure():
    """Two beats before the stretch are already 35 ms late (a ramp): they are not moved (one shift
    per stretch, never per beat) but must not stay confident."""
    extra = {ZONE[0] - 2: 0.035, ZONE[0] - 1: 0.035}
    master, drums, beats = synth(zone=ZONE, shift=0.06, extra=extra)
    kick, bands = envs(master, drums)
    a = G.align_grid(grid_of(beats), kick, RATE, bands)
    truth = beats.copy()
    truth[ZONE[0] : ZONE[1]] += 0.06
    for k, v in extra.items():
        truth[k] += v
    c, t = arr(a, "confidence"), arr(a)
    assert a.shifted and np.all(c[list(extra)] < G.CONF_THRESHOLD)
    near = np.array([np.min(np.abs(truth - x)) for x in t])
    assert np.all(near[c >= 0.5] < 0.02)


def test_band_onsets_are_zero_phase_and_peak_on_the_hits():
    master, drums, beats = synth()
    bands = G.band_onsets_from_signal(master, SR, RATE)
    assert set(bands) == {"hats", "mids"} and all(len(v) == len(G.kick_onset_from_signal(drums, SR, RATE))
                                                  for v in bands.values())
    for name, hits in (("hats", beats[2:-2]), ("mids", beats[2:-2])):
        pk = G._onset_peaks(bands[name], RATE, hits, 0.0, half=0.02)
        # a few ms early at most (zero-phase filters ring ahead of an attack); align_grid compares a
        # stretch's fold with clean beats' folds of the same band, so this bias cancels
        assert abs(np.nanmedian(pk - hits)) < 0.006, (name, np.nanmedian(pk - hits))


def test_envelope_helpers_from_files(tmp_path):
    master, drums, beats = synth(bars=6)
    m = make_wav(tmp_path, "m.wav", master, sr=SR)
    d = make_wav(tmp_path, "d.wav", drums, sr=SR)
    kick, rate = G.kick_onset_envelope(d, RATE)
    bands, brate = G.band_onset_envelopes(m, RATE)
    assert rate == brate == RATE and abs(len(kick) - len(bands["hats"])) <= 2
    pk = G._onset_peaks(kick, RATE, beats[1:-1], 0.0, half=0.03)
    assert abs(np.nanmedian(pk - beats[1:-1])) < 0.008
    pk = G._onset_peaks(bands["hats"], RATE, beats[1:-1], 0.0, half=0.02)
    assert abs(np.nanmedian(pk - beats[1:-1])) < 0.004
