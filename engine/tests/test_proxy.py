from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path

import pytest

import numpy as np

from conftest import make_short_audio_chapters, make_video, onsets
from setcut.media.probe import probe_file
from setcut.media.proxy import PARAMS_VERSION, build_proxy_command, make_proxy, write_concat_list
from setcut.project.models import Recording


def _rec(rid: str, files: list[Path]) -> Recording:
    media = [probe_file(f) for f in files]
    return Recording(
        id=rid,
        files=[str(f) for f in files],
        media=media,
        duration_s=sum(m.duration_s for m in media),
    )


def _noop(frac: float, msg: str) -> None:
    pass


def _probe(path: Path) -> dict:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-show_streams", "-show_format", "-of", "json", str(path)],
        capture_output=True, text=True, check=True,
    ).stdout
    return json.loads(out)


def test_proxy_concats_chapters(tmp_path):
    a = make_video(tmp_path, "a.mp4", seconds=2.0)
    b = make_video(tmp_path, "b.mp4", seconds=2.0)
    proj = tmp_path / "proj"
    out = make_proxy(_rec("r1", [a, b]), proj, _noop)
    assert out == proj / "proxies" / "r1.mp4"
    info = _probe(out)
    v = next(s for s in info["streams"] if s["codec_type"] == "video")
    assert v["width"] == 960 and v["codec_name"] == "h264"
    assert abs(float(info["format"]["duration"]) - 4.0) < 0.1
    assert any(s["codec_type"] == "audio" and s["sample_rate"] == "48000" and s["channels"] == 2
               for s in info["streams"])
    assert not list((proj / "proxies").glob("*.part"))


def test_proxy_8x7_keeps_aspect(tmp_path):
    a = make_video(tmp_path, "a.mp4", w=1120, h=980, seconds=1.0)
    out = make_proxy(_rec("r8", [a]), tmp_path / "proj", _noop)
    v = next(s for s in _probe(out)["streams"] if s["codec_type"] == "video")
    assert (v["width"], v["height"]) == (960, 840)


def test_proxy_command_includes_lut_when_given(tmp_path):
    a = make_video(tmp_path, "a.mp4", seconds=1.0)
    rec = _rec("r", [a])
    lut = tmp_path / "x.cube"
    cmd = build_proxy_command(rec, tmp_path / "o.mp4.part", lut, tmp_path / "l.txt")
    vf = cmd[cmd.index("-vf") + 1]
    assert vf.startswith("lut3d=") and "scale=960:-2" in vf and vf.endswith("format=yuv420p")
    assert "h264_videotoolbox" in cmd
    no = build_proxy_command(rec, tmp_path / "o.mp4.part", None, tmp_path / "l.txt")
    assert "lut3d" not in no[no.index("-vf") + 1]


def test_proxy_keyframe_interval(tmp_path):
    a = make_video(tmp_path, "a.mp4", seconds=6.0)
    out = make_proxy(_rec("rk", [a]), tmp_path / "proj", _noop)
    res = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-skip_frame", "nokey",
         "-show_entries", "frame=pts_time", "-of", "csv=p=0", str(out)],
        capture_output=True, text=True, check=True,
    ).stdout.split()
    ts = [float(x.strip(",")) for x in res if x.strip(",")]
    assert len(ts) >= 8
    gaps = [b - a for a, b in zip(ts, ts[1:])]
    assert max(gaps) <= 0.55, gaps


def test_proxy_skips_when_fresh(tmp_path):
    a = make_video(tmp_path, "a.mp4", seconds=1.0)
    rec = _rec("rf", [a])
    proj = tmp_path / "proj"
    out = make_proxy(rec, proj, _noop)
    mtime = out.stat().st_mtime_ns
    calls: list[float] = []
    assert make_proxy(rec, proj, lambda f, m: calls.append(f)) == out
    assert out.stat().st_mtime_ns == mtime and calls == []
    # touching a source makes it stale -> regenerated
    future = out.stat().st_mtime + 10
    os.utime(a, (future, future))
    make_proxy(rec, proj, _noop)
    assert out.stat().st_mtime_ns != mtime


def test_proxy_no_audio_omits_audio(tmp_path):
    a = make_video(tmp_path, "a.mp4", seconds=1.0, no_audio=True)
    out = make_proxy(_rec("rn", [a]), tmp_path / "proj", _noop)
    assert not any(s["codec_type"] == "audio" for s in _probe(out)["streams"])


def test_proxy_path_with_space_hash_and_quote(tmp_path):
    d = tmp_path / "BACKDRP.FM Assets" / "#012" / "GOPRO 1"
    d.mkdir(parents=True)
    a = make_video(d, "GX01'0021.MP4", seconds=1.0)
    rec = _rec("rq", [a])
    lst = write_concat_list(rec, tmp_path / "l.txt")
    assert "'\\''" in lst.read_text()
    out = make_proxy(rec, tmp_path / "proj", _noop)
    assert abs(float(_probe(out)["format"]["duration"]) - 1.0) < 0.15


def test_proxy_cancel_leaves_no_part_and_no_proxy(tmp_path):
    a = make_video(tmp_path, "a.mp4", seconds=3.0)
    proj = tmp_path / "proj"

    class Cancelled(Exception):
        pass

    def cancel(f, m):
        raise Cancelled()

    with pytest.raises(Cancelled):
        make_proxy(_rec("rc", [a]), proj, cancel)
    assert not (proj / "proxies" / "rc.mp4").exists()
    assert not list((proj / "proxies").glob("*.part"))


def _video_pts(path: Path) -> list[float]:
    out = subprocess.run(
        ["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "frame=pts_time",
         "-of", "csv=p=0", str(path)],
        capture_output=True, text=True, check=True,
    ).stdout.split()
    return [float(x.strip(",")) for x in out if x.strip(",")]


def _audio_on_timeline(path: Path, sr: int = 48000) -> np.ndarray:
    """The file's audio as PCM placed by its own timestamps (t=0 is the file's t=0)."""
    raw = subprocess.run(
        ["ffmpeg", "-v", "error", "-copyts", "-i", str(path), "-map", "0:a:0", "-ac", "1",
         "-ar", str(sr), "-af", "aresample=async=1:min_hard_comp=0.001:first_pts=0",
         "-f", "f32le", "-"],
        capture_output=True, check=True,
    ).stdout
    return np.frombuffer(raw, dtype=np.float32)


def test_proxy_chapter_audio_sits_on_the_video_timeline(tmp_path):
    # Chapter audio (2.9 s) shorter than chapter video (3.003 s): chapter 2's audio must start
    # with chapter 2's first video frame in the proxy, not 0.103 s early.
    a, b = make_short_audio_chapters(tmp_path)
    out = make_proxy(_rec("rch", [a, b]), tmp_path / "proj", _noop)
    pts = _video_pts(out)
    n1 = len(_video_pts(a))  # frames in chapter 1
    clicks = onsets(_audio_on_timeline(out), 48000)
    frame = 1024 / 48000  # one AAC frame
    assert len(clicks) == 2
    assert clicks[0] == pytest.approx(pts[0], abs=frame)
    assert clicks[1] == pytest.approx(pts[n1], abs=frame)


def test_proxy_params_version_bumped_for_chapter_timeline():
    # Version 1 proxies were encoded with chapter audio gaps closed: they must re-encode.
    assert PARAMS_VERSION >= 2
