from __future__ import annotations

import json
import subprocess
import threading
import time
from pathlib import Path

import numpy as np
import pytest
from fastapi.testclient import TestClient

from conftest import TEST_HOSTS, make_video, make_wav, noise_bursts
from boothsync.app import create_app
from boothsync.media.waveform import peaks, peaks_with_bands

TIMEOUT_S = 90.0


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    with TestClient(create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)) as c:
        yield c


@pytest.fixture
def media(tmp_path):
    """A 12 s master and a 3 s clip that is master[2:5]."""
    master_audio = noise_bursts(12, 48000, seed=3)
    master = make_wav(tmp_path, "master.wav", master_audio)
    clip = make_video(tmp_path, "clip.mp4", seconds=3.0, audio=master_audio[2 * 48000 : 5 * 48000])
    return master, clip


def wait_for(pred, what: str, timeout: float = TIMEOUT_S):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        value = pred()
        if value:
            return value
        time.sleep(0.1)
    raise AssertionError(f"timed out waiting for {what}")


def new_project(client, name="Gig") -> str:
    r = client.post("/api/projects", json={"name": name})
    assert r.status_code == 200, r.text
    return r.json()["id"]


def new_camera(client, pid, **body) -> str:
    r = client.post(f"/api/projects/{pid}/cameras", json=body)
    assert r.status_code == 200, r.text
    return r.json()["id"]


def project(client, pid) -> dict:
    r = client.get(f"/api/projects/{pid}")
    assert r.status_code == 200, r.text
    return r.json()


def all_recs(p: dict) -> list[dict]:
    return [r for c in p["cameras"] for r in c["recordings"]]


def import_and_wait_proxies(client, pid, cam, paths):
    r = client.post(f"/api/projects/{pid}/cameras/{cam}/files", json={"paths": [str(p) for p in paths]})
    assert r.status_code == 200, r.text
    assert r.json()["kind"] == "import"
    wait_for(lambda: (recs := all_recs(project(client, pid))) and all(x["proxy_path"] for x in recs), "proxies")
    # and the footage check each finished proxy queues: a proxy job reads done a moment before its done
    # callback queues that check, and the check, once it lands, changes what an edit is made from
    wait_for(lambda: client.app.state.jobs.settled(pid, ("import", "proxy", "video")), "footage checks")


def wait_idle(client, pid, what="jobs"):
    """Every job of the project terminal and their done callbacks run (whatever they queue is queued
    and finished too): "every job reads done" alone can be seen just before a follow-up is queued."""
    wait_for(lambda: client.app.state.jobs.settled(pid), what)


def test_create_and_list_project(client, tmp_path):
    pid = new_project(client)
    listed = client.get("/api/projects").json()
    assert [(p["id"], p["name"], p["camera_count"], p["offline"]) for p in listed] == [(pid, "Gig", 0, False)]
    p = project(client, pid)
    assert p["name"] == "Gig" and p["cameras"] == []
    assert (tmp_path / "projects" / "Gig" / "project.json").is_file()
    custom = client.post("/api/projects", json={"name": "B", "folder": str(tmp_path / "drive")}).json()
    assert (tmp_path / "drive" / "B" / "project.json").is_file()
    assert {p["id"] for p in client.get("/api/projects").json()} == {pid, custom["id"]}


def test_create_in_a_project_folder_is_409(client, tmp_path):
    r = client.post("/api/projects", json={"name": "Gig", "folder": str(tmp_path / "drive")})
    assert r.status_code == 200
    existing = tmp_path / "drive" / "Gig"
    before = (existing / "project.json").read_text()
    for folder, name in ((existing, "New"), (tmp_path / "drive", "Gig")):
        r = client.post("/api/projects", json={"name": name, "folder": str(folder)})
        assert r.status_code == 409 and r.json()["error"] == "project_exists"
    assert (existing / "project.json").read_text() == before
    assert len(client.get("/api/projects").json()) == 1


def test_unknown_ids_are_404_json(client, media):
    pid = new_project(client)
    for method, url, body in [
        ("get", "/api/projects/nope", None),
        ("get", "/api/projects/nope/jobs", None),
        ("patch", f"/api/projects/{pid}/cameras/nope", {"label": "x"}),
        ("delete", f"/api/projects/{pid}/cameras/nope", None),
        ("delete", f"/api/projects/{pid}/recordings/nope", None),
        ("post", f"/api/projects/{pid}/recordings/nope/process", None),
        ("post", f"/api/projects/{pid}/cameras/nope/files", {"paths": [str(media[1])]}),
        ("get", f"/api/projects/{pid}/proxies/nope", None),
        ("post", f"/api/projects/{pid}/sync/nope/nudge", {"delta_s": 0.1}),
        ("put", f"/api/projects/{pid}/sync/nope", {"offset_s": 1.0}),
        ("get", f"/api/projects/{pid}/waveform?source=nope&start=0&end=1", None),
    ]:
        r = client.request(method, url, json=body)
        assert r.status_code == 404, (method, url, r.text)
        assert r.json()["error"] == "not_found", (method, url)


def test_camera_crud_and_default_labels(client):
    pid = new_project(client)
    a = client.post(f"/api/projects/{pid}/cameras").json()
    b = client.post(f"/api/projects/{pid}/cameras", json={}).json()
    c = client.post(f"/api/projects/{pid}/cameras", json={"label": "Wide"}).json()
    assert (a["label"], b["label"], c["label"]) == ("Cam 1", "Cam 2", "Wide")
    r = client.patch(f"/api/projects/{pid}/cameras/{a['id']}", json={"role": "wide", "motion": "mobile"})
    assert r.status_code == 200 and (r.json()["role"], r.json()["motion"], r.json()["label"]) == ("wide", "mobile", "Cam 1")
    assert client.delete(f"/api/projects/{pid}/cameras/{b['id']}").status_code == 200
    assert [x["label"] for x in project(client, pid)["cameras"]] == ["Cam 1", "Wide"]


