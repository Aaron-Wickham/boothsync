import xml.etree.ElementTree as ET
from pathlib import Path

import pytest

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
                         Keyframe(frame=60, value=72.3),
                         Keyframe(frame=119, value=80.98),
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


def test_keyframe_when_is_in_source_frames():
    seq = _sequence()
    seq.video = [[ClipItem(
        name="GX01", media_id="file-1", start=150, end=210, src_in=47044, src_out=47104,
        params=[Param(name="scale", value=72.3, keys=[
            Keyframe(frame=150, value=72.3), Keyframe(frame=209, value=80.0)])])]]
    root = ET.fromstring(write_xmeml([seq]))
    whens = [w.text for w in root.findall("sequence/media/video//when")]
    assert whens == ["47044", "47103"]


def test_stereo_media_is_dual_mono_with_pan():
    root = ET.fromstring(write_xmeml([_sequence()]))
    audio = root.find("sequence/media/audio")
    assert audio.find("numOutputChannels").text == "2"
    assert len(audio.findall("outputs/group")) == 2
    tracks = audio.findall("track")
    assert len(tracks) == 2
    assert [t.find("outputchannelindex").text for t in tracks] == ["1", "2"]
    assert [t.find("clipitem/sourcetrack/trackindex").text for t in tracks] == ["1", "2"]
    pans = [t.find("clipitem//parameter[parameterid='pan']/value").text for t in tracks]
    assert pans == ["-100", "100"]
    # level keys on both; clipitem ids unique
    for t in tracks:
        assert len(t.findall("clipitem//parameter[parameterid='level']/keyframe")) == 2
    ids = [c.get("id") for c in root.iter("clipitem")]
    assert len(ids) == len(set(ids))
    assert "premiereTrackType" not in write_xmeml([_sequence()])


def test_mono_media_stays_one_track_without_pan():
    seq = _sequence()
    seq.media[2] = seq.media[2].model_copy(update={"audio_channels": 1})
    root = ET.fromstring(write_xmeml([seq]))
    assert len(root.findall("sequence/media/audio/track")) == 1
    assert root.find(".//parameter[parameterid='pan']") is None


def test_numbers_have_no_scientific_notation_or_trailing_zero():
    seq = _sequence()
    seq.audio[0][0] = seq.audio[0][0].model_copy(update={"params": [
        Param(name="level", value=1.0, keys=[
            Keyframe(frame=0, value=1e-05), Keyframe(frame=30, value=1.0)])]})
    text = write_xmeml([seq])
    assert "<value>0.00001</value>" in text
    assert "<value>1.0</value>" not in text and "e-05" not in text


def test_unknown_media_id_names_the_clip():
    seq = _sequence()
    seq.video[0][0] = seq.video[0][0].model_copy(update={"media_id": "nope"})
    with pytest.raises(ValueError, match="GX01"):
        write_xmeml([seq])


def test_negative_zero_is_written_as_zero():
    seq = _sequence()
    seq.audio[0][0] = seq.audio[0][0].model_copy(update={"params": [
        Param(name="level", value=1.0, keys=[Keyframe(frame=0, value=-0.0), Keyframe(frame=30, value=1.0)])]})
    text = write_xmeml([seq])
    assert "-0<" not in text and "<value>0</value>" in text


def _vertical(params: list[Param]) -> ExportSequence:
    return ExportSequence(
        name="V", width=1080, height=1920, rate=Rate(timebase=30, ntsc=True), duration=60,
        media=[Media(id="file-1", path="/v/a.mp4", duration=600, width=5312, height=2988)],
        video=[[ClipItem(name="a", media_id="file-1", start=0, end=60, src_in=100, src_out=160,
                         params=params)]],
    )


