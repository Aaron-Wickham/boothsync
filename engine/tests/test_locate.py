"""Locate: files that were moved or renamed are found again, and nothing but the project's own notes is written."""
from __future__ import annotations

import json
import os
import shutil
from datetime import datetime
from pathlib import Path

import numpy as np
import pytest

import boothsync.api.locate as locate_api
from boothsync import locate
from boothsync.analysis import beats, stems
from boothsync.media import proxy as proxy_mod, waveform
from boothsync.media.probe import probe_file
from boothsync.project.models import LastExport, MediaInfo, Recording, RoomSound, RoomTrack, SyncResult
from boothsync.project.store import drive_away
from boothsync.project.sync_state import master_stamp

from conftest import make_video, make_wav, noise_bursts
from test_api import all_recs, client, media, new_camera, new_project, project, import_and_wait_proxies, wait_idle  # noqa: F401
from test_api_analysis import analysis, analyze_jobs, fake, wait_status, with_master  # noqa: F401
from test_api_edit import add_recording, gen


def find(client, pid, *paths, **body) -> dict:
    r = client.post(f"/api/projects/{pid}/locate", json={"paths": [str(p) for p in paths], **body})
    assert r.status_code == 200, r.text
    return r.json()


def raw(client, pid) -> dict:
    return json.loads((client.app.state.store.project_dir(pid) / "project.json").read_text())


def add(client, pid, cam, rec_id, *files, **sync):
    """A recording of real files, placed on the music, with nothing made from it."""
    infos = [probe_file(f) for f in files]

    def put(p):
        c = next(c for c in p.cameras if c.id == cam)
        c.recordings.append(Recording(id=rec_id, files=[str(f) for f in files], media=infos, duration_s=sum(i.duration_s for i in infos),
                                      proxy_path=str(files[0])))
        p.sync[rec_id] = SyncResult(offset_s=-1.0, drift_ppm=0.0, confidence=0.9, status="ok", **sync)

    client.app.state.services.mutate(pid, put)


@pytest.fixture
def card(tmp_path):
    """A folder of two clips that differ in length."""
    d = tmp_path / "card"
    d.mkdir()
    return [make_video(d, "GX010033.MP4", seconds=2.0), make_video(d, "GX010034.MP4", seconds=3.0)]


@pytest.fixture
def two(client, card):
    pid = new_project(client)
    cam = new_camera(client, pid, label="GOPRO 1")
    add(client, pid, cam, "a", card[0])
    add(client, pid, cam, "b", card[1])
    return pid, card


# -- why it is offline


def test_a_missing_file_says_whether_its_drive_is_away(client, two, tmp_path):
    pid, card = two
    card[0].unlink()
    a, b = all_recs(project(client, pid))
    assert a["offline"] is True and a["missing"] == [str(card[0])] and "drive_away" not in a
    assert b["offline"] is False and "missing" not in b

    def away(p):
        p.cameras[0].recordings[1].files = ["/Volumes/Nobody has this drive/GX010034.MP4"]
        p.master_audio = MediaInfo.model_validate(probe_file(card[1]).model_dump() | {"path": "/Volumes/Nobody has this drive/set.wav"})

    client.app.state.services.mutate(pid, away)
    p = project(client, pid)
    assert all_recs(p)[1]["drive_away"] is True and p["master_drive_away"] is True
    assert not drive_away(str(tmp_path / "gone.mp4")) and drive_away("/nowhere/at/all.mp4")


# -- finding them


def test_a_moved_folder_brings_every_file_back_and_changes_nothing_else(client, two, tmp_path):
    pid, card = two
    before = raw(client, pid)
    new = Path(shutil.move(card[0].parent, tmp_path / "Sets 2026"))
    out = find(client, pid, new)
    assert [(f["rec_id"], f["was"], f["now"]) for f in out["found"]] == [("a", str(card[0]), str(new / card[0].name)), ("b", str(card[1]), str(new / card[1].name))]
    assert out["left"] == [] and not any(r["offline"] for r in all_recs(out["project"]))
    moved = json.loads(json.dumps(before).replace(str(card[0].parent), str(new)))
    after = raw(client, pid)
    for p in (moved, after):  # its preview stands in for a made one here, so its path isn't the file's to change
        for r in p["cameras"][0]["recordings"]:
            r.pop("proxy_path")
    assert after == moved


