"""Score the analysis against a project finished by hand.

    uv run python -m boothsync.score "<project folder>" ["<project folder>" ...]
    uv run python -m boothsync.score --with-files --truth "<the project as the user finished it>" "<copy>"
    uv run python -m boothsync.score --sections "<labels file>" "<project folder>"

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

Sections are scored three ways:
- edges: with a labels file for the set (`--sections <file>`, or one in tests/data whose set this is),
  how many of its section starts are shown within a bar, and how many shown starts are on a labelled
  phrase line. Without one, only what the project itself confirms: every confirmed drop starts a drop
  section, and every section edge the user moved or split is where they put it.
- names: the share of the labelled time whose section has the right name (or one the labels also accept).
- lengths: the share of sections that last a whole number of 4-bar and of 8-bar phrases, and the longest.
A labels file says how it was made ("status"): one nobody has checked by ear is a guide, not the truth.
"""

from __future__ import annotations

import json
import sys
from bisect import bisect_left
from collections import Counter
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


class Label(BaseModel):
    """A labelled section start (tests/data/sections_*.json)."""

    t: float
    kind: str
    also: list[str] = []  # other names that are right too
    inner: bool = False  # a phrase line inside a section: right when shown, not missed when it isn't


class Labels(BaseModel):
    status: str = ""
    match: dict[str, float] = {}  # the set they are of: its duration_s and music_start
    end: float
    sections: list[Label]


class Sections(BaseModel):
    count: int
    fours: float  # the share lasting a whole number of 4-bar phrases ...
    eights: float  # ... and of 8-bar ones
    longest_bars: int
    edges: Match | None = None  # None: nothing to compare with
    edges_from: str = ""  # "labels" or "confirmed" (the project's own confirmed drops and section edits)
    names: float | None = None  # the share of the labelled time named right
    confused: list[tuple[str, str, float]] = []  # (labelled, shown, share of the time), the most first
    status: str = ""


class Score(BaseModel):
    project: str
    bar_s: float
    drops: Match
    songs: Match
    sections: Sections


LABELS_DIR = Path(__file__).resolve().parents[2] / "tests" / "data"  # in a source checkout


def load_labels(path: Path) -> Labels:
    return Labels.model_validate(json.loads(Path(path).read_text(encoding="utf-8")))


def labels_for(stored, folder: Path = LABELS_DIR) -> Labels | None:
    """The labels file of this set: the same length and music start, within half a second."""
    for f in sorted(folder.glob("sections_*.json")):
        labels = load_labels(f)
        m = labels.match
        if m and abs(m["duration_s"] - stored.duration_s) <= 0.5 and abs(m["music_start"] - stored.music_span[0]) <= 0.5:
            return labels
    return None


def edge_match(labels: Labels, starts: list[float], tol: float) -> Match:
    """The labelled section starts against the shown ones: an inner phrase line shown is right, one not
    shown is not missed."""
    main = match([x.t for x in labels.sections if not x.inner], starts, tol)
    extra = sum(1 for t in starts if all(abs(t - x.t) > tol for x in labels.sections))
    return main.model_copy(update={"extra": extra})


def name_match(labels: Labels, parts: list, step: float = 0.25) -> tuple[float, list[tuple[str, str, float]]]:
    """(share of the labelled time named right, what was named what), sampled every `step` seconds."""
    lab = [x.t for x in labels.sections]
    right = total = 0
    wrong: Counter = Counter()
    for p in parts:
        t = max(p.start, lab[0]) + step / 2
        while t < min(p.end, labels.end):
            x = labels.sections[bisect_left(lab, t) - 1]
            total += 1
            if p.kind == x.kind or p.kind in x.also:
                right += 1
            else:
                wrong[(x.kind, p.kind)] += 1
            t += step
    return (right / total if total else 0.0), [(a, b, round(n / total, 4)) for (a, b), n in wrong.most_common(5)]


