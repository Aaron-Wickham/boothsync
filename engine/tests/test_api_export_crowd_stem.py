"""The export routes with a real room camera: the crowd stem beside the export, what "Hear it" plays,
headroom, and the cheap "changed since export" check."""
from __future__ import annotations

import io
import wave
import xml.etree.ElementTree as ET
from pathlib import Path
from types import SimpleNamespace
from urllib.parse import unquote

import numpy as np
import pytest
import soundfile as sf

from conftest import make_wav
from boothsync.api import export as export_api
from boothsync.project.models import Recording, SyncResult

from test_analysis_effective import bar_t
from test_api import client, media, new_camera  # noqa: F401
from test_api_analysis import fake, wait_status, with_master  # noqa: F401
from test_api_edit import gen
from test_api_export import clock, rig, url  # noqa: F401
from test_export_full_set import _media

SR = 48000
CAM_S = 80.0  # the room camera records master [-2, 78]


@pytest.fixture
def live(client, media, fake, tmp_path):
    """An analysed project (music 0-240 s) whose one camera has real sound: 80 s of noise from master -2 s."""
    pid = with_master(client, media[0], name="Gig")
    wait_status(client, pid, "ready")
    cam = new_camera(client, pid, label="GOPRO 1")
    rng = np.random.default_rng(7)
    wav = make_wav(tmp_path, "room.wav", (rng.standard_normal(int(CAM_S * SR)) * 0.2).astype(np.float32))

    def apply(p):
        c = next(c for c in p.cameras if c.id == cam)
        m = _media("room.wav", CAM_S).model_copy(update={"path": str(wav)})
        c.recordings.append(Recording(id="r-room", files=[str(wav)], media=[m], duration_s=CAM_S))
        p.sync["r-room"] = SyncResult(offset_s=-2.0, drift_ppm=30.0, confidence=0.9, status="ok")
        p.master_audio = p.master_audio.model_copy(update={"duration_s": 245.0})  # as long as its music map says

    client.app.state.services.mutate(pid, apply)
    gen(client, pid)
    export_api._GAINS.clear()
    return pid, cam, wav


def _stems(client, pid):
    return sorted((client.app.state.store.project_dir(pid) / "exports" / "crowd").glob("*.wav"))


def _samples(r):
    """The preview's left channel (it is stereo; this camera is mono, so both sides are the same)."""
    with wave.open(io.BytesIO(r.content)) as w:
        assert w.getnchannels() == 2
        return np.frombuffer(w.readframes(w.getnframes()), dtype=np.int16).astype(np.float64)[::2] / 32767


def test_the_crowd_is_exported_as_one_stem_on_the_masters_clock(client, live, clock):
    pid, *_ = live
    client.patch(url(pid, "/settings"), json={"crowd_level": "medium"})
    body = client.post(url(pid, "/premiere")).json()
    (stem,) = _stems(client, pid)
    assert stem.name.startswith("Gig full set ") and not list(stem.parent.glob("*.part"))
    root = ET.fromstring(Path(body["path"]).read_text("utf-8"))
    assert f"file://localhost{stem}" in {unquote(u.text) for u in root.iter("pathurl")}
    sound = [c.findtext("name") for c in root.iterfind("sequence/media/audio/track/clipitem")]
    assert "room.wav" not in sound  # never the camera's own file under the music
    items = [c for c in root.iter("clipitem") if c.findtext("name") == stem.name]
    assert len(items) == 1 and (items[0].findtext("start"), items[0].findtext("in")) == ("0", "0")
    seq = body["sequence"]
    info = sf.info(str(stem))
    assert (info.samplerate, info.channels) == (48000, 1)
    assert info.frames == pytest.approx(seq["duration_s"] * 48000, abs=1)
    assert int(items[0].findtext("end")) == round(seq["duration_s"] * seq["fps"])
    # the same export again: the stem is there already, not rendered twice
    again = client.post(url(pid, "/premiere")).json()
    assert _stems(client, pid) == [stem] and again["path"] != body["path"]
    assert client.get(url(pid)).json()["done"] is True


def test_crowd_off_renders_no_stem(client, live, clock):
    pid, *_ = live
    client.post(url(pid, "/premiere"))
    assert _stems(client, pid) == []


def test_a_room_camera_that_cannot_be_read_leaves_the_crowd_out_and_says_so(client, rig, clock, monkeypatch):
    pid, *_ = rig  # GOPRO 1's files are not on this machine
    gen(client, pid)
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: 0.0)
    client.patch(url(pid, "/settings"), json={"crowd_level": "high"})
    body = client.post(url(pid, "/premiere")).json()
    assert "GOPRO 1's sound could not be read, so the crowd was left out." in body["warnings"]
    assert _stems(client, pid) == [] and "crowd/" not in Path(body["path"]).read_text("utf-8")