def test_a_renamed_file_is_known_by_its_facts(client, two, tmp_path):
    pid, card = two
    new = tmp_path / "elsewhere"
    new.mkdir()
    a = shutil.move(card[0], new / "wide.mp4")
    shutil.copy(card[1], new / "crowd.mp4")  # another length: never taken for it
    out = find(client, pid, new)
    assert [(f["rec_id"], f["now"]) for f in out["found"]] == [("a", str(a))]


def test_only_the_recording_asked_for_is_looked_for(client, two, tmp_path):
    pid, card = two
    new = Path(shutil.move(card[0].parent, tmp_path / "new"))
    out = find(client, pid, new, rec_id="b")
    assert [f["rec_id"] for f in out["found"]] == ["b"] and out["left"] == []
    assert [r["offline"] for r in all_recs(project(client, pid))] == [True, False]


def test_some_found_and_the_rest_are_left_as_they_were(client, two, tmp_path):
    pid, card = two
    card[0].unlink()
    new = Path(shutil.move(card[0].parent, tmp_path / "new"))
    out = find(client, pid, new)
    assert [f["rec_id"] for f in out["found"]] == ["b"]
    assert out["left"] == [{"rec_id": "a", "file": "GX010033.MP4", "why": "not_there"}]
    assert all_recs(out["project"])[0]["files"] == [str(card[0])]


def test_split_files_come_back_one_by_one(client, card, tmp_path):
    pid = new_project(client)
    add(client, pid, new_camera(client, pid), "a", *card)
    for f in card:
        shutil.move(f, tmp_path / f.name)
    out = find(client, pid, tmp_path / card[1].name)
    (rec,) = all_recs(out["project"])
    assert rec["files"] == [str(card[0]), str(tmp_path / card[1].name)] == [m["path"] for m in rec["media"]]
    assert rec["offline"] and rec["missing"] == [str(card[0])]


# -- refusals: nothing is changed


def refused(client, pid, *paths, **body) -> dict:
    before = (client.app.state.store.project_dir(pid) / "project.json").read_bytes()
    out = find(client, pid, *paths, **body)
    assert out["found"] == [] and (client.app.state.store.project_dir(pid) / "project.json").read_bytes() == before
    (left,) = out["left"]
    return left


def test_another_recording_of_that_name_is_refused_with_both_lengths(client, two, tmp_path):
    pid, card = two
    card[0].unlink()
    new = tmp_path / "new"
    new.mkdir()
    other = make_video(new, card[0].name, seconds=5.0)
    for picked in (new, other):
        left = refused(client, pid, picked)
        assert left["why"] == "different" and left["length_s"] == pytest.approx(5.0, abs=0.1) and left["was_s"] == pytest.approx(2.0, abs=0.1)
    # any file picked by hand for one recording is answered about, whatever its name
    named = shutil.move(other, new / "something.mp4")
    assert refused(client, pid, named, rec_id="a")["why"] == "different"
    assert refused(client, pid, new)["why"] == "not_there"


def test_two_files_that_could_be_it_are_refused_until_one_is_picked(client, two, tmp_path):
    pid, card = two
    for d in ("one", "two"):
        (tmp_path / "new" / d).mkdir(parents=True)
        shutil.copy(card[0], tmp_path / "new" / d)
    card[0].unlink()
    assert refused(client, pid, tmp_path / "new")["why"] == "two_fit"
    out = find(client, pid, tmp_path / "new" / "two" / card[0].name)
    assert [f["now"] for f in out["found"]] == [str(tmp_path / "new" / "two" / card[0].name)]


def test_of_two_copies_the_one_in_the_same_folders_is_it(client, two, tmp_path):
    pid, card = two
    for d in ("card", "backup"):
        (tmp_path / "new" / d).mkdir(parents=True)
        shutil.copy(card[0], tmp_path / "new" / d)
    card[0].unlink()
    assert [f["now"] for f in find(client, pid, tmp_path / "new")["found"]] == [str(tmp_path / "new" / "card" / card[0].name)]


def test_a_file_another_camera_has_is_refused_by_that_cameras_name(client, two):
    pid, card = two
    card[0].unlink()
    assert refused(client, pid, card[1]) == {"rec_id": "a", "file": "GX010033.MP4", "why": "in_use", "by": "GOPRO 1"}


def test_another_part_of_a_gopro_recording_is_never_taken_for_the_missing_one(client, tmp_path):
    pid = new_project(client)
    a = make_video(tmp_path, "GX010033.MP4", seconds=2.0)
    add(client, pid, new_camera(client, pid), "a", a)
    part = tmp_path / "new" / "GX020033.MP4"
    part.parent.mkdir()
    shutil.move(a, part)  # to the byte the same: only its number says it is another part
    assert refused(client, pid, part.parent)["why"] == "not_there"