def score_sections(shown, told, truth, labels: Labels | None, bar_s: float) -> Sections:
    """`shown`: the analysis scored; `truth`: the same with what the user confirmed (`told`: their overrides)."""
    downs = [b.t for b in shown.grid.beats if b.beat_in_bar == 1]

    def bar(t: float) -> int:
        return bisect_left(downs, t - bar_s / 8)  # beat times are rounded

    lengths = [bar(p.end) - bar(p.start) for p in shown.parts]
    n = max(1, len(lengths))
    out = Sections(count=len(lengths), fours=sum(x % 4 == 0 for x in lengths) / n,
                   eights=sum(x % 8 == 0 for x in lengths) / n, longest_bars=max(lengths, default=0))
    starts = [p.start for p in shown.parts]
    if labels is not None:
        out.edges, out.edges_from, out.status = edge_match(labels, starts, bar_s * 1.05), "labels", labels.status
        out.names, out.confused = name_match(labels, shown.parts)
        return out
    own = [d.t for d in truth.drops if d.visible and d.confirmed]
    for e in told.part_edits:  # where the user left an edge (a later edit may move it on)
        at = e.to if e.op == "move_edge" else e.t if e.op == "split" else None
        if at is not None and any(abs(p.start - at) <= 0.05 for p in truth.parts):
            own.append(at)
    own = sorted(set(own))
    if own:
        m = match(own, starts, bar_s * 1.05)
        out.edges, out.edges_from = m.model_copy(update={"found": m.hits, "extra": 0}), "confirmed"
    return out


def _project(path: Path) -> Project:
    file = path / "project.json" if path.is_dir() else path
    return Project.model_validate(json.loads(file.read_text(encoding="utf-8")))


def score_project(folder: Path, truth_from: Path | None = None, with_files: bool = False,
                  sections_from: Path | None = None) -> Score:
    """`truth_from`: the project (folder or project.json) whose overrides and tracklist are the truth
    (default: the folder's own). `with_files`: score the folder's tracklist (its track files placed) with
    no user changes, instead of the bare analysis. `sections_from`: a labels file (default: `labels_for`)."""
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
        sections=score_sections(auto, told.analysis_overrides, truth,
                                load_labels(sections_from) if sections_from else labels_for(stored), bar_s),
    )


def _line(label: str, m: Match) -> str:
    out = (f"  {label:<6} found {m.hits} of {m.truth} ({m.recall:.0%})"
           f" · shown {m.found}, {m.extra} not kept ({m.precision:.0%} right)")
    if m.missed_at:
        out += f"\n         missed at {', '.join(_mmss(t) for t in m.missed_at)}"
    return out


def _section_lines(s: Sections) -> str:
    out = []
    if s.edges is not None and s.edges_from == "labels":
        out.append(_line("edges", s.edges))
    elif s.edges is not None:
        out.append(f"  edges  {s.edges.hits} of {s.edges.truth} confirmed drops and moved edges start a section ({s.edges.recall:.0%})")
    if s.names is not None:
        out.append(f"  names  {s.names:.0%} of the time" + ("".join(f"\n         {a} shown as {b}: {x:.1%}" for a, b, x in s.confused)))
    out.append(f"  length {s.count} sections · {s.fours:.0%} whole 4-bar phrases · {s.eights:.0%} whole 8-bar · longest {s.longest_bars} bars")
    if s.status:
        out.append(f"         labels: {s.status}")
    return "\n".join(out)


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
    sections_from = None
    if "--sections" in args:
        i = args.index("--sections")
        if i + 1 >= len(args):
            print(__doc__)
            return 2
        sections_from = Path(args[i + 1]).expanduser()
        del args[i:i + 2]
    if not args:
        print(__doc__)
        return 2
    for arg in args:
        s = score_project(Path(arg).expanduser(), truth_from, with_files, sections_from)
        print(s.project + (" (with its track files)" if with_files else ""))
        print(_line("drops", s.drops))
        print(_line("songs", s.songs))
        print(_section_lines(s.sections))
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
