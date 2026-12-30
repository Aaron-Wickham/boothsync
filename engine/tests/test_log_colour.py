"""Log footage: what cameras write in their files, the makers' curves, and the way back to normal colour."""
from __future__ import annotations

import json
import struct
import subprocess
from pathlib import Path

import numpy as np
import pytest

from boothsync.camera_colour import as_normal, camera_state, preview_is_normal, preview_lut, preview_usable, profile_of
from boothsync.colour_match import Sample, Seen, apply, at_strength, fit_moments, match_one, refine, room_lit, solve, to_lab, tones
from boothsync.export.timeline import Lumetri
from boothsync.looks import LOOKS, apply_look
from boothsync.media.camera_notes import camera_notes, gpmf_text
from boothsync.media.color import detect_color_profile, lut_for, named_log_profile, profile_named
from boothsync.media.log_curves import LOG_PROFILES, compress_gamut, to_linear_light, to_normal
from boothsync.media.probe import probe_file
from boothsync.media.proxy import make_proxy
from boothsync.project.models import Camera, ColourLook, ColourMatch, Project, Recording
from conftest import make_video


# -- the camera's own notes -------------------------------------------------------------------------


def _klv(key: str, text: str) -> bytes:
    data = text.encode() + b"\0"
    return struct.pack(">4sBBH", key.encode(), ord("c"), 1, len(data)) + data + b"\0" * (-len(data) % 4)


def _box(kind: bytes, body: bytes) -> bytes:
    return struct.pack(">I4s", 8 + len(body), kind) + body


def _gopro_file(tmp_path, colour: str, model: str = "HERO13 Black"):
    """An ordinary video with GoPro's notes put in its header, as the camera writes them."""
    p = make_video(tmp_path, "GX010001.MP4", seconds=1.0)
    inner = _klv("MINF", model) + _klv("PTCL", colour)
    gpmf = struct.pack(">4sBBH", b"DEVC", 0, 1, len(inner)) + inner
    raw = p.read_bytes()
    at = raw.index(b"moov") - 4
    size = struct.unpack(">I", raw[at:at + 4])[0]
    moov = raw[at + 8: at + size] + _box(b"udta", _box(b"FIRM", b"H24") + _box(b"GPMF", gpmf))
    p.write_bytes(raw[:at] + raw[at + size:] + _box(b"moov", moov)) if at + size == len(raw) else \
        p.write_bytes(raw[:at] + _box(b"free", raw[at + 8: at + size]) + raw[at + size:] + _box(b"moov", moov))
    return p


@pytest.mark.parametrize(("colour", "model", "profile", "name"), [
    ("LOG", "HERO13 Black", "gp_log", "GP-Log"),
    ("LOG", "MISSION 1", "gp_log2", "GP-Log2"),
    ("FLAT", "HERO12 Black", "standard", None),
    ("NATURAL", "HERO13 Black", "standard", None),
])
def test_gopro_says_how_it_filmed(tmp_path, colour, model, profile, name):
    p = _gopro_file(tmp_path, colour, model)
    assert camera_notes(p).gopro_colour == colour
    m = probe_file(p)
    assert (m.color_profile, m.color_confidence, m.log_profile) == (profile, 1.0, name)


def test_sony_xml_and_apple_log_are_read(tmp_path):
    p = tmp_path / "sony.mp4"
    xml = b'<Group name="CameraUnitMetadataSet"><Item name="CaptureGammaEquation" value="s-log3-cine"/></Group>'
    p.write_bytes(_box(b"ftyp", b"XAVC") + _box(b"meta", b"\0\0\0\0" + _box(b"xml ", xml)))
    assert camera_notes(p).gamma == "s-log3-cine"
    stsd = _box(b"stsd", b"\0" * 8 + b"apcn" + b"com.apple.log.apple-log\0")
    trak = _box(b"trak", _box(b"mdia", _box(b"minf", _box(b"stbl", stsd))))
    q = tmp_path / "iphone.mov"
    q.write_bytes(_box(b"moov", trak))
    assert camera_notes(q).gamma == "Apple Log"


