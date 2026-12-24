"""The Clips list's picture thumbnails: GET .../clips/{id}/thumb and the list's `thumb_key`."""
from __future__ import annotations

import os
import shutil
import threading

import pytest

from boothsync.clips_framing import clamp_x
from boothsync.clips_thumb import THUMB_H, THUMB_W, first_cut, render_thumb, thumb_keys, thumb_path, thumb_source, thumbs_dir
from boothsync.edit.models import Shot
from boothsync.edit.people import Box, PeopleAnalysis
from boothsync.edit.store import edit_path, read_edit, save_edit
from boothsync.media import ffmpeg as ffmpeg_mod
from boothsync.media.ffmpeg import run_ffprobe
from boothsync.project.models import Framing

from conftest import make_video
from test_analysis_effective import bar_t
from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import gen
from test_api_export import rig  # noqa: F401  (fixture)


def thumb_url(pid, cid, key=None):
    return f"/api/projects/{pid}/clips/{cid}/thumb" + (f"?k={key}" if key else "")


def keys(client, pid):
    r = client.get(f"/api/projects/{pid}/clips")
    assert r.status_code == 200, r.text
    return {c["id"]: c["thumb_key"] for c in r.json()["clips"]}


def pdir(client, pid):
    return client.app.state.store.project_dir(pid)


def mutate(client, pid, fn):
    client.app.state.services.mutate(pid, fn)


def set_shots(client, pid, shots, clip_id=None):
    """Replace the shots of the set's edit (or save them as the clip's own edit)."""
    edit, _ = read_edit(pdir(client, pid))
    save_edit(pdir(client, pid), edit.model_copy(update={"shots": shots}), clip_id)


@pytest.fixture
def thumbs(client, rig, tmp_path):
    """A 30 s clip whose first cut (the set's) is GOPRO 1, then Quiet; both recordings have a small
    4 s proxy, synced so the clip's start is 1 s into it."""
    pid, loud, quiet = rig
    r = client.patch(f"/api/projects/{pid}/clips", json={"ops": [{"op": "add_span", "start": bar_t(10), "end": bar_t(26)}]})
    assert r.status_code == 200, r.text
    cid = r.json()["added"]
    clip = next(c for c in client.get(f"/api/projects/{pid}/clips").json()["clips"] if c["id"] == cid)
    s, e = clip["start"], clip["end"]
    gen(client, pid)
    set_shots(client, pid, [
        Shot(start=0.0, end=s + 5, camera_id=loud, recording_id="r-loud", cut="start"),
        Shot(start=s + 5, end=240.0, camera_id=quiet, recording_id="r-quiet", cut="beat"),
    ])
    proxies = pdir(client, pid) / "proxies"
    proxies.mkdir(parents=True, exist_ok=True)
    src = make_video(tmp_path, "proxy.mp4", w=320, h=180, fps="25", seconds=4.0, no_audio=True)
    for rid in ("r-loud", "r-quiet"):
        shutil.copy(src, proxies / f"{rid}.mp4")

    def apply(p):
        for cam in p.cameras:
            for rec in cam.recordings:
                rec.proxy_path = str(proxies / f"{rec.id}.mp4")
                p.sync[rec.id] = p.sync[rec.id].model_copy(update={"offset_s": s - 1.0})

    mutate(client, pid, apply)
    return pid, cid, loud, quiet, s, e


def test_renders_a_9_16_jpeg_and_serves_it_from_the_cache(client, thumbs, monkeypatch):
    pid, cid, *_ = thumbs
    key = keys(client, pid)[cid]
    assert key and len(key) == 12
    r = client.get(thumb_url(pid, cid, key))
    assert r.status_code == 200, r.text
    assert r.headers["content-type"] == "image/jpeg"
    cached = thumbs_dir(pdir(client, pid)) / f"{cid}-{key}.jpg"
    assert cached.is_file() and cached.read_bytes() == r.content
    stream = run_ffprobe(cached)["streams"][0]
    assert (stream["codec_name"], stream["width"], stream["height"]) == ("mjpeg", THUMB_W, THUMB_H)

    def boom(*_a, **_k):
        raise AssertionError("ffmpeg ran on a cache hit")

    monkeypatch.setattr(ffmpeg_mod, "run_ffmpeg", boom)
    monkeypatch.setattr("boothsync.clips_thumb.run_ffmpeg", boom)
    again = client.get(thumb_url(pid, cid, key))
    assert again.status_code == 200 and again.content == r.content


