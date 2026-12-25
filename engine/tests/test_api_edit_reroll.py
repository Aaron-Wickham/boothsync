"""Re-rolls through the edit service (always a new cut, covered ones forgotten), the analysis
cache behind a hand edit, undo across a song-map change, and the owner map of a clip's fresh cuts."""
from __future__ import annotations

import pytest

from boothsync.api import clip_edit_ops, edit_service
from boothsync.edit import before as before_mod
from boothsync.edit.cadence import MIN_BEATS, candidates
from boothsync.edit.video import VideoAnalysis, video_path
from boothsync.project.models import EditSettings

from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_clip_edit import add_clip
from test_api_clip_edit import gen as clip_gen
from test_api_edit import _undo_restore, gen, ops, rig, shots, url  # noqa: F401
from test_analysis_effective import bar_t
from test_edit_cadence import P, make


def cut(v, lo=0.0, hi=1e9):
    return [(s["start"], s["end"], s["camera_id"]) for s in shots(v) if s["end"] > lo and s["start"] < hi]


# ------------------------------------------------------------------ C3: a re-roll always changes the range


def test_a_range_re_roll_never_gives_the_same_cut_back(client, rig, monkeypatch):
    pid, _ = rig
    gen(client, pid)
    # the worst luck: the fresh seed is the one the range was last made from
    monkeypatch.setattr(edit_service.secrets, "randbits", lambda n: 1234)
    v = gen(client, pid, reroll={"start": 60, "end": 120})
    for _ in range(4):
        again = gen(client, pid, reroll={"start": 60, "end": 120})
        assert cut(again, 60, 120) != cut(v, 60, 120)
        assert cut(again, hi=40) == cut(v, hi=40) and cut(again, lo=140) == cut(v, lo=140)
        v = again
    assert gen(client, pid, keep_seed=True)["edit"]["shots"] == v["edit"]["shots"]  # an update makes the same pick


# ------------------------------------------------------------------ C6: re-rolls a newer one covers are forgotten


def test_a_re_roll_forgets_the_earlier_ones_it_covers(client, rig):
    pid, _ = rig
    gen(client, pid)
    for _ in range(3):
        v = gen(client, pid, reroll={"start": 10, "end": 30})
    assert [(r["start"], r["end"]) for r in v["edit"]["rerolls"]] == [(10, 30)]
    v = gen(client, pid, reroll={"start": 70, "end": 90})
    assert [(r["start"], r["end"]) for r in v["edit"]["rerolls"]] == [(10, 30), (70, 90)]
    v = gen(client, pid, reroll={"start": 150, "end": 170})
    v = gen(client, pid, reroll={"start": 5, "end": 95})  # over the first two, not the third
    assert [(r["start"], r["end"]) for r in v["edit"]["rerolls"]] == [(150, 170), (5, 95)]
    assert gen(client, pid, keep_seed=True)["edit"]["shots"] == v["edit"]["shots"]
    r = client.patch(url(pid, "/settings"), json={"energy": 2})
    assert [(x["start"], x["end"]) for x in r.json()["edit"]["rerolls"]] == [(150, 170), (5, 95)]


@pytest.mark.parametrize("run", [12, 14, 54])
def test_an_update_after_forgetting_re_rolls_makes_the_same_edit_whatever_the_seeds(client, rig, monkeypatch, run):
    # seeds under which a forgotten re-roll had cut past the range that covered it (a cut at 3.75 that the
    # covering re-roll widened to, but an update without it did not): the update cut the set again from 0
    pid, _ = rig
    seeds = iter(range(run * 1000 + 1, run * 1000 + 100))
    monkeypatch.setattr(edit_service.secrets, "randbits", lambda n: next(seeds) * 7919)
    gen(client, pid)
    for lo, hi in [(10, 30), (10, 30), (10, 30), (70, 90), (150, 170), (5, 95)]:
        v = gen(client, pid, reroll={"start": lo, "end": hi})
    assert [(r["start"], r["end"]) for r in v["edit"]["rerolls"]] == [(150, 170), (5, 95)]
    assert gen(client, pid, keep_seed=True)["edit"]["shots"] == v["edit"]["shots"]


# ------------------------------------------------------------------ C7: one parse per analysis file


