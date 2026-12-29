"""A real full-set export through POST /export/premiere, with everything on: real files (a master, two
cameras with sound, one with a proxy), the crowd from the room camera, a loudness target, a sequence per
song and the all-cameras sequence, and posters. A 500 here once came from a caller unpacking the
sequence builder's result by position after a field was added."""
from __future__ import annotations

import shutil
import subprocess
import xml.etree.ElementTree as ET
from datetime import datetime
from fractions import Fraction
from pathlib import Path

import numpy as np
import pytest

from conftest import make_video, make_wav, noise_bursts
from boothsync.api import export as export_api
from boothsync.media.probe import probe_file
from boothsync.project.models import Recording, SyncResult

from test_analysis_effective import bar_t, make_stored
from test_api import client  # noqa: F401
from test_api_analysis import fake, wait_status, with_master  # noqa: F401
from test_api_edit import gen

BARS = 48  # 90 s at 128 BPM: songs split at bar 25, the drop at bar 33


def _set(**kw):
    return make_stored(bars=BARS, unsure_bars=(10, 11), contested_bars=(14, 15), song_bounds=(25,), **kw)


@pytest.fixture(scope="module")
def files(tmp_path_factory):
    d = tmp_path_factory.mktemp("e2e")
    seconds = bar_t(BARS + 1) + 4
    music = noise_bursts(seconds, 48000, seed=11)
    master = make_wav(d, "master.wav", music)
    cams = []
    longer = np.pad(music, (0, int(6.07 * 48000)))  # the second one's sound runs on a frame after its picture
    for n, sound in ((1, music), (2, longer)):
        cams.append(make_video(d, f"cam{n}.mp4", w=320, h=180, seconds=seconds + 6, audio=sound, audio_seconds=len(sound) / 48000))
    proxy = d / "proxies" / "r1.mp4"
    proxy.parent.mkdir()
    shutil.copy(cams[0], proxy)
    return master, cams, proxy


def _add(client, pid, label, path: Path, proxy: Path | None = None) -> str:
    cam = client.post(f"/api/projects/{pid}/cameras", json={"label": label}).json()["id"]
    m = probe_file(path)

    def apply(p):
        c = next(c for c in p.cameras if c.id == cam)
        c.recordings.append(Recording(id=f"r-{label}", files=[m.path], media=[m], duration_s=m.duration_s,
                                      proxy_path=str(proxy) if proxy else None))
        p.sync[f"r-{label}"] = SyncResult(offset_s=-3.0, drift_ppm=0.0, confidence=0.9, status="ok")

    client.app.state.services.mutate(pid, apply)
    return cam


def test_a_full_set_export_with_everything_on(client, fake, files, monkeypatch):
    master, (cam1, cam2), proxy = files
    fake.make = _set
    monkeypatch.setattr(export_api, "now", lambda: datetime(2026, 11, 22, 9, 30))
    pid = with_master(client, master, name="Real")
    wait_status(client, pid, "ready")
    room = _add(client, pid, "Booth", cam1, proxy)
    _add(client, pid, "Wide", cam2)
    r = client.patch(f"/api/projects/{pid}/export/settings", json={
        "room_camera_id": room, "crowd_level": "medium", "loudness": "youtube", "song_sequences": True,
        "multicam_sequence": True, "posters": True})
    assert r.status_code == 200, r.text
    for job in client.app.state.services.video_if_needed(pid):  # the proxy's footage check, before the cuts
        client.app.state.jobs.wait(job.id, 60)
    gen(client, pid)

    r = client.post(f"/api/projects/{pid}/export/premiere")

    assert r.status_code == 200, r.text
    body = r.json()
    root = ET.fromstring(Path(body["path"]).read_text("utf-8"))
    names = [s.findtext("name") for s in root.iter("sequence")]
    assert body["sequences"] == names and len(names) == 4, names  # the set, two songs, all cameras
    assert body["markers"] == {"songs": 2, "drops": 1}
    assert body["loudness"] is not None
    assert all(Path(p).is_file() for p in body["files"].values() if isinstance(p, str))
    posters = [Path(p) for p in body["files"]["posters"]]
    assert len(posters) == 2 and all(p.suffix == ".jpg" and p.stat().st_size > 1000 for p in posters)
    size = subprocess.run(["ffprobe", "-v", "error", "-show_entries", "stream=width,height", "-of", "csv=p=0",
                           str(posters[0])], capture_output=True, text=True).stdout.strip()
    assert size == f"{min(1920, body['sequence']['width'])},{min(1920, body['sequence']['width']) * 9 // 16}"
    assert Path(body["chapters_path"]).is_file()
    assert client.get(f"/api/projects/{pid}/export").json()["done"] is True
    # a camera's file is as long as its picture, in the Premiere file and in the Final Cut one
    frames = {p.name: int(subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", "stream=nb_frames", "-of", "csv=p=0",
                                          str(p)], capture_output=True, text=True).stdout) for p in (cam1, cam2)}
    rate = 30000 / 1001
    assert round(probe_file(cam2).duration_s * rate) == frames[cam2.name] + 1
    said = {f.findtext("name"): int(f.findtext("duration")) for f in root.iter("file") if f.findtext("name") in frames}
    assert said == frames
    r = client.post(f"/api/projects/{pid}/export/fcpxml")
    assert r.status_code == 200, r.text
    assets = {a.get("name"): float(Fraction(a.get("duration").rstrip("s"))) for a in ET.parse(r.json()["path"]).iter("asset")}
    assert {n: round(assets[n] * rate) for n in frames} == frames