def test_settings_fps_derived_not_persisted(client, media, tmp_path):
    pid = new_project(client)
    assert project(client, pid)["settings"]["fps"] == {"num": 30, "den": 1}  # no media yet
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [media[1]])
    assert project(client, pid)["settings"]["fps"] == {"num": 30000, "den": 1001}
    stored = json.loads((client.app.state.store.project_dir(pid) / "project.json").read_text())
    assert stored["settings"]["fps"] is None
    r = client.patch(f"/api/projects/{pid}/settings", json={"width": 1920, "height": 1080, "fps": {"num": 25, "den": 1}})
    assert r.status_code == 200
    s = project(client, pid)["settings"]
    assert (s["width"], s["height"], s["fps"]) == (1920, 1080, {"num": 25, "den": 1})


def test_import_files_creates_recordings_and_proxies(client, media, tmp_path):
    pid = new_project(client)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [media[1]])
    p = project(client, pid)
    (rec,) = all_recs(p)
    assert rec["files"] == [str(media[1])] and rec["duration_s"] == pytest.approx(3.0, abs=0.2)
    assert rec["proxy_path"] == str(client.app.state.store.project_dir(pid) / "proxies" / f"{rec['id']}.mp4")
    assert (client.app.state.store.project_dir(pid) / "proxies" / f"{rec['id']}.mp4").is_file()
    jobs = client.get(f"/api/projects/{pid}/jobs").json()
    assert {j["kind"] for j in jobs} == {"import", "proxy", "video"}
    assert all(j["status"] == "done" for j in jobs if j["kind"] == "import")
    assert p["sync"] == {}  # no master: no sync
    # importing the same file again does not duplicate the recording
    client.post(f"/api/projects/{pid}/cameras/{cam}/files", json={"paths": [str(media[1])]})
    wait_for(lambda: client.get(f"/api/projects/{pid}/jobs").json() and all(
        j["status"] in ("done", "failed") for j in client.get(f"/api/projects/{pid}/jobs").json()), "jobs")
    assert len(all_recs(project(client, pid))) == 1


def test_import_folder_with_no_media_fails_job(client, tmp_path):
    pid = new_project(client)
    cam = new_camera(client, pid)
    empty = tmp_path / "empty"
    empty.mkdir()
    job = client.post(f"/api/projects/{pid}/cameras/{cam}/files", json={"paths": [str(empty)]}).json()
    j = wait_for(lambda: next(
        (x for x in client.get(f"/api/projects/{pid}/jobs").json() if x["id"] == job["id"] and x["status"] == "failed"), None),
        "failed import")
    assert "no media files" in j["error"]


def test_import_then_sync_runs_when_master_set(client, media):
    master, clip = media
    pid = new_project(client)
    r = client.put(f"/api/projects/{pid}/master", json={"path": str(master)})
    assert r.status_code == 200 and r.json()["master_audio"]["path"] == str(master)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [clip])
    (rec,) = all_recs(project(client, pid))
    sync = wait_for(lambda: project(client, pid)["sync"].get(rec["id"]), "sync result")
    assert sync["status"] in ("ok", "needs_review")
    assert sync["offset_s"] == pytest.approx(2.0, abs=0.05)
    kinds = lambda: {j["kind"] for j in client.get(f"/api/projects/{pid}/jobs").json()}  # noqa: E731
    wait_for(lambda: "place" in kinds(), "place job")  # each camera's sync batch ends with a place pass
    # setting the master also queued the music analysis, beside the sync pipeline
    assert kinds() == {"import", "proxy", "sync", "place", "analyze", "video"}


