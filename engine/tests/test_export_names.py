"""Names with anything in them: the files an export writes stay files their readers can open."""
from __future__ import annotations

import os
import re
import xml.etree.ElementTree as ET
from urllib.parse import unquote_to_bytes

import pytest

from boothsync.analysis.effective import EffectivePart
from boothsync.export.chapters import chapter_list
from boothsync.export.extras import song_sequences
from boothsync.export.fcpxml import write_fcpxml
from boothsync.export.full_set import full_set_sequence
from boothsync.export.text_outputs import text_outputs
from boothsync.export.timeline import Marker
from boothsync.export.xmeml import write_xmeml
from boothsync.project.models import ExportSettings, Fps

from test_export_full_set import _analysis, _basic, _shot
from test_export_text_and_extras import _songs

ODD = "Zoë\x01 \ufffe\uffff\ud800<b> & \x1b🎧"


@pytest.mark.parametrize("write", [write_xmeml, write_fcpxml])
def test_no_name_makes_an_editors_file_nothing_opens(write):
    seq = full_set_sequence(_basic(), [_shot(100.0, 400.0)], _songs(), ExportSettings(), (0.0, 0.0))
    path = os.fsdecode(b"/Volumes/A&B/caf\xe9 \x01.mp4")
    seq = seq.model_copy(update={"name": ODD, "markers": [Marker(frame=3, name=ODD, kind="song", comment=ODD)],
                                 "media": [m.model_copy(update={"path": path}) for m in seq.media]})
    text = write([seq])
    root = ET.fromstring(text.encode("utf-8"))
    names = {el.text for el in root.iter("name")} | {el.get("name") for el in root.iter()} | {el.get("value") for el in root.iter()}
    assert "Zoë <b> & 🎧" in names
    src = {el.text for el in root.iter("pathurl")} | {el.get("src") for el in root.iter("media-rep")}
    assert any(s and unquote_to_bytes(s).endswith(b"/Volumes/A&B/caf\xe9 \x01.mp4") for s in src)


def test_a_title_stays_one_caption_and_one_line():
    a = _songs()
    a = a.model_copy(update={"songs": [s.model_copy(update={"name": "Now <i>that</i> --> & this\n\n00:00:01,000\r\nLine"}) if i == 0 else s
                                       for i, s in enumerate(a.songs)]})
    seq = full_set_sequence(_basic(), [_shot(100.0, 400.0)], a, ExportSettings(), (0.0, 0.0))
    out = text_outputs(seq, a, 85.0)
    n = len(a.songs)
    assert len(out[" tracklist.txt"].splitlines()) == n and "Now <i>that</i> --> & this 00:00:01,000 Line" in out[" tracklist.txt"]
    srt = out[" songs.srt"].strip().split("\n\n")
    assert len(srt) == n and all(len(c.splitlines()) == 3 and c.count("-->") == 1 for c in srt)
    cues = out[" songs.vtt"].strip().split("\n\n")[1:]
    assert len(cues) == n and cues[0].splitlines()[1] == "Now &lt;i&gt;that&lt;/i&gt; --&gt; &amp; this 00:00:01,000 Line"
    chapters = chapter_list(_basic(), a, ExportSettings())
    assert len(chapters.text.splitlines()) == len(chapters.lines) and all(re.match(r"\d+:\d\d ", x) for x in chapters.text.splitlines())


def test_no_marker_sits_past_the_last_frame():
    p, shots = _basic(), [_shot(100.0, 400.0)]
    end = full_set_sequence(p, shots, _analysis(), ExportSettings(), (0.0, 0.0)).duration
    a = _analysis()
    a = a.model_copy(update={"parts": [EffectivePart(id="p", start=85.0 + end / 25, end=500.0, kind="outro")]})
    assert all(m.frame < end for m in full_set_sequence(p, shots, a, ExportSettings(), (0.0, 0.0)).markers)


def test_a_song_without_room_sound_has_no_empty_sound_track():
    a = _songs()
    a = a.model_copy(update={"songs": [s.model_copy(update={"start": 150.0, "end": 200.0}) if i == 0 else s for i, s in enumerate(a.songs)]})
    seq = full_set_sequence(_basic(), [_shot(100.0, 400.0)], a, ExportSettings(), (0.0, 0.0))
    assert len(seq.audio) == 2  # the room sound at each end has a track of its own
    first, last = song_sequences(seq, a, 85.0, Fps(num=25, den=1))
    assert [len(t) for t in first.audio] == [1] and [len(t) for t in last.audio] == [1, 1]
