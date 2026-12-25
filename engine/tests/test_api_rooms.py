"""Room sound through the API: adding it, music or room sound, and every export with it."""
from __future__ import annotations

import io
import threading
import wave
import xml.etree.ElementTree as ET
from pathlib import Path
from urllib.parse import unquote

import numpy as np
import pytest
import soundfile as sf

from conftest import make_wav, noise_bursts
from boothsync import room as room_mod
from boothsync.api import export as export_api
from boothsync.export.mixdown import mix_blocks
from boothsync.project.models import Recording, SyncResult

from test_api import all_recs, client, media, new_camera, new_project, project, wait_for, wait_idle  # noqa: F401
from test_api_analysis import fake, wait_status, with_master  # noqa: F401
from test_api_edit import gen
from test_api_export import clock, url  # noqa: F401
from test_export_full_set import _media

SR = 48000


def write(path: Path, x: np.ndarray, subtype="FLOAT") -> Path:
    sf.write(str(path), x.astype(np.float32), SR, subtype=subtype)
    return path


def add(client, pid, *paths, **body):
    return client.post(f"/api/projects/{pid}/sounds", json={"paths": [str(p) for p in paths], **body})


def rooms(client, pid) -> list[dict]:
    return project(client, pid).get("room_sounds", [])


@pytest.fixture
def zoom(tmp_path):
    """A recorder's file of `media`'s music from 1 s in: 32-bit float, four channels, very quiet, the
    room on mics 3 and 4."""
    x = np.zeros((9 * SR, 4))
    x[:, 2] = x[:, 3] = noise_bursts(12, SR, seed=3)[SR: 10 * SR] * 0.001
    return write(tmp_path / "ZOOM0001.WAV", x)


# -- adding


def test_the_first_sound_is_the_music_and_the_next_is_the_room(client, media, zoom):
    pid = new_project(client)
    r = add(client, pid, media[0])
    assert r.status_code == 200, r.text
    assert r.json()["music"] is True and r.json()["rooms"] == []
    assert project(client, pid)["master_audio"]["path"] == str(media[0])
    r = add(client, pid, zoom).json()
    assert r["music"] is False
    (room,) = rooms(client, pid)
    assert r["rooms"] == [room["id"]] and room["label"] == "ZOOM0001"
    assert [c["label"] for c in room["channels"]] == ["Mics 1\u20132", "Mics 3\u20134"]
    assert project(client, pid)["cameras"] == []  # never a camera
    # the other pair: its sound is prepared and synced again
    wait_idle(client, pid)
    r = client.patch(f"/api/projects/{pid}/rooms/{room['id']}", json={"audio_pair": 2, "label": " Balcony  mic "})
    assert r.status_code == 200 and r.json()["label"] == "Balcony mic"
    wait_idle(client, pid)
    p = project(client, pid)
    rec = p["room_sounds"][0]["recordings"][0]
    assert rec["audio_gain_db"] > 40 and rec["audio_pair"] == 2
    assert p["sync"][rec["id"]]["offset_s"] == pytest.approx(1.0, abs=0.01)
    got = client.get(f"/api/projects/{pid}/proxies/{rec['id']}", headers={"Range": "bytes=0-3"})
    assert got.status_code == 206 and got.content == b"fLaC" and got.headers["content-type"] == "audio/flac"
    pts = client.get(f"/api/projects/{pid}/waveform", params={"source": rec["id"], "start": 0, "end": 5, "points": 50})
    assert pts.status_code == 200, pts.text
    assert client.patch(f"/api/projects/{pid}/rooms/{room['id']}", json={"audio_pair": 1}).status_code == 400


def test_adding_refuses_what_is_not_sound_and_what_is_there(client, media, zoom, tmp_path):
    pid = with_master(client, media[0])
    (tmp_path / "bad.wav").write_bytes(b"no")
    assert add(client, pid, tmp_path / "bad.wav").json()["error"] == "no_audio"
    assert add(client, pid, media[1]).json()["error"] == "no_audio"  # a video is a camera's
    assert add(client, pid, media[0]).json()["error"] == "already_added"
    assert add(client, pid, zoom).status_code == 200
    assert add(client, pid, zoom).json()["error"] == "already_added"
    assert add(client, pid, tmp_path / "gone.wav").status_code == 400
    assert add(client, pid, zoom, room_id="nope").status_code == 404
    assert len(rooms(client, pid)) == 1


