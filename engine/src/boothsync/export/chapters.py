"""The YouTube chapter list for the full-set export: one chapter per song, on the XML's frame grid."""

from __future__ import annotations

from pydantic import BaseModel

from boothsync.analysis.effective import EffectiveAnalysis
from boothsync.export.common import Builder, song_title
from boothsync.export.full_set import effective, limits
from boothsync.export.plain_text import one_line
from boothsync.export.rate import export_fps
from boothsync.project.models import ExportSettings, Project
from boothsync.set_clock import within_set

MIN_CHAPTER_S = 10
MIN_CHAPTERS = 3
FEW_NOTE = "YouTube needs at least 3 chapters to show them. Split the set into songs on the song map (Drops step) first."


class ChapterLine(BaseModel):
    frame: int
    seconds: int
    time: str
    title: str
    song_index: int
    named: bool


class Chapters(BaseModel):
    lines: list[ChapterLine]
    text: str
    ok: bool
    notes: list[str]


def fmt_time(seconds: int, long: bool) -> str:
    h, rem = divmod(seconds, 3600)
    m, s = divmod(rem, 60)
    return f"{h}:{m:02d}:{s:02d}" if long else f"{h * 60 + m}:{s:02d}"


def chapter_list(project: Project, a: EffectiveAnalysis, settings: ExportSettings) -> Chapters:
    eff = effective(settings, limits(project, settings, a.music_span), a.music_span)
    fps = export_fps(project)
    b = Builder(project, fps, eff.start)
    num, den = fps.num, fps.den
    duration = b.frame(eff.end)
    total_s = duration * den // num

    # (frame, title, song index 0-based, named), songs by start. Songs starting at or before Start aren't in the video
    # except the last of them, which opens it at 0:00.
    items: list[list] = []
    for i, song in enumerate(sorted(within_set(a).songs, key=lambda x: x.start)):
        f = b.frame(song.start)
        if f >= duration:
            continue
        if f <= 0:
            items.clear()
            f = 0
        items.append([f, song_title(song, i + 1), i, bool(song.name)])
    if items:
        items[0][0] = 0

    notes: list[str] = []
    while True:
        secs = [it[0] * den // num for it in items]
        ends = secs[1:] + [total_s]
        short = next((i for i, (s, e) in enumerate(zip(secs, ends)) if e - s < MIN_CHAPTER_S), None)
        if short is None or len(items) < 2:
            break
        gone = items.pop(short)
        if short == 0:
            kept = items[0]
            kept[0] = 0
        else:
            kept = items[short - 1]
        notes.append(f"“{gone[1]}” is under {MIN_CHAPTER_S} s, so it's part of “{kept[1]}” here.")

    lines = []
    for f, title, n, named in items:
        s = f * den // num
        lines.append(ChapterLine(frame=f, seconds=s, time=fmt_time(s, s >= 3600), title=title, song_index=n, named=named))
    ok = len(lines) >= MIN_CHAPTERS
    if not ok:
        notes.append(FEW_NOTE)
    text = "".join(f"{ln.time} {one_line(ln.title)}\n" for ln in lines)
    if a.tracklist_note:
        notes.append(a.tracklist_note)
    return Chapters(lines=lines, text=text, ok=ok, notes=notes)