def test_sync_and_a_second_import_do_not_wait_for_proxies(client, media, tmp_path, monkeypatch):
    # Sync reads only the originals' audio: its result is there while the recording's proxy is
    # still encoding, and a second camera's import (and its sync) is not held up by the first
    # camera's proxy jobs filling the default lane (audit S1: 16 of 18 minutes without a result).
    from boothsync.api import services as services_mod
    from boothsync.sync import service as sync_service

    master, clip = media
    audio = noise_bursts(12, 48000, seed=3)
    clips = [clip] + [make_video(tmp_path, f"more{i}.mp4", seconds=3.0, audio=audio[(3 + i) * 48000 : (6 + i) * 48000])
                      for i in range(3)]
    release = threading.Event()
    real = services_mod.make_proxy

    def slow_proxy(rec, project_dir, progress):
        while not release.wait(0.05):
            progress(0.0, "Making the preview")  # still cancellable
        return real(rec, project_dir, progress)

    monkeypatch.setattr(services_mod, "make_proxy", slow_proxy)
    pid = new_project(client)
    assert client.put(f"/api/projects/{pid}/master", json={"path": str(master)}).status_code == 200
    jobs = lambda: client.get(f"/api/projects/{pid}/jobs").json()  # noqa: E731
    try:
        cam1 = new_camera(client, pid)
        r = client.post(f"/api/projects/{pid}/cameras/{cam1}/files", json={"paths": [str(c) for c in clips[:3]]})
        assert r.status_code == 200
        wait_for(lambda: len(project(client, pid)["sync"]) == 3, "sync results while proxies encode")
        wait_for(lambda: any(j["kind"] == "place" and j["status"] == "done" for j in jobs()), "place")
        assert all(x["proxy_path"] is None for x in all_recs(project(client, pid)))
        proxies = [j for j in jobs() if j["kind"] == "proxy"]
        assert len(proxies) == 3 and all(j["status"] in ("queued", "running") for j in proxies)

        # both default workers are busy with proxies: a second camera is still read and synced
        cam2 = new_camera(client, pid)
        r = client.post(f"/api/projects/{pid}/cameras/{cam2}/files", json={"paths": [str(clips[3])]})
        imp = r.json()["id"]
        wait_for(lambda: any(j["id"] == imp and j["status"] == "done" for j in jobs()), "second import")
        wait_for(lambda: len(project(client, pid)["sync"]) == 4, "second camera's sync")
        assert all(x["proxy_path"] is None for x in all_recs(project(client, pid)))
        offsets = sorted(round(v["offset_s"]) for v in project(client, pid)["sync"].values())
        assert offsets == [2, 3, 4, 5]
        # nothing left to sync or place: the decoded master is let go (audit S4)
        wait_for(lambda: not any(j["kind"] in ("sync", "place") and j["status"] in ("queued", "running")
                                 for j in jobs()), "sync idle")
        wait_for(lambda: sync_service._cache is None, "master cache released")
    finally:
        release.set()
    wait_for(lambda: all(x["proxy_path"] for x in all_recs(project(client, pid))), "proxies")


def test_process_recording_queues_proxy_and_sync_together(client, media, monkeypatch):
    master, clip = media
    pid = new_project(client)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [clip])
    (rec,) = all_recs(project(client, pid))
    svc = client.app.state.services
    svc.mutate(pid, lambda p: setattr(p.cameras[0].recordings[0], "proxy_path", None))
    svc.mutate(pid, lambda p: setattr(p, "master_audio", __import__("boothsync.media.probe", fromlist=["x"]).probe_file(master)))
    out = client.post(f"/api/projects/{pid}/recordings/{rec['id']}/process").json()
    assert sorted(j["kind"] for j in out) == ["proxy", "sync"]  # neither waits for the other
    wait_for(lambda: project(client, pid)["sync"].get(rec["id"]), "sync result")


def test_setting_master_after_import_triggers_sync(client, media):
    master, clip = media
    pid = new_project(client)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [clip])
    (rec,) = all_recs(project(client, pid))
    assert project(client, pid)["sync"] == {}
    client.put(f"/api/projects/{pid}/master", json={"path": str(master)})
    wait_for(lambda: project(client, pid)["sync"].get(rec["id"]), "sync after master")
    # explicit resync returns one Job per recording
    jobs = client.post(f"/api/projects/{pid}/sync").json()
    assert [(j["kind"], j["target"]) for j in jobs] == [("sync", rec["id"])]


def test_resync_without_master_is_400(client):
    pid = new_project(client)
    r = client.post(f"/api/projects/{pid}/sync")
    assert r.status_code == 400 and r.json()["error"] == "no_master"


def test_concurrent_imports_complete_without_deadlock(client, media, tmp_path):
    master, clip = media
    clip2 = make_video(tmp_path, "clip2.mp4", seconds=3.0, audio=noise_bursts(3, 48000, seed=9))
    pids = [new_project(client, "A"), new_project(client, "B")]
    cams = [new_camera(client, p) for p in pids]
    for p in pids:
        client.put(f"/api/projects/{p}/master", json={"path": str(master)})
    threads = [
        threading.Thread(target=lambda p=p, c=c, f=f: client.post(
            f"/api/projects/{p}/cameras/{c}/files", json={"paths": [str(f)]}))
        for p, c, f in zip(pids, cams, [clip, clip2])
    ]
    for t in threads:
        t.start()
    for t in threads:
        t.join(TIMEOUT_S)
    for p in pids:
        wait_for(lambda p=p: (recs := all_recs(project(client, p))) and all(
            r["proxy_path"] and r["id"] in project(client, p)["sync"] for r in recs), f"pipeline for {p}")


def test_sync_nudge_and_manual(client, media):
    master, clip = media
    pid = new_project(client)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [clip])
    (rec,) = all_recs(project(client, pid))
    # nudge before any sync result: nothing to nudge
    assert client.post(f"/api/projects/{pid}/sync/{rec['id']}/nudge", json={"delta_s": 0.1}).status_code == 404
    r = client.put(f"/api/projects/{pid}/sync/{rec['id']}", json={"offset_s": 4.0})
    assert r.status_code == 200 and (r.json()["status"], r.json()["offset_s"]) == ("manual", 4.0)
    r = client.post(f"/api/projects/{pid}/sync/{rec['id']}/nudge", json={"delta_s": 0.25})
    assert r.json()["nudge_s"] == 0.25
    r = client.post(f"/api/projects/{pid}/sync/{rec['id']}/nudge", json={"delta_s": 0.25})
    assert r.json()["nudge_s"] == 0.5
    assert project(client, pid)["sync"][rec["id"]]["nudge_s"] == 0.5


