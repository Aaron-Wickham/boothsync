"""What is saved is what was asked for: a fade that runs over a cut stays one fade, a path with an apostrophe is read,
and a file that is gone, or only half there, is never passed over in silence."""
from __future__ import annotations

import os
import subprocess
from pathlib import Path
from types import SimpleNamespace

import numpy as np
import pytest

from boothsync.export import render as rendering
from boothsync.export.fades import CROSSFADE_CURVE, rise
from boothsync.export.render import render_mp4, save_sound
from boothsync.export.timeline import ClipItem, ExportSequence, Keyframe, Media, Param, Rate
from boothsync.jobs.failure import JobError
from boothsync.media.ffmpeg import filter_path, lut_filter

from conftest import make_wav

W, H, FPS = 320, 180, 30


def _ffmpeg(*args):
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *map(str, args)], check=True)


def _video(path: Path, src: str, seconds: float, *args) -> Path:
    _ffmpeg("-f", "lavfi", "-i", f"{src}s={W}x{H}:r={FPS}:d={seconds}", *(args or ("-c:v", "libx264", "-preset", "ultrafast")),
            "-pix_fmt", "yuv420p", path)
    return path


def _luma(path: Path) -> np.ndarray:
    out = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(path), "-vf", "scale=32:18,format=gray", "-fps_mode", "passthrough",
                          "-f", "rawvideo", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(out, np.uint8).reshape(-1, 18 * 32).mean(axis=1)


def _seq(items, media, duration, audio=()) -> ExportSequence:
    return ExportSequence(name="S", width=W, height=H, rate=Rate(timebase=FPS, ntsc=False), duration=duration, video=[items],
                          audio=[list(audio)] if audio else [], media=media)


def _item(a: int, b: int, mid="m", src=0, keys=()) -> ClipItem:
    params = [Param(name="scale", value=100.0)]
    if keys:
        params.append(Param(name="opacity", value=100.0, keys=list(keys)))
    return ClipItem(name="a", media_id=mid, start=a, end=b, src_in=src, src_out=src + b - a, params=params)


# -- a path in a filter


@pytest.mark.parametrize("name", ["it's", "Bob's and Al's", "a:b", "a,b;c", "back\\slash", "[in] (x)", "it's a: b, [c];d\\e's"])
def test_a_table_is_read_whatever_its_folder_is_called(tmp_path, name):
    cube = tmp_path / name / "x.cube"
    cube.parent.mkdir()
    cube.write_text("LUT_3D_SIZE 2\n" + "".join(f"{1 - r} {1 - g} {1 - b}\n" for b in (0, 1) for g in (0, 1) for r in (0, 1)))
    out = subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "color=white:s=16x16:d=0.1", "-vf", f"{lut_filter(cube)},format=rgb24",
                          "-frames:v", "1", "-f", "rawvideo", "-"], capture_output=True)
    assert out.returncode == 0, out.stderr.decode()
    assert max(out.stdout) < 5  # turned round: white is black
    # and as the path of a picture laid over another (areas and vignettes)
    image = cube.with_name("i.png")
    _ffmpeg("-f", "lavfi", "-i", "color=white:s=16x16", "-frames:v", "1", image)
    out = subprocess.run(["ffmpeg", "-v", "error", "-filter_complex", f"movie='{filter_path(image)}',format=gray[o]", "-map", "[o]",
                          "-frames:v", "1", "-f", "rawvideo", "-"], capture_output=True)
    assert out.returncode == 0 and min(out.stdout) > 250, out.stderr.decode()


# -- a fade over a cut


def _fade_keys(a: int, b: int, at, step=3) -> list[Keyframe]:
    """Keys of item frames a to b, as fades.fade_keys writes them: one every 0.1 s and one on each end."""
    return [Keyframe(frame=f, value=100 * at(f)) for f in sorted({*range(a, b, step), b})]


