"""Score the analysis against a project finished by hand.

    uv run python -m boothsync.score "<project folder>" ["<project folder>" ...]
    uv run python -m boothsync.score --with-files --truth "<the project as the user finished it>" "<copy>"

A finished project holds two things: what the analysis found (analysis/analysis.json) and what the
user changed (the overrides in project.json: drops added, removed and promoted, songs split and
merged, the tracklist). The drops and songs the user ended up with are the truth; what the analysis
shows before any of those changes is what gets scored. Reads only; nothing is re-analysed.

Use it before and after a change to the drop or song detection: re-run the analysis on a copy of
the project (so the stored analysis is the new code's), then score both.

Track files: placing the set's track files on a copy (Find in my music folder, or Add track files)
rewrites the copy's tracklist, and with it the drops and songs its truth would show: the files' own
drops and song changes, which the user never saw or answered. So the truth is read from the project
as the user finished it (`--truth`: its folder or its project.json; its overrides and tracklist, on
the copy's analysis), and `--with-files` scores what BoothSync shows with the copy's tracklist (the
files placed) and none of the user's changes, against it.
"""

from __future__ import annotations

import json
import sys
from pathlib import Path

from pydantic import BaseModel

from boothsync.analysis.effective import effective_analysis
from boothsync.analysis.store import load_analysis
from boothsync.project.models import AnalysisOverrides, Project

BAR_BEATS = 4


class Match(BaseModel):
    """How one list of times compares to the truth, within a tolerance."""

    truth: int
    found: int  # how many the analysis showed
    hits: int  # truth entries the analysis showed
    extra: int  # shown entries that are not in the truth
    missed_at: list[float]

    @property
    def recall(self) -> float:
        return self.hits / self.truth if self.truth else 1.0

    @property
    def precision(self) -> float:
        return (self.found - self.extra) / self.found if self.found else 1.0


def match(truth: list[float], found: list[float], tol: float) -> Match:
    """Each truth time pairs with at most one found time within `tol` seconds (nearest first)."""
    left = sorted(found)
    hits = 0
    missed: list[float] = []
    for t in sorted(truth):
        near = min(left, key=lambda x: abs(x - t), default=None)
        if near is not None and abs(near - t) <= tol:
            hits += 1
            left.remove(near)
        else:
            missed.append(round(t, 1))
    return Match(truth=len(truth), found=len(found), hits=hits, extra=len(left), missed_at=missed)


class Score(BaseModel):
    project: str
    bar_s: float
    drops: Match
    songs: Match


def _project(path: Path) -> Project:
    file = path / "project.json" if path.is_dir() else path
    return Project.model_validate(json.loads(file.read_text(encoding="utf-8")))


def score_project(folder: Path, truth_from: Path | None = None, with_files: bool = False) -> Score:
    """`truth_from`: the project (folder or project.json) whose overrides and tracklist are the truth
    (default: the folder's own). `with_files`: score the folder's tracklist (its track files placed) with
    no user changes, instead of the bare analysis."""
    project = _project(folder)
    told = _project(truth_from) if truth_from is not None else project
    stored = load_analysis(folder)
    if stored is None:
        raise ValueError(f"no analysis in {folder}")
    # the analysis' own scores (no learned model): a score of the detection, the same on every Mac
    truth = effective_analysis(stored, told.analysis_overrides, told.tracklist, learned=None)
    auto = effective_analysis(stored, AnalysisOverrides(), project.tracklist if with_files else None, learned=None)
    beats = [b.t for b in stored.grid.beats]
    beat_s = (beats[-1] - beats[0]) / (len(beats) - 1) if len(beats) > 1 else 0.5
    bar_s = beat_s * BAR_BEATS

    def drops(a) -> list[float]:
        return [d.t for d in a.drops if d.visible]

    def song_starts(a) -> list[float]:
        return [s.start for s in a.songs][1:]  # the first song starts where the music does

    return Score(
        project=project.name, bar_s=bar_s,
        drops=match(drops(truth), drops(auto), tol=bar_s),  # within a bar
        songs=match(song_starts(truth), song_starts(auto), tol=4 * bar_s),  # within four bars
    )


def _line(label: str, m: Match) -> str:
    out = (f"  {label:<6} found {m.hits} of {m.truth} ({m.recall:.0%})"
           f" · shown {m.found}, {m.extra} not kept ({m.precision:.0%} right)")
    if m.missed_at:
        out += f"\n         missed at {', '.join(_mmss(t) for t in m.missed_at)}"
    return out


def _mmss(t: float) -> str:
    return f"{int(t // 60)}:{int(t % 60):02d}"


def main(argv: list[str]) -> int:
    args = list(argv)
    with_files = "--with-files" in args
    args = [a for a in args if a != "--with-files"]
    truth_from = None
    if "--truth" in args:
        i = args.index("--truth")
        if i + 1 >= len(args):
            print(__doc__)
            return 2
        truth_from = Path(args[i + 1]).expanduser()
        del args[i:i + 2]
    if not args:
        print(__doc__)
        return 2
    for arg in args:
        s = score_project(Path(arg).expanduser(), truth_from, with_files)
        print(s.project + (" (with its track files)" if with_files else ""))
        print(_line("drops", s.drops))
        print(_line("songs", s.songs))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