def test_two_cameras_that_number_alike_never_get_one_file(client, tmp_path):
    pid = new_project(client)
    for d in ("CamA", "CamB"):
        (tmp_path / d).mkdir()
    a = make_video(tmp_path / "CamA", "C0001.MP4", seconds=2.0)
    b = Path(shutil.copy(a, tmp_path / "CamB" / "C0001.MP4"))
    for f, rid in ((a, "a"), (b, "b")):
        add(client, pid, new_camera(client, pid), rid, f)
    new = tmp_path / "new" / "CamA"
    new.mkdir(parents=True)
    shutil.move(a, new)
    b.unlink()
    out = find(client, pid, tmp_path / "new")
    assert [f["rec_id"] for f in out["found"]] == ["a"] and [x["rec_id"] for x in out["left"]] == ["b"]


def _info(**over) -> MediaInfo:
    base = dict(path="/x.mp4", duration_s=100.0, width=3840, height=2160, fps={"num": 30000, "den": 1001}, video_codec="hevc", bit_depth=10,
                aspect_label="16:9", color_profile="standard", color_confidence=1.0, has_audio=True, audio_sample_rate=48000,
                creation_time=datetime(2026, 5, 1, 22), camera_model=None, is_gopro=False, variable_fps=False, audio_channels=2)
    return MediaInfo.model_validate(base | over)


@pytest.mark.parametrize("over", [{"duration_s": 100.05}, {"width": 1920, "height": 1080}, {"fps": {"num": 25, "den": 1}}, {"video_codec": "h264"},
                                  {"has_audio": False}, {"audio_sample_rate": 44100}, {"audio_channels": 1}, {"creation_time": datetime(2026, 5, 1, 23)}])
def test_every_fact_has_to_fit(over):
    assert not locate.same_recording(_info(**over), _info())


def test_a_fact_one_of_them_lacks_says_nothing():
    for over in ({"duration_s": 100.03}, {"creation_time": None}, {"audio_channels": None}, {"path": "/y/z.mov"}):
        assert locate.same_recording(_info(**over), _info()) and locate.same_recording(_info(), _info(**over)), over


# -- the originals


def test_originals_are_never_written_moved_or_copied(client, media, card, tmp_path, fake):
    pid = with_master(client, media[0])
    wait_status(client, pid, "ready")
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, card)
    wait_idle(client, pid)
    new = tmp_path / "drive" / "Set"
    new.mkdir(parents=True)
    for f in (media[0], *card):
        shutil.move(f, new)
    seen = {f: (f.read_bytes(), f.stat().st_mtime_ns, f.stat().st_ino) for f in new.iterdir()}
    for f in seen:
        f.chmod(0o444)
    new.chmod(0o555)
    try:
        out = find(client, pid, tmp_path / "drive")
        wait_idle(client, pid)
    finally:
        new.chmod(0o755)
    assert len(out["found"]) == 3 and out["left"] == []
    assert {f: (f.read_bytes(), f.stat().st_mtime_ns, f.stat().st_ino) for f in new.iterdir()} == seen


# -- what was made from them stays


def test_a_found_recording_keeps_its_preview_and_its_place(client, media, card, tmp_path, fake):
    pid = with_master(client, media[0])
    cam = new_camera(client, pid)
    import_and_wait_proxies(client, pid, cam, card[:1])
    wait_idle(client, pid)
    (rec,) = all_recs(project(client, pid))
    client.put(f"/api/projects/{pid}/sync/{rec['id']}", json={"offset_s": 4.0})
    made, jobs = os.stat(rec["proxy_path"]).st_mtime_ns, len(client.get(f"/api/projects/{pid}/jobs").json())
    card[0].rename(tmp_path / "moved.mp4")
    os.utime(tmp_path / "moved.mp4", (1, 1))  # copied by something that doesn't keep its time
    out = find(client, pid, tmp_path / "moved.mp4")
    (now,) = all_recs(out["project"])
    assert now["id"] == rec["id"] and now["proxy_path"] == rec["proxy_path"] and out["project"]["sync"][rec["id"]]["offset_s"] == 4.0
    assert len(client.get(f"/api/projects/{pid}/jobs").json()) == jobs
    p = client.app.state.store.load(pid)
    proxy_mod.make_proxy(p.cameras[0].recordings[0], client.app.state.store.project_dir(pid), lambda *a: None)
    assert os.stat(rec["proxy_path"]).st_mtime_ns == made  # its note names the new place, so it is still good