@pytest.mark.parametrize("cuts", [(20,), (12, 31)])
@pytest.mark.parametrize("way", ["in", "out"])
def test_a_fade_goes_on_over_a_cut(tmp_path, way, cuts):
    cam = _video(tmp_path / "c.mp4", "color=c=white:", 5)
    n, long = 90, 45  # the fade is the first (or last) 45 frames
    media = [Media(id="m", path=str(cam), duration=150, width=W, height=H)]

    def at(f):
        return rise(f / long if way == "in" else (n - f) / long, CROSSFADE_CURVE)

    def made(edges, name):
        items = []
        for a, b in zip(edges, edges[1:]):
            lo, hi = (a, min(b, long)) if way == "in" else (max(a, n - long), b)
            items.append(_item(a, b, src=a, keys=_fade_keys(lo, hi, at) if lo < hi else ()))
        return _luma(render_mp4(_seq(items, media, n), tmp_path / name, lambda _: None).path)

    whole = made([0, n], "whole.mp4")
    split = made([0, *(cuts if way == "in" else [n - c for c in reversed(cuts)]), n], "split.mp4")
    assert whole[[0, -1]].min() < 30 and whole.max() > 230
    assert np.abs(split - whole).max() < 12  # (it was over 150 at the cut)
    steps = np.diff(split) if way == "in" else -np.diff(split)
    assert steps.min() > -4  # never darker again on its way up


# -- files that aren't all there


def _sound_seq(wav: Path) -> ExportSequence:
    m = Media(id="s", path=str(wav), duration=60, audio_channels=2)
    return _seq([], [m], 60, [ClipItem(name="s", media_id="s", start=0, end=60, src_in=0, src_out=60, params=[Param(name="level", value=1.0)])])


def test_a_sound_export_whose_file_is_gone_fails_and_leaves_the_old_one(tmp_path):
    seq = _sound_seq(tmp_path / "gone.wav")
    dest = tmp_path / "out" / "Set.wav"
    dest.parent.mkdir()
    dest.write_bytes(b"the good one")
    with pytest.raises(JobError, match="Can't find gone.wav. Connect its drive"):
        save_sound(seq, dest)
    assert dest.read_bytes() == b"the good one" and [p.name for p in dest.parent.iterdir()] == ["Set.wav"]


def test_a_sound_file_that_goes_away_while_it_is_mixed_fails_too(tmp_path, monkeypatch):
    wav = make_wav(tmp_path, "m.wav", np.full((96000, 2), 0.1))
    mix = rendering.write_mix

    def then_gone(*a, **k):
        out = mix(*a, **k)
        wav.unlink()
        return out

    monkeypatch.setattr(rendering, "write_mix", then_gone)
    with pytest.raises(JobError, match="Can't find m.wav"):
        save_sound(_sound_seq(wav), tmp_path / "Set.wav")
    assert not (tmp_path / "Set.wav").exists()


@pytest.mark.parametrize("when", ["before", "meanwhile"])
@pytest.mark.parametrize("what", ["sound", "video"])
def test_the_folder_it_saves_to_going_away_is_said(tmp_path, monkeypatch, what, when):
    wav = make_wav(tmp_path, "m.wav", np.full((96000, 2), 0.1))
    dest = tmp_path / "drive" / ("Set.wav" if what == "sound" else "Set.mp4")
    mix = rendering.write_mix

    def gone(*a, **k):
        out = mix(*a, **k)
        for f in sorted(dest.parent.rglob("*"), reverse=True):
            f.unlink() if f.is_file() else f.rmdir()
        dest.parent.rmdir()
        return out

    if when == "meanwhile":
        dest.parent.mkdir()
        monkeypatch.setattr(rendering, "write_mix", gone)
    with pytest.raises(JobError, match="The folder it saves to is gone. Connect its drive, then save again."):
        if what == "sound":
            save_sound(_sound_seq(wav), dest)
        else:
            render_mp4(_sound_seq(wav), dest, lambda _: None)


