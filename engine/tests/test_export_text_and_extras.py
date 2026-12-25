"""Text files beside the export (tracklist, SRT, VTT, marker CSV), one sequence per song, and the
stacked all-cameras sequence."""
from __future__ import annotations

import csv
import io

import pytest

from boothsync.analysis.effective import EffectiveDrop, EffectiveSong
from boothsync.export.extras import slice_sequence, song_sequences, stacked_sequence
from boothsync.export.full_set import full_set_sequence
from boothsync.export.text_outputs import markers_csv, song_cues, srt_text, text_outputs, timecode, tracklist_text, vtt_text
from boothsync.export.timeline import ClipItem, ExportSequence, Keyframe, Media, Param, Rate
from boothsync.export.xmeml import write_xmeml
from boothsync.project.models import Camera, ExportSettings, Fps

from test_export_full_set import _analysis, _basic, _project, _rec, _shot, _sync


def test_drop_frame_timecode():
    df = Rate(timebase=30, ntsc=True)
    assert timecode(0, df) == "00:00:00;00"
    assert timecode(1799, df) == "00:00:59;29"
    assert timecode(1800, df) == "00:01:00;02"  # ;00 and ;01 are skipped
    assert timecode(17982, df) == "00:10:00;00"  # but not on the tenth minute
    assert timecode(107892, df) == "01:00:00;00"  # an hour of frames reads an hour
    assert timecode(90, Rate(timebase=25, ntsc=False)) == "00:00:03:15"


def _songs():
    return _analysis(songs=[EffectiveSong(id="s1", start=80.0, end=200.0, bpm=125, name="Artist – One"),
                            EffectiveSong(id="s2", start=200.0, end=400.0, bpm=125)],
                     drops=[EffectiveDrop(id="d", t=250.0, bar=0, confidence="high", kind="full", visible=True)])


def test_tracklist_and_captions():
    a = _songs()
    seq = full_set_sequence(_basic(), [_shot(100.0, 400.0)], a, ExportSettings(), (0.0, 0.0))
    cues = song_cues(seq, a, 85.0)
    assert cues == [(0.0, 115.0, "Artist – One"), (115.0, 315.0, "Song 2")]  # to the music's end, not the tail
    assert tracklist_text(cues) == "0:00 Artist – One\n1:55 Song 2\n"
    srt = srt_text(cues)
    assert srt.startswith("1\n00:00:00,000 --> 00:01:55,000\nArtist – One\n\n2\n00:01:55,000 --> 00:05:15,000\nSong 2\n")
    assert vtt_text(cues).startswith("WEBVTT\n\n00:00:00.000 --> 00:01:55.000\nArtist – One\n")
    rows = list(csv.DictReader(io.StringIO(markers_csv(seq))))
    kinds = {r["kind"] for r in rows}
    assert {"song", "drop", "colour"} <= kinds
    drop = next(r for r in rows if r["kind"] == "drop")
    assert drop["frame"] == str(round((250.0 - 85.0) * 25)) and drop["seconds"] == "165.000"
    assert drop["timecode"] == "00:02:45:00"
    assert set(text_outputs(seq, a, 85.0)) == {" tracklist.txt", " songs.srt", " songs.vtt", " markers.csv"}


def test_a_slice_keeps_in_points_and_keys_in_step():
    m = Media(id="file-1", path="/v/a.mp4", duration=1000, width=1920, height=1080, audio_channels=2)
    it = ClipItem(name="a", media_id="file-1", start=0, end=100, src_in=10, src_out=110,
                  params=[Param(name="scale", value=100.0, keys=[Keyframe(frame=0, value=100.0), Keyframe(frame=99, value=199.0)])])
    seq = ExportSequence(name="S · full set", width=1920, height=1080, rate=Rate(timebase=25, ntsc=False), duration=100,
                         video=[[it]], media=[m])
    part = slice_sequence(seq, 40, 70, "S · 01 x")
    (cut,) = part.video[0]
    assert (cut.start, cut.end, cut.src_in, cut.src_out) == (0, 30, 50, 80)
    keys = cut.params[0].keys
    assert [(k.frame, k.value) for k in keys] == [(0, 140.0), (29, 169.0)]
    assert part.duration == 30 and part.name == "S · 01 x"


