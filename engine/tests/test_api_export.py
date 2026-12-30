"""Export routes: view, settings, the XML file, the sound preview and reveal."""
from __future__ import annotations

import hashlib
import io
import re
import wave
import xml.etree.ElementTree as ET
from datetime import datetime
from pathlib import Path

import pytest

from boothsync.api import export as export_api
from boothsync.api import system as system_api
from boothsync.project.models import Recording, SyncResult

from test_api import new_camera, new_project
from test_api import client, media  # noqa: F401
from test_api_analysis import EVIL, fake, patch as patch_overrides, wait_status, with_master  # noqa: F401
from test_api_edit import gen
from test_analysis_effective import make_stored
from test_export_full_set import _media


def url(pid, tail=""):
    return f"/api/projects/{pid}/export{tail}"


def add_rec(client, pid, cam, rec_id, offset=-20.0, duration=400.0, audio=True, w=3840):
    def apply(p):
        c = next(c for c in p.cameras if c.id == cam)
        m = _media(f"{rec_id}.mp4", duration, w=w, h=w * 9 // 16, audio=audio)
        c.recordings.append(Recording(id=rec_id, files=[m.path], media=[m], duration_s=duration))
        p.sync[rec_id] = SyncResult(offset_s=offset, drift_ppm=0.0, confidence=0.9, status="ok")

    client.app.state.services.mutate(pid, apply)


@pytest.fixture
def rig(client, media, fake):
    """An analysed project with a master and two cameras: GOPRO 1 (sound) and Quiet (no sound)."""
    pid = with_master(client, media[0], name="Gig")
    wait_status(client, pid, "ready")
    loud = new_camera(client, pid, label="GOPRO 1")
    quiet = new_camera(client, pid, label="Quiet")
    add_rec(client, pid, loud, "r-loud")
    add_rec(client, pid, quiet, "r-quiet", audio=False)
    return pid, loud, quiet


@pytest.fixture
def clock(monkeypatch):
    t = {"now": datetime(2026, 11, 18, 14, 5, 7)}
    monkeypatch.setattr(export_api, "now", lambda: t["now"])
    return t


@pytest.fixture
def reveals(monkeypatch):
    seen = []
    monkeypatch.setattr(export_api, "run_reveal", seen.append)
    return seen


def test_view_without_an_edit_is_blocked(client, rig):
    pid, loud, _ = rig
    v = client.get(url(pid)).json()
    assert v["status"] == "blocked" and v["blocked_reason"] == "no_edit" and v["done"] is False
    assert v["music"] == [0.0, 240.0]
    assert v["room_camera_id"] == loud
    assert v["settings"] == {"lead_s": 15, "tail_s": 15, "room_camera_id": None, "crowd_level": "off", "crowd_custom_db": -15, "picture_fade_s": 1.0,
                             "room_fade_s": 1.0, "crossfade_s": 2.0,
                             "crowd_remove_pa": True, "crowd_pa_method": "subtract", "crowd_ride": True,
                             "loudness": "off", "loudness_custom_lufs": -14.0, "song_sequences": False, "graded_clips": False,
                             "multicam_sequence": False, "posters": True, "video": None, "folder": None, "file_name": None,
                             "poster_t": None, "description_note": None, "fps": "source", "mp3_quality": "high", "artist": None}
    assert v["last_export"] is None
    assert {c["camera_id"]: c["has_sound"] for c in v["cameras"]} == {loud: True, rig[2]: False}


def test_view_without_analysis_is_blocked(client, media, fake):
    pid = new_project(client)
    v = client.get(url(pid)).json()
    assert v["status"] == "blocked" and v["blocked_reason"] == "no_analysis" and v["music"] is None


def test_ready_view_has_effective_and_limits(client, rig):
    pid, *_ = rig
    gen(client, pid)
    v = client.get(url(pid)).json()
    assert v["status"] == "ready" and v["blocked_reason"] is None
    # GOPRO 1's own picture reaches as far as its sound: nothing ends early because of the room sound
    assert v["limits"] == {"lead_min": 1, "lead_max": 20, "tail_min": 1, "tail_max": 140, "lead_room": None, "tail_room": None}
    assert v["effective"] == {"lead_s": 15, "tail_s": 15, "start": -15.0, "end": 255.0,
                              "lead_clamped": False, "tail_clamped": False}


def test_patch_returns_clamped_effective_and_keeps_the_ask(client, rig):
    pid, *_ = rig
    gen(client, pid)
    v = client.patch(url(pid, "/settings"), json={"lead_s": 100, "crossfade_s": 3.0}).json()
    assert v["settings"]["lead_s"] == 100 and v["settings"]["crossfade_s"] == 3.0
    assert v["effective"]["lead_s"] == 20 and v["effective"]["lead_clamped"] is True


def test_patch_validation(client, rig):
    pid, loud, quiet = rig
    for body in ({"crossfade_s": 0.3}, {"lead_s": "x"}, {"nope": 1}, {"last_export": None}, [1]):
        r = client.patch(url(pid, "/settings"), json=body)
        assert r.status_code == 400 and r.json()["error"] == "invalid_body", body
    r = client.patch(url(pid, "/settings"), json={"room_camera_id": quiet})
    assert r.status_code == 400 and r.json()["error"] == "no_sound"
    r = client.patch(url(pid, "/settings"), json={"room_camera_id": loud})
    assert r.status_code == 200 and r.json()["settings"]["room_camera_id"] == loud


def test_music_shorter_than_two_crossfades(client, media, fake):
    fake.make = lambda: make_stored(bars=2)  # 3.75 s of music
    pid = with_master(client, media[0])
    wait_status(client, pid, "ready")
    cam = new_camera(client, pid, label="GOPRO 1")
    add_rec(client, pid, cam, "r1")
    gen(client, pid)
    v = client.get(url(pid)).json()
    assert v["status"] == "blocked" and v["blocked_reason"] == "music_too_short" and v["effective"] is None
    for r in (client.post(url(pid, "/premiere")), client.get(url(pid, "/preview"), params={"which": "intro"})):
        assert r.status_code == 409 and r.json()["error"] == "music_too_short"
    assert client.patch(url(pid, "/settings"), json={"crossfade_s": 0.5}).json()["status"] == "ready"


def test_premiere_writes_a_parseable_file_and_done_tracks_the_settings(client, rig, clock):
    pid, *_ = rig
    gen(client, pid)
    r = client.post(url(pid, "/premiere"))
    assert r.status_code == 200, r.text
    body = r.json()
    path = Path(body["path"])
    assert path.name == "Gig.xml"
    assert path.parent == client.app.state.store.project_dir(pid) / "exports"
    assert ET.fromstring(path.read_text("utf-8")).tag == "xmeml"
    assert isinstance(body["warnings"], list)
    v = client.get(url(pid)).json()
    assert v["done"] is True
    assert v["last_export"]["path"] == str(path)
    # a hash of what the export is made from (not of the file: the view must not build one to compare)
    assert re.fullmatch(r"[0-9a-f]{64}", v["last_export"]["fingerprint"])
    assert v["last_export"]["fingerprint"] != hashlib.sha256(path.read_bytes()).hexdigest()
    assert client.patch(url(pid, "/settings"), json={"picture_fade_s": 2.0}).json()["done"] is False
    assert client.patch(url(pid, "/settings"), json={"picture_fade_s": 1.0}).json()["done"] is True


def test_a_second_write_that_says_nothing_gets_a_number(client, rig, clock):
    pid, *_ = rig
    gen(client, pid)
    a = Path(client.post(url(pid, "/premiere")).json()["path"])
    b = Path(client.post(url(pid, "/premiere")).json()["path"])
    c = Path(client.post(url(pid, "/premiere")).json()["path"])
    assert (a.name, b.name, c.name) == ("Gig.xml", "Gig (2).xml", "Gig (3).xml")


def test_warnings_name_offline_files_and_a_clamped_lead(client, rig, clock):
    pid, loud, _ = rig
    add_rec(client, pid, loud, "r-late", offset=-1.0)  # a second recording: nothing to see here
    gen(client, pid)
    client.patch(url(pid, "/settings"), json={"lead_s": 600})
    warnings = client.post(url(pid, "/premiere")).json()["warnings"]
    assert "GOPRO 1's files are offline: Premiere will ask you to find them." in warnings
    assert any(w.startswith("The lead was shortened from 600 s to ") for w in warnings)


def test_warning_for_upscaled_sources(client, media, fake, clock):
    pid = with_master(client, media[0])
    wait_status(client, pid, "ready")
    cam = new_camera(client, pid, label="Phone")
    add_rec(client, pid, cam, "r1", w=1280)
    gen(client, pid)
    warnings = client.post(url(pid, "/premiere")).json()["warnings"]
    assert any(w.startswith("Phone is smaller than the sequence") for w in warnings)


def test_stale_edit_and_no_edit_are_409(client, rig):
    pid, loud, _ = rig
    r = client.post(url(pid, "/premiere"))
    assert r.status_code == 409 and r.json()["error"] == "no_edit"
    gen(client, pid)
    client.app.state.services.mutate(
        pid, lambda p: p.sync.__setitem__("r-loud", p.sync["r-loud"].model_copy(update={"nudge_s": 0.2})))
    r = client.post(url(pid, "/premiere"))
    assert r.status_code == 409 and r.json()["error"] == "edit_stale"
    assert client.get(url(pid)).json()["blocked_reason"] == "edit_stale"


def test_offline_master_is_409(client, rig, media):
    pid, *_ = rig
    gen(client, pid)
    media[0].rename(media[0].with_name("moved.wav"))
    r = client.post(url(pid, "/premiere"))
    assert r.status_code == 409 and r.json()["error"] == "master_offline"
    assert client.get(url(pid)).json()["blocked_reason"] == "master_offline"


def _wav(r):
    with wave.open(io.BytesIO(r.content)) as w:
        return w.getnchannels(), w.getframerate(), w.getnframes()


def test_preview_is_a_48k_stereo_wav_with_its_window_start(client, rig):
    pid, *_ = rig
    gen(client, pid)
    r = client.get(url(pid, "/preview"), params={"which": "intro"})
    assert r.status_code == 200 and r.headers["content-type"] == "audio/wav"
    # lead 15 s: window [-15, 0 + 2 + 2] = 19 s
    assert _wav(r) == (2, 48000, 19 * 48000) and float(r.headers["x-window-start"]) == -15.0
    r = client.get(url(pid, "/preview"), params={"which": "outro"})
    assert _wav(r) == (2, 48000, 19 * 48000) and float(r.headers["x-window-start"]) == 240.0 - 4
    assert client.get(url(pid, "/preview"), params={"which": "middle"}).status_code in (400, 422)


def test_preview_is_trimmed_to_thirty_seconds(client, rig):
    pid, *_ = rig
    gen(client, pid)
    client.patch(url(pid, "/settings"), json={"lead_s": 40, "tail_s": 40})
    add_rec(client, pid, rig[1], "r-wide", offset=-60.0)
    r = client.get(url(pid, "/preview"), params={"which": "intro"})
    n = _wav(r)[2]
    assert n == 30 * 48000 and float(r.headers["x-window-start"]) == pytest.approx(4 - 30)
    r = client.get(url(pid, "/preview"), params={"which": "outro"})
    assert _wav(r)[2] == 30 * 48000 and float(r.headers["x-window-start"]) == 236.0


def test_reveal_only_inside_exports(client, rig, clock, reveals, tmp_path):
    pid, *_ = rig
    gen(client, pid)
    written = client.post(url(pid, "/premiere")).json()["path"]
    r = client.post(url(pid, "/reveal"), json={"path": written})
    assert r.status_code == 204 and reveals == [Path(written).resolve()]
    outside = tmp_path / "x.xml"
    outside.write_text("x")
    for bad in (str(outside), str(Path(written).parent / ".." / "project.json"), str(Path(written).parent)):
        r = client.post(url(pid, "/reveal"), json={"path": bad})
        assert r.status_code == 400, bad
    assert client.post(url(pid, "/reveal"), json={}).status_code == 400
    assert len(reveals) == 1


def test_mutating_routes_refuse_a_foreign_origin(client, rig, reveals):
    pid, *_ = rig
    gen(client, pid)

    def view():
        v = client.get(url(pid)).json()
        v["saves"].pop("free")  # the disk's own number: it moves by itself
        return v

    before = view()
    for method, tail, body in [("post", "/premiere", None), ("patch", "/settings", {"lead_s": 5}),
                               ("post", "/reveal", {"path": "/x"}), ("post", "/open-premiere", {"path": "/x"})]:
        r = client.request(method, url(pid, tail), json=body, headers=EVIL)
        assert r.status_code == 403 and r.json() == {"error": "forbidden_origin"}, tail
    assert view() == before and reveals == []


# -- open in Premiere (the apps folder is a temp folder; `open` is never run) ----------------


@pytest.fixture
def opens(monkeypatch):
    seen = []
    monkeypatch.setattr(export_api, "run_open", lambda app, path: seen.append((app, path)))
    return seen


@pytest.fixture
def apps(monkeypatch, tmp_path):
    """Two empty apps folders standing in for /Applications and ~/Applications."""
    roots = [tmp_path / "Applications", tmp_path / "home-Applications"]
    for r in roots:
        r.mkdir()
    monkeypatch.setattr(system_api, "app_dirs", lambda: roots)
    return roots


def test_premiere_not_installed(client, apps):
    (apps[0] / "Adobe Photoshop 2026.app").mkdir()
    assert client.get("/api/system/premiere").json() == {"installed": False, "name": None}


def test_premiere_finds_the_newest_one_level_down_or_in_either_folder(client, apps):
    (apps[0] / "Adobe Premiere Pro 2025" / "Adobe Premiere Pro 2025.app").mkdir(parents=True)
    assert client.get("/api/system/premiere").json() == {"installed": True, "name": "Adobe Premiere Pro 2025"}
    (apps[1] / "Adobe Premiere Pro 2026.app").mkdir()
    (apps[0] / "Adobe Premiere Pro 2026" / "Adobe Premiere Pro 2026.app").mkdir(parents=True)
    (apps[0] / "Adobe Premiere Pro 2027.app").write_text("a file, not a bundle")
    assert client.get("/api/system/premiere").json()["name"] == "Adobe Premiere Pro 2026"
    assert system_api.find_premiere().name == "Adobe Premiere Pro 2026.app"


def test_open_in_premiere_opens_the_exported_xml(client, rig, clock, apps, opens):
    pid, *_ = rig
    gen(client, pid)
    app = apps[0] / "Adobe Premiere Pro 2026" / "Adobe Premiere Pro 2026.app"
    app.mkdir(parents=True)
    written = client.post(url(pid, "/premiere")).json()["path"]
    r = client.post(url(pid, "/open-premiere"), json={"path": written})
    assert r.status_code == 204, r.text
    assert opens == [(app, Path(written).resolve())]


def test_open_in_premiere_only_takes_an_exported_xml(client, rig, clock, apps, opens, tmp_path):
    pid, *_ = rig
    gen(client, pid)
    (apps[0] / "Adobe Premiere Pro 2026.app").mkdir()
    body = client.post(url(pid, "/premiere")).json()
    outside = tmp_path / "x.xml"
    outside.write_text("x")
    exports = Path(body["path"]).parent
    for bad in (str(outside), str(exports / ".." / "project.json"), str(exports), body["chapters_path"]):
        r = client.post(url(pid, "/open-premiere"), json={"path": bad})
        assert r.status_code == 400, bad
    assert client.post(url(pid, "/open-premiere"), json={}).status_code == 400
    r = client.post(url(pid, "/open-premiere"), json={"path": str(exports / "gone.xml")})
    assert r.status_code == 404 and r.json()["error"] == "not_found"
    assert opens == []


def test_open_in_premiere_without_premiere_is_409(client, rig, clock, apps, opens):
    pid, *_ = rig
    gen(client, pid)
    written = client.post(url(pid, "/premiere")).json()["path"]
    r = client.post(url(pid, "/open-premiere"), json={"path": written})
    assert r.status_code == 409 and r.json()["error"] == "premiere_not_found"
    assert opens == []


def test_unknown_project_is_404(client):
    assert client.get(url("nope")).status_code == 404


def test_unreadable_room_sound_warns_and_is_not_cached(client, rig, clock, monkeypatch):
    from boothsync.media.ffmpeg import FFmpegError

    pid, *_ = rig
    gen(client, pid)
    export_api._GAINS.clear()

    def boom(*a, **k):
        raise FFmpegError("cannot decode")

    monkeypatch.setattr(export_api, "measured_room_gain_db", boom)
    warnings = client.post(url(pid, "/premiere")).json()["warnings"]
    assert warnings.count("GOPRO 1's sound could not be read, so its level was not matched.") == 1
    assert export_api._GAINS == {}


def test_an_existing_file_is_never_overwritten(client, rig, clock):
    pid, *_ = rig
    gen(client, pid)
    exports = client.app.state.store.project_dir(pid) / "exports"
    exports.mkdir(parents=True, exist_ok=True)
    taken = exports / "Gig.xml"
    taken.write_text("mine")
    path = Path(client.post(url(pid, "/premiere")).json()["path"])
    assert path.name == "Gig (2).xml" and taken.read_text() == "mine"


def test_create_steps_past_a_file_that_appears_between_check_and_write(tmp_path):
    (tmp_path / "Gig full set 2026-11-18 1405.xml").write_text("a")
    (tmp_path / "Gig full set 2026-11-18 1405 (2).xml").write_text("b")
    p = export_api._create(tmp_path, "Gig", datetime(2026, 11, 18, 14, 5), "x")
    assert p.name.endswith("(3).xml") and p.read_text() == "x"


def test_a_room_gain_at_premieres_cap_warns(client, rig, clock, monkeypatch):
    from boothsync.export.loudness import MAX_DB

    pid, *_ = rig
    gen(client, pid)
    export_api._GAINS.clear()
    monkeypatch.setattr(export_api, "measured_room_gain_db", lambda *a, **k: MAX_DB)
    warnings = client.post(url(pid, "/premiere")).json()["warnings"]
    assert warnings.count(
        "GOPRO 1's sound is much quieter than the master, so it stays a little quieter in Premiere.") == 1
    export_api._GAINS.clear()
    monkeypatch.setattr(export_api, "measured_room_gain_db", lambda *a, **k: 6.0)
    warnings = client.post(url(pid, "/premiere")).json()["warnings"]
    assert not [w for w in warnings if "much quieter" in w]
    export_api._GAINS.clear()


def test_clamp_warnings_say_which_way_the_handle_moved(client, rig, clock):
    pid, *_ = rig
    gen(client, pid)
    client.patch(url(pid, "/settings"), json={"lead_s": 0, "tail_s": 0})
    warnings = client.post(url(pid, "/premiere")).json()["warnings"]
    assert "The start moved to 1 s before the music so the fades fit." in warnings
    assert "The end moved to 1 s after the music so the fades fit." in warnings
    assert not [w for w in warnings if "shortened" in w]
    client.patch(url(pid, "/settings"), json={"lead_s": 600, "tail_s": 15})
    warnings = client.post(url(pid, "/premiere")).json()["warnings"]
    assert "The lead was shortened from 600 s to 20 s: the cameras do not reach further back." in warnings


def test_a_room_sound_that_stops_early_is_what_the_warning_names(client, rig, clock):
    """The cameras film on after the music; the room recording doesn't: the end is short because of it."""
    pid, _, quiet = rig

    def longer(p):  # Quiet (picture only) films a minute before and after GOPRO 1, whose sound is the room sound
        rec = next(r for c in p.cameras if c.id == quiet for r in c.recordings)
        rec.duration_s += 120
        p.sync[rec.id] = p.sync[rec.id].model_copy(update={"offset_s": p.sync[rec.id].offset_s - 60})

    client.app.state.services.mutate(pid, longer)
    gen(client, pid)
    client.patch(url(pid, "/settings"), json={"lead_s": 600, "tail_s": 600})
    lim = client.get(url(pid)).json()["limits"]
    assert (lim["lead_room"], lim["tail_room"]) == ("GOPRO 1", "GOPRO 1")
    warnings = client.post(url(pid, "/premiere")).json()["warnings"]
    assert f"The lead was shortened from 600 s to {lim['lead_max']} s: the room sound (GOPRO 1) starts there." in warnings
    assert f"The tail was shortened from 600 s to {lim['tail_max']} s: the room sound (GOPRO 1) stops there." in warnings
    assert not [w for w in warnings if "do not reach further" in w]


def test_preview_room_sound_rises_from_where_it_starts(client, media, fake, monkeypatch):
    """The room camera's sound starts after S (the 1 s minimum lead): the preview fades it in from its own
    first moment, as the export's room item does, instead of starting at full level."""
    pid = with_master(client, media[0], name="Gig")
    wait_status(client, pid, "ready")
    cam = new_camera(client, pid, label="GOPRO 1")
    add_rec(client, pid, cam, "r1", offset=-0.5)  # sound from master -0.5 s; music starts at 0
    gen(client, pid)
    assert client.get(url(pid)).json()["effective"]["lead_s"] == 1
    import numpy as np

    # the room sound is read through the bed (as the exported stem is): a steady 1.0 wherever it has sound
    monkeypatch.setattr(export_api.Bed, "read", lambda self, t0, n: np.array(
        [[1.0 if any(s.a <= t0 + i / 48000 <= s.b for s in self.stretches) else 0.0] for i in range(0, n, 480)],
        dtype=np.float32).repeat(480, axis=0)[:n])
    monkeypatch.setattr(export_api, "clip_samples",
                        lambda path, a, b, sr=48000, channels=1: np.zeros((int(round((b - a) * sr)), channels), dtype=np.float32))
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: 0.0)
    r = client.get(url(pid, "/preview"), params={"which": "intro"})
    assert float(r.headers["x-window-start"]) == -1.0
    with wave.open(io.BytesIO(r.content)) as w:
        raw = np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float64)[::2] / 32767
    at = lambda t: raw[int(round((t + 1.0) * 48000))]  # noqa: E731
    assert at(-0.5) == pytest.approx(0.0, abs=1e-3)  # its first moment: silent, not full level
    assert at(0.0) == pytest.approx(0.7071, abs=2e-3)  # half way up its own 1 s ramp