def test_the_original_files_play_until_there_is_a_preview(client, media):
    pid, cam = new_project(client), None
    cam = new_camera(client, pid)
    _m, clip = media
    client.post(f"/api/projects/{pid}/cameras/{cam}/files", json={"paths": [str(clip)]})
    rec = wait_for(lambda: next(iter(client.get(f"/api/projects/{pid}").json()["cameras"][0]["recordings"]), None), "import")
    url = f"/api/projects/{pid}/originals/{rec['id']}"
    r = client.get(f"{url}/0", headers={"Range": "bytes=0-99"})
    assert r.status_code == 206 and r.headers["content-type"] == "video/mp4"
    assert r.content == Path(clip).read_bytes()[:100]
    # only the project's own files, by number
    assert client.get(f"{url}/1").status_code == 404 and client.get(f"{url}/-1").status_code == 404
    assert client.get(f"/api/projects/{pid}/originals/nope/0").status_code == 404


def test_proxy_range_request_returns_206(client, media):
    pid = new_project(client)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [media[1]])
    (rec,) = all_recs(project(client, pid))
    full = client.get(f"/api/projects/{pid}/proxies/{rec['id']}")
    assert full.status_code == 200 and full.headers["accept-ranges"] == "bytes"
    r = client.get(f"/api/projects/{pid}/proxies/{rec['id']}", headers={"Range": "bytes=0-99"})
    assert r.status_code == 206
    assert len(r.content) == 100 and r.content == full.content[:100]
    assert r.headers["content-range"] == f"bytes 0-99/{len(full.content)}"


def test_a_held_frame_still_is_a_jpeg_written_once(client, media):
    pid = new_project(client)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [media[1]])
    (rec,) = all_recs(project(client, pid))
    r = client.get(f"/api/projects/{pid}/proxies/{rec['id']}/still", params={"t": 1.0})
    assert r.status_code == 200 and r.headers["content-type"] == "image/jpeg" and r.content[:2] == b"\xff\xd8"
    stills = client.app.state.store.project_dir(pid) / "analysis" / "stills"
    assert [f.name for f in stills.iterdir()] == [f"{rec['id']}-1000-601.jpg"]
    assert client.get(f"/api/projects/{pid}/proxies/{rec['id']}/still", params={"t": 1.0}).content == r.content
    assert client.get(f"/api/projects/{pid}/proxies/nope/still", params={"t": 1.0}).status_code == 404
    # with a look: another picture, in the colour asked for by name, and no table left beside it
    view = client.patch(f"/api/projects/{pid}/colour/look", json={"name": "mono", "strength": 100}).json()
    name = view["cameras"][0]["live"][rec["id"]]["preview"]
    grey = client.get(f"/api/projects/{pid}/proxies/{rec['id']}/still", params={"t": 1.0, "v": name})
    assert grey.status_code == 200 and grey.content != r.content
    assert sorted(f.name for f in stills.iterdir()) == sorted([f"{rec['id']}-1000-601.jpg", f"{rec['id']}-1000-{name}-601.jpg"])
    assert client.get(f"/api/projects/{pid}/proxies/{rec['id']}/still", params={"t": 1.0}).content == grey.content  # what it has now
    assert client.get(f"/api/projects/{pid}/proxies/{rec['id']}/still", params={"t": -1}).status_code == 422


def test_master_streams_with_range(client, media):
    pid = new_project(client)
    client.put(f"/api/projects/{pid}/master", json={"path": str(media[0])})
    r = client.get(f"/api/projects/{pid}/master", headers={"Range": "bytes=0-9"})
    assert r.status_code == 206 and len(r.content) == 10
    assert client.get(f"/api/projects/{new_project(client, 'x')}/master").status_code == 404


def test_waveform_points(client, media):
    master, clip = media
    pid = new_project(client)
    client.put(f"/api/projects/{pid}/master", json={"path": str(master)})
    r = client.get(f"/api/projects/{pid}/waveform", params={"source": "master", "start": 1, "end": 3, "points": 50})
    assert r.status_code == 200
    pk = r.json()["peaks"]
    assert len(pk) == 100 and all(-1.0 <= x <= 1.0 for x in pk)
    assert all(pk[i] <= pk[i + 1] for i in range(0, 100, 2))  # min <= max per pair
    assert max(pk) > 0.05
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [clip])
    (rec,) = all_recs(project(client, pid))
    r = client.get(f"/api/projects/{pid}/waveform", params={"source": rec["id"], "start": 0, "end": 3, "points": 20})
    assert r.status_code == 200 and len(r.json()["peaks"]) == 40
    assert client.get(f"/api/projects/{pid}/waveform", params={"source": "master", "start": 3, "end": 1}).status_code == 400


def test_waveform_decode_never_pipes_stderr(tmp_path, monkeypatch):
    # stdout is drained while nothing reads stderr: a pipe there fills (64 KB of warnings from a
    # damaged file) and ffmpeg and the reader wait on each other for ever (audit S4)
    import subprocess

    from boothsync.media import waveform

    seen = {}
    real = subprocess.Popen

    def popen(cmd, **kw):
        seen.update(kw)
        return real(cmd, **kw)

    monkeypatch.setattr(waveform.subprocess, "Popen", popen)
    wav = make_wav(tmp_path, "w.wav", noise_bursts(2, 48000, seed=1))
    assert len(peaks(wav, 0.0, 2.0, 10)) == 20
    assert seen["stderr"] is not subprocess.PIPE and hasattr(seen["stderr"], "fileno")
    from boothsync.media.ffmpeg import FFmpegError

    with pytest.raises(FFmpegError) as exc:
        peaks(tmp_path / "missing.wav", 0.0, 1.0, 10)
    assert "missing.wav" in str(exc.value)  # the error text still comes back


