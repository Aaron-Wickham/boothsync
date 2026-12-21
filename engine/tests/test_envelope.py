"""GET /api/projects/{id}/envelope: onset envelope of a window, max-pooled and normalised."""

from __future__ import annotations

import numpy as np
import pytest

from conftest import make_wav
from boothsync.media.envelope import window_envelope as _we
from test_api import all_recs, client, import_and_wait_proxies, media, new_camera, new_project, project  # noqa: F401


def window_envelope(path, start, end, points):
    return _we(path, start, end, points)[0]

SR = 48000


def _impulses(tmp_path, times, seconds=6.0):
    x = np.zeros(int(seconds * SR), dtype=np.float32)
    for t in times:
        i = int(t * SR)
        x[i : i + 480] = 0.8  # 10 ms loud block
    return make_wav(tmp_path, "imp.wav", x)


def test_impulse_train_peaks_at_impulse_times(tmp_path):
    times = [1.0, 2.0, 3.0, 4.0]
    path = _impulses(tmp_path, times)
    vals = np.array(window_envelope(path, 0.0, 6.0, 600))  # 10 ms per point
    assert vals.shape == (600,) and vals.min() >= 0 and vals.max() <= 1
    near = np.zeros(600, dtype=bool)
    for t in times:
        c = int(t * 100)
        assert vals[c - 2 : c + 3].max() > 0.5  # a peak within 1-2 points of each impulse
        near[c - 4 : c + 5] = True
    assert vals[~near].max() < 0.2  # and nothing elsewhere


def test_normalised_and_silent_window_is_zeros(tmp_path):
    path = _impulses(tmp_path, [1.0, 2.0])
    vals = np.array(window_envelope(path, 0.0, 3.0, 300))
    assert 0.9 <= vals.max() <= 1.0
    silent = np.array(window_envelope(path, 4.0, 5.0, 100))
    assert silent.shape == (100,) and not np.isnan(silent).any() and silent.max() == 0.0
    outside = np.array(window_envelope(path, 10.0, 11.0, 50))
    assert outside.max() == 0.0
    before = np.array(window_envelope(path, -3.0, -1.0, 50))
    assert before.max() == 0.0


def test_negative_start_pads_with_silence(tmp_path):
    path = _impulses(tmp_path, [1.0])
    vals = np.array(window_envelope(path, -1.0, 3.0, 400))  # file t=1.0 is at index 200
    assert vals[:100].max() < 1e-6
    assert abs(int(np.argmax(vals)) - 200) <= 2


def test_more_points_than_samples(tmp_path):
    path = _impulses(tmp_path, [1.0])
    vals = window_envelope(path, 0.5, 1.5, 4000)
    assert len(vals) == 4000 and max(vals) <= 1.0


def test_envelope_endpoint(client, media):  # noqa: F811
    master, clip = media
    pid = new_project(client)
    client.put(f"/api/projects/{pid}/master", json={"path": str(master)})
    r = client.get(f"/api/projects/{pid}/envelope", params={"source": "master", "start": 0, "end": 8, "points": 800})
    assert r.status_code == 200, r.text
    vals = r.json()["values"]
    assert r.json()["peak_abs"] > 0
    assert r.json()["full_peak_abs"] > 0.001
    assert len(vals) == 800 and 0.0 <= min(vals) and max(vals) <= 1.0 and max(vals) > 0.5
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [clip])
    (rec,) = all_recs(project(client, pid))
    r = client.get(f"/api/projects/{pid}/envelope", params={"source": rec["id"], "start": -1, "end": 2, "points": 100})
    assert r.status_code == 200 and len(r.json()["values"]) == 100


@pytest.mark.parametrize("params,code", [
    ({"source": "master", "start": 0, "end": 61, "points": 100}, 400),
    ({"source": "master", "start": 2, "end": 1, "points": 100}, 400),
    ({"source": "master", "start": 0, "end": 1, "points": 1}, 422),
    ({"source": "master", "start": 0, "end": 1, "points": 4001}, 422),
    ({"source": "nope", "start": 0, "end": 1, "points": 100}, 404),
])
def test_envelope_rejects(client, media, params, code):  # noqa: F811
    master, _ = media
    pid = new_project(client)
    client.put(f"/api/projects/{pid}/master", json={"path": str(master)})
    assert client.get(f"/api/projects/{pid}/envelope", params=params).status_code == code