# ------------------------------------------------------------------ YouTube chapters

FEW = "YouTube needs at least 3 chapters to show them. Split the set into songs on the song map (Drops step) first."
FAILED = "Couldn't save the YouTube chapters file. Copy them from the panel."


@pytest.fixture
def rig3(client, media, fake):
    """Like `rig`, but the music is split into three songs."""
    fake.make = lambda: make_stored(song_bounds=(40, 80))
    pid = with_master(client, media[0], name="Gig")
    wait_status(client, pid, "ready")
    cam = new_camera(client, pid, label="GOPRO 1")
    add_rec(client, pid, cam, "r-loud")
    return pid


def test_view_has_chapters_when_ready(client, rig3):
    pid = rig3
    assert client.get(url(pid)).json()["chapters"] is None  # blocked: no edit yet
    gen(client, pid)
    v = client.get(url(pid)).json()
    assert v["status"] == "ready"
    ch = v["chapters"]
    assert ch["lines"][0]["time"] == "0:00" and len(ch["lines"]) == 3 and ch["ok"] is True
    assert ch["text"].endswith("\n")


def test_premiere_writes_chapters_txt_beside_xml(client, rig3, clock):
    pid = rig3
    gen(client, pid)
    view = client.get(url(pid)).json()
    body = client.post(url(pid, "/premiere")).json()
    assert body["chapters_path"] == body["path"][:-4] + " YouTube chapters.txt"
    assert Path(body["chapters_path"]).read_text("utf-8") == view["chapters"]["text"]


