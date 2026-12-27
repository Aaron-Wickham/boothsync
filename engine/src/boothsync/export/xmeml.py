"""FCP7 XML (xmeml v4) writer, as Premiere Pro's File > Import reads it."""

import re
import xml.etree.ElementTree as ET
from decimal import Decimal
from typing import NamedTuple
from urllib.parse import quote

from boothsync.export.common import WHITE
from boothsync.media.log_curves import LOG_PROFILES
from boothsync.export.timeline import ClipItem, ExportSequence, Keyframe, Lumetri, Marker, Media, Param, Rate, Transition

_HEADER = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE xmeml>\n'
# control characters XML 1.0 does not allow (tab, newline and return it does): a clip or song name
# carrying one would make a file Premiere cannot open
_CONTROL = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f]")

# effect id, display name, category/type, media type, parameter display name, min, max
_EFFECTS = {
    "scale": ("basic", "Basic Motion", "motion", "video", "Scale", 0, 1000),
    "opacity": ("opacity", "Opacity", "motion", "video", "Opacity", 0, 100),
    "position": ("basic", "Basic Motion", "motion", "video", "Center", None, None),
    "level": ("audiolevels", "Audio Levels", "audiolevels", "audio", "Level", 0, 3.98109),
}


def _num(value: object) -> str:
    """Plain decimal text: no scientific notation, no trailing zeros (1.0 -> 1)."""
    if isinstance(value, float):
        if value == 0:
            return "0"  # also -0.0
        text = format(Decimal(repr(value)), "f")
        return text.rstrip("0").rstrip(".") if "." in text else text
    return str(value)


def _text(parent: ET.Element, tag: str, value: object) -> ET.Element:
    el = ET.SubElement(parent, tag)
    el.text = _CONTROL.sub("", value) if isinstance(value, str) else _num(value)
    return el


def _bool(value: bool) -> str:
    return "TRUE" if value else "FALSE"


def _rate(parent: ET.Element, rate: Rate) -> None:
    el = ET.SubElement(parent, "rate")
    _text(el, "timebase", rate.timebase)
    _text(el, "ntsc", _bool(rate.ntsc))


# FCP7's names for the squeezed HD shapes cameras write; Premiere reads any other shape from the file
_PIXELS = {(1440, 1080): "HD-(1440x1080)", (1280, 1080): "HD-(1280x1080)", (960, 720): "HD-(960x720)"}


def _file_size(parent: ET.Element, media: Media) -> None:
    """A file's stored size, the shape of its pixels and which half picture comes first."""
    if media.stored_size is None and media.interlaced is None:
        return _frame_size(parent, media.width, media.height)
    size = media.stored_size or (media.width, media.height)
    _text(parent, "width", size[0])
    _text(parent, "height", size[1])
    _text(parent, "anamorphic", "FALSE")
    pixels = "square" if media.stored_size is None else _PIXELS.get(size)
    if pixels:
        _text(parent, "pixelaspectratio", pixels)
    _text(parent, "fielddominance", {"top": "upper", "bottom": "lower", None: "none"}[media.interlaced])


def _frame_size(parent: ET.Element, width: int, height: int) -> None:
    """Width and height, and that the pixels are square and progressive. Left out, Premiere guesses the
    shape from the frame rate: at 25 fps it takes PAL's 768:702 and stretches the picture 9% wide."""
    _text(parent, "width", width)
    _text(parent, "height", height)
    _text(parent, "anamorphic", "FALSE")
    _text(parent, "pixelaspectratio", "square")
    _text(parent, "fielddominance", "none")


def _file_audio_format(media_el: ET.Element, channels: int) -> None:
    """The audio half of a file's media: format and channel count."""
    audio = ET.SubElement(media_el, "audio")
    sc = ET.SubElement(audio, "samplecharacteristics")
    _text(sc, "depth", 16)
    _text(sc, "samplerate", 48000)
    _text(audio, "channelcount", channels)


class _Ctx(NamedTuple):
    item: ClipItem
    media: Media