def test_master_plus_crowd_over_the_ceiling_is_a_warning(client, live, clock, monkeypatch):
    pid, *_ = live
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: 0.0)
    monkeypatch.setattr(export_api, "master_peak_db", lambda path: -0.5)
    client.patch(url(pid, "/settings"), json={"crowd_level": "high"})
    warnings = client.post(url(pid, "/premiere")).json()["warnings"]
    (w,) = [x for x in warnings if "peak" in x]
    assert w.startswith("The master and the crowd together can peak at about +") and "in Premiere" in w
    # a master with room to spare under a quiet crowd: nothing to say
    monkeypatch.setattr(export_api, "master_peak_db", lambda path: -12.0)
    client.patch(url(pid, "/settings"), json={"crowd_level": "custom", "crowd_custom_db": -30})
    assert not [x for x in client.post(url(pid, "/premiere")).json()["warnings"] if "peak" in x]


def test_hear_it_plays_what_the_stem_holds(client, live, clock, monkeypatch):
    """The preview and the export read the bed the same way: same drift correction, same samples."""
    pid, *_ = live
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: 0.0)
    monkeypatch.setattr(export_api, "clip_samples",
                        lambda path, a, b, sr=48000, channels=1: np.zeros((int(round((b - a) * sr)), channels), dtype=np.float32))
    # flat (the ride lives in the Level keys, not in the stem), the PA taken out as the stem has it
    client.patch(url(pid, "/settings"), json={"crowd_level": "custom", "crowd_custom_db": 0, "crowd_ride": False})
    r = client.get(url(pid, "/preview"), params={"which": "crowd"})
    w0 = float(r.headers["x-window-start"])
    heard = _samples(r)
    client.post(url(pid, "/premiere"))
    stem, sr = sf.read(str(_stems(client, pid)[0]), dtype="float64")
    start = -float(client.get(url(pid)).json()["effective"]["lead_s"])  # frame 0 (music starts at 0, on a frame)
    i0 = round((w0 - start) * sr)
    assert np.max(np.abs(heard - stem[i0: i0 + len(heard)])) < 3 / 32768


def test_the_preview_never_hard_clips(client, live, monkeypatch):
    pid, cam, wav = live
    sf.write(str(wav), np.full(int(CAM_S * SR), 0.9, dtype=np.float32), SR, subtype="PCM_16")
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: 0.0)
    monkeypatch.setattr(export_api, "clip_samples",
                        lambda path, a, b, sr=48000, channels=1: np.full((int(round((b - a) * sr)), channels), 0.9, dtype=np.float32))
    client.patch(url(pid, "/settings"), json={"crowd_level": "high"})
    x = _samples(client.get(url(pid, "/preview"), params={"which": "crowd"}))
    assert 0.9 < np.max(x) < 0.999  # 0.9 + 0.45 would be 1.35: bent under full scale, not flattened at it


def test_the_changed_since_export_check_builds_nothing(client, live, clock, monkeypatch):
    """GET /export is asked often. It compares a fingerprint of what the export is made from: no sequence
    is built, nothing is measured and no still or stem is rendered for it."""
    pid, *_ = live
    client.patch(url(pid, "/settings"), json={"crowd_level": "medium"})
    client.post(url(pid, "/premiere"))
    for name in ("full_set_sequence", "write_xmeml", "ensure_stem", "_measured_gain", "master_peak_db"):
        monkeypatch.setattr(export_api, name, lambda *a, _n=name, **k: pytest.fail(f"{_n} ran for a view"))
    monkeypatch.setattr(export_api, "one_shot", lambda *a, **k: pytest.fail("a process ran for a view"))
    assert client.get(url(pid)).json()["done"] is True
    assert client.patch(url(pid, "/settings"), json={"crowd_level": "low"}).json()["done"] is False
    assert client.patch(url(pid, "/settings"), json={"crowd_level": "medium"}).json()["done"] is True
    # a camera moved on the master: the export is out of date
    client.app.state.services.mutate(pid, lambda p: p.sync.__setitem__(
        "r-room", p.sync["r-room"].model_copy(update={"nudge_s": 0.04})))
    assert client.get(url(pid)).json()["done"] is False


def test_what_a_build_reports_becomes_an_export_warning(client, live, clock, monkeypatch):
    """E.g. a held frame's still that could not be written (the builder says so in `problems`)."""
    pid, *_ = live
    real = export_api.full_set_sequence

    def build(*a, problems=None, **k):
        seq = real(*a, problems=problems, **k)
        if problems is not None:
            problems.append("A held frame's picture couldn't be saved.")
        return seq

    monkeypatch.setattr(export_api, "full_set_sequence", build)
    assert "A held frame's picture couldn't be saved." in client.post(url(pid, "/premiere")).json()["warnings"]


