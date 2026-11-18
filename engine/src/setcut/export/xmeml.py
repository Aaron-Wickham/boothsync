"""FCP7 XML (xmeml v4) writer, as Premiere Pro's File > Import reads it."""

import xml.etree.ElementTree as ET
from urllib.parse import quote

from setcut.export.timeline import ClipItem, ExportSequence, Keyframe, Marker, Media, Param, Rate

_HEADER = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n'

# effect id, display name, category/type, media type, parameter display name, min, max
_EFFECTS = {
    "scale": ("basic", "Basic Motion", "motion", "video", "Scale", 0, 1000),
    "opacity": ("opacity", "Opacity", "motion", "video", "Opacity", 0, 100),
    "level": ("audiolevels", "Audio Levels", "audiolevels", "audio", "Level", 0, 3.98109),
}


def _text(parent: ET.Element, tag: str, value: object) -> ET.Element:
    el = ET.SubElement(parent, tag)
    el.text = str(value)
    return el


def _bool(value: bool) -> str:
    return "TRUE" if value else "FALSE"


def _rate(parent: ET.Element, rate: Rate) -> None:
    el = ET.SubElement(parent, "rate")
    _text(el, "timebase", rate.timebase)
    _text(el, "ntsc", _bool(rate.ntsc))


def _keyframe_interpolation(key: ET.Element, key_ease: bool) -> None:
    """Smooth (eased) keyframes use FCP7's FCPCurve; others stay linear (no element)."""
    if key_ease:
        _text(ET.SubElement(key, "interpolation"), "name", "FCPCurve")


def _marker_color(marker_el: ET.Element, color: str | None) -> None:
    if color:
        _text(marker_el, "color", color)


def _stereo_layout(media_el: ET.Element, channels: int) -> None:
    """Audio file media: channel count only; one clip item carries all channels."""
    audio = ET.SubElement(media_el, "audio")
    sc = ET.SubElement(audio, "samplecharacteristics")
    _text(sc, "depth", 16)
    _text(sc, "samplerate", 48000)
    _text(audio, "channelcount", channels)


def _param(effect: ET.Element, param: Param) -> None:
    _, _, _, _, label, vmin, vmax = _EFFECTS[param.name]
    el = ET.SubElement(effect, "parameter", authoringApp="PremierePro")
    _text(el, "parameterid", param.name)
    _text(el, "name", label)
    _text(el, "valuemin", vmin)
    _text(el, "valuemax", vmax)
    if not param.keys:
        _text(el, "value", param.value)
        return
    for k in param.keys:
        _keyframe(el, k)


def _keyframe(parent: ET.Element, key: Keyframe) -> None:
    el = ET.SubElement(parent, "keyframe")
    _text(el, "when", key.frame)
    _text(el, "value", key.value)
    _keyframe_interpolation(el, key.ease)


def _filter(item_el: ET.Element, param: Param) -> None:
    effect_id, name, category, media_type, *_ = _EFFECTS[param.name]
    effect = ET.SubElement(ET.SubElement(item_el, "filter"), "effect")
    _text(effect, "name", name)
    _text(effect, "effectid", effect_id)
    _text(effect, "effectcategory", category)
    _text(effect, "effecttype", category)
    _text(effect, "mediatype", media_type)
    _param(effect, param)


def _file(parent: ET.Element, media: Media, rate: Rate, written: set[str]) -> None:
    el = ET.SubElement(parent, "file", id=media.id)
    if media.id in written:
        return
    written.add(media.id)
    _text(el, "name", media.path.rsplit("/", 1)[-1])
    _text(el, "pathurl", "file://localhost" + quote(media.path, safe="/"))
    _rate(el, rate)
    _text(el, "duration", media.duration)
    media_el = ET.SubElement(el, "media")
    if media.width and media.height:
        video = ET.SubElement(media_el, "video")
        sc = ET.SubElement(video, "samplecharacteristics")
        _text(sc, "width", media.width)
        _text(sc, "height", media.height)
    if media.audio_channels > 0:
        _stereo_layout(media_el, media.audio_channels)


def _clipitem(
    track: ET.Element, item: ClipItem, kind: str, media: dict[str, Media],
    rate: Rate, written: set[str], counter: list[int],
) -> None:
    counter[0] += 1
    el = ET.SubElement(track, "clipitem", id=f"clipitem-{counter[0]}")
    source = media[item.media_id]
    _text(el, "name", item.name)
    _text(el, "duration", source.duration)
    _rate(el, rate)
    _text(el, "start", item.start)
    _text(el, "end", item.end)
    _text(el, "in", item.src_in)
    _text(el, "out", item.src_out)
    _file(el, source, rate, written)
    if kind == "audio":
        st = ET.SubElement(el, "sourcetrack")
        _text(st, "mediatype", "audio")
        _text(st, "trackindex", 1)
    for param in item.params:
        _filter(el, param)


def _marker(parent: ET.Element, marker: Marker) -> None:
    el = ET.SubElement(parent, "marker")
    _text(el, "name", marker.name)
    _text(el, "comment", marker.comment)
    _text(el, "in", marker.frame)
    _text(el, "out", -1)
    _marker_color(el, marker.color)


def _sequence(
    seq: ExportSequence, index: int, written: set[str], counter: list[int]
) -> ET.Element:
    el = ET.Element("sequence", id=f"sequence-{index}")
    _text(el, "name", seq.name)
    _text(el, "duration", seq.duration)
    _rate(el, seq.rate)
    media_el = ET.SubElement(el, "media")
    media = {m.id: m for m in seq.media}

    video = ET.SubElement(media_el, "video")
    fmt = ET.SubElement(ET.SubElement(video, "format"), "samplecharacteristics")
    _rate(fmt, seq.rate)
    _text(fmt, "width", seq.width)
    _text(fmt, "height", seq.height)
    for items in seq.video:
        track = ET.SubElement(video, "track")
        for item in items:
            _clipitem(track, item, "video", media, seq.rate, written, counter)

    audio = ET.SubElement(media_el, "audio")
    for items in seq.audio:
        track = ET.SubElement(audio, "track")
        for item in items:
            _clipitem(track, item, "audio", media, seq.rate, written, counter)

    for marker in seq.markers:
        _marker(el, marker)
    return el


def write_xmeml(sequences: list[ExportSequence]) -> str:
    """One `<sequence>` per item (inside a `<bin>` when more than one). Each file's full
    element appears once per document; later uses are empty `<file id=.../>` references."""
    root = ET.Element("xmeml", version="4")
    parent = root
    if len(sequences) > 1:
        bin_el = ET.SubElement(root, "bin")
        _text(bin_el, "name", "SetCut Export")
        parent = ET.SubElement(bin_el, "children")
    written: set[str] = set()
    counter = [0]
    for i, seq in enumerate(sequences, start=1):
        parent.append(_sequence(seq, i, written, counter))
    ET.indent(root, space="  ")
    return _HEADER + ET.tostring(root, encoding="unicode") + "\n"