def _center(parent: ET.Element, tag: str, point: tuple[float, float] | None, ctx: _Ctx) -> None:
    """FCP7 `center`, as Premiere reads it: the offset from the frame centre as a fraction
    of the source media's size (not the sequence's)."""
    if point is None:
        raise ValueError(f"clip {ctx.item.name!r}: position needs a point")
    if not (ctx.media.width and ctx.media.height):
        raise ValueError(f"clip {ctx.item.name!r}: position needs the media's width and height")
    el = ET.SubElement(parent, tag)
    _text(el, "horiz", round(point[0] / ctx.media.width, 6))
    _text(el, "vert", round(point[1] / ctx.media.height, 6))


def _param(effect: ET.Element, param: Param, ctx: _Ctx) -> None:
    _, _, _, _, label, vmin, vmax = _EFFECTS[param.name]
    el = ET.SubElement(effect, "parameter", authoringApp="PremierePro")
    _text(el, "parameterid", "center" if param.name == "position" else param.name)
    _text(el, "name", label)
    if vmin is not None:
        _text(el, "valuemin", vmin)
        _text(el, "valuemax", vmax)
    is_point = param.name == "position"
    if not param.keys:
        if is_point:
            _center(el, "value", param.point, ctx)
        else:
            _text(el, "value", param.value)
        return
    for k in param.keys:
        _keyframe(el, k, is_point, ctx)


def _keyframe(parent: ET.Element, key: Keyframe, is_point: bool, ctx: _Ctx) -> None:
    """Premiere reads `when` in source-media frames, not sequence frames."""
    el = ET.SubElement(parent, "keyframe")
    _text(el, "when", key.frame + ctx.item.src_in - ctx.item.start)
    if is_point:
        _center(el, "value", key.point, ctx)
    else:
        _text(el, "value", key.value)


def _filters(item_el: ET.Element, item: ClipItem, media: Media) -> None:
    """One filter per effect: scale and position share a single Basic Motion."""
    ctx = _Ctx(item, media)
    groups: dict[str, list[Param]] = {}
    for param in item.params:
        groups.setdefault(_EFFECTS[param.name][0], []).append(param)
    for group in groups.values():
        effect_id, name, category, media_type, *_ = _EFFECTS[group[0].name]
        effect = ET.SubElement(ET.SubElement(item_el, "filter"), "effect")
        _text(effect, "name", name)
        _text(effect, "effectid", effect_id)
        _text(effect, "effectcategory", category)
        _text(effect, "effecttype", category)
        _text(effect, "mediatype", media_type)
        for param in group:
            _param(effect, param, ctx)


# Premiere's own XML form of a Lumetri Color (Premiere Pro 2026 imports these three; the value is
# "-91445760000000000,<value>,0,0,0,0,0,0", a single key at the start of time). FCP7's colour filters
# and plain values are dropped on import.
_LUMETRI_PARAMS = (("7", "Temperature", -300, 300, "temperature"), ("8", "Tint", -300, 300, "tint"),
                   ("11", "Exposure", -7, 7, "exposure"))


def _lumetri_filter(item_el: ET.Element, lum: Lumetri) -> None:
    effect = ET.SubElement(ET.SubElement(item_el, "filter"), "effect")
    _text(effect, "name", "Lumetri Color")
    _text(effect, "effectid", "Lumetri")
    _text(effect, "effecttype", "filter")
    _text(effect, "mediatype", "video")
    _text(effect, "pproBypass", "false")
    for pid, name, lo, hi, field in _LUMETRI_PARAMS:
        p = ET.SubElement(effect, "parameter", authoringApp="PremierePro")
        _text(p, "parameterid", pid)
        _text(p, "name", name)
        _text(p, "LowerBound", lo)
        _text(p, "UpperBound", hi)
        v = round(float(getattr(lum, field)), 2)
        _text(p, "value", f"-91445760000000000,{_num(v)}{'' if '.' in _num(v) else '.'},0,0,0,0,0,0")