@pytest.mark.parametrize("codec", [("-c:v", "libx264", "-preset", "ultrafast"), ("-c:v", "mjpeg", "-q:v", "3")])
def test_a_half_copied_camera_file_is_said(tmp_path, codec):
    """Its index is whole and says the full length, so ffmpeg holds the last picture it has and calls it done."""
    cam = _video(tmp_path / "cam.mov", "testsrc2=", 20, *codec, "-movflags", "+faststart")
    media = [Media(id="m", path=str(cam), duration=600, width=W, height=H)]

    def notes(src):
        return render_mp4(_seq([_item(0, 90, src=src)], media, 90), tmp_path / "o.mp4", lambda _: None).notes

    assert notes(450) == [] and notes(510) == []  # (to its very last frame)
    os.truncate(cam, cam.stat().st_size // 2)
    assert notes(30) == []  # this part of it is there
    for src in (240, 450):  # it stops in the middle of the cut, or before it
        assert notes(src) == ["cam.mov stops partway, so the picture stands still or is black from there. "
                              "Copy it from the card again, then save again."]


@pytest.mark.parametrize("way", ["in", "out"])
@pytest.mark.parametrize("cuts", [(), (20,)])
def test_a_fade_has_the_curve_the_editors_are_given(tmp_path, way, cuts):
    """Premiere and Resolve draw a straight line from key to key: so does the saved video."""
    cam = _video(tmp_path / "c.mp4", "color=c=white:", 5)
    n, long = 90, 45
    media = [Media(id="m", path=str(cam), duration=150, width=W, height=H)]
    keys = _fade_keys(0, long, lambda f: rise(f / long, CROSSFADE_CURVE)) if way == "in" else _fade_keys(n - long, n, lambda f: rise((n - f) / long, CROSSFADE_CURVE))
    edges = [0, *(cuts if way == "in" else [n - c for c in cuts]), n]
    items = []
    for a, b in zip(edges, edges[1:]):
        mine = [k for k in keys if a <= k.frame <= b]
        for at in (a, b):  # as an item cut inside a fade is keyed: at its own edges too
            if keys[0].frame < at < keys[-1].frame and at not in [k.frame for k in mine]:
                mine.append(Keyframe(frame=at, value=float(np.interp(at, [k.frame for k in keys], [k.value for k in keys]))))
        items.append(_item(a, b, src=a, keys=sorted(mine, key=lambda k: k.frame) if len(mine) > 1 else ()))
    got = _luma(render_mp4(_seq(items, media, n), tmp_path / "x.mp4", lambda _: None).path)
    want = 255 * np.interp(np.arange(n), [k.frame for k in keys], [k.value / 100 for k in keys])
    assert np.abs(got - want).max() < 6


@pytest.mark.parametrize("same_disk", [True, False])
@pytest.mark.parametrize("what", ["Set.m4a", "Set.mp4"])
def test_nothing_half_made_is_seen_where_it_saves(tmp_path, monkeypatch, what, same_disk):
    """The gigabytes made on the way are in BoothSync's own folder, or hidden on the disk it saves to when that is
    another one: the finished file is moved there in one step, which only works on one disk."""
    wav = make_wav(tmp_path, "m.wav", np.full((96000, 2), 0.1))
    dest = tmp_path / "out" / what
    dest.parent.mkdir()
    ours, hidden, _ = rendering.work_places(dest.parent)
    if not same_disk:
        real = os.stat
        monkeypatch.setattr(rendering.os, "stat", lambda p, *a, **k: SimpleNamespace(st_dev=-1, st_mode=real(p).st_mode) if p == ours else real(p, *a, **k))
    mix, seen = rendering.write_mix, []

    def look(seq, out, *a, **k):
        seen.append((out.parent.parent, [p.name for p in dest.parent.iterdir()]))
        return mix(seq, out, *a, **k)

    monkeypatch.setattr(rendering, "write_mix", look)
    if what == "Set.m4a":
        save_sound(_sound_seq(wav), dest)
    else:
        render_mp4(_sound_seq(wav), dest, lambda _: None)
    assert seen == [(ours, []) if same_disk else (hidden, [hidden.name])]
    assert [p.name for p in dest.parent.iterdir()] == [what] and list(ours.iterdir()) == []


def test_a_folder_that_cant_be_written_in_is_known_before_anything_is_made(tmp_path, monkeypatch):
    wav = make_wav(tmp_path, "m.wav", np.full((96000, 2), 0.1))
    dest = tmp_path / "out" / "Set.wav"
    dest.parent.mkdir()
    monkeypatch.setattr(rendering, "write_mix", lambda *a, **k: pytest.fail("it was mixed first"))
    dest.parent.chmod(0o500)
    try:
        with pytest.raises(PermissionError):
            save_sound(_sound_seq(wav), dest)
    finally:
        dest.parent.chmod(0o700)