def test_a_hand_edit_reads_each_recordings_analysis_once_and_again_only_when_it_changes(client, rig, tmp_path, monkeypatch):
    pid, cams = rig
    pdir = client.app.state.store.project_dir(pid)
    for k, cam in enumerate(cams):
        proxy = tmp_path / f"p{k}.mp4"
        proxy.write_bytes(b"x")
        client.app.state.services.mutate(pid, lambda p, k=k, proxy=proxy: setattr(p.cameras[k].recordings[0], "proxy_path", str(proxy)))
        va = VideoAnalysis(rec_id=f"{cam}-r", proxy_mtime_ns=proxy.stat().st_mtime_ns, usable=[True] * 900,
                           motion=[0.5] * 900, shake=[0.0] * 900)
        path = video_path(pdir, f"{cam}-r")
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(va.model_dump_json(), encoding="utf-8")
    calls = []
    real = edit_service.load_video
    monkeypatch.setattr(edit_service, "load_video", lambda d, rid, proxy: calls.append(rid) or real(d, rid, proxy))
    v = gen(client, pid)
    assert v["footage"] == {f"{c}-r": "done" for c in cams}
    assert sorted(calls) == sorted(f"{c}-r" for c in cams)  # once each, however many times the route asks
    del calls[:]
    assert ops(client, pid, {"op": "lock", "start": 0, "end": 5}).status_code == 200
    assert client.get(url(pid)).json()["status"] == "ready"
    assert calls == []
    # a file written again is read again (and only that one)
    path = video_path(pdir, f"{cams[0]}-r")
    va = VideoAnalysis.model_validate_json(path.read_text(encoding="utf-8"))
    path.write_text(va.model_copy(update={"motion": [0.9] * 901, "usable": [True] * 901, "shake": [0.0] * 901}).model_dump_json(),
                    encoding="utf-8")
    client.get(url(pid))
    assert calls == [f"{cams[0]}-r"]


# ------------------------------------------------------------------ C8: the three suspects


def test_undo_across_a_song_map_change_takes_the_hand_pick_back_and_keeps_the_new_map(client, rig, monkeypatch):
    """Not a defect: the restored edit is of the old song map, so it is brought up to date like any
    other (same seed, its own locks). What the undo took back, the hand pick, stays taken back."""
    pid, cams = rig
    monkeypatch.setenv("BOOTHSYNC_AUTO_UPDATE", "1")
    first = gen(client, pid)["edit"]
    target = first["shots"][3]
    other = next(c for c in cams if c != target["camera_id"])
    picked = ops(client, pid, {"op": "set_camera", "t": target["start"] + 0.1, "camera_id": other}).json()["edit"]
    r = client.patch(f"/api/projects/{pid}/analysis/overrides", json={"ops": [{"op": "remove_drop", "t": 80 * 4 * 60 / 128}]})
    assert r.status_code == 200, r.text
    cur = client.get(url(pid)).json()
    assert cur["status"] == "ready" and [s for s in shots(cur) if s["locked"]]
    v = ops(client, pid, _undo_restore(cur["edit"], first)).json()
    assert v["status"] == "ready" and v["edit"]["seed"] == first["seed"]
    assert not [s for s in shots(v) if s["locked"]]
    assert cut(v, hi=100) == [(s["start"], s["end"], s["camera_id"]) for s in first["shots"] if s["start"] < 100]
    assert picked["inputs_hash"] != v["edit"]["inputs_hash"]


def _map(client, pid, *map_ops):
    r = client.patch(f"/api/projects/{pid}/analysis/overrides", json={"ops": list(map_ops)})
    assert r.status_code == 200, r.text
    return client.get(url(pid)).json()


@pytest.mark.parametrize("closed", [False, True])
def test_undoing_a_song_map_change_brings_back_the_very_cuts_that_were_there(client, rig, monkeypatch, closed):
    """Locked cuts steer the cuts around them, so making the edit again gave a cut or two more or fewer. The app
    `closed` and opened again in between gives them back too: they are kept in the project's folder."""
    pid, cams = rig
    monkeypatch.setenv("BOOTHSYNC_AUTO_UPDATE", "1")
    first = gen(client, pid)["edit"]
    for target in first["shots"][3:20:4]:  # hand picks, each locked
        other = next(c for c in cams if c != target["camera_id"])
        ops(client, pid, {"op": "set_camera", "t": target["start"] + 0.1, "camera_id": other})
    was = client.get(url(pid)).json()["edit"]
    drops = [80 * 4 * 60 / 128, 32 * 4 * 60 / 128]
    before = client.get(f"/api/projects/{pid}/analysis").json()["overrides"]
    one = _map(client, pid, {"op": "remove_drop", "t": drops[0]})["edit"]
    middle = client.get(f"/api/projects/{pid}/analysis").json()["overrides"]
    two = _map(client, pid, {"op": "add_drop", "t": 100 * 4 * 60 / 128})["edit"]
    assert len({e["inputs_hash"] for e in (was, one, two)}) == 3
    if closed:
        client.app.state.edit = edit_service.EditService(client.app.state.services)
    # a hand change on top, undone, doesn't break the way back
    ops(client, pid, {"op": "lock", "start": 0, "end": 1})
    ops(client, pid, _undo_restore(client.get(url(pid)).json()["edit"], two) | {})
    assert _map(client, pid, {"op": "restore", "overrides": middle})["edit"]["shots"] == one["shots"]
    back = _map(client, pid, {"op": "restore", "overrides": before})["edit"]
    assert back["shots"] == was["shots"] and back["inputs_hash"] == was["inputs_hash"]


