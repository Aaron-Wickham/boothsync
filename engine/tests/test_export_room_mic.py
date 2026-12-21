"""The best room mic (export/room_mic.py): coverage, clipping, rumble and steadiness, and "Auto" picking it."""
from __future__ import annotations

from datetime import datetime

import numpy as np
import pytest
import soundfile as sf

from boothsync.export.full_set import default_room_camera
from boothsync.export.room_mic import _CACHE, best_mic, mic_scores
from boothsync.project.models import Camera, Fps, MediaInfo, Project, ProjectSettings, Recording, SyncResult

SR = 16000
T = 120.0
SPAN = (10.0, 110.0)


def _media(path, dur):
    return MediaInfo(path=str(path), duration_s=dur, width=1920, height=1080, fps=Fps(num=25, den=1),
                     video_codec="h264", bit_depth=8, aspect_label="16:9", color_profile="standard",
                     color_confidence=1.0, has_audio=True, audio_sample_rate=SR, creation_time=None,
                     camera_model=None, is_gopro=False, variable_fps=False)


def _project(tmp_path, signals: dict[str, np.ndarray], master: np.ndarray) -> Project:
    sf.write(str(tmp_path / "master.wav"), master.astype(np.float32), SR)
    cams, sync = [], {}
    for cid, x in signals.items():
        path = tmp_path / f"{cid}.wav"
        sf.write(str(path), np.clip(x, -1, 1).astype(np.float32), SR)
        dur = len(x) / SR
        cams.append(Camera(id=cid, label=cid.upper(), recordings=[Recording(id=f"r{cid}", files=[str(path)],
                                                                             media=[_media(path, dur)], duration_s=dur)]))
        sync[f"r{cid}"] = SyncResult(offset_s=0.0, drift_ppm=0.0, confidence=1.0, status="ok")
    return Project(id="p", name="P", created_at=datetime(2026, 1, 1), master_audio=_media(tmp_path / "master.wav", T),
                   cameras=cams, sync=sync, settings=ProjectSettings(fps=Fps(num=25, den=1)))


@pytest.fixture
def rig(tmp_path):
    _CACHE.clear()
    rng = np.random.default_rng(3)
    n = int(T * SR)
    t = np.arange(n) / SR
    music = 0.3 * rng.standard_normal(n) * (0.6 + 0.4 * np.sin(2 * np.pi * 2 * t) ** 2)
    good = 0.4 * music + 0.02 * rng.standard_normal(n)
    clipped = np.clip(music * 6.0, -1, 1)
    rumble = 0.4 * music + 0.6 * np.sin(2 * np.pi * 12 * t + rng.uniform()) * (1 + np.sin(2 * np.pi * 0.2 * t))
    short = good.copy()
    short[int(40 * SR):] = 0.0  # its mic went quiet after 40 s
    return _project(tmp_path, {"clip": clipped, "wind": rumble, "half": short, "good": good}, music)


def test_each_fault_costs_its_camera_and_auto_picks_the_clean_one(rig):
    scores = {s.camera_id: s for s in mic_scores(rig, SPAN, ["clip", "wind", "half", "good"])}
    assert all(s.measured for s in scores.values())
    good = scores["good"]
    assert good.score == max(s.score for s in scores.values()) and good.why == []
    assert scores["clip"].clipped > 0.01 and any("Clips" in w for w in scores["clip"].why)
    assert scores["wind"].rumble > 0.3 and "Wind or handling rumble" in scores["wind"].why
    assert scores["half"].coverage < 0.6 and any("Sound for" in w for w in scores["half"].why)
    assert best_mic(list(scores.values())) == "good"
    assert default_room_camera(rig, SPAN) == "good"


def test_unreadable_cameras_fall_back_to_the_first_with_sound(rig):
    for cam in rig.cameras:
        for r in cam.recordings:
            r.files = ["/nowhere/x.wav"]
            r.media = [r.media[0].model_copy(update={"path": "/nowhere/x.wav"})]
    _CACHE.clear()
    assert not any(s.measured for s in mic_scores(rig, SPAN, [c.id for c in rig.cameras]))
    assert default_room_camera(rig, SPAN) == "clip"  # the old rule: the first with 15 s handles (none), else the first
