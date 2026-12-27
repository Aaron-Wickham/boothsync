"""The "analyze" job body: master audio -> StoredAnalysis, in one run.

Order (each stage needs the ones before it):
1. beats      `track_beats` (beat_this; raw beats cached in analysis/beats_raw.json by master stamp)
2. grid       the master (decoded once for the run, B.shared_decodes: the beats, this stage and the
              band envelopes read the same decode) -> low-band onset envelope and `music_span` (silence,
              talk and a beatless intro/outro are outside it) -> `build_grid`
3. stems      `separate` (Demucs; cached in analysis/stems/ by master stamp, deletable)
4. envelopes  drums-stem `kick_onset_envelope` at ENV_RATE (refine, drops) and ALIGN_RATE
              (align), master `band_onset_envelopes` (align's corroboration)
5. refine     `refine_grid` then `align_grid` on the grid built in this run (a grid is never
              refined after a JSON round trip: refine needs build_grid's working state), then
              `kick_cuts` (R12) on the final grid
6. features   `bar_features` from the stems on the final grid
7. structure  `find_drops` (kick envelope required), `energy_curve`, `mix_spans`, `song_bounds`
              (tone), `songs`, `parts`; the tone boundaries too faint for a song are `song_maybes`

Progress is reported at every stage boundary (and inside beats / stems), and the job's
ProgressFn raises JobCancelled there, so a cancel lands at the next boundary. The I/O-heavy and
model steps are `Steps` fields so tests can replace them; `DEFAULT_STEPS` is looked up at call
time. Missing models / libraries surface as ModelUnavailable from the beats or stems step.
"""
from __future__ import annotations

import time
from dataclasses import dataclass
from datetime import datetime, timezone
from pathlib import Path
from typing import Callable

import numpy as np

from boothsync.analysis import beats as B
from boothsync.analysis import features as F
from boothsync.analysis import grid as G
from boothsync.analysis import kicks as K
from boothsync.analysis import stems as S
from boothsync.analysis import structure as ST
from boothsync.analysis.store import AnalysisStamp, StoredAnalysis, grid_stats

ProgressFn = Callable[[float, str], None]


# the master is held decoded from the grid stage to the band envelopes (so it is decoded once) only
# when it is this short; a longer one is let go before the stems and decoded again after them
HOLD_MASTER_S = 75 * 60.0


def _decode_low(master: Path) -> np.ndarray:
    """The master at G.ENV_SR, taken from its one decode at G.ALIGN_SR (the rate the beats and the
    band envelopes read it at: B.shared_decodes)."""
    return B.to_rate(B.decode_mono(Path(master), G.ALIGN_SR), G.ALIGN_SR, G.ENV_SR)


@dataclass(frozen=True)
class Steps:
    track_beats: Callable = B.track_beats  # (master, project_dir, progress) -> RawBeats
    decode_low: Callable = _decode_low  # (master) -> mono float32 at G.ENV_SR
    separate: Callable = S.separate  # (master, out_dir, progress) -> Stems
    kick_envelope: Callable = G.kick_onset_envelope  # (drums_path, rate) -> (env, rate)
    band_envelopes: Callable = G.band_onset_envelopes  # (master, rate) -> (dict, rate)
    bar_features: Callable = F.bar_features  # (stems, grid) -> list[BarFeatures]


DEFAULT_STEPS = Steps()

# (stage, share of the progress bar). The app works out the time left from the bar, so the shares are the
# time each stage takes: measured on a 44-min set, alone and beside two previews being made (`timings`)
STAGES: tuple[tuple[str, float], ...] = (
    ("beats", 0.065),
    ("grid", 0.015),
    ("stems", 0.855),
    ("envelopes", 0.025),
    ("refine", 0.005),
    ("features", 0.03),
    ("structure", 0.005),
)
STAGE_LABEL = {
    "beats": "Finding beats",
    "grid": "Finding the bars",
    "stems": "Splitting the song",
    "envelopes": "Listening to the kicks",
    "refine": "Lining the bars up with the kicks",
    "features": "Listening to each bar",
    "structure": "Finding drops, songs and sections",
}


