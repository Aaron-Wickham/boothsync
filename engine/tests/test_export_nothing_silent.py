"""An export says what it left out, keeps nothing half made, and never takes a file that isn't its own."""
from __future__ import annotations

import os
import subprocess
import time
from pathlib import Path

import numpy as np
import pytest

from boothsync.api import export as export_api, export_features
from boothsync.export import crowd_stem, graded_clips as gc, posters, render as rendering
from boothsync.export.common import Builder
from boothsync.export.render import fit_peaks, render_mp4, save_sound, work_places
from boothsync.export.timeline import ClipItem, ExportSequence, Media, Param, Rate
from boothsync.grade import Look
from boothsync.jobs.failure import JobError
from boothsync.project.models import Fps

from conftest import make_wav
from test_analysis_effective import bar_t
from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import gen
from test_api_export import clock, rig, url  # noqa: F401
from test_api_export_crowd_stem import live  # noqa: F401
from test_api_export_features import _wait
from test_api_export_video import any_mac, filmed  # noqa: F401
from test_export_crowd_stem import _project, _rec, _sync
from test_export_true_picture import _item, _seq, _video

SR = 48000


def _clip(client, pid, a: int, b: int, **more) -> str:
    """A clip from bar a to bar b."""
    cid = client.patch(f"/api/projects/{pid}/clips", json={"ops": [{"op": "add_span", "start": bar_t(a), "end": bar_t(b)}]}).json()["added"]
    if more:
        client.app.state.services.mutate(pid, lambda p: setattr(p, "clips", [c.model_copy(update=more) if c.id == cid else c for c in p.clips]))
    return cid


def _result(client, pid, job) -> dict:
    assert _wait(client, pid, job["id"])["status"] == "done"
    return client.get(url(pid, f"/render/{job['id']}")).json()


def _noise(seconds: float, ch: int = 1) -> np.ndarray:
    return (np.random.default_rng(3).uniform(-0.3, 0.3, (int(seconds * SR), ch))).astype(np.float32)


# -- a sound that is only half there