def test_split_parts_are_one_row_and_several_recorders_are_several(client, media, tmp_path, monkeypatch):
    pid = with_master(client, media[0])
    x = noise_bursts(6, SR, seed=5)
    a, b = write(tmp_path / "R_1.wav", x[: 4 * SR]), write(tmp_path / "R_2.wav", x[4 * SR:])
    monkeypatch.setattr(room_mod, "SPLIT_SIZES", (a.stat().st_size,))
    other = write(tmp_path / "Other.wav", x[: 2 * SR])
    add(client, pid, b, other, a)
    got = {r["label"]: [Path(f).name for rec in r["recordings"] for f in rec["files"]] for r in rooms(client, pid)}
    assert got == {"Other": ["Other.wav"], "R_1": ["R_1.wav", "R_2.wav"]}
    joined = next(r for r in rooms(client, pid) if r["label"] == "R_1")
    r = client.put(f"/api/projects/{pid}/sound-kind", json={"id": joined["id"], "kind": "music"})
    assert r.status_code == 409 and r.json()["error"] == "joined_parts"


def test_a_file_can_be_the_music_or_the_room(client, media, zoom):
    pid = new_project(client)
    add(client, pid, zoom)  # the recorder's file first by mistake: it is the music
    add(client, pid, media[0])
    wait_idle(client, pid)
    (room,) = rooms(client, pid)
    r = client.put(f"/api/projects/{pid}/sound-kind", json={"id": room["id"], "kind": "music"})
    assert r.status_code == 200, r.text
    p = r.json()
    assert p["master_audio"]["path"] == str(media[0])
    assert [x["label"] for x in p["room_sounds"]] == ["ZOOM0001"]
    # and back, from the music's side: the two trade places
    p = client.put(f"/api/projects/{pid}/sound-kind", json={"id": "music", "kind": "room"}).json()
    assert p["master_audio"]["path"] == str(zoom) and [x["label"] for x in p["room_sounds"]] == ["master"]
    wait_idle(client, pid)


def test_the_only_sound_can_be_the_room_and_the_music_comes_later(client, media, zoom):
    pid = new_project(client)
    add(client, pid, zoom)
    p = client.put(f"/api/projects/{pid}/sound-kind", json={"id": "music", "kind": "room"}).json()
    assert p["master_audio"] is None and len(p["room_sounds"]) == 1
    assert add(client, pid, media[0]).json()["music"] is True
    rec = p["room_sounds"][0]["recordings"][0]["id"]
    wait_for(lambda: project(client, pid)["sync"].get(rec, {}).get("status") not in (None, "pending"), "synced")
    wait_idle(client, pid)


def test_removing_a_room_sound_clears_what_named_it(client, media, zoom):
    pid = with_master(client, media[0])
    rid = add(client, pid, zoom).json()["rooms"][0]
    client.patch(f"/api/projects/{pid}/rooms/{rid}", json={"audio_pair": 2})
    wait_idle(client, pid)
    assert client.patch(url(pid, "/settings"), json={"room_camera_id": rid}).json().get("room_camera_id") == rid
    assert client.patch(f"/api/projects/{pid}/clips/crowd", json={"camera_id": rid}).status_code == 200
    assert client.delete(f"/api/projects/{pid}/rooms/{rid}").json() == {"ok": True}
    p = client.app.state.services.load(pid)
    assert p.room_sounds == [] and p.export_settings.room_camera_id is None and p.clip_crowd.camera_id is None
    assert zoom.is_file()
    assert client.delete(f"/api/projects/{pid}/rooms/{rid}").status_code == 404


def test_a_recording_whose_drive_is_away_says_so(client, media, zoom):
    pid = with_master(client, media[0])
    add(client, pid, zoom)
    wait_idle(client, pid)
    zoom.rename(zoom.with_name("moved.WAV"))
    assert rooms(client, pid)[0]["recordings"][0]["offline"] is True