def test_position_param_written_as_center():
    seq = _vertical([Param(name="scale", value=50.0),
                     Param(name="position", value=0, point=(-300.0, 0.0))])
    root = ET.fromstring(write_xmeml([seq]))
    effects = root.findall(".//clipitem/filter/effect")
    assert len(effects) == 1
    ids = [p.findtext("parameterid") for p in effects[0].findall("parameter")]
    assert ids == ["scale", "center"]
    center = effects[0].findall("parameter")[1]
    assert center.findtext("value/horiz") == "-0.056476"
    assert center.findtext("value/vert") == "0"


def test_scale_and_position_one_basic_motion():
    seq = _vertical([Param(name="scale", value=50.0),
                     Param(name="position", value=0, point=(10.0, 20.0))])
    root = ET.fromstring(write_xmeml([seq]))
    basics = [e for e in root.iter("effect") if e.findtext("effectid") == "basic"]
    assert len(basics) == 1


def test_position_keys():
    seq = _vertical([Param(name="position", value=0, keys=[
        Keyframe(frame=0, point=(0.0, 0.0)), Keyframe(frame=59, point=(531.2, -298.8))])])
    root = ET.fromstring(write_xmeml([seq]))
    keys = root.findall(".//parameter/keyframe")
    assert [k.findtext("when") for k in keys] == ["100", "159"]
    assert keys[1].findtext("value/horiz") == "0.1"
    assert keys[1].findtext("value/vert") == "-0.1"


def test_media_ids_unique_across_sequences():
    def seq(paths: list[str]) -> ExportSequence:
        s = _vertical([])
        s.media = [Media(id="file-1", path=paths[0], duration=600, width=1920, height=1080)]
        if len(paths) > 1:
            s.media.append(Media(id="file-2", path=paths[1], duration=600, width=1920, height=1080))
        return s

    a = seq(["/v/a.mp4", "/v/c.mp4"])
    b = seq(["/v/b.mp4", "/v/a.mp4"])
    b.video = [[ClipItem(name="b", media_id="file-1", start=0, end=60, src_in=0, src_out=60),
                ClipItem(name="a", media_id="file-2", start=60, end=120, src_in=0, src_out=60)]]
    a.video = [[ClipItem(name="a", media_id="file-1", start=0, end=60, src_in=0, src_out=60),
                ClipItem(name="c", media_id="file-2", start=60, end=120, src_in=0, src_out=60)]]
    root = ET.fromstring(write_xmeml([a, b]))
    files = list(root.iter("file"))
    assert len({f.get("id") for f in files}) == 3
    by_id = {f.get("id"): f.findtext("pathurl") for f in files if len(f)}
    assert len(by_id) == 3 and len(set(by_id.values())) == 3
    full = [f for f in files if len(f) and f.findtext("pathurl").endswith("/v/a.mp4")]
    assert len(full) == 1
    for clip in root.iter("clipitem"):
        f = clip.find("file")
        assert by_id[f.get("id")].endswith("/" + clip.findtext("name") + ".mp4")


def test_position_needs_media_size_and_point():
    seq = _vertical([Param(name="position", value=0, point=(1.0, 1.0))])
    seq.media[0] = seq.media[0].model_copy(update={"width": None, "height": None})
    with pytest.raises(ValueError, match="'a'"):
        write_xmeml([seq])
    with pytest.raises(ValueError, match="'a'"):
        write_xmeml([_vertical([Param(name="position", value=0)])])
    bad_key = Param(name="position", value=0, keys=[Keyframe(frame=0)])
    with pytest.raises(ValueError, match="'a'"):
        write_xmeml([_vertical([bad_key])])


def test_control_characters_in_names_are_dropped_so_the_file_parses():
    """XML 1.0 has no place for a control character (bar tab, newline, return): a clip, song or marker
    name carrying one is written without it, never as a file Premiere cannot open."""
    seq = _sequence().model_copy(update={"name": "Drop\x0b one\x01",
                                         "markers": [Marker(frame=45, name="Bad\x01Name\x1f")]})
    root = ET.fromstring(write_xmeml([seq]))
    assert root.find("sequence/name").text == "Drop one"
    assert root.find("sequence/marker/name").text == "BadName"
