"""A camera's mic distance: its picture moved back by distance / 343 s in the export (not its sound), the
setting's route, and the measured estimate from lights that follow the music (export/mic_delay.py)."""
from __future__ import annotations

import subprocess
from datetime import datetime

import numpy as np
import pytest
import soundfile as sf

from boothsync.export.mic_delay import estimate_delay
from boothsync.project.models import Camera, ExportSettings, Fps, MediaInfo, Project, ProjectSettings, Recording, SyncResult

from test_api import client, media, new_camera  # noqa: F401
from test_api_analysis import fake, with_master  # noqa: F401
from test_export_full_set import _basic, _rec, _seq, _shot, _sync, _project


def test_the_picture_moves_back_and_the_sound_does_not():
    near = _seq(_basic(), [_shot(100.0, 200.0), _shot(200.0, 400.0)])
    p = _basic()
    p.cameras[0].mic_distance_m = 68.6  # 0.2 s: 5 frames at 25 fps
    far = _seq(p, [_shot(100.0, 200.0), _shot(200.0, 400.0)])
    for a, b in zip(near.video[0], far.video[0]):
        assert (b.start, b.end) == (a.start, a.end) and b.src_in == a.src_in - 5
    assert [i.model_dump() for i in near.audio[1]] == [i.model_dump() for i in far.audio[1]]  # room sound: as it was


def test_a_chapter_join_moves_with_the_picture():
    cam = Camera(id="c1", label="c", recordings=[_rec("r1", [("c1.mp4", 150.0), ("c2.mp4", 150.0)])],
                 mic_distance_m=34.3)  # 0.1 s
    p = _project([cam], {"r1": _sync(0.0)})
    v1 = _seq(p, [_shot(100.0, 400.0)]).video[0]
    second = next(i for i in v1 if i.name == "c2.mp4")
    assert second.start == round((150.1 - 85.0) * 25) and second.src_in == 0


def test_the_route_sets_it(client, media, fake):  # noqa: F811
    pid = with_master(client, media[0], name="Gig")
    cam = new_camera(client, pid, label="GOPRO 1")
    url = f"/api/projects/{pid}/export/cameras/{cam}"
    assert client.patch(url, json={"mic_distance_m": 12.5}).json()["mic_distance_m"] == 12.5
    assert client.patch(url, json={"mic_distance_m": -1}).status_code == 400
    assert client.patch(url, json={"label": "x"}).status_code == 400
    project = client.app.state.services.load(pid)
    assert next(c for c in project.cameras if c.id == cam).mic_distance_m == 12.5


# -- the estimate -------------------------------------------------------------------

FPS = 30
T = 150.0


def _media(path, dur, video=True):
    return MediaInfo(path=str(path), duration_s=dur, width=64 if video else 0, height=36 if video else 0,
                     fps=Fps(num=FPS, den=1), video_codec="h264", bit_depth=8, aspect_label="16:9",
                     color_profile="standard", color_confidence=1.0, has_audio=True, audio_sample_rate=16000,
                     creation_time=None, camera_model=None, is_gopro=False, variable_fps=False)


def _rig(tmp_path, delay: float, lights: bool) -> Project:
    rng = np.random.default_rng(5)
    beats = np.cumsum(rng.uniform(0.3, 0.7, int(T / 0.3)))
    beats = beats[beats < T - 1]
    sr = 16000
    master = np.zeros(int(T * sr))
    burst = rng.standard_normal(800) * np.exp(-np.arange(800) / 150)
    for b in beats:
        i = int(b * sr)
        master[i: i + 800] += burst * 0.5
    sf.write(str(tmp_path / "master.wav"), master.astype(np.float32), sr)
    n = int(T * FPS)
    light = np.full(n, 30.0)
    if lights:
        # frame k shows [k / fps, (k + 1) / fps); the light flashes on the beat, seen `delay` early
        for b in beats - delay:
            k = int(np.floor(b * FPS))
            if 0 <= k < n:
                light[k: k + 2] = 220.0
    else:
        light += rng.uniform(0, 40, n)
    frames = np.repeat(light[:, None], 64 * 36, axis=1).astype(np.uint8)
    video = tmp_path / "proxy.mp4"
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "rawvideo", "-pix_fmt", "gray",
                    "-s", "64x36", "-r", str(FPS), "-i", "-", "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0",
                    "-pix_fmt", "yuv420p", str(video)], input=frames.tobytes(), check=True)
    rec = Recording(id="r", files=[str(video)], media=[_media(video, T)], duration_s=T, proxy_path=str(video))
    return Project(id="p", name="P", created_at=datetime(2026, 1, 1), master_audio=_media(tmp_path / "master.wav", T, False),
                   cameras=[Camera(id="c", label="Cam", recordings=[rec])],
                   sync={"r": SyncResult(offset_s=0.0, drift_ppm=0.0, confidence=1.0, status="ok")},
                   settings=ProjectSettings(fps=Fps(num=FPS, den=1)))


def test_lights_on_the_beat_give_the_delay(tmp_path):
    est = estimate_delay(_rig(tmp_path, 0.06, lights=True), "c", (0.0, T))
    assert est.delay_ms == pytest.approx(60.0, abs=8.0), est
    assert est.distance_m == pytest.approx(0.06 * 343, abs=3.0)
    assert len(est.windows) == 3 and est.reason is None


def test_without_lights_there_is_no_guess(tmp_path):
    est = estimate_delay(_rig(tmp_path, 0.06, lights=False), "c", (0.0, T))
    assert est.delay_ms is None and est.distance_m is None and est.reason


def test_the_route_measures_it(client, media, fake, monkeypatch):  # noqa: F811
    from boothsync.api import export_features
    from boothsync.export.mic_delay import DelayEstimate
    from test_api_analysis import wait_status

    pid = with_master(client, media[0], name="Gig")
    cam = new_camera(client, pid, label="GOPRO 1")
    wait_status(client, pid, "ready")
    asked = []

    def measured(project, camera_id, span):
        asked.append((project.id, camera_id, span))
        return DelayEstimate(camera_id=camera_id, delay_ms=40.0, distance_m=13.7, windows=[], reason=None)

    monkeypatch.setattr(export_features, "estimate_delay", measured)
    url = f"/api/projects/{pid}/export/cameras"
    assert client.get(f"{url}/{cam}/mic-delay").json() == {"camera_id": cam, "delay_ms": 40.0, "distance_m": 13.7, "windows": [], "reason": None}
    music = client.get(f"/api/projects/{pid}/analysis").json()["music_span"]
    assert asked == [(pid, cam, tuple(music))]
    assert client.get(f"{url}/nobody/mic-delay").status_code == 404 and len(asked) == 1


def test_the_route_waits_for_the_music(client, media, fake):  # noqa: F811
    from test_api import new_project

    pid = new_project(client, "No music")
    cam = new_camera(client, pid, label="GOPRO 1")
    r = client.get(f"/api/projects/{pid}/export/cameras/{cam}/mic-delay")
    assert r.status_code == 409 and r.json()["error"] == "no_analysis"