# -- exports

LEN_S = 270.0
OFFSET, PPM = -10.0, 200.0


@pytest.fixture
def live(client, media, fake, tmp_path, request):
    """An analysed project (music 0-240 s) with a camera and a four-channel float recorder: noise, on mics
    3 and 4, from master -10 s, its clock 200 ppm slow; quiet, unless the test asks for another level.
    (project id, the room's id, its file, its samples)"""
    pid = with_master(client, media[0], name="Gig")
    wait_status(client, pid, "ready")
    cam = new_camera(client, pid, label="GOPRO 1")
    rng = np.random.default_rng(7)
    heard = (rng.standard_normal(int(LEN_S * SR)) * getattr(request, "param", 0.02)).astype(np.float32)
    x = np.zeros((len(heard), 4), dtype=np.float32)
    x[:, 2], x[:, 3] = heard, heard
    wav = write(tmp_path / "zoom.wav", x)
    cam_wav = make_wav(tmp_path, "cam.wav", (rng.standard_normal(int(LEN_S * SR)) * 0.2).astype(np.float32))
    rid = add(client, pid, wav).json()["rooms"][0]
    client.patch(f"/api/projects/{pid}/rooms/{rid}", json={"audio_pair": 2})
    wait_idle(client, pid)

    def apply(p):
        c = next(c for c in p.cameras if c.id == cam)
        m = _media("cam.wav", LEN_S).model_copy(update={"path": str(cam_wav)})
        c.recordings.append(Recording(id="r-cam", files=[str(cam_wav)], media=[m], duration_s=LEN_S))
        p.sync["r-cam"] = SyncResult(offset_s=OFFSET, drift_ppm=0.0, confidence=0.9, status="ok")
        rec = p.room_sounds[0].recordings[0]
        p.sync[rec.id] = SyncResult(offset_s=OFFSET, drift_ppm=PPM, confidence=0.9, status="ok")
        p.master_audio = p.master_audio.model_copy(update={"duration_s": 245.0})

    client.app.state.services.mutate(pid, apply)
    gen(client, pid)
    export_api._GAINS.clear()
    return pid, rid, wav, heard


def test_the_recorder_comes_first_and_is_the_automatic_choice(client, live):
    pid, rid, *_ = live
    v = client.get(url(pid)).json()
    assert [(c["kind"], c["has_sound"]) for c in v["cameras"]] == [("room", True), ("camera", True)]
    assert v["room_camera_id"] == rid and [m["camera_id"] for m in v["room_mics"] if m["auto"]] == [rid]
    cam = v["cameras"][1]["camera_id"]
    assert client.patch(url(pid, "/settings"), json={"room_camera_id": cam}).json()["room_camera_id"] == cam


def tracks(xml: str) -> list[list[ET.Element]]:
    root = ET.fromstring(xml)
    return [t.findall("clipitem") for t in root.iterfind("sequence/media/audio/track")]


