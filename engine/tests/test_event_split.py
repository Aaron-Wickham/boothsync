"""One set's project, made from the event's (boothsync.event_split): its music, its sync and its previews."""
from __future__ import annotations

import os
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from boothsync import angles, event_split
from boothsync.edit.people import PeopleAnalysis, load_people, save_people
from boothsync.edit.video import VideoAnalysis, load_video, save_video
from boothsync.event_split import NeedsSpace, bring_files, cut_music, set_project, share, shifted
from boothsync.media.probe import probe_file
from boothsync.project.models import (
    Clip, EventSet, Framing, NameOverride, Recording, RoomSound, SyncReason, SyncResult, SyncWindow, Tracklist, View,
)
from boothsync.project.sync_state import current_result, master_stamp
from boothsync.sync.service import to_master

from test_event import FIRST, MIN, NIGHT_S, media, night

SR = 48000


def _quiet(_f: float, _m: str = "") -> None:
    pass


@pytest.mark.parametrize("start", [0.0, 1.00001, 5.43217])
@pytest.mark.parametrize("subtype", ["PCM_16", "PCM_24", "FLOAT"])
def test_the_cut_music_is_the_same_samples(tmp_path, subtype, start):
    x = np.random.default_rng(1).uniform(-0.9, 0.9, (SR * 9, 2)).astype(np.float32)
    src = tmp_path / "night.wav"
    sf.write(src, x, SR, subtype=subtype)
    before = (src.read_bytes(), src.stat().st_mtime_ns)
    path, a = cut_music(src, probe_file(src), start, 8.5, tmp_path / "out" / "Browny", _quiet)
    i = round(a * SR)
    assert abs(a - start) <= 1 / SR
    whole, _ = sf.read(src, dtype="float64")
    got, sr = sf.read(path, dtype="float64")
    assert sr == SR and len(got) == round(8.5 * SR) - i
    np.testing.assert_array_equal(got, whole[i:i + len(got)])
    assert (src.read_bytes(), src.stat().st_mtime_ns) == before
    assert [f.name for f in path.parent.iterdir()] == [path.name]  # nothing half-made beside it


def test_a_shifted_sync_puts_every_moment_where_the_event_had_it(tmp_path):
    f = tmp_path / "m.wav"
    sf.write(f, np.zeros(SR), SR)
    res = SyncResult(offset_s=61.5, drift_ppm=42.0, confidence=0.9, status="needs_review", nudge_s=0.04, sync_version=1,
                     windows=[SyncWindow(rec_t=10, offset_s=61.5, score=0.8, inlier=True)], master_path="/old", master_mtime_ns=1)
    now = shifted(res, 3900.0, probe_file(f))
    for t in (0.0, 4000.0, 16000.0):
        assert to_master(now, t) == pytest.approx(to_master(res, t) - 3900.0, abs=1e-6)
    assert now.windows[0].offset_s == pytest.approx(61.5 - 3900.0)
    assert (now.status, now.nudge_s, now.confidence, now.sync_version) == ("needs_review", 0.04, 0.9, 1)
    assert {"master_path": now.master_path, "master_mtime_ns": now.master_mtime_ns} == master_stamp(probe_file(f))


@pytest.fixture
def event(tmp_path):
    p = night(a=[(0, NIGHT_S)], b=[(0, 55 * MIN), (76 * MIN, 100 * MIN), (100 * MIN, NIGHT_S)], c=[(MIN, NIGHT_S)], d=[(69 * MIN, NIGHT_S)])
    p.cameras[0].label, p.cameras[0].role, p.cameras[0].mic_distance_m = "GoPro left", "booth", 4.0
    p.vertical_framing = {"a": Framing(), "d": Framing()}
    room = Recording(id="r0", files=["/none/r.wav"], media=[media("/none/r.wav", NIGHT_S)], duration_s=NIGHT_S)
    p.room_sounds = [RoomSound(id="room", label="Zoom", recordings=[room])]
    p.sync["r0"] = SyncResult(offset_s=2.0, drift_ppm=0.0, confidence=0.9, status="ok")
    p.clips = [Clip(id="c1", start=1, end=9, source="span", created_at=p.created_at)]
    p.tracklist = Tracklist()
    p.analysis_overrides.names = [NameOverride(target="song", t=5, name="x")]
    return p


