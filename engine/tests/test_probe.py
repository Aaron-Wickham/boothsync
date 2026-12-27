from __future__ import annotations

import numpy as np
import pytest

from conftest import make_video, make_wav, noise_bursts
from boothsync.media.probe import probe_file
from boothsync.project.models import MediaInfo


def test_probe_basic(tmp_path):
    info = probe_file(make_video(tmp_path, "a.mp4"))
    assert info.fps.num == 30000
    assert info.aspect_label == "16:9"
    assert info.has_audio is True
    assert abs(info.duration_s - 3.0) < 0.05
    assert info.video_codec == "h264"
    assert info.bit_depth == 8
    assert info.variable_fps is False
    assert info.color_profile == "standard"
    assert info.is_gopro is False


def test_probe_8x7(tmp_path):
    info = probe_file(make_video(tmp_path, "b.mp4", w=1120, h=980, seconds=1.0))
    assert info.aspect_label == "8:7"


def test_probe_10bit(tmp_path):
    info = probe_file(make_video(tmp_path, "c.mp4", pix_fmt="yuv420p10le", seconds=1.0))
    assert info.bit_depth == 10


def test_probe_no_audio(tmp_path):
    info = probe_file(make_video(tmp_path, "d.mp4", no_audio=True, seconds=1.0))
    assert info.has_audio is False
    assert info.audio_sample_rate is None


def test_probe_wav(tmp_path):
    wav = make_wav(tmp_path, "e.wav", noise_bursts(1.0, 48000, 1))
    info = probe_file(wav)
    assert info.fps is None
    assert info.has_audio is True
    assert info.audio_sample_rate == 48000


@pytest.mark.parametrize("codec,bits", [("pcm_s16le", 16), ("pcm_s24le", 24)])
def test_probe_audio_only_bit_depth(tmp_path, codec, bits):
    wav = make_wav(tmp_path, "g.wav", noise_bursts(1.0, 48000, 1), codec=codec)
    assert probe_file(wav).bit_depth == bits


def test_probe_gopro_and_custom_audio(tmp_path):
    audio = noise_bursts(2.0, 48000, 7)
    info = probe_file(
        make_video(tmp_path, "f.mp4", seconds=2.0, audio=audio, gopro_tags=True)
    )
    assert info.is_gopro is True
    assert info.has_audio is True


def test_probe_gopro_filename_and_unusual_aspect(tmp_path):
    info = probe_file(make_video(tmp_path, "GX010001.MP4", w=320, h=240, seconds=1.0))
    assert info.is_gopro is True
    assert info.aspect_label == "4:3"
    odd = probe_file(make_video(tmp_path, "g.mp4", w=500, h=200, seconds=1.0))
    assert odd.aspect_label == "5:2"


def test_gopro_hero13_aspect(tmp_path):
    from boothsync.media.probe import aspect_label

    assert aspect_label(5312, 2988) == "16:9"
    assert aspect_label(1080, 1920) == "9:16"


def test_run_ffmpeg_progress_and_error(tmp_path):
    import pytest

    from boothsync.media.ffmpeg import FFmpegError, run_ffmpeg

    src = make_video(tmp_path, "p.mp4", seconds=1.0)
    seen: list[float] = []
    run_ffmpeg(["-i", str(src), "-c", "copy", str(tmp_path / "o.mp4")], 1.0, seen.append)
    assert seen and seen[-1] == 1.0
    with pytest.raises(FFmpegError):
        run_ffmpeg(["-i", str(tmp_path / "missing.mp4"), str(tmp_path / "x.mp4")])


def _fake_probe(monkeypatch, streams, fmt=None):
    import boothsync.media.probe as probe

    monkeypatch.setattr(probe, "run_ffprobe", lambda p: {"streams": streams, "format": fmt or {"duration": "1"}})
    monkeypatch.setattr(probe, "colour_facts", lambda p, d: {"color_profile": "standard", "color_confidence": 0.0})
    return probe