def lag_ms(got: np.ndarray, want: np.ndarray, reach: int = 4800) -> tuple[float, float]:
    """How late `got` is against `want` (ms), and how alike they are there."""
    reach, n = min(reach, len(got) // 2), len(got) + len(want)
    c = np.fft.irfft(np.fft.rfft(got, n) * np.conj(np.fft.rfft(want, n)), n)
    c = np.concatenate([c[-reach:], c[: reach + 1]])
    k = int(np.argmax(c))
    return (k - reach) / SR * 1000, float(c[k] / (np.linalg.norm(got) * np.linalg.norm(want) + 1e-12))


def expected(heard: np.ndarray, t0: float, seconds: float) -> np.ndarray:
    """What the recorder heard over master [t0, t0 + seconds], by its offset and drift."""
    t = t0 + np.arange(int(seconds * SR)) / SR
    return np.interp((t - OFFSET) / (1 + PPM * 1e-6) * SR, np.arange(len(heard)), heard)


LOUD = pytest.mark.parametrize("live", [0.15], indirect=True)


@LOUD
def test_the_xml_plays_the_recorders_own_file_in_time(client, live, clock):
    pid, rid, wav, heard = live
    client.patch(url(pid, "/settings"), json={"crowd_level": "high", "crowd_remove_pa": False, "crowd_ride": False})
    body = client.post(url(pid, "/premiere")).json()
    xml = Path(body["path"]).read_text("utf-8")
    assert f"file://localhost{wav}" in {unquote(u.text) for u in ET.fromstring(xml).iter("pathurl")}
    assert not any("recorded very quietly" in w for w in body["warnings"])
    assert "/crowd/" not in xml  # nothing rendered: the file itself
    left, right = tracks(xml)[-2:]
    assert {i.findtext("sourcetrack/trackindex") for i in left} == {"3"}
    assert {i.findtext("sourcetrack/trackindex") for i in right} == {"4"}
    # followed in time: at every frame the file's frame is at most half a frame from where it belongs
    fps = body["sequence"]["fps"]
    lead = client.get(url(pid)).json()["effective"]["lead_s"]
    at = 0
    for i in left:
        a, b, src = (int(i.findtext(k)) for k in ("start", "end", "in"))
        assert a == at  # no gap
        at = b
        for f in (a, b - 1):
            t = f / fps - lead
            assert abs((t - OFFSET) / (1 + PPM * 1e-6) * fps - (src + f - a)) <= 0.55
    assert len(left) > 1
    assert at == round(body["sequence"]["duration_s"] * fps)
    # Final Cut and Resolve: the same pair of the same file
    fcp = client.post(url(pid, "/fcpxml"), json={}).json()
    root = ET.fromstring(Path(fcp["path"]).read_text("utf-8"))
    src = {e.get("srcCh") for e in root.iter("audio-channel-source")}
    assert src == {"3, 4"}


def test_a_recording_too_quiet_for_an_editors_level_is_there_at_its_level(client, live, clock):
    """+12 dB is an editor's most, and a 32-bit float file can need more: its sound at the right level plays,
    the recorder's own file waits under it."""
    pid, rid, wav, _ = live
    client.patch(url(pid, "/settings"), json={"crowd_level": "off"})
    body = client.post(url(pid, "/premiere")).json()
    ts = tracks(Path(body["path"]).read_text("utf-8"))
    assert {i.findtext("name") for i in ts[-1]} == {"zoom.wav"} and {i.findtext("enabled") for i in ts[-1]} == {"FALSE"}
    assert {i.findtext("enabled") for i in ts[2]} == {None}
    assert not any("recorded very quietly" in w for w in body["warnings"])
    seq = export_api._sequence(client.app.state.edit, pid, render=True, to_file=True).seq
    video = export_api._sequence(client.app.state.edit, pid, render=True).seq
    for q in (seq, video):
        q.audio[0] = []
    lead = int(client.get(url(pid)).json()["effective"]["lead_s"] * SR)
    a, b = (np.concatenate(list(mix_blocks(q)))[lead - 3 * SR: lead - SR, 0] for q in (seq, video))
    assert np.sqrt(np.mean(a**2)) == pytest.approx(np.sqrt(np.mean(b**2)), rel=0.02)  # as loud as in the MP4


def test_a_clap_before_the_music_does_not_clip_when_the_room_is_turned_up(client, media, fake, tmp_path):
    pid = with_master(client, media[0], name="Gig")
    wait_status(client, pid, "ready")
    rng = np.random.default_rng(7)
    x = (rng.standard_normal(int(LEN_S * SR)) * 0.004).astype(np.float32)
    at = int(5 * SR)  # master -5 s
    x[at: at + 200] = 0.4
    wav = write(tmp_path / "zoom.wav", np.stack([x, x], 1))
    add(client, pid, wav)
    wait_idle(client, pid)

    def apply(p):
        p.sync[p.room_sounds[0].recordings[0].id] = SyncResult(offset_s=OFFSET, drift_ppm=0.0, confidence=0.9, status="ok")

    client.app.state.services.mutate(pid, apply)
    svc = client.app.state.services
    p = svc.load(pid)
    settings = p.export_settings.model_copy(update={"room_camera_id": p.room_sounds[0].id, "lead_s": 8})
    capped: list[str] = []
    before, _ = export_api._gains(p, settings, Path(p.master_audio.path), (0.0, 240.0), [], capped)
    clap = 20 * np.log10(0.4)
    assert before + clap == pytest.approx(-1.0, abs=0.2) and capped


def test_with_the_music_taken_out_the_untouched_file_waits_switched_off(client, live, clock):
    pid, rid, wav, _ = live
    client.patch(url(pid, "/settings"), json={"crowd_level": "medium", "crowd_remove_pa": True})
    body = client.post(url(pid, "/premiere")).json()
    ts = tracks(Path(body["path"]).read_text("utf-8"))
    names = [{i.findtext("name") for i in t} for t in ts]
    assert names[-1] == {"zoom.wav"} and "zoom.wav" not in names[2]
    assert {i.findtext("enabled") for i in ts[-1]} == {"FALSE"} and {i.findtext("enabled") for i in ts[2]} == {None}
    fcp = client.post(url(pid, "/fcpxml"), json={}).json()
    root = ET.fromstring(Path(fcp["path"]).read_text("utf-8"))
    assert {c.get("lane") for c in root.iter("asset-clip") if c.get("enabled") == "0"} == {"-3"}


@pytest.mark.parametrize("to_file,within_ms", [(False, 0.1), (True, 20.1)])
def test_the_mix_has_the_room_where_the_recorder_heard_it(client, live, to_file, within_ms):
    """The mix of the MP4 (to the sample) and of the XML (to half a frame), against what the recorder heard."""
    pid, rid, wav, heard = live
    client.patch(url(pid, "/settings"), json={"crowd_level": "high", "crowd_remove_pa": False, "crowd_ride": False})
    seq = export_api._sequence(client.app.state.edit, pid, render=True, to_file=to_file).seq
    seq.audio[0] = []  # the room alone
    mix = np.concatenate(list(mix_blocks(seq)))[:, 0].astype(np.float64)
    lead = client.get(url(pid)).json()["effective"]["lead_s"]
    n = SR // 20 if to_file else 5 * SR
    for t0 in (-3.0, 20.0, 120.0, 225.0):
        i = int((t0 + lead) * SR)
        # an editor plays a piece at its own speed, so noise only matches itself over a moment
        late, alike = lag_ms(mix[i: i + n], expected(heard, t0, n / SR))
        assert abs(late) <= within_ms and alike > 0.6, (t0, late, alike)


def test_a_room_sound_with_the_crowd_off_is_heard_only_around_the_music(client, live):
    pid, *_ = live
    for to_file in (False, True):
        seq = export_api._sequence(client.app.state.edit, pid, render=True, to_file=to_file).seq
        seq.audio[0] = []
        mix = np.concatenate(list(mix_blocks(seq)))[:, 0]
        lead = int(client.get(url(pid)).json()["effective"]["lead_s"] * SR)
        assert np.abs(mix[lead - 2 * SR: lead - SR]).max() > 1e-3
        assert np.abs(mix[lead + 60 * SR: lead + 180 * SR]).max() < 1e-6


def test_the_distance_plays_the_room_later(client, live):
    pid, rid, _, heard = live
    client.patch(url(pid, "/settings"), json={"crowd_level": "high", "crowd_remove_pa": False, "crowd_ride": False})
    client.patch(f"/api/projects/{pid}/rooms/{rid}", json={"mic_distance_m": 34.3})
    lead = client.get(url(pid)).json()["effective"]["lead_s"]
    r = client.get(url(pid, "/preview"), params={"which": "crowd"})
    assert r.status_code == 200, r.text
    seq = export_api._sequence(client.app.state.edit, pid, render=True).seq
    seq.audio[0] = []
    mix = np.concatenate(list(mix_blocks(seq)))[:, 0].astype(np.float64)
    i = int((100 + lead) * SR)
    late, _ = lag_ms(mix[i: i + 5 * SR], expected(heard, 100.0, 5.0), reach=9600)
    assert late == pytest.approx(100.0, abs=0.2)


def test_a_changed_room_reads_as_changed_since_the_export(client, live, clock):
    pid, rid, *_ = live
    client.post(url(pid, "/premiere"))
    assert client.get(url(pid)).json()["done"] is True
    client.patch(f"/api/projects/{pid}/rooms/{rid}", json={"mic_distance_m": 5})
    assert client.get(url(pid)).json()["done"] is False


def test_an_export_prepares_the_sound_when_its_file_is_gone(client, live, clock):
    pid, rid, *_ = live
    rec = rooms(client, pid)[0]["recordings"][0]
    Path(rec["proxy_path"]).unlink()
    client.patch(url(pid, "/settings"), json={"crowd_level": "high", "crowd_remove_pa": False})
    seq = export_api._sequence(client.app.state.edit, pid, render=True).seq
    assert Path(rec["proxy_path"]).is_file() and len(seq.audio[1]) == 1


def test_hear_it_plays_the_room_recording(client, live):
    pid, _, _, heard = live
    client.patch(url(pid, "/settings"), json={"crowd_level": "off"})
    r = client.get(url(pid, "/preview"), params={"which": "intro"})
    w0 = float(r.headers["x-window-start"])
    with wave.open(io.BytesIO(r.content)) as w:
        got = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float64)[::2] / 32767
    k = int((-3.0 - w0) * SR)
    late, alike = lag_ms(got[k: k + 2 * SR], expected(heard, -3.0, 2.0))
    assert abs(late) < 0.1 and alike > 0.9


