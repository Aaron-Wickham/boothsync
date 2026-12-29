"""The music-features routes (boothsync.api.music_features): settings, learning, drops with intensity,
track confidence, DJ history import, the library job and the online lookup (network mocked)."""
from __future__ import annotations

import json
import shutil
from pathlib import Path

import numpy as np
import pytest

from boothsync import acoustid, library, trackfiles
from boothsync.analysis import learning
from boothsync.project.models import Track, Tracklist

from test_analysis_effective import bar_t
from test_api import client, media, new_project, wait_for  # noqa: F401
from test_api_analysis import fake, wait_status, with_master  # noqa: F401

DATA = Path(__file__).parent / "data" / "history"


def music_job(client, pid, kind):
    jobs = [j for j in client.get(f"/api/projects/{pid}/jobs").json() if j["kind"] == kind]
    return jobs[-1] if jobs else None


def finished(client, pid, kind) -> dict:
    return wait_for(lambda: (j := music_job(client, pid, kind)) and j["status"] in ("done", "failed", "cancelled") and j,
                    f"the {kind} job")


def ready(client, media, fake) -> str:
    master, _ = media
    pid = with_master(client, master)
    wait_status(client, pid, "ready")
    return pid


def test_settings_default_and_patch_never_hand_back_the_key(client, tmp_path):
    s = client.get("/api/music/settings").json()
    assert s["learn_from_answers"] is True and s["library_folder"] is None and s["acoustid_key_set"] is False
    assert "acoustid_key" not in s and s["lookup"]["ready"] is False and s["learning"]["in_use"] is False
    r = client.patch("/api/music/settings", json={"acoustid_key": "  secret ", "learn_from_answers": False,
                                                  "library_folder": str(tmp_path)})
    assert r.status_code == 200
    s = r.json()
    assert s["acoustid_key_set"] is True and "secret" not in json.dumps(s)
    assert s["learn_from_answers"] is False and s["library_folder"] == str(tmp_path)
    assert client.patch("/api/music/settings", json={"library_folder": str(tmp_path / "nope")}).status_code == 400
    assert client.patch("/api/music/settings", json={"acoustid_key": ""}).json()["acoustid_key_set"] is False
    assert client.patch("/api/music/settings", json={"bogus": 1}).status_code == 422


def test_learning_counts_the_answers_and_learns_from_them_on_its_own(client, media, fake):
    """GET /api/music/learning counts every project's answers before any learning; a drop answer starts
    learning in the background (a few seconds later), and the analysis' scores follow the new model."""
    from test_analysis_learning import many_drops

    from test_analysis_effective import make_stored

    learner = client.app.state.services.learner
    learner.wait(30)
    learner.delay = 60.0  # not yet: the count stands on its own
    fake.make = lambda: make_stored(drops=many_drops())
    pid = ready(client, media, fake)
    a = client.get(f"/api/projects/{pid}/analysis").json()
    ops = [{"op": "promote_drop" if d["kind"] == "full" else "dismiss_possible", "t": d["t"]} for d in a["drops"]]
    r = client.patch(f"/api/projects/{pid}/analysis/overrides", json={"ops": ops})
    assert r.status_code == 200, r.text
    v = client.get("/api/music/learning").json()
    assert v["answers"] == len(ops) >= learning.MIN_DECISIONS and v["projects"] == 1 and 0 < v["positives"] < len(ops)
    assert v["in_use"] is False and v["trained_on"] == 0 and v["updating"] is True
    assert client.get("/api/music/settings").json()["learning"]["answers"] == len(ops)

    learner.delay = 0.0
    learner.schedule()  # as the quiet time running out
    assert learner.wait(30)
    v = client.get("/api/music/learning").json()
    assert v["answers"] == v["trained_on"] == len(ops) and v["in_use"] and 0 < v["share"] < learning.MAX_SHARE
    assert v["updating"] is False  # nothing changed since: a read starts nothing
    after = client.get(f"/api/projects/{pid}/analysis").json()
    assert any(d.get("learned") is not None for d in after["drops"])

    # Forget: the model and the answers so far go (the project keeps them); a new answer counts again
    v = client.delete("/api/music/learning").json()
    assert v["answers"] == 0 and v["in_use"] is False and not learning.model_path().exists()
    assert len(client.get(f"/api/projects/{pid}").json()["analysis_overrides"]["drops_dismissed"]) > 0
    assert learner.wait(30) and not learning.model_path().exists()
    kept = next(d for d in after["drops"] if d["kind"] == "full")
    assert client.patch(f"/api/projects/{pid}/analysis/overrides",
                        json={"ops": [{"op": "remove_drop", "t": kept["t"]}]}).status_code == 200
    assert client.get("/api/music/learning").json()["answers"] == 1