def test_hear_it_goes_to_the_first_drop_that_is_shown():
    d = lambda t, visible: SimpleNamespace(t=t, visible=visible)  # noqa: E731
    a = SimpleNamespace(drops=[d(10.0, False), d(50.0, True), d(30.0, True)], songs=[], music_span=(0.0, 100.0), zero_s=None)
    assert export_api.crowd_moment(a) == (30.0, "Drop 1")  # not the hidden one at 10 s, nor the list's first
    a = SimpleNamespace(drops=[d(10.0, False)], songs=[], music_span=(0.0, 100.0), zero_s=None)
    assert export_api.crowd_moment(a) == (50.0, None)  # only a possible drop: the middle of the music


def test_a_clip_with_crowd_gets_its_own_stem_ramped_where_the_camera_stops(client, live, clock, monkeypatch):
    pid, cam, _ = live
    monkeypatch.setattr(export_api, "_measured_gain", lambda *a, **k: 0.0)
    r = client.patch(f"/api/projects/{pid}/clips", json={"ops": [{"op": "add_span", "start": bar_t(30), "end": bar_t(46)}]})
    cid = r.json()["added"]  # 54.4 - 84.4 s: the camera's sound stops at 78 s
    assert client.patch(f"/api/projects/{pid}/clips/crowd", json={"level": "high", "camera_id": cam}).status_code == 200
    client.app.state.services.mutate(pid, lambda p: setattr(p.clip_crowd, "ride", False))  # a flat level here
    body = client.post(url(pid, "/clips"), json={"ids": [cid]}).json()
    assert body["exported"] == [cid], body
    (stem,) = _stems(client, pid)
    root = ET.fromstring(Path(body["path"]).read_text("utf-8"))
    (item,) = [c for c in root.iter("clipitem") if c.findtext("name") == stem.name]
    assert (item.findtext("start"), item.findtext("in")) == ("0", "0")
    assert "room.wav" not in [c.findtext("name") for c in root.iterfind("sequence/media/audio/track/clipitem")]
    x, sr = sf.read(str(stem), dtype="float64")
    assert len(x) == pytest.approx(30.0 * sr, abs=sr / 20)
    # the camera's sound ends at master -2 + 80 s on its own (fast) clock; the stem starts within a frame of the clip
    end = int(np.flatnonzero(x)[-1])
    assert end / sr == pytest.approx(-2.0 + CAM_S * (1 + 30e-6) - bar_t(30), abs=0.025)
    assert np.max(np.abs(x[end - sr: end - sr // 2])) > 0.1 and abs(x[end - 48]) < 0.02  # faded out, not cut
    levels = [float(v.text) for p in item.iter("parameter") if p.findtext("parameterid") == "level" for v in p.iter("value")]
    assert min(levels) == pytest.approx(0.0, abs=1e-6) and max(levels) == pytest.approx(10 ** (-6 / 20), abs=1e-3)
    # the clip's "Hear it" reads the same bed
    assert client.get(url(pid, "/preview"), params={"which": "clip", "clip_id": cid}).status_code == 200


def test_a_full_set_export_reports_its_steps_while_it_runs(client, live, clock, monkeypatch):
    pid, *_ = live
    client.patch(url(pid, "/settings"), json={"crowd_level": "medium", "posters": False})
    assert client.get(url(pid, "/progress")).json() == {"running": False, "step": "", "progress": 0.0}
    seen: list[tuple[str, float]] = []
    real = export_api.ensure_stem

    def watched(*a, **k):
        def tell(f):
            k_progress(f)
            (e,) = client.app.state.exports.active(pid)
            seen.append((e.step, e.progress))
        k_progress = k.pop("progress")
        return real(*a, progress=tell, **k)

    monkeypatch.setattr(export_api, "ensure_stem", watched)
    assert client.post(url(pid, "/premiere")).status_code == 200
    assert seen and {s for s, _ in seen} == {"Crowd sound"}
    assert [p for _, p in seen] == sorted(p for _, p in seen)
    assert 0.0 < seen[-1][1] < 1.0  # the crowd sound is most of the bar, not all of it
    assert client.get(url(pid, "/progress")).json()["running"] is False


def test_the_steps_follow_the_settings():
    from boothsync.project.models import ExportSettings

    assert export_api.export_steps(ExportSettings()) == ["Writing files", "Posters"]
    on = ExportSettings(crowd_level="high", loudness="youtube", posters=False)
    assert export_api.export_steps(on) == ["Crowd sound", "Loudness", "Writing files"]

    class Reg:
        def __init__(self):
            self.said = []

        def report(self, pid, what, step, progress):
            self.said.append((step, round(progress, 3)))

    reg = Reg()
    steps = export_api.Steps("p", ["Crowd sound", "Writing files", "Posters"], reg)
    steps("Crowd sound", 0.5)
    steps("Loudness", 0.5)  # not in this export: nothing said
    steps("Posters", 1.0)
    assert reg.said == [("Crowd sound", 0.4), ("Posters", 1.0)]
