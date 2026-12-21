from __future__ import annotations

import numpy as np
import pytest

from conftest import make_video
from boothsync.media import color
from boothsync.media.color import detect_color_profile, hlg_to_rec709, lut_for, pq_to_rec709, write_cube
from boothsync.media.ffmpeg import run_ffprobe


def _detect(path):
    return detect_color_profile(path, run_ffprobe(path))


def test_hlg_tagged_detected(tmp_path):
    p = make_video(tmp_path, "h.mp4", pix_fmt="yuv420p10le", color_trc="arib-std-b67", seconds=1.0)
    assert _detect(p) == ("hdr_hlg", 1.0)


def test_pq_tagged_detected(tmp_path):
    p = make_video(tmp_path, "q.mp4", pix_fmt="yuv420p10le", color_trc="smpte2084", seconds=1.0)
    assert _detect(p) == ("hdr_pq", 1.0)


def test_flat_lowsat_video_flagged_gp_log(tmp_path):
    p = make_video(tmp_path, "log.mp4", seconds=2.0, vf="eq=contrast=0.4:saturation=0.05")
    profile, conf = _detect(p)
    assert profile == "gp_log"
    assert 0.5 < conf < 0.9


def test_normal_testsrc_is_standard(tmp_path):
    p = make_video(tmp_path, "n.mp4", seconds=2.0)
    assert _detect(p)[0] == "standard"


def test_bt709_tagged_is_standard(tmp_path):
    p = make_video(tmp_path, "b.mp4", seconds=1.0, color_trc="bt709")
    assert _detect(p)[0] == "standard"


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


def test_gplog_lut_missing_returns_none(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path))
    assert lut_for("gp_log") is None
    assert lut_for("standard") is None
    (tmp_path / "luts").mkdir()
    (tmp_path / "luts" / "gplog_to_rec709.cube").write_text("LUT_3D_SIZE 2\n")
    assert lut_for("gp_log") == tmp_path / "luts" / "gplog_to_rec709.cube"


def test_lut_for_hdr_generates_lazily(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path))
    p = lut_for("hdr_hlg")
    assert p == tmp_path / "luts" / "hlg_to_rec709.cube"
    assert p.exists() and p.read_text().startswith("LUT_3D_SIZE 33")
    q = lut_for("hdr_pq")
    assert q is not None and q.name == "pq_to_rec709.cube" and q.exists()
    mtime = p.stat().st_mtime_ns
    assert lut_for("hdr_hlg") == p and p.stat().st_mtime_ns == mtime


def test_module_exports():
    assert callable(color.write_cube)