def test_learning_can_be_asked_for_now(client, media, fake):
    from test_analysis_effective import make_stored
    from test_analysis_learning import many_drops

    learner = client.app.state.services.learner
    learner.wait(30)
    learner.delay = 60.0  # not on its own
    fake.make = lambda: make_stored(drops=many_drops())
    pid = ready(client, media, fake)
    drops = client.get(f"/api/projects/{pid}/analysis").json()["drops"]
    ops = [{"op": "promote_drop" if d["kind"] == "full" else "dismiss_possible", "t": d["t"]} for d in drops]
    assert client.patch(f"/api/projects/{pid}/analysis/overrides", json={"ops": ops}).status_code == 200
    assert client.get("/api/music/learning").json()["trained_on"] == 0 and not learning.model_path().exists()
    v = client.post("/api/music/learning/train").json()
    assert v["trained_on"] == v["answers"] == len(ops) and v["in_use"] is True and learning.model_path().exists()


def test_learning_never_learns_while_switched_off(client, media, fake):
    from test_analysis_learning import many_drops

    from test_analysis_effective import make_stored

    learner = client.app.state.services.learner
    learner.delay = 0.0
    assert client.patch("/api/music/settings", json={"learn_from_answers": False}).status_code == 200
    fake.make = lambda: make_stored(drops=many_drops())
    pid = ready(client, media, fake)
    a = client.get(f"/api/projects/{pid}/analysis").json()
    ops = [{"op": "promote_drop" if d["kind"] == "full" else "dismiss_possible", "t": d["t"]} for d in a["drops"]]
    assert client.patch(f"/api/projects/{pid}/analysis/overrides", json={"ops": ops}).status_code == 200
    assert learner.wait(30)
    v = client.get("/api/music/learning").json()
    assert v["answers"] == len(ops) and not v["in_use"] and not learning.model_path().exists()
    s = client.patch("/api/music/settings", json={"learn_from_answers": True})  # switched on: it catches up
    assert s.status_code == 200
    assert learner.wait(30)
    assert client.get("/api/music/learning").json()["in_use"] is True


def test_drop_scores_follow_the_learned_model_without_anyone_clearing_a_cache(client, media, fake):
    """The effective analysis is kept per project; the learned model's file and the learning switch are
    part of its key, so a model trained, removed or switched off anywhere shows on the next read."""
    from test_analysis_learning import many_drops

    from test_analysis_effective import make_stored
    from boothsync import music_settings

    client.app.state.services.learner.stop()  # only the model files decide here
    fake.make = lambda: make_stored(drops=many_drops())
    pid = ready(client, media, fake)

    def learned() -> bool:
        return any(d.get("learned") is not None for d in client.get(f"/api/projects/{pid}/analysis").json()["drops"])

    a = client.get(f"/api/projects/{pid}/analysis").json()
    ops = [{"op": "promote_drop" if d["kind"] == "full" else "dismiss_possible", "t": d["t"]} for d in a["drops"]]
    assert client.patch(f"/api/projects/{pid}/analysis/overrides", json={"ops": ops}).status_code == 200
    assert not learned()
    learning.retrain(client.app.state.store)  # not through the route
    assert learned()
    music_settings.update_settings(learn_from_answers=False)
    assert not learned()
    music_settings.update_settings(learn_from_answers=True)
    assert learned()
    learning.forget_model()
    assert not learned()


def test_drops_route_ranks_the_shown_drops_and_reads_no_crowd_without_a_room_camera(client, media, fake):
    pid = ready(client, media, fake)
    r = client.get(f"/api/projects/{pid}/music/drops")
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["crowd_heard"] is False
    shown = [d for d in body["drops"] if d["visible"]]
    assert [d["t"] for d in shown] == [bar_t(33)] and shown[0]["rank"] == 1
    assert 0 <= shown[0]["intensity"] <= 1 and shown[0]["shape"] == "return" and shown[0]["crowd"] is None
    assert client.get(f"/api/projects/{new_project(client, 'Other')}/music/drops").status_code == 409


def test_tracks_route_says_how_sure_each_place_is(client):
    pid = new_project(client)
    store = client.app.state.store
    p = store.load(pid)
    p.tracklist = Tracklist(tracks=[
        Track(artist="A", title="One", found_t=10, found_end=200, found_score=0.9, found_by="file", found_margin=0.5,
              heard=(5.0, 210.0), heard_spans=[(5.0, 90.0), (120.0, 210.0)]),
        Track(artist="B", title="Two", found_t=220, found_end=400, found_score=0.7, found_by="waveform", found_margin=0.08),
        Track(artist="C", title="Three"),
    ])
    store.save(p)
    out = client.get(f"/api/projects/{pid}/music/tracks").json()["tracks"]
    assert [t["sure"] for t in out] == ["high", "medium", None]
    assert out[0]["heard_spans"] == [[5.0, 90.0], [120.0, 210.0]] and out[1]["heard_spans"] == [[220, 400]]
    assert out[0]["margin"] == 0.5 and out[2]["heard_spans"] == []


