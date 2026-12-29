"""FCPXML 1.10 writer (DaVinci Resolve, Final Cut Pro) from the same `ExportSequence` the FCP7 writer takes.

- every time is a rational number of seconds on the sequence's frame grid ("1001/30000s" a frame at
  29.97, "1/25s" at 25, "1001/24000s" at 23.976);
- each file is one `asset` (with its `media-rep`); each sequence a `project` in one `event`;
- the timeline is one `gap` the length of the sequence in the spine; every item is a connected
  `asset-clip` on it: V1 on lane 1 (V2 on 2, …), sound on lanes -1, -2, …; a picture item takes only
  the file's picture (`srcEnable="video"`), a sound item only its sound;
- a file whose own clock does not start at 0 (a camera's time-of-day timecode, a recorder's WAV) says so
  on its asset, and every time inside it (a clip's `start`, its keyframes) counts from there;
- Scale and Position become `adjust-transform` (keyed where they are keyed; scale 1 = the file's own
  pixels, so `adjust-conform` is "none"; position in FCP's units, the frame's height = 100), Opacity
  `adjust-blend`, Level `adjust-volume` (dB, keyed);
- markers become `marker`s on the gap (songs as `chapter-marker`s); a camera's colour match, which
  FCPXML has no standard place for, is a `note` on each of its clips, as is a camera filmed in log (its
  colour file is saved beside the export); an HDR file says so (`colorSpaceOverride`).
"""
from __future__ import annotations

import math
import xml.etree.ElementTree as ET
from fractions import Fraction

from boothsync.export.plain_text import for_xml, url_path
from boothsync.export.timeline import ClipItem, ExportSequence, Media, Param, Rate
from boothsync.export.xmeml import drop_frame

VERSION = "1.10"
_HEADER = '<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE fcpxml>\n'


def frame_duration(rate: Rate) -> Fraction:
    return Fraction(1001, rate.timebase * 1000) if rate.ntsc else Fraction(1, rate.timebase)


def rt(frames: int | Fraction, rate: Rate, base: Fraction = Fraction(0)) -> str:
    """`frames` frames (after `base` seconds) as FCPXML rational seconds ("0s", "1001/30000s", "5s")."""
    v = base + Fraction(frames) * frame_duration(rate)
    if v == 0:
        return "0s"
    return f"{v.numerator}s" if v.denominator == 1 else f"{v.numerator}/{v.denominator}s"


def _db(gain: float) -> str:
    return f"{20 * math.log10(gain):.2f}dB" if gain > 1e-5 else "-96dB"


def _param(item: ClipItem, name: str) -> Param | None:
    return next((p for p in item.params if p.name == name), None)


def _keyed(parent: ET.Element, name: str, item: ClipItem, keys: list[tuple[int, str]], rate: Rate, base: Fraction) -> None:
    """A `param` with one keyframe per (sequence frame, value), times in the clip's own (source) time."""
    p = ET.SubElement(parent, "param", name=name)
    anim = ET.SubElement(p, "keyframeAnimation")
    for frame, value in keys:
        ET.SubElement(anim, "keyframe", time=rt(frame - item.start + item.src_in, rate, base), value=value)


def _transform(clip: ET.Element, item: ClipItem, seq: ExportSequence, base: Fraction) -> None:
    scale, pos = _param(item, "scale"), _param(item, "position")
    if scale is None and pos is None:
        return
    unit = 100.0 / seq.height  # FCP's position unit: the frame's height is 100

    def s(v: float) -> str:
        return f"{v / 100:.6g} {v / 100:.6g}"

    def p(pt) -> str:
        x, y = pt or (0.0, 0.0)
        return f"{x * unit:.6g} {-y * unit:.6g}"  # FCP's y runs up

    attrs = {}
    if scale is not None:
        attrs["scale"] = s(scale.value)
    if pos is not None:
        attrs["position"] = p(pos.point)
    el = ET.SubElement(clip, "adjust-transform", attrs)
    if pos is not None and pos.keys:
        _keyed(el, "position", item, [(k.frame, p(k.point)) for k in pos.keys], seq.rate, base)
    if scale is not None and scale.keys:
        _keyed(el, "scale", item, [(k.frame, s(k.value)) for k in scale.keys], seq.rate, base)