def test_peaks_function_decodes_only_requested_range(tmp_path):
    sr = 48000
    audio = np.zeros(10 * sr, dtype=np.float32)
    audio[int(6.5 * sr) : int(6.6 * sr)] = 0.5  # loud block at 6.5-6.6 s of a 10 s file
    long = make_wav(tmp_path, "long.wav", audio)
    pk = peaks(long, 6.0, 7.0, 10)
    assert len(pk) == 20
    assert max(pk[1::2]) == pytest.approx(0.5, abs=0.1)
    assert pk[11] == pytest.approx(0.5, abs=0.1) and pk[1] == pytest.approx(0, abs=0.1)  # bucket 5 = 6.5-6.6 s
    past_end = peaks(long, 9.5, 11.5, 4)  # range extends beyond the file: remainder reads as silence
    assert len(past_end) == 8 and past_end[-1] == 0.0 and past_end[-2] == 0.0


def _tone(hz: float, seconds: float = 2.0, sr: int = 48000) -> np.ndarray:
    return (0.5 * np.sin(2 * np.pi * hz * np.arange(int(seconds * sr)) / sr)).astype(np.float32)


@pytest.mark.parametrize("hz, loud, quiet", [(60.0, "low", "high"), (3000.0, "high", "low")])
def test_band_peaks_split_a_tone_into_its_band(tmp_path, hz, loud, quiet):
    wav = make_wav(tmp_path, "tone.wav", _tone(hz))
    pk, bands = peaks_with_bands(wav, 0.0, 2.0, 20)
    assert pk == peaks(wav, 0.0, 2.0, 20)  # the peaks are the same as without bands
    assert set(bands) == {"low", "mid", "high"} and all(len(v) == 20 for v in bands.values())
    assert all(0.0 <= x <= 1.0 for v in bands.values() for x in v)
    inner = slice(1, 19)  # edge buckets may hold a partial frame
    assert min(bands[loud][inner]) > 0.9 and max(bands[loud]) == pytest.approx(1.0)
    assert max(bands[quiet]) < 0.05 and max(bands["mid"]) < 0.1


def test_band_peaks_of_silence_and_past_the_end_are_zero(tmp_path):
    wav = make_wav(tmp_path, "tone.wav", _tone(60.0))
    _, bands = peaks_with_bands(wav, 1.0, 4.0, 6)  # 2-4 s is past the end of the file
    assert bands["low"][0] == pytest.approx(1.0, abs=0.1) and bands["low"][-1] == 0.0
    silent = make_wav(tmp_path, "silent.wav", np.zeros(48000, dtype=np.float32))
    _, bands = peaks_with_bands(silent, 0.0, 1.0, 4)
    assert bands == {"low": [0.0] * 4, "mid": [0.0] * 4, "high": [0.0] * 4}


def test_waveform_bands_only_when_asked(client, media):
    master, _ = media
    pid = new_project(client)
    client.put(f"/api/projects/{pid}/master", json={"path": str(master)})
    q = {"source": "master", "start": 1, "end": 3, "points": 50}
    r = client.get(f"/api/projects/{pid}/waveform", params=q)
    assert r.status_code == 200 and set(r.json()) == {"peaks"}
    r = client.get(f"/api/projects/{pid}/waveform", params={**q, "bands": 1})
    assert r.status_code == 200, r.text
    body = r.json()
    assert set(body) == {"peaks", "bands"} and len(body["peaks"]) == 100
    assert {k: len(v) for k, v in body["bands"].items()} == {"low": 50, "mid": 50, "high": 50}
    flat = [x for v in body["bands"].values() for x in v]
    assert all(0.0 <= x <= 1.0 for x in flat) and max(flat) == pytest.approx(1.0)


def test_reject_missing_path(client, tmp_path):
    pid = new_project(client)
    cam = new_camera(client, pid)
    missing = str(tmp_path / "nope.mp4")
    r = client.post(f"/api/projects/{pid}/cameras/{cam}/files", json={"paths": [missing]})
    assert r.status_code == 400 and r.json() == {"error": "not_found", "path": missing}
    r = client.put(f"/api/projects/{pid}/master", json={"path": missing})
    assert r.status_code == 400 and r.json() == {"error": "not_found", "path": missing}
    assert client.get(f"/api/projects/{pid}/jobs").json() == []


def test_cannot_stream_outside_project(client, media, tmp_path):
    pid = new_project(client)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [media[1]])
    (rec,) = all_recs(project(client, pid))
    assert client.get(f"/api/projects/{pid}/proxies/..%2F..%2Fetc%2Fpasswd").status_code == 404
    assert client.get(f"/api/projects/{pid}/proxies/{rec['id']}/../../x").status_code == 404
    # a project.json whose proxy_path escapes the proxies folder is refused
    pj = client.app.state.store.project_dir(pid) / "project.json"
    data = json.loads(pj.read_text())
    data["cameras"][0]["recordings"][0]["proxy_path"] = str(media[0])
    pj.write_text(json.dumps(data))
    r = client.get(f"/api/projects/{pid}/proxies/{rec['id']}")
    assert r.status_code == 403 and r.json()["error"] == "forbidden"


def test_reopen_with_unmounted_media_marks_offline(client, media, tmp_path):
    master, _ = media
    clip = make_video(tmp_path, "offline_me.mp4", seconds=2.0)
    pid = new_project(client)
    client.put(f"/api/projects/{pid}/master", json={"path": str(master)})
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [clip])
    clip.unlink()
    p = project(client, pid)
    (rec,) = all_recs(p)
    assert rec["offline"] is True and rec["files"] == [str(clip)]
    assert client.get("/api/projects").json()[0]["offline"] is True
    r = client.get(f"/api/projects/{pid}/proxies/{rec['id']}")
    assert r.status_code == 200 and len(r.content) > 0  # the proxy outlives the unmounted source
    master.unlink()
    assert project(client, pid)["master_offline"] is True