@pytest.fixture
def cut(tmp_path):
    f = tmp_path / "Browny.flac"
    sf.write(f, np.zeros(SR), SR)
    return probe_file(f).model_copy(update={"duration_s": 77 * MIN})


def _base(p):
    return type(p)(id="new", name="Browny", created_at=p.created_at)


def test_a_sets_project_has_its_cameras_and_none_of_the_nights_work(event, cut):
    s = FIRST.model_copy(update={"cameras": {"d": False}})
    out = set_project(event, s, cut, 0.0, _base(event))
    assert [(c.id, c.label, c.role, c.mic_distance_m) for c in out.cameras][0] == ("a", "GoPro left", "booth", 4.0)
    assert [c.id for c in out.cameras] == ["a", "b", "c"]
    assert [r.id for r in out.cameras[1].recordings] == ["b0", "b1"]  # b2 starts after the piece ends
    assert set(out.sync) == {"a0", "b0", "b1", "c0", "r0"} and [r.id for r in out.room_sounds] == ["room"]
    assert set(out.vertical_framing) == {"a"}
    assert not out.clips and out.tracklist is None and not out.analysis_overrides.names
    assert all(current_result(out, rid).status == "ok" for rid in out.sync)


def test_its_clock_and_its_edges_are_where_the_set_was_marked(event, cut):
    s = EventSet(id="s2", name="Marisol", start=70 * MIN, end=138 * MIN)
    out = set_project(event, s, cut.model_copy(update={"duration_s": 78 * MIN}), 65 * MIN, _base(event))
    assert out.from_event.model_dump() == {"event_id": "ev", "event_name": "Night", "set_id": "s2", "order": 0, "zero_s": 300.0, "end_s": 4380.0, "from_s": 3900.0, "placed": {r: (x.offset_s, x.nudge_s, x.drift_ppm) for r, x in out.sync.items()}}
    assert (out.from_event.zero_s, out.from_event.end_s) == (300.0, 73 * MIN)
    for rid in ("a0", "c0", "d0"):
        assert to_master(out.sync[rid], 5000.0) == pytest.approx(to_master(event.sync[rid], 5000.0) - 65 * MIN, abs=0.001)


def test_the_event_is_not_changed_by_what_happens_in_a_set(event, cut):
    was = event.model_dump_json()
    out = set_project(event, FIRST, cut, 0.0, _base(event))
    out.cameras[0].label = "Renamed"
    out.cameras[0].recordings[0].files.append("x")
    out.vertical_framing["a"].mode = "follow"
    assert event.model_dump_json() == was


def test_its_place_in_the_night_is_by_time_not_by_when_it_was_marked(event, cut):
    from boothsync.project.models import Event
    late = EventSet(id="s2", name="Late", start=70 * MIN, end=138 * MIN)
    event.event = Event(sets=[late, FIRST])
    assert set_project(event, late, cut, 65 * MIN, _base(event)).from_event.order == 1


def test_a_shared_preview_lives_on_without_the_first_one(tmp_path):
    src, dest = tmp_path / "a.mp4", tmp_path / "set" / "a.mp4"
    src.write_bytes(b"picture")
    dest.parent.mkdir()
    was = src.stat().st_mtime_ns
    assert share(src, dest, copy_ok=False) in ("clone", "link")
    src.unlink()
    assert dest.read_bytes() == b"picture" and dest.stat().st_mtime_ns == was


def test_a_drive_that_can_only_copy_is_asked_about_first(tmp_path, monkeypatch):
    def no(*_a, **_k):
        raise OSError(45, "not supported")

    monkeypatch.setattr(event_split, "_clone", no)
    monkeypatch.setattr(os, "link", no)
    src = tmp_path / "a.mp4"
    src.write_bytes(b"picture")
    with pytest.raises(NeedsSpace):
        share(src, tmp_path / "b.mp4", copy_ok=False)
    assert not (tmp_path / "b.mp4").exists()
    assert share(src, tmp_path / "b.mp4", copy_ok=True) == "copy"
    assert (tmp_path / "b.mp4").read_bytes() == b"picture"


