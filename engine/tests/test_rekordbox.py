"""rekordbox's phrase files (boothsync.rekordbox): read from small files made here, never real ones."""
from __future__ import annotations

import struct
from pathlib import Path

import numpy as np
import pytest

from boothsync import music_settings, rekordbox, trackfiles
from boothsync.analysis.effective import _rekordbox_phrases, effective_analysis
from boothsync.project.models import AnalysisOverrides, Track, Tracklist, TrackPhrases
from boothsync.tracklist import merge_found

from test_analysis_effective import BAR, bar_t, make_stored


def tag(name: bytes, head: bytes, body: bytes = b"") -> bytes:
    return struct.pack(">4sII", name, 12 + len(head), 12 + len(head) + len(body)) + head + body


def anlz(*tags: bytes) -> bytes:
    body = b"".join(tags)
    return struct.pack(">4sII", b"PMAI", 28, 28 + len(body)) + b"\0" * 16 + body


def ppth(name: str) -> bytes:
    text = f"?/{name}\0".encode("utf-16-be")
    return tag(b"PPTH", struct.pack(">I", len(text)), text)


def pqtz(beats) -> bytes:
    return tag(b"PQTZ", struct.pack(">III", 0, 0x80000, len(beats)),
               b"".join(struct.pack(">HHI", i % 4 + 1, 12800, int(round(t * 1000))) for i, t in enumerate(beats)))


def pssi(mood: int, phrases, end: int, masked=False) -> bytes:
    n = len(phrases)
    head = struct.pack(">IH", 24, n)
    rest = struct.pack(">H6xHxxBx", mood, end, 1) + b"".join(
        struct.pack(">HHH", i + 1, b, k) + b"\0" * 18 for i, (b, k) in enumerate(phrases))
    if masked:
        rest = bytes(x ^ ((rekordbox.MASK[i % 19] + n) & 0xFF) for i, x in enumerate(rest))
    return struct.pack(">4sII", b"PSSI", 32, 32 + 24 * n) + head + rest


BEATS = [0.1 + 0.5 * i for i in range(128)]
PHRASES = [(1, 1), (33, 2), (65, 5), (97, 6)]


@pytest.fixture
def share(tmp_path, monkeypatch):
    root = tmp_path / "USBANLZ"
    monkeypatch.setenv("BOOTHSYNC_REKORDBOX", str(root))

    def add(where, name, beats=BEATS, **kw):
        d = root / where
        d.mkdir(parents=True)
        (d / "ANLZ0000.DAT").write_bytes(anlz(ppth(name), pqtz(beats)))
        (d / "ANLZ0000.EXT").write_bytes(anlz(ppth(name), pssi(**{"mood": 1, "phrases": PHRASES, "end": 129, **kw})))
        return d / "ANLZ0000.EXT"

    return add


@pytest.mark.parametrize("masked", [False, True])
def test_reads_the_phrases_plain_or_masked(share, masked):
    got = rekordbox.read_analysis(share("a", "Song.mp3", masked=masked))
    assert got.mood == "high" and len(got.beats) == 128
    assert [(p.start, p.word) for p in got.phrases] == [(0.1, "intro"), (16.1, "up"), (32.1, "chorus"), (48.1, "outro")]
    assert got.phrases[-1].end == pytest.approx(64.1, abs=0.01)


def test_the_words_follow_the_mood(share):
    got = rekordbox.read_analysis(share("a", "Song.mp3", mood=3, phrases=[(1, 1), (17, 4), (33, 8), (65, 9), (97, 10)]))
    assert got.mood == "low" and [p.word for p in got.phrases] == ["intro", "verse", "bridge", "chorus", "outro"]


@pytest.mark.parametrize("cut", [0, 5, 40, 120])
def test_a_broken_file_is_no_phrases(share, cut):
    f = share("a", "Song.mp3")
    f.write_bytes(f.read_bytes()[:cut])
    assert rekordbox.read_analysis(f) is None


def test_phrases_out_of_order_are_not_trusted(share):
    assert rekordbox.read_analysis(share("a", "Song.mp3", phrases=[(33, 1), (1, 2)])) is None
    assert rekordbox.read_analysis(share("b", "Song.mp3", phrases=[(1, 1), (33, 44)])) is None


def test_a_file_is_found_by_its_name_and_length(share):
    share("a", "Café Song.mp3", beats=BEATS[:100], phrases=[(1, 1), (33, 5)], end=100)
    share("b", "Café Song.mp3")
    # as a Mac's file system may spell it, in another folder
    assert len(rekordbox.phrases_for(Path("/x/Cafe\u0301 song.MP3"), 65.0).beats) == 128
    assert len(rekordbox.phrases_for(Path("Café Song.mp3"), 51.0).beats) == 100
    assert rekordbox.phrases_for(Path("Café Song.mp3"), 300.0) is None  # another track of that name
    assert rekordbox.phrases_for(Path("Other.mp3"), 65.0) is None
    assert rekordbox.knows(Path("Café Song.mp3")) and not rekordbox.knows(Path("Other.mp3"))


def test_no_rekordbox_on_this_mac(monkeypatch, tmp_path):
    monkeypatch.setenv("BOOTHSYNC_REKORDBOX", str(tmp_path / "none"))
    assert not rekordbox.available() and rekordbox.phrases_for(Path("Song.mp3"), 65.0) is None