@pytest.fixture(params=["wav", "m4a", "mov"])
def half(request, tmp_path):
    """A 40 s sound whose copy stopped halfway, and a whole one beside it."""
    wav = make_wav(tmp_path, "whole.wav", _noise(40, 2))
    out = tmp_path / f"half.{request.param}"
    if request.param == "wav":
        out.write_bytes(wav.read_bytes())
    else:
        picture = ["-f", "lavfi", "-i", "testsrc2=s=64x64:r=10:d=40"] if request.param == "mov" else []
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", str(wav), *picture, "-c:a", "aac", "-movflags", "+faststart", str(out)], check=True)
    os.truncate(out, out.stat().st_size // 2)
    return out, wav


def _sound(path: Path, seconds: int = 40) -> ExportSequence:
    n = seconds * 30
    return _seq([], [Media(id="s", path=str(path), duration=1200, audio_channels=2)], n,
                [ClipItem(name="s", media_id="s", start=0, end=n, src_in=0, src_out=n, params=[Param(name="level", value=1.0)])])


def test_a_half_copied_sound_is_said(tmp_path, half):
    cut, whole = half
    said = [f"{cut.name} stops partway, so its sound is silent from there. Copy it from the card again, then save again."]

    def notes(path, seconds=40, video=False):
        if video:
            return render_mp4(_sound(path, seconds), tmp_path / "o.mp4", lambda _: None).notes
        out: list[str] = []
        save_sound(_sound(path, seconds), tmp_path / "o.wav", notes=out)
        return out

    assert notes(cut) == said and notes(cut, video=True) == said
    assert notes(whole) == [] and notes(whole, video=True) == []
    assert notes(cut, seconds=10) == []  # this part of it is there


def test_a_camera_whose_sound_ends_before_its_picture_is_no_broken_file(tmp_path):
    wav = make_wav(tmp_path, "a.wav", _noise(5))
    cam = tmp_path / "cam.mov"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=64x64:r=10:d=20", "-i", str(wav), "-c:a", "aac", str(cam)], check=True)
    out: list[str] = []
    save_sound(_sound(cam, 20), tmp_path / "o.wav", notes=out)
    assert out == []


def test_a_half_copied_room_sound_is_said_beside_every_export(client, live, clock):
    pid, _, wav = live
    client.patch(url(pid, "/settings"), json={"crowd_level": "medium"})
    os.truncate(wav, wav.stat().st_size // 2)
    export_api._GAINS.clear()
    said = "room.wav stops partway, so its sound is silent from there. Copy it from the card again, then save again."
    assert said in client.post(url(pid, "/premiere")).json()["warnings"]
    job = client.post(url(pid, "/render"), json={"audio": "wav"}).json()
    assert said in _result(client, pid, job)["notes"]


# -- a drive that goes away meanwhile


def test_a_crowd_sound_cut_short_by_a_lost_drive_is_not_kept(tmp_path, monkeypatch):
    wav = make_wav(tmp_path, "r.wav", _noise(60))
    project = _project([_rec("r", [(str(wav), 60.0)])], {"r": _sync(0.0)})
    read = crowd_stem._ReadAhead.read

    def then_gone(self, size):
        if wav.exists():
            got = read(self, size)
            wav.unlink()
            return got
        return b""

    monkeypatch.setattr(crowd_stem._ReadAhead, "read", then_gone)
    assert crowd_stem.ensure_stem(project, "c1", 0.0, 60.0, tmp_path / "crowd", "x") is None
    assert not list((tmp_path / "crowd").iterdir())


def test_a_graded_clip_whose_camera_went_away_is_not_kept(tmp_path, monkeypatch):
    cam = tmp_path / "cam.mp4"
    cam.write_bytes(b"x")
    clip = gc.GradedClip(tmp_path / "g" / "a.mov", Media(id="a", path=str(cam), duration=9, width=64, height=36), Look(), 0, 9, 64, 36)

    def run(cmd, cancel, tick):  # to ffmpeg a file that goes away is no error
        Path(cmd[-1]).write_bytes(b"half")
        cam.unlink()

    monkeypatch.setattr(gc, "run", run)
    with pytest.raises(JobError, match="Can't find cam.mp4. Connect its drive"):
        gc.make([clip], ExportSequence(name="s", width=64, height=36, rate=Rate(timebase=25, ntsc=False), duration=9), tmp_path)
    assert not clip.made and not (tmp_path / "g").exists()


# -- what was left out is said


def test_a_saved_video_says_the_crowd_was_left_out(client, filmed, any_mac, monkeypatch):
    def heard(p):
        rec = p.cameras[0].recordings[0]
        rec.media = [rec.media[0].model_copy(update={"has_audio": True})]

    client.app.state.services.mutate(filmed, heard)
    client.patch(url(filmed, "/settings"), json={"crowd_level": "medium"})
    monkeypatch.setattr(export_api, "ensure_stem", lambda *a, **k: None)
    monkeypatch.setattr(export_features, "ensure_stem", lambda *a, **k: None)
    monkeypatch.setattr(export_features, "render_mp4", lambda seq, dest, *a, **k: (dest.write_bytes(b"x"), rendering.RenderResult(dest, "x", 1.0, seq.duration, []))[1])
    job = client.post(url(filmed, "/render"), json={"full_set": True}).json()
    assert "GOPRO 1's sound could not be read, so the crowd was left out." in _result(client, filmed, job)["notes"]
    clip = _clip(client, filmed, 4, 16)
    client.app.state.services.mutate(filmed, lambda p: setattr(p, "clip_crowd", p.clip_crowd.model_copy(update={"level": "medium"})))
    job = client.post(url(filmed, "/render"), json={"clip_id": clip}).json()
    assert "GOPRO 1's sound could not be read, so the crowd was left out." in _result(client, filmed, job)["notes"]


def test_what_is_said_of_a_video_never_sends_anyone_to_premiere():
    said = [f"The mix lands at -16.0 LUFS, not -14: louder would peak over -1 dB.{export_api.LIMITER}",
            f"A held frame's picture couldn't be saved, so the picture is empty there.{export_api.SEE_MARKERS}",
            f"Some sound was already as loud as {export_api.PREMIERE_LEVEL}, so it is a little under the target."]
    out = export_api.for_video(said * 2)
    assert len(out) == 3 and not any("Premiere" in x for x in out)
    assert out[0].endswith("over -1 dB.") and out[1].endswith("empty there.") and out[2].startswith("Some sound was already as loud as it goes,")


def test_an_fcpxml_of_clips_names_the_ones_it_left_out(client, live, clock):
    pid, *_ = live
    ok, long = _clip(client, pid, 4, 16), _clip(client, pid, 20, 32, start=0.0, end=75.0, name="Too much")
    body = client.post(url(pid, "/fcpxml"), json={"ids": [ok, long]}).json()
    assert len(body["sequences"]) == 1
    assert "“Too much” was left out. Too long for a Reel: 1:15." in body["warnings"]


def test_peaks_that_never_settle_are_said(tmp_path):
    wav = make_wav(tmp_path, "m.wav", _noise(1, 2))
    loud = make_wav(tmp_path, "loud.wav", np.full((SR, 2), 0.98, dtype=np.float32))
    notes: list[str] = []
    fit_peaks(wav, tmp_path, lambda _src: loud, notes=notes)
    (said,) = notes
    assert said.startswith("The loudest moments come out at 0.9 dB")
    quiet: list[str] = []
    fit_peaks(wav, tmp_path, lambda src: src, notes=quiet)
    assert quiet == []


# -- the edit changing while it is written


def test_an_export_whose_edit_changed_meanwhile_still_answers(client, live, clock, monkeypatch):
    pid, *_ = live
    svc = client.app.state.services
    xml = export_api.write_xmeml

    def moved(seqs, *a, **k):  # another window moves a camera while the file is written
        svc.mutate(pid, lambda p: p.sync.__setitem__("r-room", p.sync["r-room"].model_copy(update={"offset_s": -9.0})))
        return xml(seqs, *a, **k)

    monkeypatch.setattr(export_api, "write_xmeml", moved)
    r = client.post(url(pid, "/premiere"))
    assert r.status_code == 200 and Path(r.json()["path"]).is_file(), r.text


# -- files that aren't its own


def test_replace_leaves_a_text_file_changed_by_hand(client, live, clock):
    pid, *_ = live
    first = client.post(url(pid, "/premiere"), json={"exists": "replace"}).json()
    mine, chapters = Path(first["files"]["tracklist"]), Path(first["chapters_path"])
    mine.write_text("my own words")
    client.patch(url(pid, "/settings"), json={"lead_s": 5})  # every time in them moves
    again = client.post(url(pid, "/premiere"), json={"exists": "replace"}).json()
    assert mine.read_text() == "my own words"
    assert Path(again["files"]["tracklist"]).name == "Gig tracklist (2).txt" and Path(again["files"]["tracklist"]).is_file()
    assert "Gig tracklist.txt isn't as BoothSync saved it, so it stays. The new one is Gig tracklist (2).txt." in again["warnings"]
    assert Path(again["chapters_path"]) == chapters  # this one is as it was written: it is brought up to date
    assert again["path"] == first["path"]


def test_two_clips_of_one_name_have_a_poster_each(client, filmed, clock):
    ids = [_clip(client, filmed, a, a + 10, name="Same") for a in (2, 20)]
    got = client.post(url(filmed, "/clips"), json={"ids": ids}).json()["posters"]
    assert sorted(Path(p).name for p in got) == ["Same (2).jpg", "Same.jpg"] and all(Path(p).is_file() for p in got)
    assert Path(got[0]).read_bytes() != Path(got[1]).read_bytes()


# -- whole or not at all


def test_a_poster_that_fails_leaves_no_half_and_keeps_the_old_one(tmp_path, monkeypatch):
    cam = _video(tmp_path / "c.mp4", "testsrc2=", 2)
    seq = _seq([_item(0, 60)], [Media(id="m", path=str(cam), duration=60, width=320, height=180)], 60)
    dest = tmp_path / "p" / "01 Song.jpg"
    assert posters.write_poster(seq, 10, lambda _: None, dest, tmp_path, exact=True) == dest
    good = dest.read_bytes()
    assert good[:2] == b"\xff\xd8" and good[-2:] == b"\xff\xd9"

    def half(cmd, *a, **k):
        Path(cmd[-1]).write_bytes(b"\xff\xd8half")
        return subprocess.CompletedProcess(cmd, 1, b"", b"no space")

    monkeypatch.setattr(posters, "one_shot", half)
    assert posters.write_poster(seq, 10, lambda _: None, dest, tmp_path, exact=True) is None
    assert dest.read_bytes() == good and [p.name for p in dest.parent.iterdir()] == ["01 Song.jpg"]


def test_a_held_frame_from_the_preview_never_stands_in_for_the_real_one(tmp_path):
    a = _video(tmp_path / "a.mp4", "color=c=black:", 4)
    b = _video(tmp_path / "b.mp4", "color=c=white:", 4)
    proxy = tmp_path / "proxy.mp4"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-i", str(a), "-i", str(b), "-filter_complex", "[0:v][1:v]concat=n=2:v=1[v];[v]scale=160:90",
                    "-c:v", "libx264", str(proxy)], check=True)
    rec = _rec("r", [(str(a), 4.0), (str(b), 4.0)]).model_copy(update={"proxy_path": str(proxy)})
    project = _project([rec], {"r": _sync(0.0)})

    def still():
        builder = Builder(project, Fps(num=30, den=1), 0.0, stills=tmp_path / "stills")
        path, _ = builder.still(rec, 6.0)
        return Path(path)

    def looks(p):
        raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(p), "-vf", "format=gray", "-f", "rawvideo", "-"], capture_output=True, check=True).stdout
        return len(raw), np.frombuffer(raw, np.uint8).mean()

    b.rename(tmp_path / "away.mp4")
    small, light = looks(low := still())
    assert small == 160 * 90 and light > 200  # 6 s into the recording, not into its preview's first file
    (tmp_path / "away.mp4").rename(b)
    big, light = looks(full := still())
    assert full != low and big == 320 * 180 and light > 200
    assert not list((tmp_path / "stills").glob(".*"))