def test_premiere_answer_says_what_the_file_holds(client, rig3, clock):
    """The sequence's size, rate and length, and the song and drop markers, as the XML has them."""
    pid = rig3
    gen(client, pid)
    body = client.post(url(pid, "/premiere")).json()
    root = ET.fromstring(Path(body["path"]).read_text("utf-8"))
    seq = root.find("sequence")
    fmt = seq.find("media/video/format/samplecharacteristics")
    timebase = int(seq.find("rate/timebase").text)
    ntsc = seq.find("rate/ntsc").text == "TRUE"
    fps = timebase * 1000 / 1001 if ntsc else timebase
    s = body["sequence"]
    assert (s["width"], s["height"]) == (int(fmt.find("width").text), int(fmt.find("height").text))
    assert s["fps"] == pytest.approx(fps, abs=1e-3)
    assert s["duration_s"] == pytest.approx(int(seq.find("duration").text) / fps, abs=1e-3)
    names = [m.find("name").text for m in seq.findall("marker")]
    drops = [n for n in names if re.search(r"Drop \d+$", n)]
    assert body["markers"] == {"songs": 3, "drops": len(drops)}
    assert body["markers"]["drops"] > 0


def test_chapters_txt_failure_is_a_warning(client, rig3, clock, monkeypatch):
    pid = rig3
    gen(client, pid)

    def boom(*a, **k):
        raise OSError("disk full")

    monkeypatch.setattr(export_api.saving, "write_side", boom)
    r = client.post(url(pid, "/premiere"))
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["chapters_path"] is None and FAILED in body["warnings"]
    assert Path(body["path"]).exists()


