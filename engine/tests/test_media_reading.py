"""What a file really holds is what is read: sound in its place, no number that isn't one, no program waited on for ever."""
from __future__ import annotations

import os
import subprocess
import sys
import time

import numpy as np
import pytest
import soundfile as sf

from boothsync.analysis.beats import _decode
from boothsync.media import ffmpeg as ff
from boothsync.media.audio_clip import clip_samples
from boothsync.media.color import named_log_profile
from boothsync.media.cut_off import picture_until
from boothsync.media.gopro import collect_media_files
from boothsync.media.probe import probe_file
from boothsync.media.proxy import make_proxy
from boothsync.media.waveform import peaks
from boothsync.project.models import Recording
from boothsync.sync.audio import load_audio

from conftest import _run, make_video, make_wav
from test_api import client, media, new_camera, new_project, project, wait_idle  # noqa: F401


def test_a_program_that_hangs_is_ended():
    began = time.monotonic()
    got = ff.one_shot([sys.executable, "-c", "import time; time.sleep(30)"], timeout=0.5)
    assert time.monotonic() - began < 10
    assert got.returncode != 0 and got.stdout == b"" and b"timed out" in got.stderr


def test_a_program_that_says_something_that_is_not_utf8_does_not_hang(monkeypatch):
    # more than a pipe holds, with a byte in it that no UTF-8 has: read strictly, the reader died and the program waited
    code = "import sys; sys.stderr.buffer.write(b'caf\\xe9 ' * 60000); sys.stderr.flush(); sys.exit(3)"
    popen = subprocess.Popen
    monkeypatch.setattr(ff.subprocess, "Popen", lambda cmd, **kw: popen([sys.executable, "-c", code], **kw))
    with pytest.raises(ff.FFmpegError):
        ff.run_ffmpeg(["-i", "x"], 1.0, lambda *_: None)


@pytest.fixture(scope="module")
def late(tmp_path_factory):
    """A film whose sound (full scale noise) begins 2 s after its picture."""
    d = tmp_path_factory.mktemp("late")
    wav = make_wav(d, "n.wav", np.random.default_rng(1).uniform(-0.9, 0.9, 48000 * 4))
    out = d / "late.mov"
    _run(["-f", "lavfi", "-i", "color=c=gray:s=64x64:r=30:d=6", "-itsoffset", "2", "-i", str(wav), "-map", "0:v", "-map", "1:a",
          "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p", "-c:a", "pcm_s16le", str(out)])
    return out


def test_sound_that_starts_late_is_heard_and_drawn_in_its_place(late):
    x = np.abs(clip_samples(late, 1.0, 4.0, 8000))
    assert x[: 7900].max() < 0.01 and x[8100:].mean() > 0.1
    drawn = np.abs(np.array(peaks(late, 0.0, 4.0, 40))).reshape(-1, 2).max(axis=1)
    assert drawn[:19].max() < 0.02 and drawn[21:].min() > 0.3
    near = np.abs(np.array(peaks(late, 1.0, 1.5, 10)))
    assert near.max() < 0.02


def test_a_sample_that_is_no_number_does_not_spread(tmp_path):
    x = np.random.default_rng(2).uniform(-0.5, 0.5, 48000 * 3).astype(np.float32)
    x[48000], x[60000], x[70000] = np.nan, np.inf, -np.inf
    p = tmp_path / "f.wav"
    sf.write(str(p), x, 48000, subtype="FLOAT")
    for got in (load_audio([p], 48000), _decode(p, 48000)):
        assert np.isfinite(got).all() and got.std() > 0.1


@pytest.mark.parametrize(("tags", "name"), [
    ({"comment": "my vlog camera"}, None),
    ({"genre": "Vlog"}, None),
    ({"keywords": "vlog, dj"}, None),
    ({"com.apple.quicktime.keywords": "V-Log"}, None),
    ({"COMMENT": "V-Log"}, "V-Log"),
    ({"comment-eng": "shot in slog3"}, None),
    ({"com.apple.quicktime.comment": "S-Log3"}, "S-Log3"),
])
def test_the_word_vlog_in_somebodys_own_note_is_no_log_footage(tags, name):
    assert named_log_profile({}, {"tags": tags}) == name


