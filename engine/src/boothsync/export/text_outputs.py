"""Text files written beside every full-set export, all on the XML's frame grid:

- `… tracklist.txt`: every song with the time it starts in the video ("0:00 Artist – Title");
- `… songs.srt` and `… songs.vtt`: each song's title as a caption while it plays;
- `… markers.csv`: every marker the XML carries (songs, drops, sections, gaps), with its time, its
  timecode as Premiere shows it (drop-frame at 29.97 / 59.94) and its frame.
"""
from __future__ import annotations

import csv
import io

from boothsync.export.common import song_title
from boothsync.export.plain_text import for_srt, for_vtt, for_xml, one_line
from boothsync.export.timeline import ExportSequence, Rate
from boothsync.set_clock import within_set
from boothsync.export.xmeml import drop_frame


def _fps(rate: Rate) -> float:
    return rate.timebase * 1000 / 1001 if rate.ntsc else float(rate.timebase)


def timecode(frame: int, rate: Rate) -> str:
    """The frame's timecode from 00:00:00:00, drop-frame (";") at 29.97 and 59.94."""
    tb = rate.timebase
    if drop_frame(rate):
        drop = 2 * tb // 30  # 2 frame numbers dropped a minute (4 at 59.94), but not every tenth minute
        per10 = tb * 600 - drop * 9
        per1 = tb * 60 - drop
        d, m = divmod(frame, per10)
        frame += drop * 9 * d + (drop * ((m - drop) // per1) if m > drop else 0)
    ff = frame % tb
    s = frame // tb
    sep = ";" if drop_frame(rate) else ":"
    return f"{s // 3600:02d}:{s // 60 % 60:02d}:{s % 60:02d}{sep}{ff:02d}"


def clock(seconds: float, ms: bool = False, sep: str = ",") -> str:
    """H:MM:SS for a list, or HH:MM:SS,mmm for captions."""
    if ms:
        total = int(round(seconds * 1000))
        h, rem = divmod(total, 3_600_000)
        m, rem = divmod(rem, 60_000)
        s, milli = divmod(rem, 1000)
        return f"{h:02d}:{m:02d}:{s:02d}{sep}{milli:03d}"
    s = int(seconds)
    return f"{s // 3600}:{s // 60 % 60:02d}:{s % 60:02d}" if s >= 3600 else f"{s // 60}:{s % 60:02d}"


def song_cues(seq: ExportSequence, a, start: float) -> list[tuple[float, float, str]]:
    """(start s, end s, title) of each song in the video (seconds from frame 0, on its frame grid). A song
    already playing at frame 0 starts at 0; songs that end before it, or start after the end, are out."""
    fps = _fps(seq.rate)
    end_s = seq.duration / fps
    out: list[tuple[float, float, str]] = []
    for n, song in enumerate(sorted(within_set(a).songs, key=lambda x: x.start), start=1):
        f0 = round((song.start - start) * fps)
        f1 = round((song.end - start) * fps)
        s0, s1 = max(0.0, f0 / fps), min(end_s, f1 / fps)
        if s1 - s0 <= 0:
            continue
        out.append((s0, s1, song_title(song, n)))
    return out


def tracklist_text(cues: list[tuple[float, float, str]]) -> str:
    return "".join(f"{clock(a)} {one_line(title)}\n" for a, _b, title in cues)


def srt_text(cues: list[tuple[float, float, str]]) -> str:
    return "\n".join(f"{i}\n{clock(a, True)} --> {clock(b, True)}\n{for_srt(title)}\n" for i, (a, b, title) in enumerate(cues, 1))


def vtt_text(cues: list[tuple[float, float, str]]) -> str:
    body = "\n".join(f"{clock(a, True, '.')} --> {clock(b, True, '.')}\n{for_vtt(title)}\n" for a, b, title in cues)
    return "WEBVTT\n\n" + body


def markers_csv(seq: ExportSequence) -> str:
    fps = _fps(seq.rate)
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(["seconds", "timecode", "frame", "kind", "name", "comment"])
    for m in sorted(seq.markers, key=lambda x: x.frame):
        w.writerow([f"{m.frame / fps:.3f}", timecode(m.frame, seq.rate), m.frame, m.kind or "note", one_line(m.name),
                    for_xml(m.comment).replace("\n", " · ")])
    return buf.getvalue()


def text_outputs(seq: ExportSequence, a, start: float) -> dict[str, str]:
    """{file suffix: text} for the full set `seq` whose frame 0 is master `start`."""
    cues = song_cues(seq, a, start)
    return {" tracklist.txt": tracklist_text(cues), " songs.srt": srt_text(cues), " songs.vtt": vtt_text(cues),
            " markers.csv": markers_csv(seq)}
