"""The user's own track files, found in the set by their sound (synthetic music, real decoding)."""
from __future__ import annotations

import subprocess

import numpy as np
import pytest

from setcut import trackfiles as T
from setcut.analysis.effective import effective_analysis, song_names
from setcut.project.models import AnalysisOverrides, Track, Tracklist
from test_analysis_effective import bar_t, make_stored

SR = T.SR
BPM = 128.0


def piece(seed: int, beats: int, bpm: float = BPM) -> np.ndarray:
    """Music of its own: a kick on every beat and a chord that changes every 2 beats (seeded)."""
    rng = np.random.default_rng(seed)
    beat = 60.0 / bpm
    out = []
    for b in range(beats):
        n = int(beat * SR)
        t = np.arange(n) / SR
        if b % 2 == 0:
            root = rng.integers(0, 12)
            freqs = [220 * 2 ** ((root + k) / 12) for k in (0, 4, 7, rng.choice([10, 11, 14]))]
        tone = sum(np.sin(2 * np.pi * f * t) for f in freqs) / 4
        kick = np.sin(2 * np.pi * 55 * t) * np.exp(-t * 30)
        out.append(0.4 * tone + 0.6 * kick)
    return np.concatenate(out).astype(np.float32)


def write(path, y):
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "f32le", "-ar", str(SR), "-ac", "1",
                    "-i", "pipe:0", str(path)], input=y.tobytes(), check=True)
    return path


@pytest.fixture(scope="module")
def made(tmp_path_factory):
    d = tmp_path_factory.mktemp("tracks")
    a, b, c = piece(1, 160), piece(2, 160), piece(3, 160)
    the_set = np.concatenate([a, b, c])
    beats = np.arange(0, len(the_set) / SR, 60 / BPM)
    # the track file of b, played 3 % faster in the set: here it is at its own (slower) tempo
    b_file = piece(2, 160, BPM / 1.03)
    other = tmp_path_factory.mktemp("master")
    return d, the_set, beats, write(d / "Artist B - Middle Song.wav", b_file), write(other / "set.wav", the_set)


def test_a_track_file_is_found_where_it_plays_at_another_tempo(made):
    _, the_set, beats, b_file, _ = made
    sp = T.set_profile(the_set, beats)
    tp = T.track_profile(b_file, sp.bpm)
    assert abs(tp.bpm - BPM / 1.03) < 2
    start, end, score, other = T.match(sp, tp)
    b_start = 160 * 60 / BPM
    assert abs(start - b_start) < 8 and end > start + 30
    assert score >= T.MIN_SCORE and score - other >= T.MIN_MARGIN


def test_files_pair_with_the_list_by_name_even_with_one_title_twice():
    tracks = [Track(artist="Gusta, HACKETT", title="Alive"), Track(artist="Empire Of The Sun", title="Alive (DJ HEARTSTRING Remix)"),
              Track(artist="K.ONE", title="TTML")]
    files = [(None, "Empire Of The Sun - Alive (DJ HEARTSTRING Remix)", "Empire Of The Sun_Empire Of The Sun - Alive (DJ HEARTSTRING Remix)"),
             ("K.ONE", "TTML (Extended Mix)", "K.ONE_TTML"),
             ("Gusta", "Alive", "Gusta, HACKETT_Gusta, HACKETT - Alive"),
             ("Nobody", "Unrelated", "nobody_unrelated")]
    assert T.pair_files(tracks, files) == {0: 1, 1: 2, 2: 0}


def test_tags_come_from_the_name_when_the_file_has_none(made):
    d, *_ = made
    assert T.read_tags(d / "Artist B - Middle Song.wav") == ("Artist B", "Middle Song")


def test_match_files_places_the_file_on_its_list_track_and_adds_unknown_files(made):
    d, the_set, beats, b_file, set_file = made
    tl = Tracklist(tracks=[Track(artist="Artist B", title="Middle Song"), Track(artist="Someone", title="Else")])
    out = T.match_files(tl, [str(b_file)], set_file, beats)
    b = out.tracks[0]
    assert b.found_by == "file" and b.file == str(b_file) and abs(b.found_t - 160 * 60 / BPM) < 8
    assert out.tracks[1].found_t is None
    alone = T.match_files(None, [str(d)], set_file, beats)  # a folder, no list: the files are the tracks
    assert [t.title for t in alone.tracks if t.found_by == "file"] == ["Middle Song"]
    with pytest.raises(ValueError, match="No audio files"):
        T.match_files(tl, [str(d / "nothing.txt")], set_file, beats)
    with pytest.raises(ValueError, match="No audio files"):  # the master alone: not a track
        T.match_files(tl, [str(set_file)], set_file, beats)


def test_every_track_found_sets_the_songs_between_them():
    st = make_stored(song_bounds=())
    tl = Tracklist(tracks=[Track(title="Two", found_t=bar_t(40), found_end=bar_t(70), found_by="file"),
                           Track(title="One", found_t=bar_t(2), found_end=bar_t(30), found_by="file"),
                           Track(title="Three", found_t=bar_t(80), found_end=bar_t(120), found_by="file")])
    eff = effective_analysis(st, AnalysisOverrides(), tl)
    # no sound change to go by in this analysis: each song starts where the next track was found
    assert [s.start for s in eff.songs] == [0.0, bar_t(40), bar_t(80)]
    assert [s.name for s in eff.songs] == ["One", "Two", "Three"] and eff.tracklist_note is None


def test_the_route_refuses_without_a_current_analysis(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from conftest import TEST_HOSTS
    from setcut.app import create_app
    monkeypatch.setenv("SETCUT_HOME", str(tmp_path / "home"))
    with TestClient(create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)) as c:
        pid = c.post("/api/projects", json={"name": "Set"}).json()["id"]
        f = tmp_path / "a.wav"
        f.write_bytes(b"x")
        r = c.post(f"/api/projects/{pid}/tracklist/files", json={"paths": [str(f)]})
        assert r.status_code == 409 and r.json()["error"] == "no_master"
        assert c.post(f"/api/projects/{pid}/tracklist/files", json={"paths": [str(tmp_path / "gone.mp3")]}).status_code == 400


def test_a_file_fills_a_track_soundcloud_left_unnamed(made):
    _, the_set, beats, b_file, set_file = made
    tl = Tracklist(tracks=[Track(artist="A", title="Known"), Track(title="Track 2")], source="https://soundcloud.com/a/sets/b", complete=False)
    out = T.match_files(tl, [str(b_file)], set_file, beats)
    assert [(t.artist, t.title) for t in out.tracks] == [("A", "Known"), ("Artist B", "Middle Song")]
    assert out.complete is True and out.tracks[1].found_by == "file"
