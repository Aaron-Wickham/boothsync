"""GET /api/projects/{id}/audio: a short PCM WAV of one window, for the sample-accurate audition."""

from __future__ import annotations

import io

import numpy as np
import pytest
import soundfile as sf

from conftest import make_wav, noise_bursts
from boothsync.media.audio_clip import clip_samples
from test_api import all_recs, client, import_and_wait_proxies, media, new_camera, new_project, project  # noqa: F401

SR = 48000


def _wav(r) -> tuple[np.ndarray, int]:
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "audio/wav"
    data, sr = sf.read(io.BytesIO(r.content), dtype="float32", always_2d=True)
    info = sf.info(io.BytesIO(r.content))
    assert info.subtype == "PCM_16"
    return data, sr


def test_clip_samples_exact_length_and_padding(tmp_path):
    audio = np.zeros(4 * SR, dtype=np.float32)
    audio[: SR // 10] = 0.5  # loud block in the first 100 ms
    path = make_wav(tmp_path, "a.wav", audio)
    out = clip_samples(path, -1.0, 1.0, SR)
    assert out.shape[0] == 2 * SR
    assert np.abs(out[: SR - 10]).max() == 0.0  # 1 s of leading silence for the negative start
    assert np.abs(out[SR + 10 : SR + SR // 10 - 10]).min() > 0.4  # then the file from t=0
    tail = clip_samples(path, 3.5, 5.0, SR)  # runs 1 s past the end of the file
    assert tail.shape[0] == int(round(1.5 * SR)) and np.abs(tail[SR // 2 + 10 :]).max() == 0.0
    before = clip_samples(path, -3.0, -1.0, SR)  # entirely before the file
    assert before.shape[0] == 2 * SR and np.abs(before).max() == 0.0


def test_audio_master_and_recording(client, media):  # noqa: F811
    master, clip = media
    pid = new_project(client)
    client.put(f"/api/projects/{pid}/master", json={"path": str(master)})
    data, sr = _wav(client.get(f"/api/projects/{pid}/audio", params={"source": "master", "start": 1.25, "end": 3.25}))
    assert sr == SR and data.shape[0] == 2 * SR
    src = noise_bursts(12, SR, seed=3)[int(1.25 * SR) : int(3.25 * SR)]
    assert np.corrcoef(data[:, 0], src)[0, 1] > 0.99  # it is that window of the master

    neg, _ = _wav(client.get(f"/api/projects/{pid}/audio", params={"source": "master", "start": -0.5, "end": 0.5}))
    assert neg.shape[0] == SR and np.abs(neg[: SR // 2 - 10]).max() == 0.0

    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [clip])
    (rec,) = all_recs(project(client, pid))
    cdata, _ = _wav(client.get(f"/api/projects/{pid}/audio", params={"source": rec["id"], "start": -1, "end": 2}))
    assert cdata.shape[0] == 3 * SR  # recording time; padded before the camera started


def test_audio_rejects_long_and_unknown(client, media):  # noqa: F811
    master, _ = media
    pid = new_project(client)
    client.put(f"/api/projects/{pid}/master", json={"path": str(master)})
    assert client.get(f"/api/projects/{pid}/audio", params={"source": "master", "start": 0, "end": 31}).status_code == 400
    assert client.get(f"/api/projects/{pid}/audio", params={"source": "master", "start": 2, "end": 1}).status_code == 400
    assert client.get(f"/api/projects/{pid}/audio", params={"source": "nope", "start": 0, "end": 1}).status_code == 404
    assert client.get(f"/api/projects/{new_project(client, 'x')}/audio", params={"source": "master", "start": 0, "end": 1}).status_code == 404


@pytest.mark.parametrize("start,end", [(0.0, 30.0)])
def test_audio_allows_thirty_seconds(client, media, start, end):  # noqa: F811
    master, _ = media
    pid = new_project(client)
    client.put(f"/api/projects/{pid}/master", json={"path": str(master)})
    data, _ = _wav(client.get(f"/api/projects/{pid}/audio", params={"source": "master", "start": start, "end": end}))
    assert data.shape[0] == 30 * SR  # 12 s file, padded to the full 30 s