class _Stages:
    def __init__(self, progress: ProgressFn):
        self.progress = progress
        self.timings: dict[str, float] = {}
        self._start = {}
        acc = 0.0
        for name, share in STAGES:
            self._start[name] = (acc, share)
            acc += share
        self._name: str | None = None
        self._t0 = 0.0

    def begin(self, name: str) -> None:
        self.end()
        self._name, self._t0 = name, time.monotonic()
        self.progress(self._start[name][0], STAGE_LABEL[name])  # cancel point

    def sub(self, f: float, msg: str = "") -> None:
        a, w = self._start[self._name]  # type: ignore[index]
        self.progress(a + w * max(0.0, min(1.0, f)), msg or STAGE_LABEL[self._name])  # type: ignore[index]

    def end(self) -> None:
        if self._name is not None:
            self.timings[self._name] = round(time.monotonic() - self._t0, 3)
            self._name = None


def analyze_project(master_path: Path, project_dir: Path, progress: ProgressFn,
                    stamp: AnalysisStamp, steps: Steps | None = None) -> StoredAnalysis:
    steps = steps or DEFAULT_STEPS
    master_path, project_dir = Path(master_path), Path(project_dir)
    st = _Stages(progress)
    t_all = time.monotonic()

    with B.shared_decodes():  # the master and the drums stem are each decoded once
        st.begin("beats")
        raw = steps.track_beats(master_path, project_dir, st.sub)

        st.begin("grid")
        x = steps.decode_low(master_path)
        duration = len(x) / G.ENV_SR
        env = G.low_onset_from_signal(x, G.ENV_SR, G.ENV_RATE)
        span = ST.music_span(x, G.ENV_SR)
        del x
        grid = G.build_grid(raw, env, G.ENV_RATE, span)
        del env
        if duration > HOLD_MASTER_S:
            B.forget(master_path)

        st.begin("stems")
        stems = steps.separate(master_path, S.stems_dir(project_dir), st.sub)

        st.begin("envelopes")
        kick, kick_rate = steps.kick_envelope(stems.paths["drums"], G.ENV_RATE)
        kick_fine, fine_rate = steps.kick_envelope(stems.paths["drums"], G.ALIGN_RATE)
        st.sub(0.4, "Listening to the music")
        bands, band_rate = steps.band_envelopes(master_path, G.ALIGN_RATE)
        B.forget(master_path)
        B.forget(stems.paths["drums"])

        st.begin("refine")
        grid = G.refine_grid(grid, raw, kick, kick_rate)
        grid = G.align_grid(grid, kick_fine, fine_rate, bands)
        del kick_fine, bands
        cuts = K.kick_cuts(grid, kick, kick_rate)

        st.begin("features")
        feats = steps.bar_features(stems, grid)

        st.begin("structure")
        drops = ST.find_drops(feats, grid, kick_env=kick, env_rate=kick_rate)
        energy = ST.energy_curve(feats)
        mix = ST.mix_spans(grid, feats) if feats else []
        tone = ST.song_bounds(feats, drops)
        song_list = ST.songs(grid, feats, mix, tone=tone)
        starts = {s.start for s in song_list}
        song_maybes = [round(feats[i].start, 4) for i, c in tone
                       if ST.SONG_MAYBE <= c < ST.SONG_SURE and feats[i].start not in starts]
        part_list = ST.parts(feats, grid, drops, song_list=song_list, mix=mix)
    st.end()
    timings = {**st.timings, "total": round(time.monotonic() - t_all, 3)}
    progress(1.0, "Analysis done")
    return StoredAnalysis(
        stamp=stamp,
        created_at=datetime.now(timezone.utc),
        duration_s=round(duration, 3),
        music_span=span,
        device=getattr(stems, "device", "cpu"),
        grid=grid,
        grid_stats=grid_stats(grid, span),
        features=feats,
        energy=energy,
        mix=mix,
        drops=drops,
        songs=song_list,
        song_maybes=song_maybes,
        parts=part_list,
        timings=timings,
        kick_cuts=cuts,
    )
