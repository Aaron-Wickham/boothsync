"""Kick cut times for beat-unsure spans (R12)."""
from __future__ import annotations

import json

import numpy as np

from conftest import make_drum_loop
from boothsync.analysis import grid as G
from boothsync.analysis.effective import effective_analysis
from boothsync.analysis.kicks import kick_cuts
from boothsync.analysis.store import ANALYSIS_VERSION, AnalysisStamp, GridStats, StoredAnalysis, is_current
from boothsync.project.models import AnalysisOverrides

SR = 44100
BPM = 128.0
PER = 60.0 / BPM


def _grid(times, unsure):
    beats = [G.GridBeat(t=float(t), bar=i // 4 + 1, beat_in_bar=i % 4 + 1,
                        confidence=0.2 if any(s <= t <= e for s, e in unsure) else 0.95)
             for i, t in enumerate(times)]
    return G.Grid(beats=beats, unsure=list(unsure))


def _kick_env(hits, length_s, sr=SR):
    """Kick-onset envelope (at ENV_RATE) of kicks at (time, gain)."""
    x = np.zeros(int(length_s * sr))
    kt = np.arange(int(0.18 * sr)) / sr
    kick = np.sin(2 * np.pi * (50 * kt + 100 * (1 - np.exp(-kt * 30)) / 30)) * np.exp(-kt * 22)
    for at, g in hits:
        i = int(round(at * sr))
        x[i:i + len(kick)] += g * 0.9 * kick[: len(x) - i]
    return G.kick_onset_from_signal(x.astype(np.float32), sr, G.ENV_RATE)


def _beats(n, t0=1.0):
    return [t0 + i * PER for i in range(n)]


def test_loop_kicks_in_unsure_middle_found_within_5ms_and_only_there():
    _, sr, beats, _, st = make_drum_loop((BPM, BPM), 24, sr=SR, kick_on_1=False, return_stems=True)
    env = G.kick_onset_from_signal(st["drums"], sr, G.ENV_RATE)
    span = (beats[32], beats[63])  # the middle 8 bars
    cuts = kick_cuts(_grid(beats, [span]), env, G.ENV_RATE)
    inside = [b for b in beats if span[0] <= b <= span[1]]
    assert cuts == sorted(cuts) and len(cuts) == len(inside)
    assert all(min(abs(c - b) for b in inside) < 0.005 for c in cuts)
    assert all(span[0] - 0.005 <= c <= span[1] + 0.005 for c in cuts)  # none outside unsure spans


def test_no_unsure_span_no_cuts():
    _, sr, beats, _, st = make_drum_loop((BPM, BPM), 8, sr=SR, kick_on_1=False, return_stems=True)
    env = G.kick_onset_from_signal(st["drums"], sr, G.ENV_RATE)
    assert kick_cuts(_grid(beats, []), env, G.ENV_RATE) == []


def test_ghost_sixteenth_hits_make_every_kick_ambiguous():
    bt = _beats(48)
    rate = G.ENV_RATE
    span = [(bt[16], bt[31])]

    def env_with(ghost):  # kick spikes of 1.0; a ghost 16th later at `ghost` x the height
        env = np.zeros(int((bt[-1] + 1) * rate))
        for b in bt:
            env[int(round(b * rate))] = 1.0
            if ghost:
                env[int(round((b + PER / 4) * rate))] = ghost
        return env

    assert kick_cuts(_grid(bt, span), env_with(0.4), rate) == []
    assert len(kick_cuts(_grid(bt, span), env_with(0.2), rate)) == 16  # a ghost under 30 % is no rival
    assert len(kick_cuts(_grid(bt, span), env_with(0.0), rate)) == 16


def test_lone_kick_without_a_chain_is_rejected():
    bt = _beats(48)
    hits = [(b, 1.0) for b in bt[:16]] + [(bt[24], 1.0)] + [(b, 1.0) for b in bt[32:]]
    assert kick_cuts(_grid(bt, [(bt[16], bt[31])]), _kick_env(hits, bt[-1] + 1), G.ENV_RATE) == []


def test_three_kicks_are_not_a_chain():
    bt = _beats(48)
    hits = [(b, 1.0) for b in bt[:16] + bt[20:23] + bt[32:]]
    assert kick_cuts(_grid(bt, [(bt[16], bt[31])]), _kick_env(hits, bt[-1] + 1), G.ENV_RATE) == []


def test_kicks_weaker_than_half_the_confident_median_are_rejected():
    bt = _beats(48)
    rate = G.ENV_RATE

    def env_with(unsure_h):
        env = np.zeros(int((bt[-1] + 1) * rate))
        for i, b in enumerate(bt):
            env[int(round(b * rate))] = unsure_h if 16 <= i < 32 else 1.0
        return env

    span = [(bt[16], bt[31])]
    assert kick_cuts(_grid(bt, span), env_with(0.4), rate) == []
    assert len(kick_cuts(_grid(bt, span), env_with(0.6), rate)) == 16


def test_syncopated_pattern_accepts_no_offbeat_time():
    bt = _beats(48)
    hits = []
    for bar in range(12):
        b0 = bt[bar * 4]
        hits += [(b0, 1.0), (b0 + 1.5 * PER, 1.0), (b0 + 2.5 * PER, 1.0), (b0 + 3.5 * PER, 1.0)]
    assert kick_cuts(_grid(bt, [(bt[8], bt[39])]), _kick_env(hits, bt[-1] + 1), G.ENV_RATE) == []


def test_uneven_spacing_breaks_the_chain():
    bt = _beats(48)
    hits = [(b + (0.2 * PER if i % 2 else 0.0), 1.0) for i, b in enumerate(bt)]  # every 2nd kick late
    assert kick_cuts(_grid(bt, [(bt[16], bt[31])]), _kick_env(hits, bt[-1] + 1), G.ENV_RATE) == []


def _stored(**kw) -> StoredAnalysis:
    return StoredAnalysis(stamp=AnalysisStamp(master_path="m.wav", master_mtime_ns=1),
                          created_at="2026-01-01T00:00:00Z", duration_s=1.0, music_span=(0.0, 1.0),
                          grid=G.Grid(), grid_stats=GridStats(), **kw)


def test_stored_analysis_without_the_field_loads_with_none_and_passes_through():
    d = json.loads(_stored().model_dump_json())
    d.pop("kick_cuts")
    old = StoredAnalysis.model_validate_json(json.dumps(d))
    assert old.kick_cuts is None
    assert effective_analysis(old, AnalysisOverrides()).kick_cuts is None
    new = _stored(kick_cuts=[1.0, 2.0])
    assert effective_analysis(new, AnalysisOverrides()).kick_cuts == [1.0, 2.0]


def test_version_bump_makes_an_old_analysis_non_current():
    from test_analysis_pipeline import _media
    assert ANALYSIS_VERSION == "4.2"
    m = _media("/nonexistent/m.wav")
    stamp = AnalysisStamp(master_path=m.path, master_mtime_ns=None)
    assert is_current(StoredAnalysis.model_construct(stamp=stamp), m)
    old = stamp.model_copy(update={"analysis_version": "2a.1"})
    assert not is_current(StoredAnalysis.model_construct(stamp=old), m)