def _blend(clip: ET.Element, item: ClipItem, rate: Rate, base: Fraction) -> None:
    op = _param(item, "opacity")
    if op is None:
        return
    el = ET.SubElement(clip, "adjust-blend", amount=f"{op.value / 100:.4g}")
    if op.keys:
        _keyed(el, "amount", item, [(k.frame, f"{k.value / 100:.4g}") for k in op.keys], rate, base)


def _volume(clip: ET.Element, item: ClipItem, rate: Rate, base: Fraction) -> None:
    lv = _param(item, "level")
    if lv is None:
        return
    el = ET.SubElement(clip, "adjust-volume", amount=_db(lv.value))
    if lv.keys:
        _keyed(el, "amount", item, [(k.frame, _db(k.value)) for k in lv.keys], rate, base)


def _colour_note(item: ClipItem) -> str | None:
    lum = item.lumetri
    file = f'"{item.colour_file}.cube"' if item.colour_file else "this camera's color file"
    if item.graded:
        return f"Graded in BoothSync: add {file}, saved beside this export"
    if item.log is not None:
        return f"Filmed flat ({item.log}): add {file}, saved beside this export"
    if lum is None:
        return None
    return (f"Color match (Lumetri): Temperature {lum.temperature:+.1f}, Tint {lum.tint:+.1f}, "
            f"Exposure {lum.exposure:+.2f}. Or add {file}, saved beside this export")


def _clip(parent: ET.Element, item: ClipItem, asset: str, lane: int, kind: str, seq: ExportSequence,
          base: Fraction) -> None:
    attrs = {"ref": asset, "lane": str(lane), "offset": rt(item.start, seq.rate), "name": item.name,
             "start": rt(item.src_in, seq.rate, base), "duration": rt(item.end - item.start, seq.rate),
             "srcEnable": kind}
    if kind == "audio":
        attrs["audioRole"] = "dialogue" if lane == -1 else "effects"
    if not item.enabled:
        attrs["enabled"] = "0"
    clip = ET.SubElement(parent, "asset-clip", attrs)
    note = _colour_note(item) if kind == "video" else None
    if note:
        ET.SubElement(clip, "note").text = note
    if kind == "video":
        ET.SubElement(clip, "adjust-conform", type="none")
        _transform(clip, item, seq, base)
        _blend(clip, item, seq.rate, base)
    else:
        _volume(clip, item, seq.rate, base)
        if item.first_channel is not None:  # one pair of a file with more channels
            n = next(m.audio_channels for m in seq.media if m.id == item.media_id)
            pair = [str(c + 1) for c in range(item.first_channel, min(n, item.first_channel + 2))]
            ET.SubElement(clip, "audio-channel-source", srcCh=", ".join(pair),
                          outCh="L, R" if len(pair) == 2 else "C", role=attrs["audioRole"])


def _format_id(rate: Rate, w: int, h: int, formats: dict) -> str:
    key = (rate.timebase, rate.ntsc, w, h)
    if key not in formats:
        formats[key] = f"r{len(formats) + 1}"
    return formats[key]


