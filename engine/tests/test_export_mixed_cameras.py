"""Cameras of every size, shape and frame rate in one set: each fills the saved video, unstretched, in time with the sound."""
from __future__ import annotations

import json
import subprocess
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import pytest
from test_export_full_set import _analysis, _project, _shot, _sync

from boothsync.export.full_set import full_set_sequence
from boothsync.export.recipe import Spec
from boothsync.export.render import render_mp4
from boothsync.jobs.failure import JobError
from boothsync.media.probe import probe_file
from boothsync.project.models import Camera, ExportSettings, Fps, Recording

GRAY = 128
CAMERAS = {  # name: (width, height, frame rate, pixels)
    "5.3K": (5312, 2988, "60000/1001", "yuv420p"),
    "4K": (3840, 2160, "30000/1001", "yuv420p10le"),
    "1080p": (1920, 1080, "25", "yuv420p"),
    "720p": (1280, 720, "30", "yuv420p"),
    "4 by 3": (4000, 3000, "30000/1001", "yuv420p"),
    "upright": (1080, 1920, "30", "yuv420p"),
}
CUT_S = 1.0


def _film(folder: Path, name: str, w: int, h: int, rate: str, pix: str, seconds: float) -> Path:
    """Gray with a thin white edge and a white circle in the middle: the edge shows a picture that falls short of the
    frame, the circle one that is stretched."""
    y, x = np.ogrid[:h, :w]
    img = np.where((x - (w - 1) / 2) ** 2 + (y - (h - 1) / 2) ** 2 < (min(w, h) / 5) ** 2, 255, GRAY).astype(np.uint8)
    img[:2] = img[-2:] = img[:, :2] = img[:, -2:] = 255
    still = folder / f"{name}.pgm"
    still.write_bytes(b"P5 %d %d 255\n" % (w, h) + img.tobytes())
    out = folder / f"{name}.mp4"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-loop", "1", "-framerate", rate, "-t", str(seconds), "-i",
                    str(still), "-vf", "scale=out_color_matrix=bt709:out_range=tv", "-colorspace", "bt709",
                    "-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", pix, str(out)], check=True)
    return out


def _set(folder: Path, cams: list[list[tuple[str, tuple[int, int, str, str]]]]):
    """A set that cuts from each camera's clips to the next, with a tone as its master."""
    clips = [c for cam in cams for c in cam]
    long = CUT_S * len(clips) + 2
    with ThreadPoolExecutor(3) as pool:
        paths = list(pool.map(lambda c: _film(folder, c[0], *c[1], long), clips))
    master = folder / "master.wav"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", f"sine=d={long}:r=48000", "-ac", "2", str(master)], check=True)
    cameras, sync, shots, at = [], {}, [], iter(paths)
    for i, cam in enumerate(cams):
        recs = []
        for _ in cam:
            info, rid = probe_file(next(at)), f"r{len(sync)}"
            recs.append(Recording(id=rid, files=[info.path], media=[info], duration_s=info.duration_s))
            t = 1 + CUT_S * len(sync)
            shots.append(_shot(t, t + CUT_S, cam=f"c{i}", rec=rid))
            sync[rid] = _sync(0.0)
        cameras.append(Camera(id=f"c{i}", label=f"CAM {i}", recordings=recs))
    p = _project(cameras, sync)
    p.master_audio = probe_file(master)
    p.settings.fps = Fps(num=30000, den=1001)
    span = (shots[0].start, shots[-1].end)
    return full_set_sequence(p, shots, _analysis(span=span), ExportSettings(lead_s=0, tail_s=0, crossfade_s=0.5, room_fade_s=0.5, picture_fade_s=0.5), (0.0, 0.0))


@pytest.fixture(scope="module")
def mixed(tmp_path_factory):
    return _set(tmp_path_factory.mktemp("mixed"), [[(name, how)] for name, how in CAMERAS.items()])


def _middles(path: Path, seq, w: int, h: int) -> list[np.ndarray]:
    picks = "+".join(f"eq(n\\,{(i.start + i.end) // 2})" for i in seq.video[0])
    raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(path), "-vf", f"select={picks}", "-fps_mode", "passthrough", "-f", "rawvideo",
                          "-pix_fmt", "gray", "-"], capture_output=True, check=True).stdout
    return list(np.frombuffer(raw, np.uint8).reshape(-1, h, w))


def _fills(img: np.ndarray, name: str) -> None:
    h, w = img.shape
    edge = min(img[0].min(), img[-1].min(), img[:, 0].min(), img[:, -1].min())
    # an enlarged white line has a halo about 12 darker beside it; a picture one pixel short would be 0 there
    assert edge > GRAY - 30, f"{name}: black at the edge ({edge})"
    m = h // 60  # past the white line, enlarged at most fourfold
    ys, xs = np.nonzero(img[m:-m, m:-m] > 200)
    wide, tall = np.ptp(xs) + 1, np.ptp(ys) + 1
    assert wide == pytest.approx(tall, rel=0.02), name
    assert (xs.min() + xs.max()) / 2 + m == pytest.approx(w / 2, abs=2), name
    assert (ys.min() + ys.max()) / 2 + m == pytest.approx(h / 2, abs=2), name


@pytest.mark.parametrize("want", [(3840, 2160), (1920, 1080)])
def test_every_camera_fills_the_frame_in_time_with_the_sound(mixed, tmp_path, want):
    res = render_mp4(mixed, tmp_path / "o.mp4", lambda _: None, Spec(*want))
    got = json.loads(subprocess.run(["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(res.path)], capture_output=True, text=True).stdout)["streams"]
    v, a = (next(x for x in got if x["codec_type"] == k) for k in ("video", "audio"))
    assert (v["width"], v["height"], int(v["nb_frames"])) == (*want, mixed.duration)
    assert float(a["duration"]) == pytest.approx(float(v["duration"]), abs=0.034)
    shown = _middles(res.path, mixed, *want)
    assert len(shown) == len(mixed.video[0]) >= len(CAMERAS)
    for img, item in zip(shown, mixed.video[0]):
        _fills(img, item.name)


def test_one_camera_with_two_clip_sizes_fills_with_both(tmp_path):
    seq = _set(tmp_path, [[("big", (3840, 2160, "30", "yuv420p")), ("small", (1280, 720, "30", "yuv420p"))]])
    assert {i.name for i in seq.video[0]} == {"big.mp4", "small.mp4"}
    res = render_mp4(seq, tmp_path / "o.mp4", lambda _: None, Spec(1920, 1080))
    for img, item in zip(_middles(res.path, seq, 1920, 1080), seq.video[0]):
        _fills(img, item.name)


@pytest.mark.parametrize("lost", ["picture", "sound"])
def test_a_missing_recording_stops_the_export_and_is_named(mixed, tmp_path, lost):
    gone = (mixed.video[0][1] if lost == "picture" else mixed.audio[0][0]).media_id
    seq = mixed.model_copy(update={"media": [m.model_copy(update={"path": f"/Volumes/Gone/{Path(m.path).name}"}) if m.id == gone else m for m in mixed.media]})
    name = next(Path(m.path).name for m in seq.media if m.id == gone)
    with pytest.raises(JobError) as exc:
        render_mp4(seq, tmp_path / "o.mp4", lambda _: None)
    assert str(exc.value) == f"Can't find {name}. Connect its drive, then save again."
    assert list(tmp_path.iterdir()) == []