def test_project_jobs_reflect_current_state(client, media):
    pid = new_project(client)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [media[1]])
    other = new_project(client, "other")
    assert client.get(f"/api/projects/{other}/jobs").json() == []
    jobs = client.get(f"/api/projects/{pid}/jobs").json()
    assert jobs and {"id", "kind", "status", "progress", "project_id"} <= set(jobs[0])


# -- native picker (osascript patched) ---------------------------------------


def _fake_run(returncode=0, stdout="", stderr="", raises=None, calls=None):
    def run(cmd, **kw):
        if calls is not None:
            calls.append((cmd, kw))
        if raises:
            raise raises
        return subprocess.CompletedProcess(cmd, returncode, stdout, stderr)

    return run


@pytest.mark.parametrize("kind,needle", [
    ("files", 'choose file with prompt "Add camera footage" with multiple selections allowed'),
    ("folder", 'choose folder with prompt "Choose a folder"'),
    ("audio", 'choose file with prompt "Choose the music" of type {"public.audio"}'),
    ("locate", 'choose folder with prompt "Choose the folder they are in now"'),
    ("history", 'choose file with prompt "Choose your DJ history" of type {"xml", "txt", "csv", "nml", "cue"}'),
])
def test_pick_runs_osascript_and_returns_paths(client, monkeypatch, kind, needle):
    calls = []
    monkeypatch.setattr(subprocess, "run", _fake_run(stdout="/Volumes/x/a.mp4\n/Volumes/x/b.mp4\n", calls=calls))
    r = client.post("/api/system/pick", json={"kind": kind})
    assert r.status_code == 200 and r.json() == {"paths": ["/Volumes/x/a.mp4", "/Volumes/x/b.mp4"]}
    cmd, kw = calls[0]
    assert cmd[0] == "osascript" and needle in cmd[-1] and kw["timeout"] > 0


def test_pick_folder_strips_trailing_slash(client, monkeypatch):
    monkeypatch.setattr(subprocess, "run", _fake_run(stdout="/Volumes/card/DCIM/\n"))
    assert client.post("/api/system/pick", json={"kind": "folder"}).json() == {"paths": ["/Volumes/card/DCIM"]}


def test_pick_cancel_returns_empty(client, monkeypatch):
    monkeypatch.setattr(subprocess, "run", _fake_run(returncode=1, stderr="execution error: User canceled. (-128)"))
    assert client.post("/api/system/pick", json={"kind": "files"}).json() == {"paths": []}


def test_pick_failure_and_timeout(client, monkeypatch):
    monkeypatch.setattr(subprocess, "run", _fake_run(returncode=1, stderr="execution error: Not authorized to send Apple events. (-1743)"))
    r = client.post("/api/system/pick", json={"kind": "files"})
    assert r.status_code == 500 and r.json()["error"] == "picker_failed"
    assert "(-1743)" in r.json()["detail"]
    monkeypatch.setattr(subprocess, "run", _fake_run(raises=subprocess.TimeoutExpired("osascript", 1)))
    assert client.post("/api/system/pick", json={"kind": "files"}).status_code == 504


def test_offline_project_folder_is_404_project_offline_for_reads_and_writes(client, tmp_path):
    # final review #4: an unplugged drive is reported as offline, never as a deleted project
    r = client.post("/api/projects", json={"name": "Gig", "folder": str(tmp_path / "drive")})
    pid = r.json()["id"]
    (tmp_path / "drive").rename(tmp_path / "unplugged")
    for method, url, body in [
        ("get", f"/api/projects/{pid}", None),
        ("post", f"/api/projects/{pid}/cameras", {}),
        ("patch", f"/api/projects/{pid}/settings", {"width": 1920}),
    ]:
        r = client.request(method.upper(), url, json=body)
        assert r.status_code == 404, (url, r.text)
        assert r.json()["error"] == "project_offline", url


def _jobs(client, pid) -> list[dict]:
    return client.get(f"/api/projects/{pid}/jobs").json()


def _live(client, pid, rec_id=None) -> list[dict]:
    return [j for j in _jobs(client, pid)
            if j["status"] in ("queued", "running") and (rec_id is None or j["target"] == rec_id)]


def test_delete_recording(client, media):
    master, clip = media
    pid = new_project(client)
    cam = new_camera(client, pid)
    clip2 = clip.with_name("clip2.mp4")
    clip2.write_bytes(clip.read_bytes())
    import_and_wait_proxies(client, pid, cam, [clip])
    import_and_wait_proxies(client, pid, cam, [clip2])
    wait_for(lambda: len(all_recs(project(client, pid))) == 2 and all(r["proxy_path"] for r in all_recs(project(client, pid))), "two recordings")
    recs = all_recs(project(client, pid))
    assert len(recs) == 2
    gone, kept = recs[0], recs[1]
    wait_for(lambda: not _live(client, pid), "jobs idle")
    kept = next(r for r in all_recs(project(client, pid)) if r["id"] == kept["id"])
    before_kept = json.dumps(kept, sort_keys=True)
    r = client.delete(f"/api/projects/{pid}/recordings/{gone['id']}")
    assert r.status_code == 200 and r.json()["removed"]["recs"] == [gone["id"]]
    p = project(client, pid)
    assert [x["id"] for x in all_recs(p)] == [kept["id"]]
    assert gone["id"] not in p["sync"]
    assert all(Path(f).is_file() for f in gone["files"])
    assert json.dumps(all_recs(p)[0], sort_keys=True) == before_kept