def test_song_sequences_go_in_the_same_file():
    a = _songs()
    seq = full_set_sequence(_basic(), [_shot(100.0, 400.0)], a, ExportSettings(), (0.0, 0.0))
    songs = song_sequences(seq, a, 85.0, Fps(num=25, den=1))
    assert [s.name for s in songs] == ["Set · 01 Artist – One", "Set · 02 Song 2"]
    assert songs[0].duration == round(115 * 25) and songs[1].duration == 200 * 25
    xml = write_xmeml([seq, *songs])
    assert xml.count("<sequence id=") == 3 and "<bin>" in xml


def test_the_stacked_sequence_has_every_camera_on_its_own_track():
    c1 = Camera(id="c1", label="Wide", recordings=[_rec("r1", [("a.mp4", 2000.0)])])
    c2 = Camera(id="c2", label="Decks", recordings=[_rec("r2", [("b1.mp4", 150.0), ("b2.mp4", 2000.0)])])
    p = _project([c1, c2], {"r1": _sync(0.0), "r2": _sync(0.0)})
    a = _songs()
    full = full_set_sequence(p, [_shot(100.0, 200.0), _shot(200.0, 400.0, cam="c2", rec="r2")], a, ExportSettings(), (0.0, 0.0))
    st = stacked_sequence(p, full, a, 85.0, Fps(num=25, den=1))
    assert len(st.video) == 2 and st.name == "Set · all cameras"
    assert [i.name for i in st.video[0]] == ["a.mp4"] and [i.name for i in st.video[1]] == ["b1.mp4", "b2.mp4"]
    assert st.video[0][0].start == 0 and st.video[0][0].end == full.duration
    assert st.video[1][0].end == st.video[1][1].start  # the chapter join, one frame shared
    assert st.audio == [full.audio[0]]
    assert st.markers[0].name == "Cameras" and st.markers[0].comment == "V1: Wide\nV2: Decks"
    ids = {m.id for m in st.media}
    assert all(i.media_id in ids for t in [*st.video, *st.audio] for i in t)
    write_xmeml([full, st])  # writes


@pytest.mark.parametrize("ppm", [-150.0, 5.0, 50.0, 150.0])
def test_the_stacked_sequence_keeps_every_camera_within_half_a_frame(ppm):
    """An editor plays a file at its own speed: a camera's clock is followed by going on from the next frame."""
    cam = Camera(id="c1", label="Wide", recordings=[_rec("r1", [("a1.mp4", 700.0), ("a2.mp4", 2000.0)])])
    p = _project([cam], {"r1": _sync(-60.0, ppm)})
    a = _songs()
    full = full_set_sequence(p, [_shot(100.0, 400.0, cam="c1", rec="r1")], a, ExportSettings(), (0.0, 0.0))
    full = full.model_copy(update={"duration": 40000})
    items = stacked_sequence(p, full, a, 85.0, Fps(num=25, den=1)).video[0]
    assert items[0].start == 0 and items[-1].end == 40000
    assert all(x.end == y.start for x, y in zip(items, items[1:]))
    assert len(items) <= 4 + abs(ppm) * 1e-6 * 40000
    for i in items:
        for f in (i.start, i.end - 1):
            rec_t = (85.0 + f / 25 + 60.0) / (1 + ppm * 1e-6) - (700.0 if i.name == "a2.mp4" else 0.0)
            assert abs(rec_t * 25 - (i.src_in + f - i.start)) <= (1.01 if i.name == "a1.mp4" and i.end - i.start <= 2 else 0.51)


@pytest.mark.parametrize("bad", [-5, 10_000])
def test_a_slice_outside_is_clamped(bad):
    m = Media(id="file-1", path="/v/a.mp4", duration=1000, audio_channels=2)
    seq = ExportSequence(name="S", width=1920, height=1080, rate=Rate(timebase=25, ntsc=False), duration=100, media=[m],
                         audio=[[ClipItem(name="a", media_id="file-1", start=0, end=100, src_in=0, src_out=100)]])
    part = slice_sequence(seq, bad, bad + 50, "x")
    assert 0 <= part.duration <= 100