def _vs(**kw):
    base = {"codec_type": "video", "codec_name": "h264", "width": 1920, "height": 1080,
            "pix_fmt": "yuv420p", "r_frame_rate": "30/1", "avg_frame_rate": "30/1"}
    base.update(kw)
    return base


def test_bit_depth_from_pix_fmt(monkeypatch, tmp_path):
    for pix, want in [("yuv420p10le", 10), ("p010le", 10), ("yuv420p12le", 12),
                      ("yuv410p", 8), ("yuv420p", 8), ("yuv422p10le", 10)]:
        probe = _fake_probe(monkeypatch, [_vs(pix_fmt=pix)])
        assert probe.probe_file(tmp_path / "a.mp4").bit_depth == want, pix


def test_variable_fps_compares_fractions(monkeypatch, tmp_path):
    cases = [("30/1", "30000/1000", False), ("30000/1001", "30000/1001", False),
             ("30/1", "29/1", True), ("30/1", "0/0", False)]
    for r, a, want in cases:
        probe = _fake_probe(monkeypatch, [_vs(r_frame_rate=r, avg_frame_rate=a)])
        assert probe.probe_file(tmp_path / "a.mp4").variable_fps is want, (r, a)


def test_attached_pic_ignored(monkeypatch, tmp_path):
    cover = _vs(disposition={"attached_pic": 1}, width=500, height=500)
    probe = _fake_probe(monkeypatch, [{"codec_type": "audio", "sample_rate": "44100"}, cover])
    info = probe.probe_file(tmp_path / "a.mp3")
    assert info.fps is None and info.width == 0 and info.video_codec is None
    assert info.has_audio is True


def test_run_ffmpeg_callback_raise_kills_child(tmp_path, monkeypatch):
    import subprocess

    from boothsync.media import ffmpeg as ff

    procs = []
    real_popen = subprocess.Popen

    def spy(*a, **kw):
        p = real_popen(*a, **kw)
        procs.append(p)
        return p

    monkeypatch.setattr(ff.subprocess, "Popen", spy)

    class Boom(Exception):
        pass

    def cb(_f):
        raise Boom()

    with pytest.raises(Boom):
        ff.run_ffmpeg(
            ["-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=3000",
             "-f", "null", "-"],
            3000.0, cb,
        )
    assert len(procs) == 1 and procs[0].poll() is not None


def test_run_ffmpeg_progress_not_duplicated(tmp_path):
    from conftest import make_video
    from boothsync.media.ffmpeg import run_ffmpeg

    src = make_video(tmp_path, "d.mp4", seconds=1.0)
    seen: list[float] = []
    run_ffmpeg(["-i", str(src), "-c", "copy", str(tmp_path / "o2.mp4")], 1.0, seen.append)
    # one callback per progress block, plus the final 1.0; never two identical per block
    assert seen[-1] == 1.0
    pairs = [(a, b) for a, b in zip(seen, seen[1:]) if a == b and a != 1.0]
    assert pairs == []


def test_unknown_duration_does_not_make_the_file_unreadable(monkeypatch, tmp_path):
    # ffprobe writes "N/A" for a length it does not know: float("N/A") raised, and the file was
    # reported unreadable (audit S5). The next known length is used, else 0.
    import boothsync.media.probe as probe

    def fake(fmt_dur, v_dur):
        return lambda path: {
            "streams": [{"codec_type": "video", "codec_name": "h264", "width": 1920, "height": 1080, "r_frame_rate": "30/1",
                         "avg_frame_rate": "30/1", "pix_fmt": "yuv420p", "duration": v_dur}],
            "format": {"duration": fmt_dur},
        }

    monkeypatch.setattr(probe, "colour_facts", lambda path, data: {"color_profile": "standard", "color_confidence": 1.0})
    monkeypatch.setattr(probe, "run_ffprobe", fake("N/A", "12.5"))
    assert probe_file(tmp_path / "a.mp4").duration_s == 12.5
    monkeypatch.setattr(probe, "run_ffprobe", fake("N/A", "N/A"))
    assert probe_file(tmp_path / "a.mp4").duration_s == 0.0
    monkeypatch.setattr(probe, "run_ffprobe", fake("nan", None))
    assert probe_file(tmp_path / "a.mp4").duration_s == 0.0


