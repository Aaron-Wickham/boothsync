"""FCPXML 1.10 (export/fcpxml.py): well-formed, the elements Resolve / Final Cut need, every time a
rational number of seconds on the frame grid."""
from __future__ import annotations

import re
import xml.etree.ElementTree as ET
from fractions import Fraction

import pytest

from boothsync.export.fcpxml import frame_duration, rt, write_fcpxml
from boothsync.export.timeline import ClipItem, ExportSequence, Keyframe, Lumetri, Marker, Media, Param, Rate
from boothsync.media.start_time import start_from_probe, timecode_seconds

RATES = {"29.97": Rate(timebase=30, ntsc=True), "25": Rate(timebase=25, ntsc=False), "23.976": Rate(timebase=24, ntsc=True)}


def _seq(rate: Rate) -> ExportSequence:
    media = [Media(id="file-1", path="/v/Cam A/a b.mp4", duration=9000, width=3840, height=2160, audio_channels=2),
             Media(id="file-2", path="/v/master.wav", duration=9000, audio_channels=2)]
    v = [ClipItem(name="a b.mp4", media_id="file-1", start=0, end=100, src_in=50, src_out=150,
                  params=[Param(name="scale", value=100.0, keys=[Keyframe(frame=0, value=100.0), Keyframe(frame=99, value=112.0)]),
                          Param(name="position", point=(120.0, 0.0)),
                          Param(name="opacity", value=0.0, keys=[Keyframe(frame=0, value=0.0), Keyframe(frame=25, value=100.0)])],
                  rec_id="r1", lumetri=Lumetri(temperature=12.0, tint=-3.0, exposure=0.25)),
         ClipItem(name="a b.mp4", media_id="file-1", start=100, end=300, src_in=700, src_out=900,
                  params=[Param(name="scale", value=100.0)])]
    a = [ClipItem(name="master.wav", media_id="file-2", start=10, end=300, src_in=0, src_out=290,
                  params=[Param(name="level", value=1.0, keys=[Keyframe(frame=10, value=0.0), Keyframe(frame=60, value=1.0)])])]
    return ExportSequence(name="Gig · full set", width=3840, height=2160, rate=rate, duration=300, video=[v], audio=[a],
                          media=media, markers=[Marker(frame=0, name="Song 1", kind="song"),
                                                Marker(frame=120, name="Song 1 · Drop 1", kind="drop", comment="hit")])


@pytest.mark.parametrize("label", list(RATES))
def test_times_are_rationals_on_the_frame_grid(label):
    rate = RATES[label]
    root = ET.fromstring(write_fcpxml([_seq(rate)]).split("<!DOCTYPE fcpxml>")[1])
    fd = frame_duration(rate)
    assert root.find("resources/format").get("frameDuration") == rt(1, rate)
    times = []
    for el in root.iter():
        for k in ("offset", "start", "duration", "time", "tcStart"):
            v = el.get(k)
            if v is not None:
                times.append(v)
    assert times
    for v in times:
        assert re.fullmatch(r"(0|\d+(/\d+)?)s", v), v
        q = Fraction(v[:-1])
        assert (q / fd).denominator == 1, (v, fd)  # a whole number of frames


