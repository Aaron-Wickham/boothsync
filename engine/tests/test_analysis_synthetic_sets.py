"""Made-up tracks with known drops, heard through the whole analysis (only the beat and stem models are faked).

Each track is written bar by bar: what the kick, the bass and the pads do. A drop is the chorus: the bar where
the full beat and bass come back after a build. The tests ask for exactly those bars, so a missed chorus and an
invented one both fail."""
from __future__ import annotations

from dataclasses import dataclass, replace

import numpy as np
import pytest
import soundfile as sf

from boothsync.analysis.beats import RawBeats
from test_analysis_pipeline import run

SR = 22050
LEAD_IN = 4.0
FOUR = (0, 1, 2, 3)


@dataclass(frozen=True)
class Bar:
    kick: tuple[float, ...] = FOUR  # the beats it hits on
    bass: float = 1.0
    pads: float = 1.0
    riser: float = 0.0
    deep: bool = False  # the kick is so low the splitter leaves it in the bass stem
    bpm: float = 128.0


GROOVE = Bar()
GONE = Bar(kick=(), bass=0.0)  # a breakdown the pads play on through
SILENT = Bar(kick=(), bass=0.0, pads=0.0)


def rising(n: int, bar: Bar = GONE) -> list[Bar]:
    return [replace(bar, riser=10 ** ((k - n) * 4 / 20)) for k in range(1, n + 1)]


def synth(d, bars: list[Bar]) -> tuple[RawBeats, list[float]]:
    """Write the master and its stems -> (the beats as the model would give them, each bar's start)."""
    starts, t = [], LEAD_IN
    for b in bars:
        starts.append(t)
        t += 240 / b.bpm
    n = int((t + 1.0) * SR)
    rng = np.random.default_rng(1)
    stems = {k: np.zeros(n, np.float32) for k in ("drums", "bass", "other")}
    stems["vocals"] = 1e-4 * rng.standard_normal(n).astype(np.float32)
    x = np.arange(int(0.25 * SR)) / SR
    hit = (0.8 * np.sin(2 * np.pi * (50 * x + 60 * 0.03 * (1 - np.exp(-x / 0.03)))) * np.exp(-x / 0.09)).astype(np.float32)
    h = np.arange(int(0.04 * SR)) / SR
    hat = (0.08 * rng.standard_normal(len(h)) * np.exp(-h / 0.01)).astype(np.float32)
    air = np.fft.rfft(rng.standard_normal(n))
    f = np.fft.rfftfreq(n, 1 / SR)
    air[(f < 2000) | (f > 5000)] = 0
    air = np.fft.irfft(air, n)
    air *= 0.1 / np.sqrt(np.mean(air ** 2))
    beats, downs = [], []

    def add(stem: str, at: float, y: np.ndarray) -> None:
        a = int(round(at * SR))
        stems[stem][a:a + len(y)] += y[: n - a]

    for b, s in zip(bars, starts):
        p = 60 / b.bpm
        downs.append(s)
        beats += [s + k * p for k in FOUR]
        for k in FOUR:
            add("drums", s + (k + 0.5) * p, hat)
        for k in b.kick:
            add("bass" if b.deep else "drums", s + k * p, hit)
        a, z = int(s * SR), int((s + 4 * p) * SR)
        tt = np.arange(a, z) / SR
        stems["bass"][a:z] += (0.3 * b.bass * np.sin(2 * np.pi * 55 * tt)).astype(np.float32)
        stems["other"][a:z] += (b.pads * (0.1 * np.sin(2 * np.pi * 440 * tt) + 0.07 * np.sin(2 * np.pi * 660 * tt))
                                + b.riser * air[a:z]).astype(np.float32)
    for k, y in stems.items():
        sf.write(d / f"{k}.wav", y, SR, subtype="PCM_16")
    sf.write(d / "master.wav", np.clip(sum(stems.values()), -1, 1), SR, subtype="PCM_16")
    frames = lambda xs: [round(v / 0.02) * 0.02 for v in xs]  # noqa: E731 - the beat model's 50 frames a second
    return RawBeats(beats=frames(beats), downbeats=frames(downs)), starts


def heard(d, bars: list[Bar]) -> list[int]:
    """The bars (0-based) the drops shown start on; each must sit on its bar line."""
    raw, starts = synth(d, bars)
    out = []
    for t in (x.t for x in run(d, raw).drops if x.visible):
        i = int(np.argmin(np.abs(np.array(starts) - t)))
        assert t == pytest.approx(starts[i], abs=0.03)
        out.append(i)
    return out


def test_two_choruses_either_side_of_a_tempo_change(tmp_path):
    song = [GROOVE] * 24 + [GONE] * 8 + rising(8) + [GROOVE] * 32 + [GONE] * 8 + rising(8) + [GROOVE] * 32
    bars = song + [replace(b, bpm=136.0) for b in song]
    assert heard(tmp_path, bars) == [40, 88, 160, 208]


def test_a_long_breakdown_the_bass_plays_on_in(tmp_path):
    # no riser, and the pads never stop: the bass playing on without the kick is what no low-cut does
    on = [replace(GONE, bass=0.8)] * 24
    fading = [replace(GONE, bass=0.8 * 10 ** (-k * 3 / 20)) for k in range(1, 17)]
    assert heard(tmp_path, [GROOVE] * 32 + on + fading + [GROOVE] * 32) == [72]


def test_a_bassline_that_rests_and_a_beat_that_breaks(tmp_path):
    rests = [GROOVE, GROOVE, GROOVE, replace(GROOVE, bass=0.0, kick=())]  # every 4th bar is a fill
    deep = [Bar(kick=(0, 1.5, 2.75), deep=True)] * 3 + [SILENT]  # a broken beat, its kick in the bass stem
    bars = [GROOVE] * 32 + rising(8) + rests * 6 + rising(8) + deep * 6 + [GROOVE] * 8
    assert heard(tmp_path, bars) == [40, 72]


def test_short_breakdowns(tmp_path):
    phrase = [GONE] * 2 + rising(2)  # one phrase without kick or bass
    stop = [replace(GROOVE, bass=0.0)] * 2 + [SILENT] * 2  # the bass goes, then everything does
    assert heard(tmp_path, [GROOVE] * 32 + phrase + [GROOVE] * 32 + stop + [GROOVE] * 32) == [36, 72]


def test_pickup_kicks_and_the_breath_before_the_drop(tmp_path):
    # the kick is back for three bars, stops for one, and then the drop: the bass is what lands
    bars = [GROOVE] * 32 + rising(12) + [Bar(bass=0.0)] * 3 + [SILENT] + [GROOVE] * 32
    assert heard(tmp_path, bars) == [48]


def test_what_a_dj_does_with_the_lows_is_not_a_drop(tmp_path):
    cut = [GONE] * 8  # kick and bass out at once and back at once, the rest playing on
    swap = [replace(GROOVE, bass=0.0)] * 8  # the bass out under a steady kick
    fill = [GONE]
    assert heard(tmp_path, [GROOVE] * 32 + cut + [GROOVE] * 32 + swap + [GROOVE] * 32 + fill + [GROOVE] * 31) == []