@pytest.mark.parametrize(("items", "beside", "name"), [
    ('<Item name="CaptureGammaEquation" value="s-log3"/><Item name="CaptureColorPrimaries" value="s-gamut3"/>', False, "S-Log3, S-Gamut3"),
    ('<Item name="CaptureGammaEquation" value="s-log3"/><Item name="CaptureColorPrimaries" value="s-gamut3-cine"/>', True, "S-Log3"),
    ('<Item name="CaptureGammaEquation" value="s-log3-cine"/>', True, "S-Log3"),
    ('<Item name="CaptureGammaEquation" value="Canon Log"/>', True, "C-Log"),
    ('<Item name="CaptureGammaEquation" value="rec709"/>', True, None),
])
def test_the_curve_and_its_colours_from_the_notes_in_or_beside_a_clip(tmp_path, items, beside, name):
    p = make_video(tmp_path, "C0001.MP4", seconds=1.0)
    xml = f'<Group name="CameraUnitMetadataSet">{items}</Group>'.encode()
    if beside:
        (tmp_path / "C0001M01.XML").write_bytes(xml)
    else:
        p.write_bytes(p.read_bytes() + _box(b"meta", b"\0\0\0\0" + _box(b"xml ", xml)))
    m = probe_file(p)
    assert (m.log_profile, m.color_confidence) == (name, 1.0)


def test_apple_log_2_is_not_apple_log(tmp_path):
    for says, name in ((b"com.apple.log.apple-log", "Apple Log"), (b"com.apple.log.apple-log-2", "Apple Log 2"), (b"com.apple.log.other", "?")):
        stsd = _box(b"stsd", b"\0" * 8 + b"apcn" + says + b"\0")
        q = tmp_path / f"{len(says)}.mov"
        q.write_bytes(_box(b"moov", _box(b"trak", _box(b"mdia", _box(b"minf", _box(b"stbl", stsd))))))
        assert camera_notes(q).gamma == name


@pytest.mark.parametrize(("tag", "profile"), [
    ("Canon Log 3", "clog3"), ("Canon Log", "clog"), ("N-Log", "nlog"), ("F-Log2 C", "flog2c"), ("F-Log2C", "flog2c"), ("F-Log2", "flog2"),
    ("F-Log", "flog"), ("Apple Log 2", "apple_log2"), ("Blackmagic Film Gen 5", "bmd5"), ("Samsung Log", "samsung_log"), ("L-Log", "llog"),
    ("OM-Log400", "omlog"), ("LogC4", "logc4"), ("ARRI LogC3", "logc3"), ("Log C", "logc3"), ("Log3G10", "log3g10"), ("I-Log", "ilog"),
    ("V-Log L", "vlog"), ("S-Log3 / S-Gamut3", "slog3_sg3"), ("S-Log3 / S-Gamut3.Cine", "slog3"),
])
def test_a_curve_named_in_a_tag(tag, profile):
    name = named_log_profile({"tags": {"gamma": tag}}, {})
    assert name and profile_named(name) == profile


@pytest.mark.parametrize(("dovi", "trc", "profile"), [
    ({"dv_profile": 8, "dv_bl_signal_compatibility_id": 4}, "unknown", "hdr_hlg"),
    ({"dv_profile": 8, "dv_bl_signal_compatibility_id": 1}, "unknown", "hdr_pq"),
    ({"dv_profile": 8, "dv_bl_signal_compatibility_id": 4}, "arib-std-b67", "hdr_hlg"),
])
def test_dolby_vision_plays_as_the_hdr_inside_it(tmp_path, dovi, trc, profile):
    video = {"codec_type": "video", "codec_name": "hevc", "color_transfer": trc,
             "side_data_list": [{"side_data_type": "DOVI configuration record", **dovi}]}
    assert detect_color_profile(tmp_path / "x.mov", {"streams": [video]}) == (profile, 1.0)


