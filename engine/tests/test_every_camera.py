"""Files as cameras write them: MXF, AV1, squeezed and half pictures, RAW, and DJI's recordings in parts."""
from __future__ import annotations

import os
import subprocess
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace

import numpy as np
import pytest

from boothsync.export.timeline import Media, Rate
from boothsync.media import ffmpeg, proxy
from boothsync.media.ffmpeg import read_args
from boothsync.media.gopro import collect_media_files, group_recordings, left_out
from boothsync.media.probe import CantUse, _refuse, probe_file
from boothsync.media.proxy import make_proxy
from boothsync.project.models import Fps, Recording

from conftest import make_video
from test_api import client, media  # noqa: F401
from test_api_export_features import _wait
from test_import_problems import _camera, _import


def _ff(*args) -> None:
    subprocess.run(["ffmpeg", "-v", "error", "-y", *map(str, args)], check=True, capture_output=True)


def _frame(path, t=0.5, vf="null") -> np.ndarray:
    size = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", str(path)],
                          capture_output=True, text=True, check=True).stdout.strip().split(",")
    raw = subprocess.run(["ffmpeg", "-v", "error", "-ss", str(t), "-i", str(path), "-frames:v", "1", "-vf", vf, "-f", "rawvideo", "-pix_fmt", "gray", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(int(size[1]), int(size[0])).astype(float)


def _rec(path) -> Recording:
    m = probe_file(path)
    return Recording(id="r1", files=[str(path)], media=[m], duration_s=m.duration_s)


SRC = ["-f", "lavfi", "-i", "testsrc2=s={}:r={}:d=2", "-f", "lavfi", "-i", "sine=d=2:r=48000"]


def _src(size, rate):
    return [a.format(size, rate) if "{}" in a else a for a in SRC]


# -- pixel shape

def test_squeezed_pixels_are_shown_at_their_width(tmp_path):
    p = tmp_path / "hdv.mp4"
    _ff(*_src("1440x1080", 25), "-vf", "setsar=4/3", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", p)
    m = probe_file(p)
    assert (m.width, m.height, m.pixel_aspect, m.aspect_label) == (1920, 1080, "4:3", "16:9") and m.stored_size == (1440, 1080)
    out = make_proxy(_rec(p), tmp_path / "set", lambda f, w: None)
    got = probe_file(out)
    assert (got.width, got.height, got.pixel_aspect) == (960, 540, None)


def test_a_squeezed_clip_without_a_preview_has_a_picture_of_the_right_shape(tmp_path):
    from boothsync.home import _picture, render_thumb

    p = tmp_path / "hdv.mp4"
    _ff(*_src("1440x1080", 25), "-vf", "setsar=4/3", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", p)
    got = probe_file(render_thumb(tmp_path, _picture(_rec(p), tmp_path, 0.5)))
    assert (got.width, got.height) == (640, 360)


def test_square_pixels_say_nothing(tmp_path):
    m = probe_file(make_video(tmp_path, "a.mp4", seconds=0.5))
    assert m.pixel_aspect is None and m.interlaced is None and "pixel_aspect" not in m.model_dump()


def test_an_editor_is_told_the_stored_size_and_its_pixels(tmp_path):
    import xml.etree.ElementTree as ET

    from boothsync.export.xmeml import _file_size

    def says(**kw):
        el = ET.Element("x")
        _file_size(el, Media(id="f", path="/a.mp4", duration=1, height=1080, **kw))
        return {c.tag: c.text for c in el}

    got = says(width=1920, stored_size=(1440, 1080), interlaced="top")
    assert (got["width"], got["pixelaspectratio"], got["fielddominance"]) == ("1440", "HD-(1440x1080)", "upper")
    assert says(width=1920)["pixelaspectratio"] == "square"
    assert "pixelaspectratio" not in says(width=2554, stored_size=(1920, 1080))
    assert says(width=854, stored_size=(720, 1080))["width"] == "720"


# -- half pictures

def test_half_pictures_are_made_whole(tmp_path):
    p = tmp_path / "i.mp4"
    _ff("-f", "lavfi", "-i", "color=black:s=1280x720:r=50:d=2", "-f", "lavfi", "-i", "color=white:s=80x720:r=50:d=2", "-filter_complex",
        "[0][1]overlay=x='mod(n*24,1200)',tinterlace=interleave_top,fieldorder=tff", "-c:v", "libx264", "-preset", "ultrafast", "-flags", "+ilme+ildct", "-qp", "8", p)
    m = probe_file(p)
    assert m.interlaced == "top" and m.fps == Fps(num=25, den=1) and not m.variable_fps
    out = make_proxy(_rec(p), tmp_path / "set", lambda f, w: None)
    assert probe_file(out).interlaced is None and probe_file(out).fps == Fps(num=25, den=1)
    comb = lambda f: np.abs(f[2:-2:2] - (f[1:-3:2] + f[3:-1:2]) / 2).mean()  # noqa: E731  lines unlike both beside them
    assert comb(_frame(out)) < 0.4 * comb(_frame(p))


# -- MXF and AV1

def test_an_mxf_imports_and_waits_for_its_preview(tmp_path):
    from boothsync.api.steps import plays_original

    p = tmp_path / "C0001.MXF"
    _ff(*_src("1920x1080", 25), "-c:v", "mpeg2video", "-pix_fmt", "yuv422p", "-b:v", "20M", "-c:a", "pcm_s16le", p)
    assert collect_media_files([tmp_path]) == [p]
    rec = _rec(p)
    assert rec.media[0].has_audio and rec.media[0].width == 1920
    assert not plays_original(rec.model_copy(update={"media": [rec.media[0].model_copy(update={"video_codec": "h264"})]}))
    assert probe_file(make_proxy(rec, tmp_path / "set", lambda f, w: None)).video_codec == "h264"


def _has(encoder):
    return f" {encoder} " in subprocess.run(["ffmpeg", "-hide_banner", "-encoders"], capture_output=True, text=True).stdout


def _decodes(name):
    return f" {name} " in subprocess.run(["ffmpeg", "-hide_banner", "-decoders"], capture_output=True, text=True).stdout


@pytest.mark.skipif(not _has("libsvtav1"), reason="no AV1 encoder here")
def test_av1_is_read_by_the_macs_own_decoder(tmp_path, monkeypatch):
    monkeypatch.setattr(ffmpeg, "chip_reads_av1", lambda: True)
    p = tmp_path / "a.mp4"
    _ff(*_src("640x360", 30), "-c:v", "libsvtav1", "-preset", "12", "-c:a", "aac", p)
    assert read_args(p) == ["-hwaccel", "videotoolbox"]
    assert read_args(make_video(tmp_path, "h.mp4", seconds=0.5)) == [] and read_args(tmp_path / "gone.mp4") == []


@pytest.mark.skipif(not (_has("libsvtav1") and _decodes("libdav1d")), reason="no AV1 encoder or software decoder here")
def test_av1_on_a_mac_before_m3_is_read_in_software_all_the_way(tmp_path, monkeypatch):
    from boothsync.export.render import item_input
    from boothsync.media.cut_off import can_decode, picture_until
    from boothsync.media.proxy import hw_decodable
    from boothsync.media.view import _frame

    p, h = tmp_path / "a.mp4", make_video(tmp_path, "h.mp4", seconds=0.5)
    _ff(*_src("640x360", 30), "-c:v", "libsvtav1", "-preset", "12", "-c:a", "aac", p)
    monkeypatch.setattr(ffmpeg, "chip_reads_av1", lambda: False)
    monkeypatch.setattr(proxy, "chip_reads_av1", lambda: False)
    asked = []
    real = subprocess.run
    monkeypatch.setattr(subprocess, "run", lambda cmd, *a, **k: (asked.append(cmd), real(cmd, *a, **k))[1])
    assert read_args(p) == [] and ffmpeg.chip_args(p) == []
    assert ffmpeg.chip_args(h) == ["-hwaccel", "videotoolbox"]  # everything else as before
    assert can_decode(p) and picture_until(p) is None and _frame(str(p), 0.0) is not None
    rec = _rec(p)
    assert not hw_decodable(rec)
    assert probe_file(make_proxy(rec, tmp_path / "set", lambda f, w: None)).video_codec == "h264"
    assert not any("-hwaccel" in c for c in asked)
    seq = SimpleNamespace(rate=Rate(timebase=30, ntsc=False))
    assert "-hwaccel" not in item_input(SimpleNamespace(src_in=0), SimpleNamespace(path=str(p)), seq, 10)
    assert "-hwaccel" in item_input(SimpleNamespace(src_in=0), SimpleNamespace(path=str(h)), seq, 10)


def test_what_the_chip_reads_is_asked_once(monkeypatch):
    ffmpeg.chip_reads_av1.cache_clear()
    monkeypatch.setenv("BOOTHSYNC_AV1_IN_SOFTWARE", "1")  # to try what an M1 does on a newer Mac
    assert ffmpeg.chip_reads_av1() is False
    ffmpeg.chip_reads_av1.cache_clear()
    monkeypatch.delenv("BOOTHSYNC_AV1_IN_SOFTWARE")
    assert isinstance(ffmpeg.chip_reads_av1(), bool)


def test_av1_on_a_mac_without_it_says_what_to_do(client, tmp_path, monkeypatch):
    import boothsync.api.services as services

    real = services.probe_file
    monkeypatch.setattr(services, "probe_file", lambda f: real(f).model_copy(update={"video_codec": "av1"}))
    monkeypatch.setattr(services, "can_decode", lambda f: False)
    pid, cam = _camera(client)
    job = _import(client, pid, cam, [make_video(tmp_path, "a.mp4", seconds=1.0)])
    assert job["status"] == "failed" and "a.mp4 is AV1, which this Mac can't play" in str(job)


# -- what can't be used

@pytest.mark.parametrize(("video", "says"), [
    ({"codec_name": "prores_raw"}, "ProRes RAW"), ({}, "can't read"),
    ({"codec_name": "hevc", "side_data_list": [{"dv_profile": 5, "dv_bl_signal_compatibility_id": 0}]}, "Dolby Vision only"),
])
def test_a_picture_that_would_be_wrong_is_refused(video, says):
    with pytest.raises(CantUse, match=says):
        _refuse(video)
    _refuse({"codec_name": "hevc", "side_data_list": [{"dv_profile": 8, "dv_bl_signal_compatibility_id": 4}]})


def test_a_clip_kept_as_frames_is_named_once(tmp_path):
    from boothsync.setfolder import FolderError, sort_folder

    for i in range(20):
        (tmp_path / f"A001_{i:04d}.dng").write_bytes(b"x")
    assert [w for _, w in left_out([tmp_path])] == ["is CinemaDNG RAW. Export it as ProRes from DaVinci Resolve, then add that"]
    make_video(tmp_path, "a.mp4", seconds=1.0)
    assert len(sort_folder(tmp_path)["refused"]) == 1
    (tmp_path / "A000.braw").write_bytes(b"x")
    assert len(sort_folder(tmp_path)["refused"]) == 2
    (tmp_path / "A000.braw").unlink()
    (tmp_path / "a.mp4").unlink()
    with pytest.raises(FolderError, match="CinemaDNG"):
        sort_folder(tmp_path)


# -- DJI's parts

def _dji(tmp_path, m, starts, seconds, sizes, names=None):
    infos = {}
    t0 = datetime(2026, 12, 23, 21, 30, 7, tzinfo=timezone.utc)
    for i, (at, dur, size) in enumerate(zip(starts, seconds, sizes)):
        p = tmp_path / (names[i] if names else f"DJI_20261223{163006 + i * 100}_{i + 1:04d}_D.MP4")
        with open(p, "wb") as f:
            os.truncate(f.fileno(), size)  # as big as it says, with nothing in it
        infos[p] = m.model_copy(update={"path": str(p), "duration_s": dur, "creation_time": t0 + timedelta(seconds=at)})
    return infos


G16 = 17_185_053_488


def _groups(infos):
    return [len(r.files) for r in group_recordings(list(infos), infos)]


def test_djis_parts_are_one_recording(tmp_path):
    m = probe_file(make_video(tmp_path, "x.mp4", seconds=0.5))
    # as #014's Pocket 3 wrote them
    assert _groups(_dji(tmp_path, m, [0, 1663], [1662.464, 1082.248], [G16, 11_000_000_000])) == [2]
    assert _groups(_dji(tmp_path, m, [0, 1663, 3325], [1662.464, 1662.464, 60], [G16, G16, 1000])) == [3]
    old = _dji(tmp_path, m, [0, 600], [600.0, 60], [4_200_000_000, 1000], ["DJI_0007.MP4", "DJI_0008.MP4"])
    assert _groups(old) == [2]


@pytest.mark.parametrize(("starts", "sizes", "names"), [
    ([0, 1680], [G16, 1000], None),  # started again a moment later
    ([0, 1663], [900_000_000, 1000], None),  # stopped by hand, and started at once
    ([0, 1663], [G16, 1000], ["DJI_20261223163006_0001_D.MP4", "DJI_20261223165749_0003_D.MP4"]),  # one is missing
    ([0, 1663], [G16, 1000], ["C0001.MP4", "C0002.MP4"]),  # another camera
])
def test_clips_that_only_follow_each_other_stay_apart(tmp_path, starts, sizes, names):
    m = probe_file(make_video(tmp_path, "x.mp4", seconds=0.5))
    assert _groups(_dji(tmp_path, m, starts, [1662.464, 60], sizes, names)) == [1, 1]


def test_a_later_part_picked_with_ones_the_project_has_is_added(client, tmp_path):
    pid, cam = _camera(client)
    a, b = (make_video(tmp_path, n, seconds=1.0, gopro_tags=True) for n in ("GX010001.MP4", "GX020001.MP4"))
    assert _import(client, pid, cam, [a])["status"] == "done"
    assert _import(client, pid, cam, [a, b])["status"] == "done"
    recs = client.get(f"/api/projects/{pid}").json()["cameras"][0]["recordings"]
    assert sorted(f for r in recs for f in r["files"]) == [str(a), str(b)]


def test_a_chapter_the_project_has_isnt_missing(client, tmp_path):
    pid, cam = _camera(client)
    parts = [make_video(tmp_path, f"GX0{i}0001.MP4", seconds=1.0, gopro_tags=True) for i in (1, 2, 3)]
    assert _import(client, pid, cam, [parts[1]])["status"] == "done"
    assert _import(client, pid, cam, parts)["status"] == "done"
    recs = client.get(f"/api/projects/{pid}").json()["cameras"][0]["recordings"]
    assert len(recs) == 3 and "missing" not in str([r["warnings"] for r in recs])


# -- the Mac's encoder

@pytest.mark.parametrize("words", ["/x.mp4: No such file or directory", "moov atom not found"])
def test_a_missing_file_isnt_blamed_on_the_encoder(tmp_path, monkeypatch, words):
    from boothsync.export import render
    from boothsync.export.timeline import ExportSequence, Rate

    def broken(cmd, *a, **k):
        raise render.RenderFailed(words)

    monkeypatch.setattr(render.OneEncoder, "feed", broken)
    monkeypatch.setattr(render, "_encoders", lambda: " V..... h264_videotoolbox ")
    seq = ExportSequence.model_construct(**{**{k: f.get_default(call_default_factory=True) for k, f in ExportSequence.model_fields.items()},
                                            "name": "s", "rate": Rate(timebase=30, ntsc=False), "width": 640, "height": 360, "duration": 30})
    with pytest.raises(render.RenderFailed):
        render.render_mp4(seq, tmp_path / "o.mp4", lambda i: None)


def test_an_encoder_that_wont_start_is_said_in_words(tmp_path, monkeypatch):
    from boothsync.export import render
    from boothsync.export.timeline import ExportSequence, Rate
    from boothsync.jobs.failure import JobError

    def broken(cmd, *a, **k):
        raise render.EncoderFailed("Error while opening encoder")

    tries = []
    monkeypatch.setattr(render.OneEncoder, "feed", lambda *a, **k: (tries.append(1), broken(*a, **k)))
    monkeypatch.setattr(render, "BUSY_S", (0.0, 0.0))
    monkeypatch.setattr(render, "_encoders", lambda: " V..... h264_videotoolbox ")
    seq = ExportSequence.model_construct(**{**{k: f.get_default(call_default_factory=True) for k, f in ExportSequence.model_fields.items()},
                                            "name": "s", "rate": Rate(timebase=30, ntsc=False), "width": 640, "height": 360, "duration": 30})
    with pytest.raises(JobError, match="video encoder couldn't start"):
        render.render_mp4(seq, tmp_path / "o.mp4", lambda i: None)
    assert len(tries) == 3  # another program may have had it for a moment