def test_key_follows_the_framing_x(client, thumbs):
    pid, cid, loud, *_ = thumbs
    before = keys(client, pid)[cid]
    assert client.get(thumb_url(pid, cid)).status_code == 200
    mutate(client, pid, lambda p: p.vertical_framing.__setitem__(loud, Framing(mode="fixed", x=0.2)))
    after = keys(client, pid)[cid]
    assert after and after != before
    assert client.get(thumb_url(pid, cid, after)).status_code == 200
    # the clip's older thumbnail is pruned when the new one is written
    assert sorted(f.name for f in thumbs_dir(pdir(client, pid)).glob(f"{cid}-*.jpg")) == [f"{cid}-{after}.jpg"]
    # Follow the DJ is drawn at its framing x (no people path for a thumbnail)
    mutate(client, pid, lambda p: p.vertical_framing.__setitem__(loud, Framing(mode="follow", x=0.2)))
    assert keys(client, pid)[cid] == after


def test_window_x_is_clamped_like_the_export(client, thumbs):
    pid, cid, loud, *_ = thumbs
    # a 16:9 picture's 9:16 window can centre no further left than clamp_x(0): x 0 and x 0.1 are the same picture
    assert clamp_x(0.0, 3840, 2160, 1.0) == clamp_x(0.1, 3840, 2160, 1.0)
    mutate(client, pid, lambda p: p.vertical_framing.__setitem__(loud, Framing(x=0.0)))
    k0 = keys(client, pid)[cid]
    mutate(client, pid, lambda p: p.vertical_framing.__setitem__(loud, Framing(x=0.1)))
    assert keys(client, pid)[cid] == k0


def test_key_follows_the_first_cut(client, thumbs):
    pid, cid, loud, quiet, s, e = thumbs
    from_set = keys(client, pid)[cid]
    # the clip's own edit starts on Quiet: its first cut wins over the set's
    set_shots(client, pid, [
        Shot(start=s, end=s + 10, camera_id=quiet, recording_id="r-quiet", cut="start"),
        Shot(start=s + 10, end=e, camera_id=loud, recording_id="r-loud", cut="beat"),
    ], clip_id=cid)
    own = keys(client, pid)[cid]
    assert own and own != from_set
    # the shot's own framing is used over its camera's
    set_shots(client, pid, [
        Shot(start=s, end=e, camera_id=quiet, recording_id="r-quiet", cut="start", framing=Framing(x=0.9)),
    ], clip_id=cid)
    assert keys(client, pid)[cid] not in (own, from_set)


def test_key_follows_the_proxy_file(client, thumbs):
    pid, cid, *_ = thumbs
    before = keys(client, pid)[cid]
    proxy = pdir(client, pid) / "proxies" / "r-loud.mp4"
    st = proxy.stat()
    os.utime(proxy, ns=(st.st_atime_ns, st.st_mtime_ns + 5_000_000_000))
    assert keys(client, pid)[cid] != before


def test_no_edit_at_all_has_no_picture(client, thumbs):
    pid, cid, *_ = thumbs
    edit_path(pdir(client, pid)).unlink()
    assert keys(client, pid)[cid] is None
    r = client.get(thumb_url(pid, cid))
    assert r.status_code == 404 and r.json()["error"] == "no_picture"


def test_no_footage_first_cut_has_no_picture(client, thumbs):
    pid, cid, loud, quiet, s, e = thumbs
    set_shots(client, pid, [
        Shot(start=0.0, end=s + 5, camera_id=loud, recording_id="r-loud", cut="start", flags=["no_footage"]),
        Shot(start=s + 5, end=240.0, camera_id=quiet, recording_id="r-quiet", cut="beat"),
    ])
    assert keys(client, pid)[cid] is None
    r = client.get(thumb_url(pid, cid))
    assert r.status_code == 404 and r.json()["error"] == "no_picture"


def test_without_a_proxy_there_is_no_picture(client, thumbs):
    pid, cid, *_ = thumbs

    def apply(p):
        for cam in p.cameras:
            for rec in cam.recordings:
                rec.proxy_path = None

    mutate(client, pid, apply)
    assert keys(client, pid)[cid] is None
    assert client.get(thumb_url(pid, cid)).status_code == 404


def test_unknown_clip_and_project_are_404(client, thumbs):
    pid, *_ = thumbs
    r = client.get(thumb_url(pid, "000000000000"))
    assert r.status_code == 404 and r.json()["error"] == "unknown_clip"
    assert client.get(thumb_url("nope", "000000000000")).status_code == 404