def test_a_gopros_serial_number_is_read(tmp_path):
    notes = gpmf_text(_klv("CASN", "C3530000000001") + _klv("MINF", "HERO13 Black"), {b"CASN"})
    assert notes == {"CASN": "C3530000000001"}
    assert camera_notes(_gopro_file(tmp_path, "LOG")).serial is None  # a file that doesn't say


def _pb(field: int, value) -> bytes:
    """One protobuf field: a small number, or text and nested messages."""
    if isinstance(value, int):
        return bytes([field << 3, value])
    return bytes([field << 3 | 2, len(value)]) + value


def _dji_packet(mode: int | None, schema: bytes = b"dvtm_PP-101.proto") -> bytes:
    colour = _pb(4, _pb(1, mode)) if mode is not None else b""
    return _pb(1, _pb(1, _pb(1, schema) + _pb(10, b"DJI OsmoPocket3"))) + _pb(2, _pb(1, b"\x1a\x05video") + colour)


def _dji_file(tmp_path, packet: bytes, wide: bool = False, size: int | None = None):
    """An ordinary video with DJI's `djmd` track put in its header, its one packet at the end of the file."""
    p = make_video(tmp_path, "DJI_0001.MP4", seconds=1.0)
    raw = p.read_bytes()
    at = raw.index(b"moov") - 4
    n = struct.unpack(">I", raw[at:at + 4])[0]

    def moov(where: int) -> bytes:
        stsd = _box(b"stsd", struct.pack(">II", 0, 1) + _box(b"djmd", b"\0" * 6 + b"\0\1"))
        stsz = _box(b"stsz", struct.pack(">IIII", 0, 0, 1, len(packet) if size is None else size))
        stco = _box(b"co64", struct.pack(">IIQ", 0, 1, where)) if wide else _box(b"stco", struct.pack(">III", 0, 1, where))
        trak = _box(b"trak", _box(b"mdia", _box(b"minf", _box(b"stbl", stsd + stsz + stco))))
        return _box(b"moov", raw[at + 8: at + n] + trak)

    # what was there stays where it was; the new header and the packet go after it
    head = raw[:at] + _box(b"free", raw[at + 8: at + n]) + raw[at + n:]
    p.write_bytes(head + moov(len(head) + len(moov(0)) + 8) + _box(b"mdat", packet))
    return p


@pytest.mark.parametrize("wide", [False, True])
@pytest.mark.parametrize(("mode", "says", "profile", "name"), [
    (19, "D-Log M", "dlog_m", "D-Log M"), (2, "D-Log", "dlog", "D-Log"), (None, "normal", "standard", None),
    (1, "D-Cinelike", "standard", None),
])
def test_dji_says_how_it_filmed(tmp_path, mode, says, profile, name, wide):
    p = _dji_file(tmp_path, _dji_packet(mode), wide)
    assert camera_notes(p).dji == says
    m = probe_file(p)
    assert (m.color_profile, m.color_confidence, m.log_profile) == (profile, 1.0, name)


def test_a_dji_mode_we_do_not_know_is_not_guessed(tmp_path):
    assert camera_notes(_dji_file(tmp_path, _dji_packet(42))).dji == "?"
    assert camera_notes(_dji_file(tmp_path, _dji_packet(19, b"dvtm_other.proto"))).dji == "?"  # its numbers may differ
    for broken in (b"\xff" * 40, _dji_packet(19)[:20], b"\x0a"):
        assert camera_notes(_dji_file(tmp_path, broken)).dji == "?"
    assert camera_notes(_dji_file(tmp_path, _dji_packet(19), size=2**31)).dji is not None  # a packet that claims to be huge