@LOUD
def test_a_clips_crowd_can_be_the_room(client, live, clock):
    pid, rid, wav, _ = live
    r = client.patch(f"/api/projects/{pid}/clips", json={"ops": [{"op": "add_span", "start": 60.0, "end": 90.0}]})
    assert r.status_code == 200, r.text
    for clean in (False, True):
        client.patch(f"/api/projects/{pid}/clips/crowd", json={"camera_id": rid, "level": "high", "remove_pa": clean})
        body = client.post(url(pid, "/clips"), json={"ids": "all"}).json()
        ts = tracks(Path(body["path"]).read_text("utf-8").replace("<bin>", "").replace("</bin>", ""))
        assert "zoom.wav" in {i.findtext("name") for i in ts[-1]}
        assert {i.findtext("enabled") for i in ts[-1]} == {"FALSE" if clean else None}
        assert ("/crowd/" in Path(body["path"]).read_text("utf-8")) is clean


# -- a recorder's take: its files side by side


def take(folder: Path, music: np.ndarray, seconds: float, name="122326_163110", start_s=0.0, room_amp=0.02) -> dict[str, Path]:
    """What a Zoom H5studio writes with the mixer in its inputs: its mics (very quiet, the music after 16 ms and off
    the walls), the inputs, and the two added together. `start_s`: when it was started, on the music's clock."""
    n = int(seconds * SR)
    rng = np.random.default_rng(1)
    src = np.concatenate([np.zeros(SR), music, np.zeros(n)])
    feed = src[int((1 + start_s) * SR):][:n] * 0.5
    wet = np.zeros(n)
    for ms, amp in ((16.0, 1.0), (23.1, -0.7), (31.7, 0.8), (44.3, 0.6), (59.0, -0.6), (71.7, 0.5)):
        d = int(ms / 1000 * SR)
        wet[d:] += feed[: n - d] * amp
    mic = (wet + rng.standard_normal(n) * 0.03) * room_amp
    folder.mkdir(exist_ok=True)
    out = {}
    for track, x in (("Mic", mic), ("Tr1_2", feed), ("TrLR", mic + feed)):
        out[track] = write(folder / f"{name}_{track}.WAV", np.stack([x, x], 1))
    return out


