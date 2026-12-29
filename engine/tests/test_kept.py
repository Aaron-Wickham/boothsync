"""Results kept on disk between runs (boothsync.kept) and what uses them."""
from __future__ import annotations

import ast
import hashlib
import os
import subprocess
from pathlib import Path

import numpy as np
import pytest

from boothsync import kept
from boothsync.analysis import crowd, phrases
from boothsync.edit import dj_track, people
from boothsync.export import mic_delay, room_mic
from boothsync.media import waveform
from conftest import make_wav, noise_bursts


def _math(module) -> str:
    """The module's code without its comments and docstrings."""
    tree = ast.parse(Path(module.__file__).read_text())
    for node in ast.walk(tree):
        body = getattr(node, "body", None)
        if isinstance(body, list) and body and isinstance(body[0], ast.Expr) and isinstance(body[0].value, ast.Constant):
            node.body = body[1:] or [ast.Pass()]
    return hashlib.sha256(ast.dump(tree).encode()).hexdigest()[:16]


@pytest.mark.parametrize("module, version, code", [
    (dj_track, 2, "3f6bbed07dc64954"),
    (mic_delay, 1, "95945663af4178d1"),
    (room_mic, 1, "2ab0d1fca05b3ddb"),
    (crowd, 1, "1fe2d92102199966"),
])
def test_a_change_to_the_math_raises_its_version(module, version, code):
    """Answers worked out before are kept on people's Macs. If this fails: raise the module's *_VERSION when the
    same input would now give another answer, then write the new version and hash here."""
    now = {mic_delay: "DELAY_VERSION", dj_track: "TRACK_VERSION", room_mic: "SCORE_VERSION", crowd: "CROWD_VERSION"}[module]
    assert (getattr(module, now), _math(module)) == (version, code)


def test_kept_comes_back_and_a_damaged_or_missing_one_does_not():
    assert kept.load_json("t", ("a", 1)) is None
    kept.save_json("t", ("a", 1), {"x": [1, 2.5]})
    assert kept.load_json("t", ("a", 1)) == {"x": [1, 2.5]} and kept.load_json("t", ("a", 2)) is None
    kept._path("t", ("a", 1)).write_bytes(b"{half")
    assert kept.load_json("t", ("a", 1)) is None


def test_kept_drops_the_longest_unused(monkeypatch):
    monkeypatch.setattr(kept, "MOST_ELSE", 3)
    for i in range(3):
        kept.save("t", i, b"x")
        os.utime(kept._path("t", i), (i + 1, i + 1))
    assert kept.load("t", 0) == b"x"  # used now
    kept.save("t", 3, b"x")
    assert [kept.load("t", i) for i in range(4)] == [b"x", None, b"x", b"x"]


def test_a_folder_that_cant_be_written_is_no_error(tmp_path, monkeypatch):
    (tmp_path / "file").write_text("")
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "file"))
    kept.save("t", 1, b"x")
    assert kept.load("t", 1) is None


# ---------------------------------------------------------------- the waveform's summary

@pytest.fixture
def song(tmp_path):
    waveform._summaries.clear()
    x = noise_bursts(150, 8000, 3)
    x[: 8000 * 20] = 0
    return make_wav(tmp_path, "song.wav", x, sr=8000)


@pytest.mark.parametrize("start, end, points", [(0, 150, 871), (0, 150, 7), (33.21, 97.8, 600), (100, 200, 500), (0, 150, 4000)])
def test_a_view_from_the_summary_looks_like_the_decoded_one(song, start, end, points):
    waveform.summary(song)
    got, bands = waveform.peaks_with_bands(song, start, end, points)
    want, want_bands = waveform._decode(song, start, end, points, bands=True)
    assert len(got) == 2 * points and [len(b) for b in bands.values()] == [points] * 3
    # a cell on a bucket's edge can fall in its neighbour: each peak is found within one bucket
    g, w = np.array(got).reshape(-1, 2), np.array(want).reshape(-1, 2)
    wide = lambda a, f: f(np.stack([np.roll(a, k) for k in (-1, 0, 1)]), axis=0)  # noqa: E731
    assert np.all(g[1:-1, 1] <= wide(w[:, 1], np.max)[1:-1] + 1e-3) and np.all(w[1:-1, 1] <= wide(g[:, 1], np.max)[1:-1] + 1e-3)
    assert np.all(g[1:-1, 0] >= wide(w[:, 0], np.min)[1:-1] - 1e-3) and np.all(w[1:-1, 0] >= wide(g[:, 0], np.min)[1:-1] - 1e-3)
    if points <= 871:
        for k in bands:
            # over a few buckets: off the 32 ms grid the two cut these short bursts at other places
            near = [np.convolve(b[k], np.ones(5) / 5, "same") for b in (bands, want_bands)]
            assert np.mean(np.abs(near[0] - near[1])) < 0.04