def test_portrait_phone_clip_reports_its_display_size(tmp_path):
    # a phone held upright stores 640x360 with a 90 degree turn in its metadata: the size
    # everything else uses is the one it is shown at (audit E2)
    import subprocess

    flat = make_video(tmp_path, "flat.mp4", w=640, h=360, seconds=1.0)
    for turn, size, label in ((90, (360, 640), "9:16"), (270, (360, 640), "9:16"), (180, (640, 360), "16:9")):
        out = tmp_path / f"turned{turn}.mp4"
        subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-display_rotation", str(turn),
                        "-i", str(flat), "-c", "copy", str(out)], check=True)
        info = probe_file(out)
        assert (info.width, info.height) == size, turn
        assert info.aspect_label == label
    assert (probe_file(flat).width, probe_file(flat).height) == (640, 360)


def test_rotation_from_the_older_rotate_tag(monkeypatch, tmp_path):
    import boothsync.media.probe as probe

    monkeypatch.setattr(probe, "colour_facts", lambda path, data: {"color_profile": "standard", "color_confidence": 1.0})
    monkeypatch.setattr(probe, "run_ffprobe", lambda path: {
        "streams": [{"codec_type": "video", "codec_name": "h264", "width": 1920, "height": 1080, "r_frame_rate": "30/1",
                     "avg_frame_rate": "30/1", "pix_fmt": "yuv420p", "tags": {"rotate": "90"}}],
        "format": {"duration": "3"}})
    info = probe_file(tmp_path / "a.mov")
    assert (info.width, info.height) == (1080, 1920)


def test_portrait_clip_proxy_is_upright(tmp_path):
    import json
    import subprocess

    from boothsync.media.proxy import make_proxy
    from boothsync.project.models import Recording

    flat = make_video(tmp_path, "flat.mp4", w=640, h=360, seconds=1.0)
    out = tmp_path / "up.mp4"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-display_rotation", "90",
                    "-i", str(flat), "-c", "copy", str(out)], check=True)
    m = probe_file(out)
    proxy = make_proxy(Recording(id="rp", files=[str(out)], media=[m], duration_s=m.duration_s), tmp_path / "proj",
                       lambda f, s: None)
    v = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(proxy)],
                                  capture_output=True, text=True, check=True).stdout)["streams"][0]
    assert v["width"] == 960 and v["height"] > v["width"]  # same shape as the size probe reports
    assert not any("rotation" in sd for sd in v.get("side_data_list") or [])


def test_probe_reports_the_facts_import_shows_in_details(tmp_path):
    info = probe_file(make_video(tmp_path, "d.mp4", seconds=1.0, pix_fmt="yuv420p10le", color_trc="arib-std-b67"))
    assert info.color_transfer == "arib-std-b67"
    assert info.audio_channels == 1  # the test video's tone is mono
    assert info.log_profile is None


def test_probe_leaves_out_facts_the_file_does_not_give(monkeypatch, tmp_path):
    _fake_probe(monkeypatch, [_vs(color_transfer="unknown", color_primaries="reserved")])
    info = probe_file(tmp_path / "x.mp4")
    assert (info.audio_channels, info.color_transfer, info.color_primaries, info.log_profile) == (None, None, None, None)


def test_older_projects_without_the_new_facts_still_load(tmp_path):
    raw = probe_file(make_video(tmp_path, "o.mp4", seconds=1.0)).model_dump()
    for key in ("audio_channels", "color_transfer", "color_primaries", "log_profile"):
        del raw[key]
    assert MediaInfo.model_validate(raw).audio_channels is None