def write_fcpxml(sequences: list[ExportSequence], event: str = "BoothSync Export",
                 starts: dict[str, Fraction] | None = None) -> str:
    """`starts`: where each file's own clock starts, in seconds, by path (media/start_time.py); 0 when not given."""
    starts = starts or {}
    root = ET.Element("fcpxml", version=VERSION)
    resources = ET.SubElement(root, "resources")
    formats: dict[tuple, str] = {}
    assets: dict[str, str] = {}
    fmt_els: list[tuple[tuple, str]] = []
    asset_els: list[ET.Element] = []
    n_ids = [0]

    def new_id() -> str:
        n_ids[0] += 1
        return f"a{n_ids[0]}"

    library = ET.Element("library")
    ev = ET.SubElement(library, "event", name=event)
    for seq in sequences:
        fmt = _format_id(seq.rate, seq.width, seq.height, formats)
        media = {m.id: m for m in seq.media}
        uses: dict[str, set[str]] = {}
        for kind, tracks in (("video", seq.video), ("audio", seq.audio)):
            for t in tracks:
                for it in t:
                    uses.setdefault(it.media_id, set()).add(kind)
        for mid in uses:
            m = media.get(mid)
            if m is None:
                raise ValueError(f"unknown media id {mid!r}")
            if m.path not in assets:
                aid = new_id()
                assets[m.path] = aid
                asset_els.append(_asset(aid, m, seq.rate, starts.get(m.path, Fraction(0))))
        project = ET.SubElement(ev, "project", name=seq.name)
        df = drop_frame(seq.rate)
        sq = ET.SubElement(project, "sequence", format=fmt, duration=rt(seq.duration, seq.rate), tcStart="0s",
                           tcFormat="DF" if df else "NDF", audioLayout="stereo", audioRate="48k")
        spine = ET.SubElement(sq, "spine")
        gap = ET.SubElement(spine, "gap", name="BoothSync", offset="0s", start="0s",
                            duration=rt(seq.duration, seq.rate))
        for i, track in enumerate(seq.video):
            for it in sorted(track, key=lambda x: x.start):
                path = media[it.media_id].path
                _clip(gap, it, assets[path], i + 1, "video", seq, starts.get(path, Fraction(0)))
        for i, track in enumerate(seq.audio):
            for it in sorted(track, key=lambda x: x.start):
                path = media[it.media_id].path
                _clip(gap, it, assets[path], -(i + 1), "audio", seq, starts.get(path, Fraction(0)))
        for mk in sorted(seq.markers, key=lambda m: m.frame):
            if not 0 <= mk.frame < max(1, seq.duration):
                continue
            tag = "chapter-marker" if mk.kind == "song" else "marker"
            attrs = {"start": rt(mk.frame, seq.rate), "duration": rt(1, seq.rate), "value": mk.name}
            if mk.comment:
                attrs["note"] = mk.comment
            if tag == "chapter-marker":
                attrs["posterOffset"] = "0s"
            ET.SubElement(gap, tag, attrs)
    for (tb, ntsc, w, h), fid in formats.items():
        rate = Rate(timebase=tb, ntsc=ntsc)
        resources.insert(len(fmt_els), ET.Element("format", id=fid, frameDuration=rt(1, rate), width=str(w),
                                                   height=str(h)))
        fmt_els.append(((tb, ntsc, w, h), fid))
    # asset ids must not clash with the formats' r1, r2...
    for el in asset_els:
        resources.append(el)
    root.append(library)
    for el in root.iter():
        el.text = for_xml(el.text) if el.text else el.text
        for k, v in el.items():
            el.set(k, for_xml(v))
    ET.indent(root, space="  ")
    return _HEADER + ET.tostring(root, encoding="unicode") + "\n"


def _asset(aid: str, m: Media, rate: Rate, base: Fraction) -> ET.Element:
    has_video = bool(m.width and m.height)
    attrs = {"id": aid, "name": m.path.rsplit("/", 1)[-1], "start": rt(0, rate, base), "duration": rt(max(1, m.duration), rate),
             "hasVideo": "1" if has_video else "0", "hasAudio": "1" if m.audio_channels > 0 else "0"}
    if m.audio_channels > 0:
        attrs |= {"audioSources": "1", "audioChannels": str(m.audio_channels), "audioRate": "48000"}
    if m.hdr is not None:  # Apple's own names for the two (Final Cut Pro's FCPXML documentation)
        attrs["colorSpaceOverride"] = {"hlg": "9-18-9 (Rec. 2020 HLG)", "pq": "9-16-9 (Rec. 2020 PQ)"}[m.hdr]
    el = ET.Element("asset", attrs)
    ET.SubElement(el, "media-rep", kind="original-media", src="file://" + url_path(m.path))
    return el