def test_a_camera_whose_clock_runs_ahead_gets_its_preview_made_once(tmp_path):
    a = make_video(tmp_path, "a.mp4", seconds=1.0)
    os.utime(a, (time.time() + 86400 * 30,) * 2)
    rec = Recording(id="r1", files=[str(a)], duration_s=1.0, media=[probe_file(a)])
    out = make_proxy(rec, tmp_path / "p", lambda *_: None)
    made = out.stat().st_mtime_ns
    make_proxy(rec, tmp_path / "p", lambda *_: None)
    assert out.stat().st_mtime_ns == made
    os.utime(a, (time.time() - 100,) * 2)  # really another file
    make_proxy(rec, tmp_path / "p", lambda *_: None)
    assert out.stat().st_mtime_ns != made


def test_a_cut_off_file_with_few_key_frames_says_where_it_stops(tmp_path):
    src = make_video(tmp_path, "s.mp4", seconds=20.0, w=320, h=180)
    p = tmp_path / "c.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-i", str(src), "-c:v", "libx264", "-g", "240", "-keyint_min", "240", "-sc_threshold", "0",
                    "-qp", "18", "-c:a", "copy", "-movflags", "+faststart", str(p)], check=True)
    raw = p.read_bytes()
    p.write_bytes(raw[: int(len(raw) * 0.55)])
    frames = subprocess.run(["ffprobe", "-v", "quiet", "-select_streams", "v", "-show_entries", "frame=pts_time", "-of", "csv=p=0", str(p)],
                            capture_output=True, text=True).stdout.split()
    ends = float(frames[-1].strip(","))
    assert abs(picture_until(p) - ends) < 0.6


@pytest.mark.parametrize("way", ["PRIVATE/M4ROOT/CLIP", "private/avchd/bdmv/stream", "CONTENTS/CLIPS001", "XDROOT/Clip", "DCIM/100MEDIA"])
def test_a_whole_card_is_searched_where_its_camera_keeps_clips(tmp_path, way):
    folder = tmp_path / "card" / way
    folder.mkdir(parents=True)
    for n in ("C0002.MP4", "C0001.MP4", "C0001M01.XML"):
        (folder / n).write_bytes(b"x")
    (tmp_path / "card" / "PRIVATE" / "M4ROOT" / "THMBNL").mkdir(parents=True, exist_ok=True)
    assert [p.name for p in collect_media_files([tmp_path / "card"])] == ["C0001.MP4", "C0002.MP4"]
    top = tmp_path / "card" / way.split("/")[0]
    assert [p.name for p in collect_media_files([top])] == ["C0001.MP4", "C0002.MP4"]


def test_a_file_with_sound_only_is_no_camera(client, tmp_path):
    p = tmp_path / "sound.mp4"
    _run(["-f", "lavfi", "-i", "sine=d=2", "-c:a", "aac", str(p)])
    pid = new_project(client)
    cam = new_camera(client, pid)
    client.post(f"/api/projects/{pid}/cameras/{cam}/files", json={"paths": [str(p)]})
    wait_idle(client, pid)
    job = next(j for j in client.app.state.jobs.list(pid) if j.kind == "import")
    assert job.status == "failed" and "has sound and no picture" in job.error
    assert project(client, pid)["cameras"][0]["recordings"] == []


def test_a_picture_that_stops_before_its_sound_is_said(client, tmp_path):
    p = make_video(tmp_path, "on.mp4", seconds=3.0, audio_seconds=9.0)
    pid = new_project(client)
    cam = new_camera(client, pid)
    client.post(f"/api/projects/{pid}/cameras/{cam}/files", json={"paths": [str(p)]})
    wait_idle(client, pid)
    said = project(client, pid)["cameras"][0]["recordings"][0]["warnings"]
    assert any("on.mp4's picture stops at about 0:03" in w for w in said)


@pytest.mark.parametrize("what", ["audio?source=master&start=nan&end=3", "audio?source=master&start=0&end=nan", "audio?source=master&start=1e308&end=inf",
                                  "envelope?source=master&start=nan&end=2&points=20", "waveform?source=master&start=0&end=inf",
                                  "waveform?source=master&start=nan&end=2"])
def test_times_that_are_no_time_are_refused(client, media, what):
    pid = new_project(client)
    client.put(f"/api/projects/{pid}/master", json={"path": str(media[0])})
    assert client.get(f"/api/projects/{pid}/{what}").status_code == 422
