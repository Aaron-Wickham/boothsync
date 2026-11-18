import xml.etree.ElementTree as ET
from pathlib import Path

from setcut.export.timeline import (
    ClipItem,
    ExportSequence,
    Keyframe,
    Marker,
    Media,
    Param,
    Rate,
    rate_of,
)
from setcut.export.xmeml import write_xmeml
from setcut.project.models import Fps

GOLDEN = Path(__file__).parent / "data" / "export" / "two_cuts.xml"


def _sequence() -> ExportSequence:
    r = Rate(timebase=30, ntsc=True)
    return ExportSequence(
        name="Set",
        width=3840,
        height=2160,
        rate=r,
        duration=120,
        media=[
            Media(id="file-1", path="/Volumes/X/cam a/GX01.MP4", duration=600,
                  width=3840, height=2160, audio_channels=0),
            Media(id="file-2", path="/Volumes/X/cam b/GX02.MP4", duration=600,
                  width=3840, height=2160, audio_channels=0),
            Media(id="file-3", path="/Volumes/X/set.wav", duration=7200,
                  width=None, height=None, audio_channels=2),
        ],
        video=[[
            ClipItem(name="GX01", media_id="file-1", start=0, end=60, src_in=100, src_out=160,
                     params=[Param(name="scale", value=72.3)]),
            ClipItem(name="GX02", media_id="file-2", start=60, end=120, src_in=0, src_out=60,
                     params=[Param(name="scale", value=72.3, keys=[
                         Keyframe(frame=0, value=72.3),
                         Keyframe(frame=59, value=80.98, ease=True),
                     ])]),
        ]],
        audio=[[
            ClipItem(name="set", media_id="file-3", start=0, end=120, src_in=0, src_out=120,
                     params=[Param(name="level", value=1.0, keys=[
                         Keyframe(frame=0, value=0.0),
                         Keyframe(frame=30, value=1.0),
                     ])]),
        ]],
        markers=[Marker(frame=45, name="Drop 1")],
    )


def test_rate_of_ntsc_and_integer_rates():
    assert rate_of(Fps(num=30000, den=1001)) == Rate(timebase=30, ntsc=True)
    assert rate_of(Fps(num=25, den=1)) == Rate(timebase=25, ntsc=False)
    assert rate_of(Fps(num=24000, den=1001)) == Rate(timebase=24, ntsc=True)
    assert rate_of(Fps(num=60000, den=1001)) == Rate(timebase=60, ntsc=True)


def test_two_cuts_matches_golden():
    assert write_xmeml([_sequence()]) == GOLDEN.read_text()


def test_file_written_once():
    seq = _sequence()
    seq.video[0][1] = seq.video[0][1].model_copy(update={"media_id": "file-1"})
    root = ET.fromstring(write_xmeml([seq]))
    files = [f for f in root.iter("file") if f.get("id") == "file-1"]
    assert len(files) == 2
    assert len(files[0]) > 0
    assert len(files[1]) == 0


def test_pathurl_encodes_spaces_and_hash():
    seq = _sequence()
    seq.media[0] = seq.media[0].model_copy(
        update={"path": "/Volumes/X/BACKDRP.FM Assets/#012/GOPRO 1/GX010021.MP4"})
    root = ET.fromstring(write_xmeml([seq]))
    urls = [p.text for p in root.iter("pathurl")]
    assert ("file://localhost/Volumes/X/BACKDRP.FM%20Assets/%23012/GOPRO%201/GX010021.MP4"
            in urls)


def test_well_formed_and_two_sequences_make_a_bin():
    one = write_xmeml([_sequence()])
    assert ET.fromstring(one).find("sequence") is not None
    two = ET.fromstring(write_xmeml([_sequence(), _sequence().model_copy(update={"name": "B"})]))
    assert two.find("sequence") is None
    assert len(two.findall("bin/children/sequence")) == 2