def test_stale_key_is_404_and_caching_follows_k(client, thumbs):
    pid, cid, *_ = thumbs
    key = keys(client, pid)[cid]
    r = client.get(thumb_url(pid, cid, "000000000000"))
    assert r.status_code == 404 and r.json()["error"] == "stale_thumb"
    r = client.get(thumb_url(pid, cid, key))
    assert r.status_code == 200 and "max-age=31536000" in r.headers["cache-control"]
    r = client.get(thumb_url(pid, cid))
    assert r.status_code == 200 and r.headers["cache-control"] == "no-cache"


def test_concurrent_renders_of_one_thumbnail_both_succeed(client, thumbs):
    pid, cid, *_ = thumbs
    d = pdir(client, pid)
    project = client.app.state.services.load(pid)
    clip = next(c for c in project.clips if c.id == cid)
    src = thumb_source(project, d, clip, first_cut(d, clip))
    gate = threading.Barrier(2)
    out, errors = [], []

    def go():
        gate.wait()
        try:
            out.append(render_thumb(d, cid, src))
        except Exception as exc:  # noqa: BLE001
            errors.append(exc)

    workers = [threading.Thread(target=go) for _ in range(2)]
    for w in workers:
        w.start()
    for w in workers:
        w.join()
    assert errors == []
    want = thumb_path(d, cid, src.key)
    assert out == [want, want] and want.is_file()
    assert sorted(f.name for f in thumbs_dir(d).iterdir()) == [want.name]  # no temporary file left


def test_a_followed_cuts_picture_centres_on_the_dj(client, thumbs):
    pid, cid, *_ = thumbs
    d = pdir(client, pid)
    project = client.app.state.services.load(pid)
    clip = next(c for c in project.clips if c.id == cid)
    shot = first_cut(d, clip)
    project.vertical_framing[shot.camera_id] = Framing(mode="follow", x=0.5)
    asked = []

    def people(rec_id):
        asked.append(rec_id)
        return PeopleAnalysis(rec_id=rec_id, proxy_mtime_ns=1, samples=[[Box(x=0.6, w=0.2, h=0.6, conf=0.9, fx=0.62)]] * 40)

    assert thumb_source(project, d, clip, shot, people).cx == 0.62
    assert asked == [shot.recording_id]
    assert thumb_source(project, d, clip, shot, lambda _r: None).cx == 0.5  # nobody found yet: the framing's x
    project.vertical_framing[shot.camera_id] = Framing(mode="fixed", x=0.4)
    assert thumb_source(project, d, clip, shot, people).cx == 0.4


def test_a_bad_clip_id_has_no_picture_and_does_not_break_the_keys(client, thumbs):
    pid, cid, *_ = thumbs
    d = pdir(client, pid)
    project = client.app.state.services.load(pid)
    good = next(c for c in project.clips if c.id == cid)
    bad = good.model_copy(update={"id": "../escape"})
    project = project.model_copy(update={"clips": [good, bad]})
    assert set(thumb_keys(project, d)) == {cid}
    src = thumb_source(project, d, good, first_cut(d, good))
    assert thumb_path(d, "../escape", src.key) is None
    assert render_thumb(d, "../escape", src) is None


def test_missing_ffmpeg_is_422(client, thumbs, monkeypatch):
    pid, cid, *_ = thumbs

    def missing(*_a, **_k):
        raise FileNotFoundError("ffmpeg")

    monkeypatch.setattr("boothsync.clips_thumb.run_ffmpeg", missing)
    r = client.get(thumb_url(pid, cid))
    assert r.status_code == 422 and r.json()["error"] == "thumb_failed"


def test_ffmpeg_failure_is_422(client, thumbs, monkeypatch):
    pid, cid, *_ = thumbs

    def fail(*_a, **_k):
        raise ffmpeg_mod.FFmpegError("broken")

    monkeypatch.setattr("boothsync.clips_thumb.run_ffmpeg", fail)
    r = client.get(thumb_url(pid, cid))
    assert r.status_code == 422 and r.json()["error"] == "thumb_failed"
    assert not list(thumbs_dir(pdir(client, pid)).glob("*"))


def test_patch_answers_with_thumb_keys(client, thumbs):
    pid, cid, *_ = thumbs
    r = client.patch(f"/api/projects/{pid}/clips", json={"ops": [{"op": "rename", "id": cid, "name": "Big one"}]})
    assert r.status_code == 200
    assert {c["id"]: c["thumb_key"] for c in r.json()["clips"]} == keys(client, pid)