def test_move_recording_splits_a_camera_and_goes_back(client, media):
    master, clip = media
    pid = new_project(client)
    cam = new_camera(client, pid, label="GoPro 1")
    clip2 = clip.with_name("clip2.mp4")
    clip2.write_bytes(clip.read_bytes())
    import_and_wait_proxies(client, pid, cam, [clip])
    import_and_wait_proxies(client, pid, cam, [clip2])
    wait_for(lambda: not _live(client, pid), "jobs idle")
    # no music: a start time for both, overlapping, as two cameras' files in one have
    from boothsync.project.models import SyncResult

    def place(p):
        for c in p.cameras:
            for r in c.recordings:
                p.sync[r.id] = SyncResult(status="ok", offset_s=0.0, drift_ppm=0.0, confidence=0.9)

    svc = client.app.state.services
    svc.mutate(pid, place)
    was = project(client, pid)
    a, b = was["cameras"][0]["recordings"]
    url = f"/api/projects/{pid}/recordings/{b['id']}/move"
    made = client.post(url, json={}).json()
    assert made["label"] == "GoPro 2" and made["motion"] == was["cameras"][0]["motion"]
    now = project(client, pid)
    assert [[r["id"] for r in c["recordings"]] for c in now["cameras"]] == [[a["id"]], [b["id"]]]
    assert now["cameras"][1]["recordings"][0] == b and now["sync"][b["id"]]["offset_s"] == 0.0

    # back again: the made camera is empty and goes; everything is as it was but the overlap it now sees
    assert client.post(url, json={"camera_id": cam, "at": 1}).status_code == 200
    back = project(client, pid)
    assert back["cameras"] == was["cameras"]
    assert any(x["code"] == "overlaps_recording" for r in back["sync"].values() for x in r["reasons"])
    # the redo makes the same camera, and the overlap is gone with it
    assert client.post(url, json={"camera": made, "camera_at": 1}).json()["id"] == made["id"]
    again = project(client, pid)
    assert again["cameras"] == now["cameras"]
    assert not any(r["reasons"] for r in again["sync"].values())
    # moving a camera's last recording takes the camera; the undo makes it again, name, role and place
    assert client.post(f"/api/projects/{pid}/recordings/{a['id']}/move", json={"camera_id": made["id"]}).status_code == 200
    assert [c["id"] for c in project(client, pid)["cameras"]] == [made["id"]]
    client.post(f"/api/projects/{pid}/recordings/{a['id']}/move", json={"camera": now["cameras"][0], "at": 0, "camera_at": 0})
    assert project(client, pid)["cameras"] == now["cameras"]
    assert client.post(f"/api/projects/{pid}/recordings/{a['id']}/move", json={"camera_id": "nope"}).status_code == 404
    assert client.post(f"/api/projects/{pid}/recordings/nope/move", json={}).status_code == 404


def test_full_set_goes_back_to_not_picked(client):
    pid = new_project(client)
    cam = new_camera(client, pid)
    url = f"/api/projects/{pid}/cameras/{cam}"
    assert client.patch(url, json={"full_set": True}).json()["full_set"] is True
    assert client.patch(url, json={"full_set": None}).json()["full_set"] is None


def test_delete_recording_while_proxy_runs(client, media):
    master, clip = media
    pid = new_project(client)
    cam = new_camera(client, pid)
    assert client.post(f"/api/projects/{pid}/cameras/{cam}/files", json={"paths": [str(clip)]}).status_code == 200
    rec = wait_for(lambda: (rs := all_recs(project(client, pid))) and rs[0], "recording")
    assert client.delete(f"/api/projects/{pid}/recordings/{rec['id']}").status_code == 200
    wait_for(lambda: not _live(client, pid), "jobs settled")
    assert all_recs(project(client, pid)) == []
    assert not _live(client, pid, rec["id"])


def test_delete_camera_cancels_its_jobs(client, media):
    # final review #1: the Remove camera dialog promises running jobs stop
    master, clip = media
    pid = new_project(client)
    cam = new_camera(client, pid)
    other = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [clip])
    wait_for(lambda: not _live(client, pid), "jobs idle")
    rid = all_recs(project(client, pid))[0]["id"]
    svc = client.app.state.services

    def spin(progress):
        while True:
            progress(0.5, "working")
            time.sleep(0.02)

    on_rec = svc.jobs.submit("sync", pid, rid, spin)
    on_cam = svc.jobs.submit("place", pid, cam, spin)
    on_other = svc.jobs.submit("place", pid, other, spin)
    try:
        wait_for(lambda: svc.jobs.get(on_rec.id).status == "running", "job running")
        assert client.delete(f"/api/projects/{pid}/cameras/{cam}").status_code == 200
        wait_for(lambda: svc.jobs.get(on_rec.id).status == "cancelled", "recording job cancelled")
        wait_for(lambda: svc.jobs.get(on_cam.id).status == "cancelled", "camera job cancelled")
        assert svc.jobs.get(on_other.id).status in ("queued", "running")
        p = project(client, pid)
        assert [c["id"] for c in p["cameras"]] == [other]
        assert rid not in p["sync"]
    finally:
        svc.jobs.cancel(on_other.id)
    wait_for(lambda: not _live(client, pid), "jobs settled")