def test_phrases_land_in_the_set_through_the_matched_beats(share):
    got = rekordbox.read_analysis(share("a", "Song.mp3"))
    ours = [0.35 + 0.5 * i for i in range(127)]  # our beats fall between rekordbox's
    in_set = [100 + 0.4 * i for i in range(300)]  # played faster
    out = rekordbox.phrases_in_set(got, ours, in_set, offset=8)
    # rekordbox's beat 33 is half a beat before our beat 33 (index 32): set beat 39.5
    assert out[1][:2] == pytest.approx((100 + 0.4 * 39.5, 100 + 0.4 * 71.5)) and out[1][2] == "up"
    # brought in late: what isn't in the set is left out
    late = rekordbox.phrases_in_set(got, ours, in_set, offset=-40)
    assert [w for _, _, w in late] == ["up", "chorus", "outro"] and late[0][0] == 100


# ---------------------------------------------------------------- the sections

def rb_track(phrases, **kw):
    return Track(title="One", file="/x/One.mp3", found_by="file", found_t=bar_t(1), found_end=bar_t(129), found_score=0.9,
                 heard=(bar_t(1), bar_t(129)), rekordbox=TrackPhrases(mood="high", phrases=phrases), **kw)


def test_sections_follow_rekordbox_only_when_it_is_on():
    stored = make_stored()
    a, b = stored.songs[0], stored.songs[1]
    t = [rb_track([]), rb_track([(bar_t(65), bar_t(85), "up"), (bar_t(85), bar_t(129), "down")])]
    t[0] = t[0].model_copy(update={"title": "A", "found_t": a.start, "found_end": a.end, "heard": (a.start, a.end)})
    t[1] = t[1].model_copy(update={"title": "B", "found_t": b.start, "found_end": b.end, "heard": (b.start, b.end)})
    tl = Tracklist(tracks=t)

    def spans(on):
        eff = effective_analysis(stored, AnalysisOverrides(), tl, rekordbox=on)
        return [(p.kind, round(p.start / BAR) + 1) for p in eff.parts]

    assert ("breakdown", 85) in spans(True) and ("groove", 65) in spans(True)
    assert not any(b == 85 for _, b in spans(False))
    assert spans(None) == spans(False)  # off until the user turns it on
    music_settings.update_settings(rekordbox_phrases=True)
    assert spans(None) == spans(True)


def test_phrases_off_the_bar_lines_are_not_used():
    stored = make_stored()
    s = stored.songs[1]
    beat = BAR / 4
    for off, used in ((0, True), (beat, True), (2 * beat, False)):
        t = rb_track([(bar_t(65) + off, bar_t(85) + off, "up"), (bar_t(85) + off, bar_t(129), "down")])
        t = t.model_copy(update={"found_t": s.start, "found_end": s.end, "heard": (s.start, s.end)})
        eff = effective_analysis(stored, AnalysisOverrides(), None)
        got = _rekordbox_phrases(eff.songs[1:], Tracklist(tracks=[t]), eff.grid)
        assert bool(got) is used, off


def test_reading_rekordbox_later_fills_only_tracks_not_looked_up(share, tmp_path, monkeypatch):
    f = tmp_path / "Song.mp3"
    f.write_bytes(b"x")
    share("a", "Song.mp3")
    beats = np.array([0.1 + 0.5 * i for i in range(200)])
    monkeypatch.setattr(trackfiles, "master_profile", lambda m, b: trackfiles.Profile(beats=b, feats=np.zeros((len(b), 1)), bpm=120.0, span=None))
    monkeypatch.setattr(trackfiles, "track_profile", lambda p, bpm, span: trackfiles.Profile(beats=np.array(BEATS), feats=np.zeros((128, 1)), bpm=120.0, span=None))
    monkeypatch.setattr(trackfiles, "match_detail", lambda s, t: {"start": 4.1, "offset": 8})
    monkeypatch.setattr("boothsync.media.probe.probe_file", lambda p: type("M", (), {"duration_s": 65.0}))
    base = dict(title="Song", found_by="file", file=str(f))
    other = tmp_path / "Other.mp3"
    other.write_bytes(b"x")
    ts = [Track(**base, found_t=4.1), Track(**base, found_t=50.0), Track(**{**base, "file": str(other)}, found_t=4.1),
          Track(title="No file")]
    trackfiles.add_rekordbox(ts, Path("m.wav"), beats)
    assert ts[0].rekordbox.mood == "high" and ts[0].rekordbox.phrases[0] == (4.1, 20.1, "intro")
    assert ts[1].rekordbox == TrackPhrases()  # it no longer lands where it was found
    assert ts[2].rekordbox == TrackPhrases() and ts[3].rekordbox is None


def test_the_tracklist_keeps_them():
    a = Tracklist(tracks=[Track(title="One")])
    b = Tracklist(tracks=[rb_track([(1.0, 2.0, "up")])])
    kept = merge_found(a, b)
    assert Tracklist.model_validate_json(kept.model_dump_json()).tracks[0].rekordbox.phrases == [(1.0, 2.0, "up")]
    assert Track.model_validate({"title": "saved before"}).rekordbox is None