def test_structure_has_what_resolve_and_final_cut_need():
    text = write_fcpxml([_seq(RATES["29.97"]), _seq(RATES["29.97"]).model_copy(update={"name": "Gig · 01 Song 1"})])
    assert text.startswith('<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE fcpxml>\n')
    root = ET.fromstring(text.split("<!DOCTYPE fcpxml>")[1])
    assert root.tag == "fcpxml" and root.get("version") == "1.10"
    assets = root.findall("resources/asset")
    assert len(assets) == 2  # each file once across both sequences
    a = assets[0]
    assert a.get("hasVideo") == "1" and a.get("hasAudio") == "1" and a.get("audioChannels") == "2"
    assert a.find("media-rep").get("src") == "file:///v/Cam%20A/a%20b.mp4"
    ids = {e.get("id") for e in root.find("resources")}
    assert len(ids) == len(root.find("resources"))  # unique
    projects = root.findall("library/event/project")
    assert [p.get("name") for p in projects] == ["Gig · full set", "Gig · 01 Song 1"]
    seq = projects[0].find("sequence")
    assert seq.get("tcFormat") == "DF" and seq.get("format") in ids and seq.get("duration") == rt(300, RATES["29.97"])
    gap = seq.find("spine/gap")
    clips = gap.findall("asset-clip")
    assert [(c.get("lane"), c.get("srcEnable")) for c in clips] == [("1", "video"), ("1", "video"), ("-1", "audio")]
    assert all(c.get("ref") in ids for c in clips)
    first = clips[0]
    assert first.get("start") == rt(50, RATES["29.97"]) and first.get("offset") == "0s"
    assert first.find("adjust-conform").get("type") == "none"
    tr = first.find("adjust-transform")
    assert tr.get("position") == f"{120 * 100 / 2160:.6g} -0" or tr.get("position").startswith("5.55556")
    keys = tr.findall("param[@name='scale']/keyframeAnimation/keyframe")
    assert [k.get("value") for k in keys] == ["1 1", "1.12 1.12"]
    assert keys[0].get("time") == rt(50, RATES["29.97"])  # in the clip's own (source) time
    assert "Temperature +12.0" in first.findtext("note")
    assert first.find("adjust-blend/param[@name='amount']") is not None
    vol = clips[2].find("adjust-volume")
    assert vol.get("amount") == "0.00dB"
    assert [k.get("value") for k in vol.findall("param/keyframeAnimation/keyframe")] == ["-96dB", "0.00dB"]
    assert gap.find("chapter-marker").get("value") == "Song 1"
    assert gap.find("marker").get("value") == "Song 1 · Drop 1" and gap.find("marker").get("note") == "hit"


def test_non_drop_rates_say_ndf():
    root = ET.fromstring(write_fcpxml([_seq(RATES["25"])]).split("<!DOCTYPE fcpxml>")[1])
    assert root.find("library/event/project/sequence").get("tcFormat") == "NDF"
    assert root.find("resources/format").get("frameDuration") == "1/25s"
    assert rt(3, RATES["23.976"]) == "1001/8000s"


def test_a_file_counts_from_its_own_timecode():
    # the camera stamps 16:29:58;27; Resolve and Final Cut look the clip up in the file by that clock
    base = timecode_seconds("16:29:58;27", Fraction(30000, 1001))
    root = ET.fromstring(write_fcpxml([_seq(RATES["29.97"])], starts={"/v/Cam A/a b.mp4": base}).split("<!DOCTYPE fcpxml>")[1])
    cam, music = root.findall("resources/asset")
    sec = lambda el, k="start": Fraction(el.get(k)[:-1])
    fd = Fraction(1001, 30000)
    assert sec(cam) == base and music.get("start") == "0s"
    clip = next(c for c in root.iter("asset-clip") if c.get("ref") == cam.get("id"))
    assert sec(clip) == base + 50 * fd and sec(clip, "offset") == 0  # the timeline itself still starts at 0
    keys = clip.findall("adjust-transform/param[@name='scale']/keyframeAnimation/keyframe")
    assert [sec(k, "time") for k in keys] == [base + 50 * fd, base + 149 * fd]
    assert sec(next(c for c in root.iter("asset-clip") if c.get("ref") == music.get("id"))) == 0


def test_where_a_file_starts():
    ntsc = Fraction(30000, 1001)
    # drop-frame keeps to the clock: an hour is 3600 s to within a frame, and ten minutes skip 18 numbers
    assert abs(timecode_seconds("01:00:00;00", ntsc) - 3600) < Fraction(1, 200)
    assert timecode_seconds("00:10:00;00", ntsc) == 17982 / ntsc
    assert timecode_seconds("00:01:00:00", Fraction(25)) == 60
    assert timecode_seconds("nonsense", ntsc) is None
    video = {"codec_type": "video", "avg_frame_rate": "120000/1001", "tags": {"timecode": "00:00:01;15"}}
    track = {"codec_type": "data", "codec_tag_string": "tmcd", "avg_frame_rate": "30000/1001", "tags": {"timecode": "00:00:01;15"}}
    assert start_from_probe({"streams": [video, track]}) == 45 / ntsc  # the timecode track's own rate
    wav = {"streams": [{"codec_type": "audio", "sample_rate": "48000"}], "format": {"tags": {"time_reference": "2854560000"}}}
    assert start_from_probe(wav) == 59470
    assert start_from_probe({"streams": [{"codec_type": "audio", "sample_rate": "48000"}]}) == 0
