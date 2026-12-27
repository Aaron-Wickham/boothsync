"""The track-files job against the rest of the project: the analysis it waits for, a list removed
or edited while it runs, and a master replaced after it placed the tracks (boothsync.api.services)."""
from __future__ import annotations

import threading

import pytest

from boothsync import trackfiles
from boothsync.project.models import Track, Tracklist

from conftest import make_wav, noise_bursts
from test_api import client, media, new_project, project, wait_for  # noqa: F401
from test_api_analysis import fake, wait_status  # noqa: F401


class FakeFinder:
    """Stands in for trackfiles.match_files: places every listed track (or one per file without a
    list) at 1 s, holding at `gate` while it is set and not yet released."""

    def __init__(self):
        self.gate: threading.Event | None = None
        self.started = threading.Event()
        self.calls: list[list[str]] = []

    def __call__(self, tl, paths, master, beats, progress=None, sung=None):
        self.calls.append(list(paths))
        self.started.set()
        if self.gate is not None:
            assert self.gate.wait(10)
        if progress is not None:
            progress(0.5, "")  # where a cancelled job stops, as the real one does
        tracks = [t.model_copy() for t in tl.tracks] if tl is not None else [Track(title=p) for p in paths]
        for t, p in zip(tracks, paths):
            t.file, t.found_t, t.found_end, t.found_by, t.drops = p, 1.0, 2.0, "file", [1.5]
        return Tracklist(tracks=tracks, source=tl.source if tl else "files")


@pytest.fixture
def finder(monkeypatch):
    f = FakeFinder()
    monkeypatch.setattr(trackfiles, "match_files", f)
    monkeypatch.setattr(trackfiles, "sing_pass", lambda found, cache, separate, progress=None: None)
    return f


def track(folder, name) -> str:
    (folder / name).write_bytes(b"ID3")  # the route wants it there; the finder never reads it
    return str(folder / name)


def tracks_job(client, pid) -> dict | None:
    jobs = [j for j in client.get(f"/api/projects/{pid}/jobs").json() if j["kind"] == "tracks"]
    return jobs[-1] if jobs else None


def finished(client, pid) -> dict:
    return wait_for(lambda: (j := tracks_job(client, pid)) and j["status"] in ("done", "failed", "cancelled") and j,
                    "the tracks job")


def test_track_files_given_with_the_master_wait_for_its_analysis_then_are_found(client, media, fake, finder, tmp_path):
    """A set folder's import sets the master and gives the track files at once."""
    fake.gate = threading.Event()
    pid = new_project(client)
    assert client.put(f"/api/projects/{pid}/master", json={"path": str(media[0])}).status_code == 200
    assert fake.started.wait(10)
    r = client.post(f"/api/projects/{pid}/tracklist/files", json={"paths": [track(tmp_path, "A - One.mp3")]})
    assert r.status_code == 200, r.text
    assert tracks_job(client, pid)["status"] == "queued" and not finder.started.is_set()  # behind the analysis
    fake.gate.set()
    assert finished(client, pid)["status"] == "done"
    tl = project(client, pid)["tracklist"]
    assert [t["found_by"] for t in tl["tracks"]] == ["file"]


def test_track_files_never_wait_behind_the_cameras_previews(client, media, fake, finder, tmp_path):
    pid = new_project(client)
    client.put(f"/api/projects/{pid}/master", json={"path": str(media[0])})
    wait_status(client, pid, "ready")
    gate = threading.Event()
    jobs = client.app.state.services.jobs
    try:
        for k in range(4):  # more than the previews' lane takes at once
            jobs.submit("proxy", pid, f"r{k}", lambda progress: gate.wait(30))
        client.post(f"/api/projects/{pid}/tracklist/files", json={"paths": [track(tmp_path, "A - One.mp3")]})
        assert finder.started.wait(10)
        assert finished(client, pid)["status"] == "done"
    finally:
        gate.set()


def test_without_an_analysis_coming_the_files_are_refused(client, media, fake, finder, tmp_path):
    fake.error = RuntimeError("no")
    pid = new_project(client)
    client.put(f"/api/projects/{pid}/master", json={"path": str(media[0])})
    wait_status(client, pid, "failed")
    r = client.post(f"/api/projects/{pid}/tracklist/files", json={"paths": [track(tmp_path, "a.mp3")]})
    assert r.status_code == 409 and r.json()["error"] == "analysis_not_ready"