def test_a_recording_that_never_got_its_preview_gets_it_and_its_sync_once_found(client, media, tmp_path, fake):
    pid = with_master(client, media[0])
    cam = new_camera(client, pid)

    def put(p):
        p.cameras[0].recordings.append(Recording(id="a", files=[str(media[1])], media=[probe_file(media[1])], duration_s=3.0))

    client.app.state.services.mutate(pid, put)
    media[1].rename(tmp_path / "moved.mp4")
    find(client, pid, tmp_path / "moved.mp4")
    wait_idle(client, pid)
    p = project(client, pid)
    assert all_recs(p)[0]["proxy_path"] and "a" in p["sync"]


def _notes(client, pid, master):
    """The caches a real analysis leaves, stamped for this music."""
    pdir = client.app.state.store.project_dir(pid)
    beats._write_cache(pdir / "analysis" / beats.CACHE_NAME, beats.master_stamp(master), beats.RawBeats(beats=[1.0], downbeats=[1.0]))
    stems.stems_dir(pdir).mkdir(parents=True, exist_ok=True)
    (stems.stems_dir(pdir) / stems.CACHE_NAME).write_text(json.dumps({"stamp": stems.master_stamp(master), "stems": {}}))
    waveform.summary(master)
    return pdir


def test_moved_music_keeps_its_analysis_cuts_and_sync(client, media, tmp_path, fake, monkeypatch):
    pid = with_master(client, media[0])
    wait_status(client, pid, "ready")
    cam = new_camera(client, pid)
    add_recording(client, pid, cam, "a")
    client.app.state.services.mutate(pid, lambda p: p.sync.update(a=p.sync["a"].model_copy(update=master_stamp(p.master_audio))))
    edit = gen(client, pid)["edit"]
    pdir = _notes(client, pid, media[0])
    client.app.state.services.mutate(pid, lambda p: p.analysis_overrides_by_master.update({str(media[0]): p.analysis_overrides}))
    new = tmp_path / "drive" / "the set.wav"
    new.parent.mkdir()
    assert client.get(f"/api/projects/{pid}/edit").json()["status"] == "ready"
    media[0].rename(new)
    os.utime(new, (5, 5))
    out = find(client, pid, new.parent)
    assert [f["rec_id"] for f in out["found"]] == [None]
    p = out["project"]
    assert p["master_audio"]["path"] == str(new) and not p["master_offline"]
    assert p["sync"]["a"]["status"] == "ok" and p["sync"]["a"]["offset_s"] == -1.0
    a = analysis(client, pid)
    assert a["status"] == "ready" and a["current"] and len(analyze_jobs(client, pid)) == 1
    v = client.get(f"/api/projects/{pid}/edit").json()
    assert v["status"] == "ready" and v["edit"]["shots"] == edit["shots"]
    assert list(raw(client, pid)["analysis_overrides_by_master"]) == [str(new)]
    # what was kept by the old path answers for the new one
    assert beats._read_cache(pdir / "analysis" / beats.CACHE_NAME, beats.master_stamp(new)) is not None
    assert json.loads((stems.stems_dir(pdir) / stems.CACHE_NAME).read_text())["stamp"] == stems.master_stamp(new)
    monkeypatch.setattr(waveform, "_summarise", lambda path: pytest.fail("the music was read again"))
    waveform._summaries.clear()
    assert waveform.summary(new) is not None
    # and moved a second time, the cuts are still the ones made to it
    again = new.rename(tmp_path / "again.wav")
    find(client, pid, again)
    assert client.get(f"/api/projects/{pid}/edit").json()["status"] == "ready"


def test_music_of_another_length_is_analysed_again(client, media, tmp_path, fake):
    pid = with_master(client, media[0])
    wait_status(client, pid, "ready")
    add(client, pid, new_camera(client, pid), "a", make_video(tmp_path, "cam.mp4"), master_path=str(media[0]))
    media[0].unlink()
    new = make_wav(tmp_path, "new.wav", noise_bursts(12, 48000, seed=3)[: 12 * 48000 - 480])  # 10 ms short: the same to the ear
    out = find(client, pid, new, rec_id="master")
    assert [f["rec_id"] for f in out["found"]] == [None]
    assert out["project"]["master_audio"]["duration_s"] == pytest.approx(11.99)
    assert len(analyze_jobs(client, pid)) == 2