def test_kick_leading_edge_bias_within_15ms(tmp_path):
    """A decaying-sine kick at known times: the envelope's rise starts within 15 ms of the kick
    and its peak lands within 15 ms after, at ~2 ms per point (left-edge convention)."""
    t = np.arange(int(0.25 * SR)) / SR
    kick = (np.sin(2 * np.pi * 60 * t) * np.exp(-t / 0.05)).astype(np.float32) * 0.9
    x = np.zeros(int(4 * SR), dtype=np.float32)
    kick_t = [1.0, 2.5]
    for k in kick_t:
        i = int(k * SR)
        x[i : i + len(kick)] = kick
    path = make_wav(tmp_path, "kick.wav", x)
    start, end, points = 0.5, 3.5, 1500  # 2 ms per point
    vals = np.array(window_envelope(path, start, end, points))
    assert abs(vals.max() - 1.0) < 1e-9
    for k in kick_t:
        c = int((k - start) * points / (end - start))
        seg = vals[c - 20 : c + 40]
        peak_ms = (int(np.argmax(seg)) - 20) * 2.0
        assert -4 <= peak_ms <= 15, peak_ms
        rise = np.flatnonzero(seg > 0.1 * seg.max())[0]
        assert abs((rise - 20) * 2.0) <= 15


def test_noise_only_window_stays_low_and_reports_peak_abs(tmp_path):
    rng = np.random.default_rng(3)
    t = np.arange(int(0.25 * SR)) / SR
    kick = (np.sin(2 * np.pi * 60 * t) * np.exp(-t / 0.05)).astype(np.float32) * 0.9
    x = rng.normal(0, 0.02, int(10 * SR)).astype(np.float32)
    for k in range(1, 9):
        x[k * SR : k * SR + len(kick)] += kick
    path = make_wav(tmp_path, "club.wav", x)
    quiet, quiet_peak, _ = _we(path, 1.5, 1.75, 250)  # between kicks: crowd only
    hit, hit_peak, _ = _we(path, 3.0, 3.25, 250)  # a kick
    assert max(quiet) < 0.3, max(quiet)
    assert abs(max(hit) - 1.0) < 1e-9
    assert quiet_peak < 0.3 * hit_peak
    _, silent_peak, _ = _we(_impulses(tmp_path, [1.0]), 4.0, 4.25, 250)
    assert silent_peak == 0.0 or silent_peak < 1e-6


def test_full_band_peak_sees_audio_the_kick_band_misses(tmp_path):
    # A mic with no bass (hi-hats, vocals, crowd above 1 kHz) at low gain: the kick-band onset
    # is ~0, but there IS camera audio. full_peak_abs (max |sample|, full band) says so; the
    # UI's "No camera audio" notice is driven by it (floor 1e-3 = -60 dBFS; real GoPro gig
    # audio on #012 never went below 0.015 in any 250 ms window).
    rng = np.random.default_rng(4)
    t = np.arange(int(6 * SR)) / SR
    hiss = (0.02 * np.sin(2 * np.pi * 3000 * t) + rng.normal(0, 0.005, len(t))).astype(np.float32)
    path = make_wav(tmp_path, "thin.wav", hiss)
    _, kick_peak, full_peak = _we(path, 2.0, 2.25, 250)
    assert kick_peak < 0.005  # the old (kick-band) test would have called this silence
    assert full_peak > 0.01
    silent = make_wav(tmp_path, "silent.wav", np.zeros(int(6 * SR), np.float32))
    assert _we(silent, 2.0, 2.25, 250)[2] == 0.0
    assert _we(path, 10.0, 11.0, 50)[2] == 0.0  # past the end: silence