# -- room, and what a crash left


def test_a_sound_needs_room_too(client, live, monkeypatch):
    pid, *_ = live
    monkeypatch.setattr(export_api.shutil, "disk_usage", lambda p: type("U", (), {"free": 50_000_000})())
    r = client.post(url(pid, "/render"), json={"audio": "mp3"})
    assert r.status_code == 409 and r.json()["error"] == "no_room", r.text


def test_the_working_folder_of_a_save_that_was_cut_off_goes_next_time(tmp_path):
    wav = make_wav(tmp_path, "m.wav", _noise(2, 2))
    dead = subprocess.Popen(["true"])
    dead.wait()
    names = {"dead": f"boothsync-sound-{dead.pid}-abc", "fresh": f"boothsync-sound-{dead.pid}-new", "alive": f"boothsync-sound-{os.getppid()}-abc",
             "before": "boothsync-sound-k2j3h4", "mine": "boothsync-soundtrack"}
    places = work_places(tmp_path)
    for k, n in names.items():
        for at in places:
            (at / n).mkdir(parents=True)
            (at / n / "mix.wav").write_bytes(b"x")
            if k != "fresh":
                os.utime(at / n, (time.time() - 90000,) * 2)
    save_sound(_sound(wav, 2), tmp_path / "o.wav")
    for at in places:
        assert {k for k, n in names.items() if (at / n).exists()} == {"fresh", "alive", "mine"}, at


def test_jobs_say_what_they_save(client, live, monkeypatch):
    from boothsync.api.export_features import submit_render

    pid, *_ = live
    svc = client.app.state.services
    import threading

    hold = threading.Event()
    for target in ("audio", "graded", "full_set"):
        submit_render(svc, pid, target, lambda _p: hold.wait(20) and {}, lane="default")
    try:
        assert [j["title"] for j in client.get("/api/jobs").json() if j["kind"] == "render"] == ["Saving the sound", "Making graded clips", "Saving the video"]
    finally:
        hold.set()


def test_an_editor_file_being_written_counts_as_work(client, live, clock, monkeypatch):
    pid, *_ = live
    seen: list[str] = []
    write = export_features.write_fcpxml

    def watched(*a, **k):
        seen.extend(j["title"] for j in client.get("/api/jobs").json())
        return write(*a, **k)

    monkeypatch.setattr(export_features, "write_fcpxml", watched)
    assert client.post(url(pid, "/fcpxml"), json={}).status_code == 200
    assert seen == ["Exporting for your editor"]