def test_the_file_is_read_once_and_not_again_after_a_restart(song, monkeypatch):
    first = waveform.peaks(song, 0, 150, 100)
    monkeypatch.setattr(waveform, "_samples", lambda *a, **k: pytest.fail("read again"))
    assert waveform.peaks(song, 0, 150, 100) == first
    waveform._summaries.clear()  # the app started again
    assert waveform.peaks(song, 0, 150, 100) == first
    assert len(waveform.peaks(song, 10, 60, 300)) == 600  # another zoom


def test_another_file_in_its_place_is_read_anew(song):
    first = waveform.peaks(song, 0, 150, 100)
    make_wav(song.parent, "song.wav", noise_bursts(150, 8000, 9), sr=8000)
    assert waveform.peaks(song, 0, 150, 100) != first


def test_a_short_stretch_of_an_unread_file_is_decoded_alone(song, monkeypatch):
    monkeypatch.setattr(waveform, "summary", lambda p: pytest.fail("read whole"))
    assert len(waveform.peaks(song, 30, 60, 200)) == 400
    assert len(waveform.peaks(song, 30, 30.5, 1000)) == 2000


def test_a_file_that_went_away_while_read_is_not_kept(song, monkeypatch):
    real = waveform._samples

    def cut(path, span, ended=None):
        yield next(real(path, span))
        if ended is not None:
            ended.append((1, "Input/output error"))

    monkeypatch.setattr(waveform, "_samples", cut)
    waveform.peaks(song, 0, 150, 100)
    assert not waveform._summaries and not (kept.app_dir() / "cache" / "waveform").exists()


# ---------------------------------------------------------------- the others

def test_medians_are_the_plain_ones():
    rng = np.random.default_rng(1)
    for n in (1, 2, 3, 4, 5, 9, 60):
        x = rng.random(n)
        before, after = phrases._medians(x)
        for i in range(n):
            assert after[i] == np.median(x[i: i + phrases.WIN])
            assert i == 0 or before[i] == np.median(x[max(0, i - phrases.WIN): i])


def test_the_dj_is_followed_once(tmp_path, monkeypatch):
    proxy = tmp_path / "p.mp4"
    proxy.write_bytes(b"x")
    box = people.Box(x=0.5, w=0.2, h=0.5, conf=0.9, y=0.5)
    pa = people.PeopleAnalysis(rec_id="r", proxy_mtime_ns=proxy.stat().st_mtime_ns, samples=[[box]] * 40)
    people.save_people(tmp_path, pa)
    first = people.load_people(tmp_path, "r", proxy).track()
    assert any(first)
    monkeypatch.setattr(people, "dj_track", lambda *a: pytest.fail("worked out again"))
    again = people.load_people(tmp_path, "r", proxy).track()
    assert again == first and isinstance(again[5], people.Seen)


def test_a_mic_that_cant_be_read_just_now_is_not_scored_for_good(monkeypatch):
    """A file that is there but unreadable gives silence, as a mic that was off does."""
    saved = []
    monkeypatch.setattr(room_mic.kept, "save_json", lambda kind, *a: saved.append(kind))
    monkeypatch.setattr(room_mic, "sound_view", lambda p: p)
    monkeypatch.setattr(room_mic, "bed_stretches", lambda p, c: [])
    sound = {"level": 0.0}

    class Bed:
        unread = False

        def __init__(self, *a): ...
        def __enter__(self): return self
        def __exit__(self, *a): ...
        def heard(self, *a): return True
        def _raw(self, t, n): return np.random.default_rng(1).normal(0, 1, (n, 2)) * sound["level"]

    monkeypatch.setattr(room_mic, "Bed", Bed)
    from types import SimpleNamespace as N

    p = N(cameras=[N(id="c", label="C", recordings=[])])
    room_mic._CACHE.clear()
    room_mic.score_camera(p, "c", (0.0, 60.0), None)
    assert saved == []
    room_mic._CACHE.clear()
    sound["level"] = 0.1
    room_mic.score_camera(p, "c", (0.0, 60.0), None)
    room_mic._CACHE.clear()
    assert saved == ["room-mic"]


def test_past_the_end_of_the_sound_is_silence(song):
    waveform.summary(song)
    pk, bands = waveform.peaks_with_bands(song, 300, 400, 50)
    assert not any(pk) and not any(map(any, bands.values()))


def test_sound_that_starts_after_the_picture_is_where_it_is_heard(tmp_path):
    x = np.zeros(8000 * 130, dtype=np.float32)
    x[8000 * 100: 8000 * 100 + 400] = 0.9  # at 100 s of the sound, 102 s of the file
    out = tmp_path / "late.mp4"
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "color=s=64x36:r=5:d=132", "-itsoffset", "2",
                    "-i", str(make_wav(tmp_path, "x.wav", x, sr=8000)), "-map", "0:v", "-map", "1:a", "-c:a", "aac", str(out)], check=True)
    pk = np.array(waveform.peaks(out, 0, 130, 1300))[1::2]
    assert abs(int(np.argmax(pk)) / 10 - 102) <= 0.2