def test_broken_and_missing_notes_are_no_notes(tmp_path):
    p = tmp_path / "x.mp4"
    for raw in (b"", b"\0\0\0\1moov", _box(b"moov", _box(b"udta", _box(b"GPMF", b"PTCLc\1\xff\xff"))), b"\xff" * 100):
        p.write_bytes(raw)
        assert camera_notes(p) == camera_notes(tmp_path / "gone.mp4")
    assert gpmf_text(b"PTCL", {b"PTCL"}) == {}


# -- the curves ---------------------------------------------------------------------------------------

# 18 % grey as each maker's document (and the colour-science library's own checks) stores it
GREY = {"slog3": 420 / 1023, "slog2": 0.3395325, "vlog": 0.4233114, "clog3": 0.3433894, "clog2": 0.3982547,
        "dlog": 0.3987646, "dlog2": 0.304985337, "apple_log": 0.4882725, "bmd5": 0.3835616438, "samsung_log": 0.527859}


# File values -> light, from the colour-science library (0.4.7); Blackmagic's and Samsung's from their own tables
AT = [0.1, 0.2, 0.3, 0.5, 0.7, 0.9]
PUBLISHED = {
    "slog3_sg3": [0.001078, 0.018513, 0.060186, 0.415263, 2.56672, 15.60264],
    "clog": [-0.012063, 0.041019, 0.126852, 0.506698, 1.556263, 4.456352],
    "nlog": [-0.003602, 0.023687, 0.097757, 0.488377, 1.91044, 7.473275],
    "flog": [0.000817, 0.017808, 0.05093, 0.241533, 0.966613, 3.724909],
    "flog2": [0.000811, 0.020233, 0.069899, 0.521557, 3.474131, 22.775678],
    "flog2c": [0.000811, 0.020233, 0.069899, 0.521557, 3.474131, 22.775678],
    "apple_log2": [-0.010425, 0.008624, 0.031578, 0.198914, 1.045581, 5.329458],
    "llog": [0.00125, 0.016539, 0.050713, 0.319012, 1.795945, 9.926151],
    "logc3": [0.00134, 0.022557, 0.071731, 0.513383, 3.358989, 21.693486],
    "logc4": [0.002275, 0.061534, 0.234255, 2.204963, 18.946404, 161.167308],
    "log3g10": [0.001487, 0.033555, 0.12308, 1.070716, 8.456153, 66.014821],
}


@pytest.mark.parametrize("profile", PUBLISHED)
def test_a_curve_is_the_published_one(profile):
    assert to_linear_light(profile, np.array(AT), full_range=True) == pytest.approx(PUBLISHED[profile], rel=2e-4, abs=2e-6)


def test_blackmagics_and_samsungs_own_tables():
    y = np.array([0.0924657534, 0.3835616438, 0.5304896250, 0.7302219538, 0.9303398519, 1.0])
    assert to_linear_light("bmd5", y) == pytest.approx([0, 0.18, 1, 10, 100, 222.86], rel=1e-4, abs=1e-6)
    y = np.array([0.125124, 0.206562, 0.527859, 0.708700, 1.0])
    assert to_linear_light("samsung_log", y, full_range=True) == pytest.approx([0, 0.01, 0.18, 0.9, 12.0], abs=1e-6)


def test_the_screens_order_and_names():
    from typing import get_args

    from boothsync.project.models import ColorProfile
    assert set(LOG_PROFILES) <= set(get_args(ColorProfile))
    makers = [p.maker for p in LOG_PROFILES.values()]
    assert makers[-1] is None and makers == sorted(makers, key=makers.index)  # a maker's curves stand together
    assert {k for k, p in LOG_PROFILES.items() if p.tested} == {"gp_log", "dlog_m"}