def test_too_few_chapters_warns_on_export(client, media, fake, clock):
    fake.make = lambda: make_stored(song_bounds=())
    pid = with_master(client, media[0], name="Gig")
    wait_status(client, pid, "ready")
    add_rec(client, pid, new_camera(client, pid, label="GOPRO 1"), "r-loud")
    gen(client, pid)
    body = client.post(url(pid, "/premiere")).json()
    assert FEW in body["warnings"]
    assert Path(body["chapters_path"]).exists()


def test_rename_song_changes_the_chapter_title(client, rig3):
    pid = rig3
    gen(client, pid)
    assert client.get(url(pid)).json()["chapters"]["lines"][0]["title"] == "Song 1"
    r = patch_overrides(client, pid, {"op": "rename_song", "t": 5.0, "name": "Opener"})
    assert r.status_code == 200, r.text
    v = client.get(url(pid)).json()
    assert v["chapters"]["lines"][0]["title"] == "Opener"


def test_a_room_sound_that_ended_before_the_music_did_is_said_so(client, rig, clock):
    pid, _, quiet = rig

    def shorter(p):
        loud = next(r for c in p.cameras if c.id != quiet for r in c.recordings)
        loud.duration_s -= 200

    client.app.state.services.mutate(pid, shorter)
    gen(client, pid)
    client.patch(url(pid, "/settings"), json={"tail_s": 600})
    warnings = client.post(url(pid, "/premiere")).json()["warnings"]
    assert "The tail was shortened from 600 s to 1 s: the room sound (GOPRO 1) stops before the music does." in warnings