def test_process_recording_requeues_missing_proxy(client, media):
    master, clip = media
    pid = new_project(client)
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, [clip])
    wait_for(lambda: not _live(client, pid), "jobs idle")
    rid = all_recs(project(client, pid))[0]["id"]
    url = f"/api/projects/{pid}/recordings/{rid}/process"
    # nothing missing (no master, proxy present)
    assert client.post(url).json() == []

    def clear(p):
        for c in p.cameras:
            for r in c.recordings:
                r.proxy_path = None

    svc = client.app.state.services
    svc.mutate(pid, clear)
    jobs = client.post(url).json()
    assert [(j["kind"], j["target"]) for j in jobs] == [("proxy", rid)]
    wait_for(lambda: all_recs(project(client, pid))[0]["proxy_path"], "proxy rebuilt")
    wait_for(lambda: not _live(client, pid), "jobs idle")

    # master set, proxy present, sync pending, no live job -> one sync job
    assert client.put(f"/api/projects/{pid}/master", json={"path": str(master)}).status_code == 200
    wait_for(lambda: project(client, pid)["sync"].get(rid), "sync result")
    wait_for(lambda: not _live(client, pid), "jobs idle")
    svc.mutate(pid, lambda p: p.sync.pop(rid))
    jobs = client.post(url).json()
    assert [(j["kind"], j["target"]) for j in jobs] == [("sync", rid)]
    wait_for(lambda: not _live(client, pid), "jobs idle")
    assert client.post(url).json() == []  # synced now: nothing missing

    # a live job already on it: no duplicate
    gate = threading.Event()
    held = svc.jobs.submit("sync", pid, rid, lambda progress: gate.wait(TIMEOUT_S))
    try:
        svc.mutate(pid, lambda p: setattr(p.sync[rid], "status", "pending"))
        assert client.post(url).json() == []
        svc.mutate(pid, lambda p: setattr(p.cameras[0].recordings[0], "proxy_path", None))
        assert client.post(url).json() == []
    finally:
        gate.set()
        svc.jobs.wait(held.id, TIMEOUT_S)


def test_custom_role_rules(client):
    pid = new_project(client)
    cam = new_camera(client, pid)
    url = f"/api/projects/{pid}/cameras/{cam}"

    def role(value):
        return client.patch(url, json={"role": value})

    assert role("Behind the bar").json()["role"] == "Behind the bar"
    assert role("  Wide ").json()["role"] == "wide"
    assert role("DJ face").json()["role"] == "dj_face"
    assert role("x" * 41).status_code == 422
    assert role("").status_code == 422
    assert role("   ").status_code == 422
    assert client.patch(url, json={"motion": "gimbal"}).json()["motion"] == "gimbal"
    assert client.patch(url, json={"motion": "wobbly"}).status_code == 422


@pytest.mark.parametrize("body", [
    {"fps": {"num": 0, "den": 0}},
    {"fps": {"num": 30, "den": 0}},
    {"fps": {"num": 90000, "den": 1}},
    {"fps": {"num": 287, "den": 10}},
    {"width": -5},
    {"height": 0},
    {"width": 1921},
])
def test_settings_refuse_a_format_no_edit_can_be_built_at(client, body):
    """A zero rate or size was saved as given, and every later edit and export call then failed."""
    pid = client.post("/api/projects", json={"name": "Set"}).json()["id"]
    before = client.get(f"/api/projects/{pid}").json()["settings"]
    assert client.patch(f"/api/projects/{pid}/settings", json=body).status_code == 422
    assert client.get(f"/api/projects/{pid}").json()["settings"] == before


def test_settings_save_a_rate_as_its_standard_spelling(client):
    pid = client.post("/api/projects", json={"name": "Set"}).json()["id"]
    r = client.patch(f"/api/projects/{pid}/settings", json={"fps": {"num": 2997, "den": 100}})
    assert r.status_code == 200
    assert r.json()["settings"]["fps"] == {"num": 30000, "den": 1001}


def test_a_damaged_project_file_is_a_readable_409_not_a_500(client):
    pid = client.post("/api/projects", json={"name": "Set"}).json()["id"]
    folder = next(p["folder"] for p in client.get("/api/projects").json() if p["id"] == pid)
    (Path(folder) / "project.json").write_text("{bad", encoding="utf-8")
    r = client.get(f"/api/projects/{pid}")
    assert r.status_code == 409
    assert r.json()["error"] == "project_unreadable"
    assert client.patch(f"/api/projects/{pid}/settings", json={"width": 1920}).status_code == 409


def test_a_warning_is_marked_as_fine_and_waits_again(client, tmp_path):
    pid = client.post("/api/projects", json={"name": "Checks"}).json()["id"]
    url = f"/api/projects/{pid}/checked"
    assert "checked" not in project(client, pid)
    for key in ("cut:331.9", "song:304.2", "cut:331.9"):  # said twice, kept once
        assert client.put(url, json={"key": key, "on": True}).status_code == 200
    assert project(client, pid)["checked"] == ["song:304.2", "cut:331.9"]
    assert client.put(url, json={"key": "song:304.2", "on": False}).json()["checked"] == ["cut:331.9"]
    assert client.put(url, json={"key": "", "on": True}).status_code == 422
    assert client.put(url, json={"key": "x" * 121, "on": True}).status_code == 422
    for i in range(501):
        client.put(url, json={"key": f"cut:{i}", "on": True})
    kept = project(client, pid)["checked"]
    assert len(kept) == 500 and kept[-1] == "cut:500" and "cut:0" not in kept