@pytest.fixture
def gig(client, tmp_path):
    """(project id, its music's samples, the music)."""
    music = noise_bursts(200, SR, seed=5)
    master = write(tmp_path / "master.wav", music * 0.8, "PCM_24")
    pid = new_project(client)
    assert add(client, pid, master).json()["music"] is True
    wait_idle(client, pid)
    return pid, music, master


def on_of(rec: dict) -> list[str]:
    return [t["name"] for t in rec["tracks"] if t["on"]]


@pytest.mark.parametrize("order", [("Mic", "Tr1_2", "TrLR"), ("TrLR", "Tr1_2", "Mic"), None])
def test_a_takes_files_are_one_room_with_the_mics_on(client, gig, tmp_path, order):
    pid, music, _ = gig
    files = take(tmp_path / "h5", music, 180, start_s=5.0)
    if order is None:
        assert len(add(client, pid, *files.values()).json()["rooms"]) == 1
    else:
        for name in order:
            assert add(client, pid, files[name]).status_code == 200
            wait_idle(client, pid)
    wait_idle(client, pid)
    (room,) = rooms(client, pid)
    (rec,) = room["recordings"]
    assert room["label"] == "122326_163110"
    assert [(t["label"], t["on"], t.get("music", False)) for t in rec["tracks"]] == [
        ("Room mics", True, False), ("Inputs 1\u20132", False, True), ("Recorder's mix", False, True)]
    assert rec["files"] == [str(files["Mic"])] and rec["audio_gain_db"] > 12
    place = project(client, pid)["sync"][rec["id"]]
    assert place["status"] == "ok" and place["offset_s"] == pytest.approx(5.0 - 0.016, abs=0.001)
    assert add(client, pid, files["TrLR"]).json()["error"] == "already_added"