def test_a_list_removed_while_its_files_are_found_stays_removed_and_an_edited_one_takes_the_finding(client, media, fake, finder, tmp_path):
    pid = new_project(client)
    client.put(f"/api/projects/{pid}/master", json={"path": str(media[0])})
    wait_status(client, pid, "ready")
    assert client.put(f"/api/projects/{pid}/tracklist", json={"text": "A - One\nB - Two"}).status_code == 200
    finder.gate = threading.Event()
    client.post(f"/api/projects/{pid}/tracklist/files", json={"paths": [track(tmp_path, "A - One.mp3")]})
    assert finder.started.wait(10)
    assert client.delete(f"/api/projects/{pid}/tracklist").status_code == 200
    finder.gate.set()
    assert finished(client, pid)["status"] == "done"
    assert project(client, pid)["tracklist"] is None
    # edited meanwhile: the finding goes onto the list as it is now
    assert client.put(f"/api/projects/{pid}/tracklist", json={"text": "A - One\nB - Two"}).status_code == 200
    finder.gate, finder.started = threading.Event(), threading.Event()
    client.post(f"/api/projects/{pid}/tracklist/files", json={"paths": [track(tmp_path, "A - One.mp3")]})
    assert finder.started.wait(10)
    assert client.put(f"/api/projects/{pid}/tracklist", json={"text": "A - One\nB - Two\nC - Three"}).status_code == 200
    finder.gate.set()
    finished(client, pid)
    tl = project(client, pid)["tracklist"]
    assert [(t["title"], t["found_by"]) for t in tl["tracks"]] == [("One", "file"), ("Two", None), ("Three", None)]


def test_a_new_master_clears_where_the_tracks_were_found_and_finds_their_files_again(client, media, fake, finder, tmp_path):
    pid = new_project(client)
    client.put(f"/api/projects/{pid}/master", json={"path": str(media[0])})
    wait_status(client, pid, "ready")
    svc = client.app.state.services

    def put(p):
        p.tracklist = Tracklist(tracks=[Track(artist="A", title="X", found_t=5, found_end=20, found_score=0.9, found_by="file",
                                              file="/x.mp3", heard=(4, 21), drops=[10.0], sung=[(6.0, 9.0)], vocals_checked=True,
                                              found_margin=0.4, heard_spans=[(4.0, 21.0), (30.0, 34.0)])],
                                source="files")

    svc.mutate(pid, put)
    fake.gate = threading.Event()
    other = make_wav(tmp_path, "other.wav", noise_bursts(12, 48000, seed=5))
    assert client.put(f"/api/projects/{pid}/master", json={"path": str(other)}).status_code == 200
    t = project(client, pid)["tracklist"]["tracks"][0]
    assert (t["found_t"], t["found_by"], t["drops"], t["sung"], t["vocals_checked"], t["file"]) == (None, None, [], [], False, "/x.mp3")
    assert (t["found_margin"], t["heard_spans"]) == (None, [])
    fake.gate.set()
    assert finished(client, pid)["status"] == "done" and finder.calls == [["/x.mp3"]]
    assert project(client, pid)["tracklist"]["tracks"][0]["found_by"] == "file"


def test_files_added_while_others_are_found_join_them(client, media, fake, finder, tmp_path):
    """A second batch cancels the first's job: the new job finds both batches, so none is lost."""
    pid = new_project(client)
    client.put(f"/api/projects/{pid}/master", json={"path": str(media[0])})
    wait_status(client, pid, "ready")
    finder.gate = threading.Event()
    first = track(tmp_path, "A - One.mp3")
    client.post(f"/api/projects/{pid}/tracklist/files", json={"paths": [first]})
    assert finder.started.wait(10)
    second = track(tmp_path, "B - Two.mp3")
    assert client.post(f"/api/projects/{pid}/tracklist/files", json={"paths": [second]}).status_code == 200
    finder.gate.set()
    assert finished(client, pid)["status"] == "done"
    assert finder.calls[-1] == [first, second]
    assert sorted(t["file"] for t in project(client, pid)["tracklist"]["tracks"]) == [first, second]


def test_finding_track_files_reads_the_beats_without_rebuilding_the_song_map(client, media, fake, finder, tmp_path, monkeypatch):
    # the beat times are the stored grid's (bar edits renumber, never move a beat): the sections
    # were rebuilt twice per submit just to read them (audit N7)
    from boothsync.api import services as services_mod

    master, _ = media
    pid = client.post("/api/projects", json={"name": "Gig"}).json()["id"]
    assert client.put(f"/api/projects/{pid}/master", json={"path": str(master)}).status_code == 200
    wait_for(lambda: client.get(f"/api/projects/{pid}/analysis").json()["status"] == "ready", "analysis")
    stored = client.app.state.services.stored_analysis(pid)

    def never(*a, **k):
        raise AssertionError("the song map was rebuilt to read beat times")

    monkeypatch.setattr(services_mod, "effective_analysis", never)
    seen = {}
    real = finder.__call__

    def spy(tl, paths, master_path, beats, progress=None, found=None):
        seen["beats"] = list(beats)
        return real(tl, paths, master_path, beats, progress, found)

    monkeypatch.setattr(trackfiles, "match_files", spy)
    r = client.post(f"/api/projects/{pid}/tracklist/files", json={"paths": [track(tmp_path, "a.mp3")]})
    assert r.status_code == 200, r.text
    assert finished(client, pid)["status"] == "done"
    assert seen["beats"] == [b.t for b in stored.grid.beats] and seen["beats"]