@pytest.mark.parametrize(("profile", "code"), GREY.items())
def test_middle_grey_comes_back_as_middle_grey(profile, code):
    assert to_linear_light(profile, np.array([code]), full_range=True)[0] == pytest.approx(0.18, abs=2e-4)
    # the same light in a video-range file, as ffmpeg hands it over
    v = (code * 1023 - 64) / 876 if LOG_PROFILES[profile].codes else code
    assert to_linear_light(profile, np.array([v]))[0] == pytest.approx(0.18, abs=2e-4)


def test_gopro_labs_own_check_values():
    lin = to_linear_light("gp_log2", np.array([0.0, 0.542, 0.784, 0.892, 1.0])) / 2 ** 1.8
    assert lin == pytest.approx([0.0, 0.0517, 0.25, 0.5, 1.0], abs=2e-3)


@pytest.mark.parametrize("profile", LOG_PROFILES)
def test_every_curve_rises_and_keeps_greys_grey(profile):
    x = np.repeat(np.linspace(0, 1, 400)[:, None], 3, axis=1)
    y = to_normal(profile, x)
    assert (np.diff(y, axis=0) >= -1e-9).all()
    assert np.ptp(y, axis=1).max() < 2e-3
    assert y[0].max() < 0.03 and y[-1].min() > 0.99
    assert y[int(0.8 * 400)].max() < 0.998  # bright light is rolled off, not clipped


def test_gp_log_looks_the_way_gopros_own_file_does():
    """A few colours measured off GoPro's HERO13 file, within the distance the model is known to have."""
    x = np.array([[8, 8, 8], [16, 16, 16], [24, 24, 24], [14, 12, 12], [12, 12, 14], [20, 22, 20]]) / 32
    want = [[0.10, 0.10, 0.10], [0.37, 0.37, 0.37], [0.75, 0.75, 0.75],
            [0.34, 0.18, 0.20], [0.16, 0.18, 0.33], [0.44, 0.72, 0.42]]
    assert to_normal("gp_log", x) == pytest.approx(np.array(want), abs=0.05)
    assert LOG_PROFILES["gp_log"].approximate  # strong club light is eased in, where GoPro's file cuts it off


@pytest.mark.parametrize("profile", ["gp_log", "dlog_m"])
def test_a_wall_in_club_light_keeps_its_texture(profile):
    """Small differences on a strongly lit wall are still there, and no channel is cut to nothing."""
    for wall in ([0.42, 0.52, 0.80], [0.80, 0.45, 0.60], [0.40, 0.75, 0.60]):
        y = to_normal(profile, np.array(wall) + np.linspace(-0.03, 0.03, 7)[:, None])
        assert y.min() > 1 / 255
        assert (np.diff(y @ [0.2126, 0.7152, 0.0722]) > 1 / 255).all()


@pytest.mark.parametrize("profile", ["gp_log", "dlog_m"])
def test_log_stays_in_range_and_has_no_jumps_under_club_light(profile):
    ramp = np.linspace(0, 1, 512)
    for light in ((0.3, 0.3, 1.0), (1.0, 0.3, 0.3), (0.3, 1.0, 0.3), (1.0, 0.3, 1.0)):
        y = to_normal(profile, ramp[:, None] * np.array(light))
        assert np.isfinite(y).all() and y.min() >= 0 and y.max() <= 1
        assert np.abs(np.diff(y, axis=0)).max() < 0.05


def test_dlog_m_looks_the_way_djis_own_file_does():
    """A few colours measured off DJI's Osmo Pocket 3 file, within the distance the model is known to have."""
    x = np.array([[8, 8, 8], [16, 16, 16], [24, 24, 24], [18, 14, 12], [10, 14, 18], [12, 18, 12], [8, 10, 22], [22, 10, 10]]) / 32
    want = [[0.19, 0.19, 0.19], [0.49, 0.49, 0.49], [0.77, 0.77, 0.77], [0.60, 0.41, 0.30],
            [0.20, 0.43, 0.63], [0.26, 0.58, 0.28], [0.20, 0.22, 0.85], [0.81, 0.18, 0.21]]
    assert to_normal("dlog_m", x) == pytest.approx(np.array(want), abs=0.035)
    assert LOG_PROFILES["dlog_m"].approximate  # until a real D-Log M recording has been looked at


