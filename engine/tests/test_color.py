from __future__ import annotations

import numpy as np
import pytest

from conftest import make_video
from boothsync.media import color
from boothsync.media.color import (
    apply_cube, colour_facts, converter, detect_color_profile, hlg_to_rec709, lut_for, named_log_profile, pq_to_rec709, read_cube, write_cube,
)
from boothsync.media.log_curves import LOG_PROFILES
from boothsync.media.ffmpeg import run_ffprobe


def _detect(path):
    return detect_color_profile(path, run_ffprobe(path))


def test_hlg_tagged_detected(tmp_path):
    p = make_video(tmp_path, "h.mp4", pix_fmt="yuv420p10le", color_trc="arib-std-b67", seconds=1.0)
    assert _detect(p) == ("hdr_hlg", 1.0)


def test_pq_tagged_detected(tmp_path):
    p = make_video(tmp_path, "q.mp4", pix_fmt="yuv420p10le", color_trc="smpte2084", seconds=1.0)
    assert _detect(p) == ("hdr_pq", 1.0)


def test_a_flat_grey_picture_is_probably_log(tmp_path):
    p = make_video(tmp_path, "log.mp4", seconds=2.0, vf="eq=contrast=0.4:saturation=0.05")
    profile, conf = _detect(p)
    assert profile == "log"  # whose, the picture can't say
    assert 0.5 < conf < 0.9
    streams = run_ffprobe(p)
    streams["format"]["tags"] = {"encoder": "DJI OsmoPocket3"}
    assert detect_color_profile(p, streams)[0] == "dlog_m"
    streams["format"]["tags"] = {"encoder": "GoPro H.265 encoder"}
    assert detect_color_profile(p, streams)[0] == "gp_log"


def test_normal_testsrc_is_standard(tmp_path):
    p = make_video(tmp_path, "n.mp4", seconds=2.0)
    assert _detect(p)[0] == "standard"


def test_bt709_tagged_is_standard(tmp_path):
    p = make_video(tmp_path, "b.mp4", seconds=1.0, color_trc="bt709")
    assert _detect(p)[0] == "standard"


def test_what_a_file_settles_and_what_it_does_not(tmp_path):
    p = make_video(tmp_path, "x.mp4", seconds=1.0)
    data = run_ffprobe(p)
    video = next(s for s in data["streams"] if s["codec_type"] == "video")
    video.update(color_space="bt709", color_transfer="bt709", color_primaries="bt709")
    facts = colour_facts(p, data)
    assert facts["color_profile"] == facts["color_ask"] == "standard"  # log files often say Rec.709 too
    data["format"]["tags"] = {"com.apple.quicktime.make": "Apple", "com.apple.quicktime.model": "iPhone"}
    assert colour_facts(p, data)["color_ask"] is None  # it would have said Apple Log
    video["color_primaries"] = "bt2020"
    assert (colour_facts(p, data)["color_profile"], colour_facts(p, data)["color_ask"]) == ("sdr_2020", None)
    video["color_primaries"] = "smpte432"
    assert colour_facts(p, data)["color_profile"] == "sdr_p3"
    video.pop("color_space")
    assert colour_facts(p, data)["color_space"] == "untagged"
    data["format"]["tags"] = {}
    video["codec_name"] = "mjpeg"
    assert colour_facts(p, data)["color_ask"] is None
    video["color_transfer"] = "arib-std-b67"
    assert (colour_facts(p, data)["color_profile"], colour_facts(p, data)["color_ask"]) == ("hdr_hlg", None)


def test_audio_only_is_standard():
    streams = {"streams": [{"codec_type": "audio"}], "format": {}}
    assert detect_color_profile(None, streams) == ("standard", 0.0)  # type: ignore[arg-type]


def test_hlg_lut_maps_black_to_black_and_ref_white_near_white():
    assert np.allclose(hlg_to_rec709(np.zeros((1, 3))), 0.0, atol=1e-3)
    white = hlg_to_rec709(np.full((1, 3), 0.75))[0]
    assert np.all((white > 0.85) & (white <= 1.0))
    pq_white = pq_to_rec709(np.full((1, 3), 0.58))[0]  # ~203 nits
    assert np.all((pq_white > 0.85) & (pq_white <= 1.0))
    assert np.allclose(pq_to_rec709(np.zeros((1, 3))), 0.0, atol=1e-3)