def test_turning_tracks_on_and_off(client, gig, tmp_path):
    pid, music, _ = gig
    files = take(tmp_path / "h5", music, 180, start_s=5.0, room_amp=1.0)
    rid = add(client, pid, *files.values()).json()["rooms"][0]
    wait_idle(client, pid)
    here = f"/api/projects/{pid}/rooms/{rid}"
    r = client.patch(here, json={"track": "Mic", "on": False})
    assert r.status_code == 409 and r.json()["error"] == "last_track"
    assert client.patch(here, json={"track": "Tr9", "on": True}).status_code == 400
    assert client.patch(here, json={"track": "Tr1_2", "on": True}).status_code == 200
    wait_idle(client, pid)
    rec = rooms(client, pid)[0]["recordings"][0]
    assert on_of(rec) == ["Mic", "Tr1_2"] and rec["tracks_set"]
    both, _ = sf.read(rec["proxy_path"])
    want, _ = sf.read(files["TrLR"])  # the recorder's own sum
    k = 10 ** (rec["audio_gain_db"] / 20) if rec.get("audio_gain_db") else 1.0
    assert np.abs(both[SR: 9 * SR] - want[SR: 9 * SR] * k).max() < 2e-3
    # the inputs alone: on the music to the sample, not 16 ms early as the mics' place would have it
    client.patch(here, json={"track": "Mic", "on": False})
    wait_idle(client, pid)
    p = project(client, pid)
    rec = p["room_sounds"][0]["recordings"][0]
    assert on_of(rec) == ["Tr1_2"] and p["sync"][rec["id"]]["offset_s"] == pytest.approx(5.0, abs=0.0005)


def test_an_undo_puts_a_takes_tracks_and_its_place_back(client, gig, tmp_path):
    pid, music, _ = gig
    files = take(tmp_path / "h5", music, 180, start_s=5.0, room_amp=1.0)
    rid = add(client, pid, *files.values()).json()["rooms"][0]
    wait_idle(client, pid)
    here = f"/api/projects/{pid}/rooms/{rid}"
    was = project(client, pid)
    rec = was["room_sounds"][0]["recordings"][0]
    assert not rec.get("tracks_set")
    client.patch(here, json={"track": "Tr1_2", "on": True})
    wait_idle(client, pid)
    back = {"rec": rec["id"], "on": ["Mic"], "chosen": False}
    for bad in ({**back, "on": []}, {**back, "on": ["Tr9"]}, {**back, "rec": "nope"}):
        assert client.patch(here, json={"tracks": [bad]}).status_code == 400
    assert on_of(rooms(client, pid)[0]["recordings"][0]) == ["Mic", "Tr1_2"]
    assert client.patch(here, json={"tracks": [back]}).status_code == 200
    wait_idle(client, pid)
    now = project(client, pid)
    assert now["room_sounds"] == was["room_sounds"]  # its sound made again, and BoothSync's own choice again
    assert now["sync"][rec["id"]]["offset_s"] == pytest.approx(was["sync"][rec["id"]]["offset_s"], abs=1e-6)