def test_a_finished_video_still_reads_as_exported(client, two, tmp_path, monkeypatch):
    pid, card = two
    said = lambda svc, es, project_id: {None: f"made of {svc.load(project_id).cameras[0].recordings[0].files[0]}"}  # noqa: E731
    monkeypatch.setattr(locate_api, "_exported", said)
    svc = client.app.state.services

    def note(p):
        p.export_settings.last_video = LastExport(path="/x.mp4", at=datetime(2026, 1, 1), fingerprint=f"made of {card[0]}")

    svc.mutate(pid, note)
    new = Path(shutil.move(card[0], tmp_path / "moved.mp4"))
    find(client, pid, new)
    assert svc.load(pid).export_settings.last_video.fingerprint == f"made of {new}"
    # one that was out of date stays out of date
    svc.mutate(pid, lambda p: setattr(p.export_settings.last_video, "fingerprint", "older"))
    find(client, pid, new.rename(tmp_path / "again.mp4"))
    assert svc.load(pid).export_settings.last_video.fingerprint == "older"


def test_a_save_that_fails_puts_the_notes_back(client, media, tmp_path, fake, monkeypatch):
    pid = with_master(client, media[0])
    wait_status(client, pid, "ready")
    pdir = _notes(client, pid, media[0])
    files = [pdir / "analysis" / "analysis.json", pdir / "analysis" / beats.CACHE_NAME]
    before = [f.read_bytes() for f in files]
    media[0].rename(tmp_path / "moved.wav")

    def full(p):
        raise OSError(28, "No space left on device")

    monkeypatch.setattr(client.app.state.store, "save", full)
    r = client.post(f"/api/projects/{pid}/locate", json={"paths": [str(tmp_path / "moved.wav")]})
    assert r.status_code == 507
    assert [f.read_bytes() for f in files] == before


# -- room sound


def test_a_recorders_tracks_all_come_back(client, tmp_path):
    d = tmp_path / "ZOOM0001"
    d.mkdir()
    x = noise_bursts(3, 48000, seed=1)
    mic, line = make_wav(d, "ZOOM0001_Mic.WAV", x), make_wav(d, "ZOOM0001_Tr1.WAV", np.roll(x, 5))
    infos = [probe_file(f) for f in (mic, line)]
    pid = new_project(client)

    def put(p):
        tracks = [RoomTrack(name=n, label=n, files=[str(f)], media=[i], on=n == "Mic") for n, f, i in (("Mic", mic, infos[0]), ("Tr1", line, infos[1]))]
        p.room_sounds.append(RoomSound(id="room", label="Zoom", recordings=[
            Recording(id="z", files=[str(mic)], media=[infos[0]], duration_s=3.0, tracks=tracks, proxy_path=str(mic))]))

    client.app.state.services.mutate(pid, put)
    new = Path(shutil.move(d, tmp_path / "moved"))
    out = find(client, pid, new)
    (rec,) = out["project"]["room_sounds"][0]["recordings"]
    assert rec["files"] == [str(new / mic.name)] and [t["files"] for t in rec["tracks"]] == [[str(new / mic.name)], [str(new / line.name)]]
    assert [t["media"][0]["path"] for t in rec["tracks"]] == [str(new / mic.name), str(new / line.name)]
    # a track that is off and gone for good isn't said to be missing
    (new / line.name).unlink()
    out = find(client, pid, Path(shutil.move(new, tmp_path / "again")))
    assert len(out["found"]) == 1 and out["left"] == []


# -- asking


def test_bad_requests(client, two, tmp_path):
    pid, _ = two
    at = f"/api/projects/{pid}/locate"
    assert client.post(at, json={"paths": []}).status_code == 400
    assert client.post(at, json={"paths": [str(tmp_path / "gone")]}).status_code == 400
    assert client.post(at, json={"paths": [str(tmp_path)], "rec_id": "nope"}).status_code == 404
    assert find(client, pid, tmp_path)["found"] == []  # nothing is missing


def test_another_file_where_a_moved_one_was_is_a_recording_of_its_own(client, tmp_path):
    pid = new_project(client)
    cam = new_camera(client, pid)
    a = make_video(tmp_path, "GX010033.MP4", seconds=2.0)
    import_and_wait_proxies(client, pid, cam, [a])
    a.rename(tmp_path / "moved.mp4")
    find(client, pid, tmp_path / "moved.mp4")
    make_video(tmp_path, "GX010033.MP4", seconds=3.0)
    import_and_wait_proxies(client, pid, cam, [a])
    recs = all_recs(project(client, pid))
    assert len(recs) == 2 and len({r["id"] for r in recs}) == 2