def test_write_cube_header_and_size(tmp_path):
    out = tmp_path / "x.cube"
    write_cube(out, lambda rgb: rgb, 33)
    lines = out.read_text().splitlines()
    assert lines[0] == "LUT_3D_SIZE 33"
    assert len(lines[1:]) == 33**3
    assert lines[1] == "0.000000 0.000000 0.000000"
    assert lines[2].startswith("0.031250")  # red varies fastest
    assert lines[-1] == "1.000000 1.000000 1.000000"


def test_log_footage_gets_a_made_cube_or_the_users_own(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path))
    assert lut_for("standard") is None
    made = lut_for("gp_log")
    assert made is not None and made.name == f"gp_log-v{LOG_PROFILES["gp_log"].version}.cube" and made.parent == tmp_path / "luts"
    assert lut_for("gp_log", full_range=True) == made  # its curve is over the file's own range
    assert lut_for("slog3", full_range=True) != lut_for("slog3")
    own = tmp_path / "luts" / "gplog_to_rec709.cube"
    own.write_text("LUT_3D_SIZE 2\n")  # broken: not used
    assert lut_for("gp_log") == made
    write_cube(own, lambda x: 1 - x, 2)
    assert lut_for("gp_log") == own
    assert np.allclose(converter("gp_log")(np.array([[0.25, 0.5, 1.0]])), [[0.75, 0.5, 0.0]])


def test_read_cube_refuses_what_it_cannot_use(tmp_path):
    p = tmp_path / "x.cube"
    write_cube(p, lambda x: x ** 2, 17)
    got = apply_cube(read_cube(p), np.array([[0.5, 0.25, 0.75]]))
    assert np.allclose(got, [[0.25, 0.0625, 0.5625]], atol=1e-3)  # red varies fastest in the file
    for text in ("", "LUT_1D_SIZE 2\n0 0 0\n1 1 1\n", "LUT_3D_SIZE 2\n0 0 0\n", "LUT_3D_SIZE 2\n" + "0 0 0\n" * 7 + "0 nan 0\n",
                 "LUT_3D_SIZE 2\nDOMAIN_MAX 2 2 2\n" + "0 0 0\n" * 8):
        p.write_text(text)
        with pytest.raises(ValueError):
            read_cube(p)


def test_lut_for_hdr_generates_lazily(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path))
    p = lut_for("hdr_hlg")
    assert p == tmp_path / "luts" / "hlg_to_rec709.cube"
    assert p.exists() and p.read_text().startswith("LUT_3D_SIZE 33")
    q = lut_for("hdr_pq")
    assert q is not None and q.name == "pq_to_rec709-v2.cube" and q.read_text().startswith("LUT_3D_SIZE 65")
    mtime = p.stat().st_mtime_ns
    assert lut_for("hdr_hlg") == p and p.stat().st_mtime_ns == mtime


def test_module_exports():
    assert callable(color.write_cube)


@pytest.mark.parametrize(
    ("video", "fmt", "name"),
    [
        ({"tags": {"comment": "GP-Log"}}, {}, "GP-Log"),
        ({}, {"tags": {"com.dji.color_mode": "D-Log M"}}, "D-Log M"),
        ({"tags": {"comment": "D-Log2"}}, {}, "D-Log 2"),
        ({}, {"tags": {"color": "dlog"}}, "D-Log"),
        ({}, {"tags": {"gamma": "s-log3-cine"}}, "S-Log3"),
        ({}, {"tags": {"gamma": "Canon Log 3"}}, "C-Log3"),
        ({}, {"tags": {"profile": "Apple Log"}}, "Apple Log"),
        ({"color_transfer": "log316"}, {}, "Log"),
        # an ordinary file, a word that only contains the letters, and names people type
        ({"color_transfer": "bt709", "tags": {"handler_name": "GoPro H.265"}}, {"tags": {"encoder": "DJI OsmoPocket3"}}, None),
        ({}, {"tags": {"comment": "catalogue vlogger"}}, None),
        ({}, {"tags": {"title": "My V-Log test"}}, None),
    ],
)
def test_named_log_profile(video, fmt, name):
    assert named_log_profile(video, fmt) == name
