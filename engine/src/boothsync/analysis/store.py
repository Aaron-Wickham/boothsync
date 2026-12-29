"""The stored analysis: <project>/analysis/analysis.json (schema_version 1).

Analysis is not bit-reproducible run to run (Demucs on MPS), so a finished analysis is kept and
reused: it is only recomputed on an explicit re-run or when the master changes. Its `stamp`
names the master it was made from (path + mtime_ns) and ANALYSIS_VERSION; an analysis whose
stamp does not match the project's current master is stale (`is_current`). The grid is stored
as `build_grid` -> `refine_grid` -> `align_grid` left it (beats, tempo, unsure, repaired,
contested, shifted; contracts in boothsync.analysis.grid); it is never refined again after a load.
User edits are not in here: they live in project.json (AnalysisOverrides) and are applied at
read time (boothsync.analysis.effective).
"""
from __future__ import annotations

import json
import logging
import os
import tempfile
from datetime import datetime
from pathlib import Path
from typing import Literal

from pydantic import BaseModel, Field, ValidationError

from boothsync.analysis.features import BarFeatures
from boothsync.analysis.grid import Grid
from boothsync.analysis.structure import Drop, Part, Song
from boothsync.project.models import MediaInfo
from boothsync.project.store import real_numbers_only

log = logging.getLogger(__name__)

SCHEMA_VERSION = 1
# Bump when the pipeline's output changes meaningfully: older analyses then read as stale.
# 4.2: more drops found (a beat back after a short, staged or restless breakdown) and one whose timing is
# unsure is shown, still marked untimed
# 4.1: per bar also the mix's and the low band's own dB, the "other" stem's brightness (tilt) and the drums'
# mid-band hit rate (snare rolls) -- for builds, drop intensity and learned scores (boothsync.analysis.builds)
# 4.0: levels read in fixed dB against the music around each bar, drops from kick-roll builds and short
# breaks, songs cut by a length-scaled objective (3.0: tone + vocal level per bar, songs from the tone)
ANALYSIS_VERSION = "4.2"
FILE_NAME = "analysis.json"


class AnalysisStamp(BaseModel):
    master_path: str
    master_mtime_ns: int | None
    analysis_version: str = ANALYSIS_VERSION
    # The music was moved since and found again (boothsync.locate): where it was, and its time, when this was made.
    made_from: tuple[str, int | None] | None = Field(default=None, exclude_if=lambda v: v is None)

    def as_made(self) -> dict:
        """The stamp as it was when the analysis was made. What an edit is hashed by: a file found in another
        folder is the same music, and the cuts made to it stay."""
        path, mtime = self.made_from or (self.master_path, self.master_mtime_ns)
        return {"master_path": path, "master_mtime_ns": mtime, "analysis_version": self.analysis_version}


class GridStats(BaseModel):
    beats: int = 0
    bars: int = 0
    music_start: float = 0.0
    music_end: float = 0.0
    unsure_s: float = 0.0
    unsure_frac: float = 0.0  # of the music span
    contested_s: float = 0.0
    shifted: int = 0  # stretches `align_grid` moved
    bpm_min: float | None = None
    bpm_max: float | None = None
    bpm_median: float | None = None


class StoredAnalysis(BaseModel):
    schema_version: Literal[1] = 1
    stamp: AnalysisStamp
    created_at: datetime
    duration_s: float
    music_span: tuple[float, float]
    device: str = "cpu"
    grid: Grid
    grid_stats: GridStats
    features: list[BarFeatures] = Field(default_factory=list)
    energy: list[tuple[int, float]] = Field(default_factory=list)  # (bar, 0-1)
    mix: list[tuple[float, float]] = Field(default_factory=list)
    drops: list[Drop] = Field(default_factory=list)  # visible and possible
    songs: list[Song] = Field(default_factory=list)
    # possible song changes (times): tone boundaries too faint to split on their own (structure.song_bounds)
    song_maybes: list[float] = Field(default_factory=list)
    parts: list[Part] = Field(default_factory=list)  # as analysed (no user edits)
    timings: dict[str, float] = Field(default_factory=dict)  # seconds per pipeline stage
    # master times of trustworthy kicks inside beat-unsure spans (R12); None = made before 2b
    kick_cuts: list[float] | None = None


def analysis_path(project_dir: Path) -> Path:
    return Path(project_dir) / "analysis" / FILE_NAME


def _mtime_ns(path: str) -> int | None:
    try:
        return Path(path).stat().st_mtime_ns
    except OSError:
        return None


def stamp_for(master: MediaInfo) -> AnalysisStamp:
    """The stamp an analysis of `master` (as it is on disk now) carries."""
    return AnalysisStamp(master_path=master.path, master_mtime_ns=_mtime_ns(master.path),
                         analysis_version=ANALYSIS_VERSION)


def is_current(stored: StoredAnalysis, master: MediaInfo | None) -> bool:
    """True when `stored` was made from this master file as it is now, by this pipeline
    version. An offline master (no mtime to compare) is judged by its path alone."""
    s = stored.stamp
    if master is None or s.analysis_version != ANALYSIS_VERSION or s.master_path != master.path:
        return False
    now = _mtime_ns(master.path)
    return now is None or s.master_mtime_ns is None or now == s.master_mtime_ns


def grid_stats(g: Grid, span: tuple[float, float]) -> GridStats:
    music = max(0.0, span[1] - span[0])
    unsure = sum(e - s for s, e in g.unsure)
    bpm = sorted(b for _, b in g.tempo)
    return GridStats(
        beats=len(g.beats),
        bars=max((b.bar for b in g.beats), default=0),
        music_start=span[0],
        music_end=span[1],
        unsure_s=round(unsure, 3),
        unsure_frac=round(unsure / music, 4) if music > 0 else 0.0,
        contested_s=round(sum(e - s for s, e in g.contested), 3),
        shifted=len(g.shifted),
        bpm_min=bpm[0] if bpm else None,
        bpm_max=bpm[-1] if bpm else None,
        bpm_median=bpm[len(bpm) // 2] if bpm else None,
    )


def save_analysis(project_dir: Path, analysis: StoredAnalysis) -> Path:
    """Atomic write (temp file + rename): a reader never sees a half-written analysis."""
    path = analysis_path(project_dir)
    real_numbers_only(analysis, "the music analysis")
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent, prefix=".analysis.", suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as f:
            f.write(analysis.model_dump_json())
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
    except BaseException:
        Path(tmp).unlink(missing_ok=True)
        raise
    return path


def load_analysis(project_dir: Path) -> StoredAnalysis | None:
    """The stored analysis, or None when there is none or it is unreadable / another schema
    (it is then simply recomputed). A read error (OSError other than a missing file) is
    raised: the file may be fine, and the analysis is not reproducible."""
    path = analysis_path(project_dir)
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
    except FileNotFoundError:
        return None
    except ValueError as exc:
        log.warning("unreadable %s: %s", path, exc)
        return None
    if not isinstance(raw, dict) or raw.get("schema_version") != SCHEMA_VERSION:
        return None
    try:
        return StoredAnalysis.model_validate(raw)
    except ValidationError as exc:
        log.warning("invalid %s: %s", path, exc)
        return None