def test_the_kept_cuts_stay_few_and_a_broken_one_only_loses_the_way_back(client, rig, monkeypatch):
    pid, _ = rig
    monkeypatch.setenv("BOOTHSYNC_AUTO_UPDATE", "1")
    monkeypatch.setattr(before_mod, "KEEP", 3)
    gen(client, pid)
    folder = client.app.state.store.project_dir(pid) / "edit" / "before"
    maps = [client.get(f"/api/projects/{pid}/analysis").json()["overrides"]]
    for bar in (60, 90, 100, 110, 120):
        _map(client, pid, {"op": "add_drop", "t": bar * 4 * 60 / 128})
        maps.append(client.get(f"/api/projects/{pid}/analysis").json()["overrides"])
    assert [f.name for f in sorted(folder.iterdir())] == ["000003.json.gz", "000004.json.gz", "000005.json.gz"]
    assert _map(client, pid, {"op": "restore", "overrides": maps[4]})["status"] == "ready"
    assert len(list(folder.iterdir())) == 2  # used up
    (folder / "000004.json.gz").write_bytes(b"half a file")
    (folder / ".before.left").write_bytes(b"")
    assert _map(client, pid, {"op": "restore", "overrides": maps[3]})["status"] == "ready"  # made again instead
    assert not (folder / ".before.left").exists() and len(list(folder.iterdir())) <= 3


def test_a_hand_change_since_is_kept_when_the_song_map_goes_back(client, rig, monkeypatch):
    pid, _ = rig
    monkeypatch.setenv("BOOTHSYNC_AUTO_UPDATE", "1")
    gen(client, pid)
    before = client.get(f"/api/projects/{pid}/analysis").json()["overrides"]
    cur = _map(client, pid, {"op": "remove_drop", "t": 80 * 4 * 60 / 128})
    target = shots(cur)[3]
    ops(client, pid, {"op": "lock", "start": target["start"], "end": target["end"]})
    back = _map(client, pid, {"op": "restore", "overrides": before})
    assert [s["start"] for s in shots(back) if s["locked"]] == [target["start"]]


def test_a_re_cut_that_was_undone_is_not_replayed(client, rig, monkeypatch):
    """Undo sends the re-cut ranges back too, so the next automatic update makes the cuts that show."""
    pid, _ = rig
    first = gen(client, pid)["edit"]
    recut = gen(client, pid, reroll={"start": 20, "end": 90})["edit"]
    assert recut["rerolls"] and recut["shots"] != first["shots"]
    undone = {k: first[k] for k in ("shots", "settings", "seed", "rerolls", "inputs_hash")}
    v = ops(client, pid, {"op": "restore", "edit": recut | undone}).json()
    assert v["edit"]["rerolls"] == []
    assert gen(client, pid, keep_seed=True)["edit"]["shots"] == first["shots"]


def test_two_forced_cuts_under_two_beats_apart_keep_only_the_first():
    a = make(200, parts=[("drop", 0, 200)], drops=[dict(beat=64), dict(beat=64, t=65 * P), dict(beat=128)])
    forced = [c for c in candidates(a, EditSettings()) if c.forced]
    assert [round(c.t / P, 3) for c in forced] == [64, 128]
    ts = [c.t for c in candidates(a, EditSettings())]
    assert all(y - x >= MIN_BEATS * P - 1e-6 for x, y in zip(ts, ts[1:]))
    # two beats apart is far enough: both stay
    a = make(200, parts=[("drop", 0, 200)], drops=[dict(beat=64), dict(beat=64, t=66 * P)])
    assert [round(c.t / P, 3) for c in candidates(a, EditSettings()) if c.forced] == [64, 66]


def test_a_clips_fresh_cuts_know_every_recording_of_the_project(client, rig, monkeypatch):
    pid, cams = rig
    cid = add_clip(client, pid, {"op": "add_drop", "t": bar_t(33)})
    seen = []
    real = clip_edit_ops.generate
    monkeypatch.setattr(clip_edit_ops, "generate", lambda *a, **kw: seen.append(kw.get("owner")) or real(*a, **kw))
    clip_gen(client, pid, cid, copy=True)  # the set has no edit yet: fresh cuts
    assert seen == [{f"{c}-r": c for c in cams}]
    v = client.get(f"/api/projects/{pid}/clips/{cid}/edit").json()
    sh = shots(v)
    r = client.patch(f"/api/projects/{pid}/clips/{cid}/edit/shots",
                     json={"ops": [{"op": "set_span", "start": sh[0]["start"], "end": sh[-1]["end"] + 8 * 60 / 128}]})
    assert r.status_code == 200, r.text
    assert seen == [{f"{c}-r": c for c in cams}] * 2