def _pan_filter(item_el: ET.Element, pan: int) -> None:
    effect = ET.SubElement(ET.SubElement(item_el, "filter"), "effect")
    _text(effect, "name", "Audio Pan")
    _text(effect, "effectid", "audiopan")
    _text(effect, "effectcategory", "audiopan")
    _text(effect, "effecttype", "audiopan")
    _text(effect, "mediatype", "audio")
    el = ET.SubElement(effect, "parameter", authoringApp="PremierePro")
    _text(el, "parameterid", "pan")
    _text(el, "name", "pan")
    _text(el, "valuemin", -100)
    _text(el, "valuemax", 100)
    _text(el, "value", pan)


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
        _file_size(sc, media)
    if media.audio_channels > 0:
        _file_audio_format(media_el, media.audio_channels)


def _clipitem(
    track: ET.Element, item: ClipItem, kind: str, media: dict[str, Media],
    rate: Rate, written: set[str], counter: list[int],
    channel: int = 1, pan: int | None = None, head: int = 0, tail: int = 0,
) -> ET.Element:
    """`head` / `tail`: a transition's frames over the item's start / end (FCP7 writes that edge as -1
    and the in / out point that far into the handle)."""
    if item.media_id not in media:
        raise ValueError(f"clip {item.name!r} uses unknown media id {item.media_id!r}")
    counter[0] += 1
    el = ET.SubElement(track, "clipitem", id=f"clipitem-{counter[0]}")
    source = media[item.media_id]
    _text(el, "name", item.name)
    if not item.enabled:
        _text(el, "enabled", "FALSE")
    _text(el, "duration", source.duration)
    _rate(el, rate)
    _text(el, "start", -1 if head else item.start)
    _text(el, "end", -1 if tail else item.end)
    _text(el, "in", item.src_in - head)
    _text(el, "out", item.src_out + tail)
    _file(el, source, rate, written)
    if kind == "audio":
        st = ET.SubElement(el, "sourcetrack")
        _text(st, "mediatype", "audio")
        _text(st, "trackindex", channel)
    if pan is not None:
        _pan_filter(el, pan)
    _filters(el, item, source)
    add = f'add "{item.colour_file}.cube"' if item.colour_file else "add this camera's colour file"
    if kind == "video" and item.graded:
        _text(ET.SubElement(el, "logginginfo"), "lognote", f"Graded in BoothSync: {add}, saved beside this export.")
    elif kind == "video" and item.log is not None:
        note = "Filmed flat (log)" if item.log == LOG_PROFILES["log"].name else f"Filmed in {item.log} (log)"
        _text(ET.SubElement(el, "logginginfo"), "lognote", f"{note}: {add}, saved beside this export.")
    elif kind == "video" and item.lumetri is not None and item.colour_file is None:
        _lumetri_filter(el, item.lumetri)
    return el