def test_history_import_makes_the_tracklist_on_the_set_clock(client, media, fake, tmp_path):
    pid = ready(client, media, fake)
    bad = tmp_path / "bad.txt"
    bad.write_text("nothing here")
    r = client.post(f"/api/projects/{pid}/music/history", json={"path": str(bad)})
    assert r.status_code == 400 and r.json()["error"] == "invalid_history"
    job = client.post(f"/api/projects/{pid}/music/history", json={"path": str(DATA / "set.cue")})
    assert job.status_code == 200 and job.json()["kind"] == "history"
    assert finished(client, pid, "history")["status"] == "done"
    tl = client.get(f"/api/projects/{pid}").json()["tracklist"]
    # the analysed set is 245 s long: the CUE's later tracks are past its end
    assert [t["title"] for t in tl["tracks"]] == ["Opening Track"]
    assert tl["tracks"][0]["t"] == 0.0 and tl["source"] == "cue"
    assert tl["alignment"]["confidence"] == "medium" and tl["alignment"]["offset_s"] == 0.0
    assert client.get(f"/api/projects/{pid}/music/tracks").json()["alignment"]["format"] == "cue"


def test_library_job_indexes_finds_and_hands_the_tracks_to_the_matcher(client, media, fake, tmp_path, monkeypatch):
    pid = ready(client, media, fake)
    folder = tmp_path / "Music"
    folder.mkdir()
    (folder / "played.mp3").write_bytes(b"ID3")
    monkeypatch.setattr(library, "describe", lambda p: {"feats": np.zeros((40, 24), np.float16), "artist": "A",
                                                        "title": p.stem, "duration_s": 40.0})
    monkeypatch.setattr(library, "find_in_set", lambda master, folder_, progress=None: [
        {"path": str(folder / "played.mp3"), "artist": "A", "title": "played", "score": 0.9, "margin": 0.5, "at": 3.0, "speed": 1.0}])
    handed = []
    monkeypatch.setattr(client.app.state.services, "submit_track_files", lambda pid_, paths: handed.append(paths))
    assert client.post(f"/api/projects/{pid}/music/library", json={}).json()["error"] == "no_library"
    r = client.post(f"/api/projects/{pid}/music/library", json={"folder": str(folder)})
    assert r.status_code == 200, r.text
    assert finished(client, pid, "library")["status"] == "done"
    assert handed == [[str(folder / "played.mp3")]]
    st = client.get(f"/api/projects/{pid}/music/library").json()
    assert st["indexed"] == 1 and st["folder"] == str(folder) and st["found"]["tracks"][0]["title"] == "played"
    assert client.get("/api/music/settings").json()["library_folder"] == str(folder)


def test_lookup_needs_a_key_and_fpcalc_and_keeps_its_suggestions(client, media, fake, monkeypatch):
    pid = ready(client, media, fake)
    r = client.post(f"/api/projects/{pid}/music/lookup")
    assert r.status_code == 409 and r.json()["error"] == "lookup_unavailable"
    client.patch("/api/music/settings", json={"acoustid_key": "KEY"})
    monkeypatch.setattr(acoustid, "fpcalc_path", lambda: None)
    assert "fpcalc" in client.post(f"/api/projects/{pid}/music/lookup").json()["detail"]
    monkeypatch.setattr(acoustid, "fpcalc_path", lambda: "/bin/fpcalc")
    seen = []

    def identify(master, songs, key, progress=None):
        seen.append((key, [s[0] for s in songs]))
        return [{"song_id": s[0], "start": s[1], "end": s[2], "found": {"artist": "X", "title": "Y", "score": 0.9, "id": "r"}}
                for s in songs]

    monkeypatch.setattr(acoustid, "identify_songs", identify)
    assert client.post(f"/api/projects/{pid}/music/lookup").status_code == 200
    assert finished(client, pid, "lookup")["status"] == "done"
    assert seen == [("KEY", ["s1", "s2"])]
    res = client.get(f"/api/projects/{pid}/music/lookup").json()
    assert res["available"]["ready"] and [x["song_id"] for x in res["results"]] == ["s1", "s2"]


def test_rekordbox_phrases_are_off_until_turned_on_then_read_once(client, media, fake, monkeypatch):
    """Off by default. Turned on, a project whose tracks were found before gets its phrases in the background,
    once, and the sections follow."""
    from boothsync.project.models import TrackPhrases

    pid = ready(client, media, fake)
    store = client.app.state.store
    p = store.load(pid)
    p.tracklist = Tracklist(tracks=[Track(title="One", file="/x/One.mp3", found_by="file", found_t=1.0, found_end=90.0, found_score=0.9)])
    store.save(p)
    calls = []

    def add(tracks, master, beats, progress=None):
        calls.append(len(beats))
        for t in tracks:
            t.rekordbox = TrackPhrases(mood="high", phrases=[(bar_t(65), bar_t(85), "up"), (bar_t(85), bar_t(129), "down")])

    monkeypatch.setattr(trackfiles, "add_rekordbox", add)
    s = client.get("/api/music/settings").json()
    assert s["rekordbox_phrases"] is False and isinstance(s["rekordbox_found"], bool)
    client.get(f"/api/projects/{pid}/analysis")
    assert calls == []
    assert client.patch("/api/music/settings", json={"rekordbox_phrases": True}).json()["rekordbox_phrases"] is True
    client.get(f"/api/projects/{pid}/analysis")
    wait_for(lambda: store.load(pid).tracklist.tracks[0].rekordbox, "the phrases")
    for _ in range(3):
        client.get(f"/api/projects/{pid}/analysis")
    assert len(calls) == 1