@pytest.mark.parametrize("rounded", [False, True])
def test_what_was_seen_in_a_preview_still_holds_for_the_shared_one(event, cut, tmp_path, monkeypatch, rounded):
    night_dir, set_dir = tmp_path / "night", tmp_path / "set"
    for d in (night_dir / "proxies", set_dir / "proxies"):
        d.mkdir(parents=True)
    proxy = night_dir / "proxies" / "a0.mp4"
    proxy.write_bytes(b"picture")
    event.cameras[0].recordings[0].proxy_path = str(proxy)
    ns = proxy.stat().st_mtime_ns
    save_video(night_dir, VideoAnalysis(rec_id="a0", proxy_mtime_ns=ns, usable=[True], motion=[0.1], shake=[0.0], sharp=[1.0], exposure=[0.5]))
    save_people(night_dir, PeopleAnalysis(rec_id="a0", proxy_mtime_ns=ns, samples=[]))
    if rounded:  # an exFAT drive keeps times to 10 ms
        real = event_split.share

        def coarse(src: Path, dest: Path, copy_ok: bool):
            how = real(src, dest, copy_ok)
            dest.unlink()
            dest.write_bytes(src.read_bytes())
            os.utime(dest, ns=(ns // 10**9 * 10**9, ns // 10**9 * 10**9))
            return how

        monkeypatch.setattr(event_split, "share", coarse)
    out = set_project(event, FIRST, cut, 0.0, _base(event))
    bring_files(out, event, night_dir, set_dir, copy_ok=False)
    mine = Path(out.cameras[0].recordings[0].proxy_path)
    assert mine == set_dir / "proxies" / "a0.mp4" and mine.is_file()
    assert load_video(set_dir, "a0", mine) is not None and load_people(set_dir, "a0", mine) is not None
    assert load_video(set_dir, "a0", mine).picture == load_video(night_dir, "a0", proxy).picture


def test_a_360_camera_plays_on_when_its_first_angle_is_off(event, cut, tmp_path):
    night_dir, set_dir = tmp_path / "night", tmp_path / "set"
    (night_dir / "proxies").mkdir(parents=True)
    proxy = night_dir / "proxies" / "a0.mp4"
    proxy.write_bytes(b"picture")
    first = event.cameras[0]
    rec = first.recordings[0]
    rec.proxy_path = str(proxy)
    rec.media[0] = rec.media[0].model_copy(update={"sphere": (360, 180)})
    other = angles.add_angle(event, first, "Crowd", View(yaw=180.0))
    save_people(night_dir, PeopleAnalysis(rec_id="a0-around+0+0", proxy_mtime_ns=proxy.stat().st_mtime_ns, samples=[]))
    s = FIRST.model_copy(update={"cameras": {"a": False}})
    out = set_project(event, s, cut, 0.0, _base(event))
    bring_files(out, event, night_dir, set_dir, copy_ok=False)
    cam = next(c for c in out.cameras if c.id == other.id)
    mine = cam.recordings[0]
    assert cam.angle_of is None and mine.angle_of is None and cam.view.yaw == 180.0
    assert Path(mine.proxy_path).is_file() and Path(mine.proxy_path).is_relative_to(set_dir)
    assert current_result(out, mine.id).status == "ok"
    assert load_people(set_dir, f"{mine.id}-around+0+0", Path(mine.proxy_path)) is not None


def test_an_overlap_with_a_clip_this_set_has_not_got_is_not_asked_about(event, cut):
    why = SyncReason(code="overlaps_recording", short="Overlaps another clip", detail="x", level="warn", ref_recording_id="b2")
    event.sync["b1"] = event.sync["b1"].model_copy(update={"status": "needs_review", "reasons": [why], "pre_overlap_status": "ok"})
    out = set_project(event, FIRST, cut, 0.0, _base(event))
    assert out.sync["b1"].status == "ok" and not out.sync["b1"].reasons