def test_a_colour_outside_the_picture_is_eased_in_not_cut_off():
    lin = np.array([[0.5, -0.05, 0.02], [0.5, -0.02, 0.02], [0.5, 0.5, 0.5], [0.4, 0.3, 0.2]])
    out = compress_gamut(lin)
    assert (out >= 0).all() and out[0, 1] < out[1, 1]  # still two colours
    assert np.allclose(out[2:], lin[2:])  # ordinary colours aren't touched


# -- previews ---------------------------------------------------------------------------------------------


def _log_recording(tmp_path) -> Recording:
    p = make_video(tmp_path, "a.mp4", seconds=1.0)
    m = probe_file(p).model_copy(update={"color_profile": "gp_log", "color_confidence": 1.0})
    return Recording(id="r1", files=[str(p)], media=[m], duration_s=1.0)


def test_a_log_preview_is_made_as_filmed_and_coloured_when_shown(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    rec = _log_recording(tmp_path)
    rec.color_override = "standard"
    rec.proxy_path = str(make_proxy(rec, tmp_path, lambda _f, _m: None))
    assert preview_is_normal(rec)
    rec.color_override = None
    assert profile_of(rec) == "gp_log" and not preview_is_normal(rec)
    made = Path(rec.proxy_path).stat().st_mtime_ns
    make_proxy(rec, tmp_path, lambda _f, _m: None)
    assert Path(rec.proxy_path).stat().st_mtime_ns == made  # the same picture serves
    assert camera_state(Camera(id="c", label="A", recordings=[rec]))["stale"] is False
    grey = np.full((2, 2, 3), 0.5)
    first = as_normal(rec, grey)
    assert preview_lut(rec) and not np.allclose(first, grey)
    rec.color_override = "gp_log2"
    assert preview_usable(rec) and not np.allclose(as_normal(rec, grey), first)


def test_a_preview_with_its_colour_in_it_serves_while_that_is_its_colour(tmp_path, monkeypatch):
    """What every log preview was before: a project from then has nothing made again."""
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    rec = _log_recording(tmp_path)
    rec.proxy_path = str(make_proxy(rec, tmp_path, lambda _f, _m: None))
    side = Path(f"{rec.proxy_path}.json")
    lut = lut_for("gp_log")
    side.write_text(json.dumps({**json.loads(side.read_text()), "lut_path": str(lut), "lut_mtime_ns": lut.stat().st_mtime_ns}))
    made = Path(rec.proxy_path).stat().st_mtime_ns
    make_proxy(rec, tmp_path, lambda _f, _m: None)
    assert Path(rec.proxy_path).stat().st_mtime_ns == made and preview_is_normal(rec) and preview_lut(rec) is None
    rec.color_override = "gp_log2"
    assert preview_lut(rec) is None and not preview_usable(rec)  # another colour can't be taken out
    make_proxy(rec, tmp_path, lambda _f, _m: None)
    assert Path(rec.proxy_path).stat().st_mtime_ns != made and preview_usable(rec)


# -- match and looks -----------------------------------------------------------------------------------------


def _scene(seed: int, n: int = 6000) -> np.ndarray:
    rng = np.random.default_rng(seed)
    return np.clip(rng.beta(1.6, 3.0, (n, 1)) * (0.55 + 0.9 * rng.random((n, 3))), 0, 1)


def test_club_light_moves_brightness_and_only_half_the_white_balance():
    ref = Seen([], [], {float(t): _scene(t) for t in range(4)})
    off = Lumetri(temperature=-12.0, tint=10.0, exposure=-0.4)
    cam = Seen([], [], {t: apply(px, off) for t, px in ref.pixels.items()})
    got = refine(ref, cam, Lumetri(temperature=12.0, tint=-10.0, exposure=0.2))
    assert got is not None and (got.temperature, got.tint) == (6.0, -5.0) and got.exposure > 0.25

    def gap(px):
        return np.linalg.norm(to_lab(px).mean(axis=0) - to_lab(ref.pixels[0.0]).mean(axis=0))

    assert gap(apply(cam.pixels[0.0], got)) < gap(cam.pixels[0.0])
    alone = refine(ref, cam, None)  # nothing neutral to read: brightness and contrast only
    assert alone is not None and alone.temperature == alone.tint == 0 and alone.exposure > 0.05
    assert refine(ref, Seen([], [], {}), None) is None
    bright = apply(np.linspace(0.8, 0.99, 20)[:, None].repeat(3, 1), Lumetri(exposure=1.0))
    assert (np.diff(bright, axis=0) > 0).all() and bright.max() < 1.0  # rolled off, still told apart


def test_a_white_wall_in_room_light_decides_whatever_the_club_light_says():
    """Averages of two cameras that look at different lights must not tint the walls (they turned #014's green)."""
    rng = np.random.default_rng(3)
    wall = np.clip(0.75 + rng.normal(0, 0.03, (90, 160, 1)) + rng.normal(0, 0.01, (90, 160, 3)), 0, 1)
    off = Lumetri(temperature=-15.0, tint=8.0, exposure=0.2)
    lit = [room_lit(wall), room_lit(apply(wall, off))]
    assert lit[0] is not None and lit[1] is not None
    green, red = _scene(1) * [0.2, 1.0, 0.3], _scene(2) * [1.0, 0.2, 0.3]  # what each camera sees in the club
    assert room_lit(green) is None
    ref = Seen([], [Sample(t, *lit[0]) for t in range(3)], {float(t): green for t in range(9, 15)})
    cam = Seen([], [Sample(t, *lit[1]) for t in range(3)], {float(t): red for t in range(9, 15)})
    got = match_one(ref, cam)
    assert got is not None
    fixed = to_lab(apply(apply(wall, off), got).reshape(-1, 3)).mean(axis=0) - to_lab(wall.reshape(-1, 3)).mean(axis=0)
    assert np.abs(fixed).max() < 1.5


def test_a_cream_wall_counts_as_white_only_in_the_new_match():
    lit = np.random.default_rng(4).uniform(0.65, 1.0, (90, 160, 1))
    cream = lit * [0.86, 0.80, 0.66]
    cream[60:] = [0.10, 0.09, 0.08]
    assert room_lit(cream) is None  # a project matched before keeps what it has
    assert room_lit(cream, warm=True) is not None
    assert room_lit(_scene(1) * [0.2, 1.0, 0.3], warm=True) is None


def _club(seed: int, n: int = 4000) -> np.ndarray:
    """Pixels of a dark room under two coloured lamps, some of them near white."""
    rng = np.random.default_rng(seed)
    lamps = np.array([[0.1, 0.2, 1.0], [0.9, 0.15, 0.4], [0.8, 0.8, 0.75]])
    return np.clip(rng.dirichlet([0.5, 0.5, 0.2], n) @ lamps * rng.beta(1.2, 3, (n, 1)) * 1.3, 0, 1)


def test_the_new_match_finds_a_known_difference_and_is_never_worse_than_none():
    want = Lumetri(temperature=-12.0, tint=8.0, exposure=0.5, contrast=0.1)
    cam = Seen([], [], {float(t): _club(t) for t in range(8)})
    ref = Seen([], [], {t: apply(p, want) for t, p in cam.pixels.items()})
    got = fit_moments(ref, cam)
    before = np.mean([np.abs(tones(cam.pixels[t]) - tones(ref.pixels[t])).mean() for t in cam.pixels])
    after = np.mean([np.abs(tones(apply(cam.pixels[t], got)) - tones(ref.pixels[t])).mean() for t in cam.pixels])
    assert after < before * 0.25
    assert got.exposure == pytest.approx(0.5, abs=0.15)
    assert fit_moments(cam, cam) == Lumetri()  # already the same: left alone
    assert fit_moments(Seen([], [], {0.0: _club(0)}), cam) is None  # one moment says too little


def test_a_wall_in_room_light_decides_the_new_matchs_white_balance_too():
    wall = [Sample(float(t), np.zeros(3), 0.0) for t in range(3)]
    blue = [Sample(float(t), np.array([-0.144, 0.02, 0.192]), 0.0) for t in range(3)]
    cam = Seen([], blue, {float(t): _club(t) for t in range(6)})
    ref = Seen([], wall, {float(t): _club(t + 50) for t in range(6)})
    asked = solve(wall, blue)
    got = fit_moments(ref, cam)
    assert abs(asked.temperature) > 5
    assert got == Lumetri() or (got.temperature, got.tint) == (asked.temperature, asked.tint)


def test_match_strength_scales_the_move():
    lum = Lumetri(temperature=10.0, tint=-4.0, exposure=0.5, contrast=0.1)
    assert at_strength(lum, 100) == lum
    assert at_strength(lum, 50) == Lumetri(temperature=5.0, tint=-2.0, exposure=0.25, contrast=0.05)


@pytest.mark.parametrize("name", LOOKS)
def test_looks_leave_black_and_white_alone_and_fade_with_strength(name):
    ends = np.array([[0.0, 0.0, 0.0], [1.0, 1.0, 1.0]])
    assert np.allclose(apply_look(ends, ColourLook(name=name)), ends, atol=1e-6)
    px = _scene(9)
    full, half, none = (apply_look(px, ColourLook(name=name, strength=s)) for s in (100, 50, 0))
    assert np.allclose(none, px)
    if name == "natural":
        assert np.allclose(full, px)
    else:
        assert 0 < np.abs(half - px).mean() < np.abs(full - px).mean()
        ramp = apply_look(np.linspace(0, 1, 200)[:, None].repeat(3, 1), ColourLook(name=name))
        assert (np.diff(ramp, axis=0) > 0).all()


def test_a_project_matched_before_keeps_its_match_until_it_is_turned_on_again():
    old = ColourMatch.model_validate({"on": True, "reference_id": "c1"})
    assert old.version == 1 and "version" not in old.model_dump()
    assert old.turned_on().version == 3 and old.turned_on().reference_id == "c1"


def test_projects_from_before_read_and_save_the_same():
    from datetime import datetime

    p = Project.model_validate({"id": "p", "name": "A", "created_at": datetime(2026, 1, 1).isoformat()})
    out = p.model_dump(mode="json")
    assert "colour_look" not in out and "strength" not in out["colour_match"]
    assert ColourMatch.model_validate({"on": True}).strength == 100


def test_the_saved_table_is_the_maths(tmp_path, monkeypatch):
    """A log colour through ffmpeg's own reading of the .cube is what the formula says."""
    from boothsync.media.color import lut_for

    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path))
    px = np.array([[0.35, 0.3, 0.42], [0.6, 0.55, 0.5], [0.2, 0.25, 0.2], [0.7, 0.4, 0.35]])
    raw = (px * 65535).round().astype("<u2")
    got = subprocess.run(["ffmpeg", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb48le", "-s", "4x1", "-i", "-", "-vf",
                          f"lut3d=file={lut_for('gp_log')}", "-pix_fmt", "rgb48le", "-f", "rawvideo", "-"],
                         input=raw.tobytes(), capture_output=True, check=True).stdout
    assert np.frombuffer(got, "<u2").reshape(4, 3) / 65535 == pytest.approx(to_normal("gp_log", px), abs=0.004)