def test_a_place_given_by_hand_stays_when_tracks_come_or_change(client, gig, tmp_path):
    pid, music, _ = gig
    files = take(tmp_path / "h5", music, 180, start_s=5.0)
    rid = add(client, pid, files["Mic"]).json()["rooms"][0]
    wait_idle(client, pid)
    rec = rooms(client, pid)[0]["recordings"][0]

    def by_hand(p):
        p.sync[rec["id"]] = p.sync[rec["id"]].model_copy(update={"status": "manual", "offset_s": 4.9, "decision_rev": 1})

    client.app.state.services.mutate(pid, by_hand)
    add(client, pid, files["Tr1_2"])
    wait_idle(client, pid)
    p = project(client, pid)
    assert p["sync"][rec["id"]]["offset_s"] == 4.9 and p["room_sounds"][0]["recordings"][0]["tracks"][1]["music"]
    client.patch(f"/api/projects/{pid}/rooms/{rid}", json={"track": "Tr1_2", "on": True})
    wait_idle(client, pid)
    assert project(client, pid)["sync"][rec["id"]]["offset_s"] == 4.9


def test_a_take_with_no_music_yet_gives_the_mixers_track_as_the_music(client, tmp_path):
    pid = new_project(client)
    files = take(tmp_path / "h5", noise_bursts(200, SR, seed=5), 180)
    body = add(client, pid, *files.values()).json()
    assert body["music"] is True
    wait_idle(client, pid)
    p = project(client, pid)
    assert p["master_audio"]["path"] == str(files["Tr1_2"])
    (rec,) = p["room_sounds"][0]["recordings"]
    assert on_of(rec) == ["Mic"] and [t["name"] for t in rec["tracks"]] == ["Mic", "TrLR"]
    # and with the finished music beside it, that one
    pid = new_project(client, name="Gig 2")
    master = write(tmp_path / "master.wav", noise_bursts(200, SR, seed=5), "PCM_24")
    add(client, pid, *files.values(), master)
    assert project(client, pid)["master_audio"]["path"] == str(master)


def test_only_the_music_is_never_the_automatic_room(client, gig, tmp_path):
    pid, music, _ = gig
    files = take(tmp_path / "h5", music, 180, start_s=5.0)
    add(client, pid, files["Tr1_2"], files["TrLR"])
    wait_idle(client, pid)
    from boothsync.room import only_music
    from boothsync.export.full_set import default_room_camera

    p = client.app.state.services.load(pid)
    assert only_music(p.room_sounds[0]) and on_of(rooms(client, pid)[0]["recordings"][0]) == ["TrLR"]

    def camera(p):
        from boothsync.project.models import Camera

        m = _media("cam.wav", 180.0).model_copy(update={"path": str(files["Mic"])})
        p.cameras.append(Camera(id="c", label="Cam", recordings=[Recording(id="r-cam", files=[m.path], media=[m], duration_s=180.0)]))
        p.sync["r-cam"] = SyncResult(offset_s=5.0, drift_ppm=0.0, confidence=0.9, status="ok")

    client.app.state.services.mutate(pid, camera)
    assert default_room_camera(client.app.state.services.load(pid), (10.0, 170.0)) == "c"


def test_a_room_sounds_preview_never_waits_behind_the_cameras(client, media, zoom):
    """Its sound is ready in seconds; behind two long camera previews it said "Waiting its turn" for half an hour."""
    pid = new_project(client)
    add(client, pid, media[0])
    add(client, pid, zoom)
    wait_idle(client, pid)
    (room,) = rooms(client, pid)
    svc = client.app.state.services
    hold = threading.Event()
    busy = [svc.jobs.submit("proxy", "another set", f"r{i}", lambda _p: hold.wait(60)) for i in range(svc.jobs._executor._max_workers)]
    try:
        job = svc.submit_proxy(pid, room["recordings"][0]["id"])
        assert svc.jobs.wait(job.id, 30) and svc.jobs.get(job.id).status == "done"
    finally:
        hold.set()
    assert all(svc.jobs.wait(j.id, 10) for j in busy)
