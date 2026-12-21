"""DJ histories read and put on the set's clock (boothsync.history_import)."""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pytest

from boothsync import history_import as H
from boothsync.project.models import Track, Tracklist

DATA = Path(__file__).parent / "data" / "history"


def names(h):
    return [(e.artist, e.title) for e in h.entries]


EXPECTED = [("Artist One", "Opening Track"), ("Artist Two", "Second Tune"), ("Artist Three", "Third One")]


def test_rekordbox_xml_reads_the_newest_history_in_order_without_times():
    h = H.read_history(DATA / "rekordbox.xml")
    assert h.format == "rekordbox_xml" and names(h) == EXPECTED  # the same track loaded twice is one play
    assert not h.timed and h.entries[0].file == "/Users/dj/Music/Artist One - Opening Track.mp3"
    assert h.entries[0].duration_s == 372
    assert names(H.read_history(DATA / "rekordbox.xml", playlist="Warmup ideas")) == [("Nobody", "Not Played")]
    with pytest.raises(H.HistoryError, match="No playlist"):
        H.read_history(DATA / "rekordbox.xml", playlist="nope")


def test_rekordbox_text_in_utf16_with_a_start_time_column():
    h = H.read_history(DATA / "rekordbox.txt")
    assert h.format == "rekordbox_txt" and names(h) == EXPECTED and h.timed
    assert [e.at for e in h.entries] == [22 * 3600, 22 * 3600 + 300, 22 * 3600 + 630]


def test_serato_csv_skips_the_session_row_splits_artist_from_name_and_passes_midnight():
    h = H.read_history(DATA / "serato.csv")
    assert h.format == "serato_csv" and names(h) == EXPECTED
    t = [e.at for e in h.entries]
    assert t[1] - t[0] == pytest.approx(330) and t[2] - t[1] == pytest.approx(290)  # 23:55:10 -> 00:00:40 -> 00:05:30


def test_traktor_nml_orders_by_start_time_and_names_from_the_collection():
    h = H.read_history(DATA / "traktor.nml")
    assert h.format == "traktor_nml" and names(h) == EXPECTED
    t = [e.at for e in h.entries]
    assert [x - t[0] for x in t] == [0, 300, 630]
    assert h.entries[1].file == "/Users/dj/Music/two.mp3"


def test_cue_sheet_times_are_the_recordings_own():
    h = H.read_history(DATA / "set.cue")
    assert h.format == "cue" and h.clock == "recording" and names(h) == EXPECTED
    assert [e.at for e in h.entries] == [0.0, pytest.approx(330.4933, abs=1e-3), 104 * 60 + 5]


def test_unreadable_and_unknown_files_say_what_is_wrong(tmp_path):
    (tmp_path / "x.txt").write_text("just words\n")
    with pytest.raises(H.HistoryError, match="isn't a DJ history"):
        H.read_history(tmp_path / "x.txt")
    (tmp_path / "bad.xml").write_text("<DJ_PLAYLISTS><oops")
    with pytest.raises(H.HistoryError, match="can't be read"):
        H.read_history(tmp_path / "bad.xml")
    with pytest.raises(H.HistoryError, match="can't be opened"):
        H.read_history(tmp_path / "missing.csv")


def _timed(*ts, clock="wall"):
    return H.History(format="serato_csv", clock=clock,
                     entries=[H.Entry(artist=a, title=t, at=x) for (a, t), x in zip(EXPECTED + [("A4", "Four")], ts)])


def test_align_takes_the_offset_most_anchors_agree_on():
    h = _timed(1000.0, 1300.0, 1630.0, 2000.0)
    anchors = [H.Anchor(entry=0, t=100.0, weight=2, how="file"), H.Anchor(entry=1, t=405.0, weight=2, how="waveform"),
               H.Anchor(entry=2, t=728.0, weight=1, how="list"), H.Anchor(entry=3, t=50.0, weight=1, how="list")]  # one wrong
    al = H.align(h, anchors)
    assert al.offset_s == pytest.approx(900.0, abs=6) and al.confidence == "high" and al.anchors == 3
    assert al.spread_s <= 5
    one = H.align(h, [H.Anchor(entry=1, t=400.0, weight=3, how="sound")])
    assert one.offset_s == 900.0 and one.confidence == "medium"  # a file found by sound
    weak = H.align(h, [H.Anchor(entry=1, t=400.0, weight=1, how="list")])
    assert weak.confidence == "low"