def _placed_transitions(items: list[ClipItem], transitions: list[Transition],
                        media: dict[str, Media]) -> dict[int, tuple[int, int, int]]:
    """Index of the item a transition follows -> (its start, its end, frames each side): a transition
    sits on a cut between two touching items, as far each side as both files reach past the cut."""
    out: dict[int, tuple[int, int, int]] = {}
    for tr in transitions:
        i = next((n for n, it in enumerate(items[:-1]) if it.end == tr.frame and items[n + 1].start == tr.frame), None)
        if i is None or i in out:
            continue
        a, b = items[i], items[i + 1]
        if a.media_id not in media or b.media_id not in media:
            continue
        # at most half of either item: two transitions on one item never overlap
        h = min(tr.frames, media[a.media_id].duration - a.src_out, b.src_in,
                (a.end - a.start) // 2, (b.end - b.start) // 2)
        if h >= 1:
            out[i] = (tr.frame - h, tr.frame + h, h)
    return out


def _transitionitem(track: ET.Element, start: int, end: int, rate: Rate) -> None:
    """A Dip to White, centred on the cut. Premiere's own name for it; the FCP7 Dip to Color colour
    parameter (white) for readers that know that one."""
    el = ET.SubElement(track, "transitionitem")
    _rate(el, rate)
    _text(el, "start", start)
    _text(el, "end", end)
    _text(el, "alignment", "center")
    effect = ET.SubElement(el, "effect")
    _text(effect, "name", "Dip to White")
    _text(effect, "effectid", "Dip to White")
    _text(effect, "effectcategory", "Dissolve")
    _text(effect, "effecttype", "transition")
    _text(effect, "mediatype", "video")
    _text(effect, "wipecode", 0)
    _text(effect, "wipeaccuracy", 100)
    _text(effect, "startratio", 0)
    _text(effect, "endratio", 1)
    _text(effect, "reverse", "FALSE")
    colour = ET.SubElement(effect, "parameter")
    _text(colour, "parameterid", "color")
    _text(colour, "name", "Color")
    value = ET.SubElement(colour, "value")
    for tag, v in (("alpha", 255), ("red", 255), ("green", 255), ("blue", 255)):
        _text(value, tag, v)


def _one_per_frame(markers: list[Marker]) -> list[Marker]:
    """Markers on the same frame as one, named for all of them ("Song · Drop 1", "Song · Intro"): Premiere
    keeps one marker a frame and drops the rest, so a song that starts on its drop lost the drop."""
    out: dict[int, Marker] = {}
    for m in markers:
        have = out.get(m.frame)
        if have is None:
            out[m.frame] = m
            continue
        if m.name == have.name or m.name.startswith(have.name + " · "):
            name = m.name  # a drop's name already says its song
        elif have.name.startswith(m.name + " · "):
            name = have.name
        else:
            name = f"{have.name} · {m.name}"
        comment = "\n".join(c for c in (have.comment, m.comment) if c)
        out[m.frame] = have.model_copy(update={"name": name, "comment": comment})
    return list(out.values())


def _marker(parent: ET.Element, marker: Marker) -> None:
    el = ET.SubElement(parent, "marker")
    _text(el, "name", marker.name)
    _text(el, "comment", " · ".join(marker.comment.splitlines()))  # Premiere runs separate lines together
    _text(el, "in", marker.frame)
    _text(el, "out", -1)


def _audio_outputs(audio: ET.Element) -> None:
    """Two mono output groups (left, right), written before the tracks."""
    _text(audio, "numOutputChannels", 2)
    fmt = ET.SubElement(ET.SubElement(audio, "format"), "samplecharacteristics")
    _text(fmt, "depth", 16)
    _text(fmt, "samplerate", 48000)
    outputs = ET.SubElement(audio, "outputs")
    for index in (1, 2):
        group = ET.SubElement(outputs, "group")
        _text(group, "index", index)
        _text(group, "numchannels", 1)
        _text(group, "downmix", 0)
        _text(ET.SubElement(group, "channel"), "index", index)


def _audio_tracks(
    audio: ET.Element, items: list[ClipItem], media: dict[str, Media],
    rate: Rate, written: set[str], counter: list[int],
) -> None:
    """A model track becomes one xmeml track, or two (dual mono, panned hard L/R)
    when it holds stereo media: Premiere only takes the left channel of a stereo clip
    on one track. Stereo items go on both tracks; mono items only on the first."""
    def sides(item: ClipItem) -> int:
        """1 or 2: how many of its file's channels the item plays."""
        if item.media_id not in media:
            return 2
        n = media[item.media_id].audio_channels
        if item.first_channel is not None:
            return max(1, min(2, n - item.first_channel))
        return 2 if n == 2 else 1

    stereo = any(sides(i) == 2 for i in items if i.media_id in media)
    if not stereo:
        track = ET.SubElement(audio, "track")
        for item in items:
            _clipitem(track, item, "audio", media, rate, written, counter, 1 + (item.first_channel or 0))
        return
    for channel, pan in ((1, -100), (2, 100)):
        track = ET.SubElement(audio, "track")
        _text(track, "outputchannelindex", channel)
        for item in items:
            first = item.first_channel or 0
            if sides(item) == 1:
                if channel == 1:
                    _clipitem(track, item, "audio", media, rate, written, counter, 1 + first)
            else:
                _clipitem(track, item, "audio", media, rate, written, counter, channel + first, pan)


def drop_frame(rate: Rate) -> bool:
    """Whether the sequence counts in drop-frame timecode: 29.97 and 59.94, the two rates it is
    defined for. Counted non-drop, their timecode runs 3.6 s an hour behind the clock, so a marker's
    timecode would not read as its chapter time."""
    return rate.ntsc and rate.timebase in (30, 60)


def _timecode(parent: ET.Element, rate: Rate) -> None:
    """The sequence's timecode: from zero, drop-frame (`;`, DF) where the rate has it, else NDF."""
    df = drop_frame(rate)
    el = ET.SubElement(parent, "timecode")
    _rate(el, rate)
    _text(el, "string", "00:00:00;00" if df else "00:00:00:00")
    _text(el, "frame", 0)
    _text(el, "displayformat", "DF" if df else "NDF")


def _sequence(
    seq: ExportSequence, index: int, written: set[str], counter: list[int],
    doc_ids: dict[tuple[int, str], str], doc_media: dict[str, Media],
) -> ET.Element:
    el = ET.Element("sequence", id=f"sequence-{index}")
    _text(el, "name", seq.name)
    _text(el, "duration", seq.duration)
    _rate(el, seq.rate)
    media_el = ET.SubElement(el, "media")
    media = {m.id: doc_media[doc_ids[index, m.id]] for m in seq.media}

    video = ET.SubElement(media_el, "video")
    fmt = ET.SubElement(ET.SubElement(video, "format"), "samplecharacteristics")
    _rate(fmt, seq.rate)
    _frame_size(fmt, seq.width, seq.height)
    first = _placed_transitions(seq.video[0], seq.transitions, media) if seq.video and seq.transitions else {}
    dips = {(s + e) // 2 for s, e, _ in first.values()} & {x.frame for x in seq.lights if x.kind == "drop_in"}
    for n, items in enumerate(seq.video):
        if n > 0 and dips:  # a flash into a drop written as a Dip to White needs no white still as well
            items = [i for i in items if not (i.name == WHITE and i.start in dips)]
            if not items:
                continue
        track = ET.SubElement(video, "track")
        placed = first if n == 0 else {}
        for i, item in enumerate(items):
            head = placed[i - 1][2] if i - 1 in placed else 0
            tail = placed[i][2] if i in placed else 0
            _clipitem(track, item, "video", media, seq.rate, written, counter, head=head, tail=tail)
            if i in placed:
                _transitionitem(track, placed[i][0], placed[i][1], seq.rate)

    audio = ET.SubElement(media_el, "audio")
    _audio_outputs(audio)
    for items in seq.audio:
        _audio_tracks(audio, items, media, seq.rate, written, counter)

    _timecode(el, seq.rate)
    for marker in _one_per_frame(seq.markers):
        _marker(el, marker)
    return el


def write_xmeml(sequences: list[ExportSequence]) -> str:
    """One `<sequence>` per item (inside a `<bin>` when more than one). Each file's full
    element appears once per document; later uses are empty `<file id=.../>` references.
    When one path appears in several sequences, the first Media's metadata wins."""
    root = ET.Element("xmeml", version="4")
    parent = root
    if len(sequences) > 1:
        bin_el = ET.SubElement(root, "bin")
        _text(bin_el, "name", "BoothSync Export")
        parent = ET.SubElement(bin_el, "children")
    # Media ids are local to each ExportSequence; renumber by path so one file has one
    # document-wide id and different files never collide.
    by_path: dict[str, Media] = {}
    doc_ids: dict[tuple[int, str], str] = {}
    for i, seq in enumerate(sequences, start=1):
        for m in seq.media:
            if m.path not in by_path:
                by_path[m.path] = m.model_copy(update={"id": f"file-{len(by_path) + 1}"})
            doc_ids[i, m.id] = by_path[m.path].id
    doc_media = {m.id: m for m in by_path.values()}
    written: set[str] = set()
    counter = [0]
    for i, seq in enumerate(sequences, start=1):
        parent.append(_sequence(seq, i, written, counter, doc_ids, doc_media))
    ET.indent(root, space="  ")
    return _HEADER + ET.tostring(root, encoding="unicode") + "\n"