def test_align_without_anchors_starts_the_first_track_with_the_music():
    al = H.align(_timed(1000.0, 1300.0, 1630.0, 2000.0), [], music_start=12.0)
    assert al.offset_s == 988.0 and al.confidence == "low" and al.anchors == 0
    untimed = H.align(H.read_history(DATA / "rekordbox.xml"), [])
    assert not untimed.timed and untimed.confidence == "low"


def test_a_cue_sheet_keeps_its_own_clock_unless_the_anchors_clearly_disagree():
    h = _timed(0.0, 330.0, 660.0, 990.0, clock="recording")
    assert H.align(h, []).offset_s == 0.0 and H.align(h, []).confidence == "medium"
    agree = H.align(h, [H.Anchor(entry=1, t=335.0, weight=2, how="file")])
    assert agree.offset_s == 0.0 and agree.confidence == "high"
    moved = [H.Anchor(entry=k, t=x, weight=3, how="sound") for k, x in ((0, 60.0), (1, 390.0), (2, 720.0))]
    assert H.align(h, moved).offset_s == pytest.approx(-60.0)


def test_to_tracklist_puts_tracks_on_the_set_clock_and_drops_the_ones_before_the_recording(tmp_path):
    f = tmp_path / "two.mp3"
    f.write_bytes(b"ID3")
    h = _timed(1000.0, 1300.0, 1630.0, 5000.0)
    h.entries[1].file = str(f)
    h.entries[2].file = str(tmp_path / "gone.mp3")
    al = H.align(h, [], music_start=0.0).model_copy(update={"offset_s": 1350.0, "confidence": "high"})
    tl = H.to_tracklist(h, al, set_end=2000.0)
    # Opening Track was over before the recording; Second Tune (from 50 s before it) was playing as it
    # started; the 4th is after the end
    assert [(t.title, t.t) for t in tl.tracks] == [("Second Tune", 0.0), ("Third One", 280.0)]
    assert tl.tracks[0].file_hint == str(f) and tl.tracks[1].file_hint is None
    assert tl.source == "serato_csv" and tl.alignment.offset_s == 1350.0 and tl.timed


def test_tracklist_anchors_match_names_loosely_and_prefer_placed_tracks():
    h = _timed(1000.0, 1300.0, 1630.0, 2000.0)
    tl = Tracklist(tracks=[
        Track(artist="artist one", title="Opening Track (Original Mix)", found_by="file", found_t=150.0, found_end=300.0, heard=(110.0, 330.0)),
        Track(artist="Artist Two", title="Second Tune", found_by="waveform", found_t=402.0, found_end=600.0),
        Track(artist="Artist Three", title="Third One", t=731.0),
        Track(artist="Someone Else", title="Unrelated", t=900.0),
    ])
    a = H.tracklist_anchors(h, tl)
    assert [(x.entry, x.t, x.how) for x in a] == [(0, 110.0, "file"), (1, 402.0, "waveform"), (2, 731.0, "list")]
    al = H.align(h, a)
    assert al.confidence == "high" and al.offset_s == pytest.approx(898.0, abs=10)


def test_file_start_in_set_extrapolates_from_the_beat_alignment():
    class P:
        def __init__(self, beats):
            self.beats = np.asarray(beats, float)

    s = P(np.arange(0, 600, 0.5))  # 120 BPM set
    t = P(np.arange(0.25, 300, 0.5))  # the file's first beat 0.25 s in, same tempo
    assert H.file_start_in_set(s, t, {"offset": 20}) == pytest.approx(9.75)
    assert H.file_start_in_set(s, t, {"offset": -4}) == pytest.approx(-2.25)  # started before the recording
