"""The user's own track files, found in the set by their sound (synthetic music, real decoding)."""
from __future__ import annotations

import subprocess

import numpy as np
import pytest

from setcut import trackfiles as T
from setcut.analysis.effective import (AddDrop, ConfirmDrop, MoveDrop, RemoveDrop, apply_ops, effective_analysis,
                                       song_names)
from setcut.project.models import AnalysisOverrides, Track, Tracklist
from test_analysis_effective import BAR, bar_t, make_stored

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


def test_an_unplayed_file_adds_no_track_and_another_copy_of_a_track_is_found_once(made, tmp_path):
    _, _, beats, b_file, set_file = made
    b_again = piece(2, 160, BPM / 1.03)
    flac = write(tmp_path / "Artist B - Middle Song.flac", b_again)  # the same track as a FLAC: looked for once
    copy = write(tmp_path / "middle song bounce.wav", b_again)  # pairs with no track: but it plays where B does
    unplayed = write(tmp_path / "Nobody - Unplayed Song.wav", piece(9, 160))
    files = [str(b_file), str(flac), str(copy), str(unplayed)]
    listed = [("A", "First"), ("Artist B", "Middle Song"), ("C", "Last")]
    tl = Tracklist(tracks=[Track(artist=a, title=t) for a, t in listed])
    out = T.match_files(tl, files, set_file, beats)
    assert [(t.artist, t.title) for t in out.tracks] == listed  # as many tracks as songs: the song map holds
    assert out.tracks[1].found_by == "file" and out.tracks[1].file == str(b_file)
    alone = T.match_files(None, files, set_file, beats)
    assert [(t.artist, t.title) for t in alone.tracks] == [("Artist B", "Middle Song")]
    with pytest.raises(ValueError, match="None of those tracks play"):
        T.match_files(None, [str(unplayed)], set_file, beats)


def tagged(path, artist, title):
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=11025:cl=mono",
                    "-t", "0.2", "-metadata", f"artist={artist}", "-metadata", f"title={title}", str(path)], check=True)
    return path


def test_a_title_that_repeats_its_artist_drops_it_and_a_number_in_a_name_stays(tmp_path):
    assert T.read_tags(tagged(tmp_path / "z.mp3", "ZUKE", "ZUKE - San Andreas Dub [FREE DOWNLOAD]")) == ("ZUKE", "San Andreas Dub [FREE DOWNLOAD]")
    assert T.read_tags(tagged(tmp_path / "s.mp3", "SKEPTIC", "Skeptic – Jump Around")) == ("SKEPTIC", "Jump Around")
    # another artist in the title is the track's own (a label uploaded it): kept as it is
    assert T.read_tags(tagged(tmp_path / "h.mp3", "Hot Meal Records", "Ollie Lishman - DROP IT DOWN")) == ("Hot Meal Records", "Ollie Lishman - DROP IT DOWN")
    named = {n: T.read_tags(write(tmp_path / n, np.zeros(SR // 10, np.float32))) for n in
             ("2 Unlimited - No Limit.wav", "808 State - Pacific State.wav", "01 Song.wav", "3. A - B.wav", "12) C - D.wav", "07 - E - F.wav")}
    assert named == {"2 Unlimited - No Limit.wav": ("2 Unlimited", "No Limit"), "808 State - Pacific State.wav": ("808 State", "Pacific State"),
                     "01 Song.wav": (None, "Song"), "3. A - B.wav": ("A", "B"), "12) C - D.wav": ("C", "D"), "07 - E - F.wav": ("E", "F")}


def test_every_track_found_sets_the_songs_between_them():
    st = make_stored(song_bounds=())
    tl = Tracklist(tracks=[Track(title="Two", found_t=bar_t(40), found_end=bar_t(70), found_by="file"),
                           Track(title="One", found_t=bar_t(2), found_end=bar_t(30), found_by="file"),
                           Track(title="Three", found_t=bar_t(80), found_end=bar_t(120), found_by="file")])
    eff = effective_analysis(st, AnalysisOverrides(), tl)
    # no sound change to go by in this analysis: each song starts where the next track was found
    assert [s.start for s in eff.songs] == [0.0, bar_t(40), bar_t(80)]
    assert [s.name for s in eff.songs] == ["One", "Two", "Three"] and eff.tracklist_note is None


def test_a_folders_videos_are_not_taken_as_tracks(tmp_path):
    """A camera's .mp4 in a dropped folder stays out; an .mp4 picked on its own is still taken."""
    for name in ("A - One.mp3", "B - Two.m4a", "GX010001.MP4", "notes.txt"):
        (tmp_path / name).write_bytes(b"x")
    assert [p.name for p in T.audio_files([str(tmp_path)])] == ["A - One.mp3", "B - Two.m4a"]
    assert [p.name for p in T.audio_files([str(tmp_path / "GX010001.MP4")])] == ["GX010001.MP4"]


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


# ------------------------------------------------------------------ drops and vocals from the files

def bassless(seconds_on, seconds_off, bpm=BPM):
    """A track: kick and bass for `seconds_on`, then a breakdown without them, then back (the drop)."""
    beat = 60.0 / bpm
    out = []
    for b in range(int((2 * seconds_on + seconds_off) / beat)):
        n = int(beat * SR)
        t = np.arange(n) / SR
        on = not (seconds_on <= b * beat < seconds_on + seconds_off)
        pad = 0.3 * np.sin(2 * np.pi * 440 * t)
        kick = (np.sin(2 * np.pi * 55 * t) * np.exp(-t * 20)) if on else 0 * t
        out.append((pad + kick).astype(np.float32))
    return np.concatenate(out)


def test_a_track_files_drop_is_where_its_kick_and_bass_come_back():
    y = bassless(30, 20)
    beats, bpm = T.steady_beats(y, BPM)
    prof = T.Profile(beats, np.zeros((len(beats), 2)), bpm, y)
    drops = T.file_drops(prof)
    assert len(drops) == 1 and abs(beats[drops[0]] - 50.0) < 1.0


def test_a_tracks_drops_and_vocals_map_to_the_set_through_the_beat_alignment():
    s = T.Profile(np.arange(0, 600, 0.5), np.zeros((1200, 2)), 120.0)
    t = T.Profile(np.arange(0, 200, 0.5), np.zeros((400, 2)), 120.0, np.zeros(10))
    detail = {"offset": 100, "heard": (50.0, 250.0)}  # track beat i plays at set beat i + 100
    vocals = np.zeros(int(200 * SR), np.float32)
    total = np.full(int(200 * SR), 0.1, np.float32)
    vocals[int(20 * SR):int(40 * SR)] = 0.09  # sung from 20 s to 40 s of the track
    sung = T.sung_in_set(s, t, detail, vocals, total)
    assert len(sung) == 1 and abs(sung[0][0] - (20 + 50)) <= 2 and abs(sung[0][1] - (40 + 50)) <= 2  # within a bar


def test_file_drops_confirm_the_sets_own_drops_add_missing_ones_and_settle_the_maybes():
    st = make_stored(song_bounds=())  # a shown drop at bar 33, a possible one at bar 81
    tl = Tracklist(tracks=[Track(title="Only", found_t=0.0, found_end=bar_t(120), found_by="file",
                                 drops=[bar_t(34), bar_t(100)])])  # one bar from the shown drop; one new
    eff = effective_analysis(st, AnalysisOverrides(), tl)
    shown = [d for d in eff.drops if d.visible]
    assert [round(d.t, 3) for d in shown] == [round(bar_t(33), 3), round(bar_t(100), 3)]
    # found, not yet heard: every drop waits for the user's yes, the file's ones too
    assert all(d.from_file and not d.confirmed for d in shown) and shown[1].source == "file"
    maybe = next(d for d in eff.drops if not d.visible)
    assert maybe.dismissed and maybe.from_file  # the file has no drop there
    # the user's word wins: a drop they removed stays removed
    ov = AnalysisOverrides(drops_removed=[{"t": bar_t(33)}])
    assert [round(d.t, 3) for d in effective_analysis(st, ov, tl).drops if d.visible] == [round(bar_t(100), 3)]


def _file_set():
    st = make_stored(song_bounds=())  # a shown drop at bar 33
    tl = Tracklist(tracks=[Track(title="Only", found_t=0.0, found_end=bar_t(120), found_by="file",
                                 drops=[bar_t(34), bar_t(100)])])  # bar 100: only the file has it
    return st, tl


def test_a_drop_only_the_file_found_is_confirmed_by_a_yes():
    st, tl = _file_set()
    ov = apply_ops(st, AnalysisOverrides(), [ConfirmDrop(op="confirm_drop", t=bar_t(100))], tl)
    eff = effective_analysis(st, ov, tl)
    d = next(d for d in eff.drops if d.visible and d.source == "file")
    assert d.confirmed and not eff.overrides["drops_confirmed"][0]["orphaned"]


def test_a_drop_only_the_file_found_can_be_removed_and_stays_removed():
    st, tl = _file_set()
    ov = apply_ops(st, AnalysisOverrides(), [ConfirmDrop(op="confirm_drop", t=bar_t(100)),
                                             RemoveDrop(op="remove_drop", t=bar_t(100))], tl)
    eff = effective_analysis(st, ov, tl)
    assert [round(d.t, 3) for d in eff.drops if d.visible] == [round(bar_t(33), 3)]
    assert ov.drops_confirmed == [] and not eff.overrides["drops_removed"][0]["orphaned"]
    # adding it back where it was undoes the removal
    back = apply_ops(st, ov, [AddDrop(op="add_drop", t=bar_t(100))], tl)
    assert any(d.visible and d.source == "file" for d in effective_analysis(st, back, tl).drops)


def test_a_drop_only_the_file_found_can_be_moved():
    st, tl = _file_set()
    ov = apply_ops(st, AnalysisOverrides(), [MoveDrop(op="move_drop", t=bar_t(100), to=bar_t(101))], tl)
    shown = [round(d.t, 3) for d in effective_analysis(st, ov, tl).drops if d.visible]
    assert shown == [round(bar_t(33), 3), round(bar_t(101), 3)]


def test_vocals_read_from_the_files_name_the_sung_stretch_a_verse_and_unread_ones_change_nothing():
    from setcut.analysis.structure import _file_vocal
    from test_analysis_structure import section_feats
    feats = section_feats(16, vocal=[-30.0] * 16)
    base = np.zeros(16, bool)
    out = _file_vocal(feats, base, [(4.0, 8.0)], [(0.0, 12.0)])
    assert list(np.flatnonzero(out)) == [4, 5, 6, 7]  # bars 12-15 are outside what the files cover: the set's guess
    assert _file_vocal(feats, base, [], []) is base


def test_a_dropped_file_is_kept_in_the_project_and_only_audio_is_taken(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from conftest import TEST_HOSTS
    from setcut.app import create_app
    monkeypatch.setenv("SETCUT_HOME", str(tmp_path / "home"))
    with TestClient(create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)) as c:
        pid = c.post("/api/projects", json={"name": "Set"}).json()["id"]
        r = c.put(f"/api/projects/{pid}/tracklist/upload", params={"name": "../Artist - Song.mp3"}, content=b"ID3data")
        assert r.status_code == 200
        p = r.json()["path"]
        assert p.endswith("/tracks/Artist - Song.mp3") and open(p, "rb").read() == b"ID3data"
        assert c.put(f"/api/projects/{pid}/tracklist/upload", params={"name": "notes.txt"}, content=b"x").status_code == 400
        assert c.put(f"/api/projects/{pid}/tracklist/upload", params={"name": "empty.wav"}, content=b"").status_code == 400


def test_only_a_person_at_the_djs_spot_counts_as_the_dj():
    from setcut.edit.footage import _presence, dj_spot
    from setcut.edit.people import Box, PeopleAnalysis
    dj, friend = Box(x=0.5, w=0.3, h=0.6, conf=0.9), Box(x=0.9, w=0.2, h=0.5, conf=0.9)
    samples = [[dj]] * 8 + [[friend]] * 4  # 3 s of the DJ, then 1 s with only a friend at the side
    pa = PeopleAnalysis(rec_id="r", proxy_mtime_ns=1, rate=4.0, samples=samples)
    assert dj_spot(pa) == (0.5, 0.6)
    pr = _presence(pa, np.array([0.0, 1.0, 2.0]), np.array([1.0, 2.0, 3.0]), "dj_face")
    assert list(pr) == [1.0, 1.0, 0.0]


def test_adding_a_drop_near_a_file_drop_keeps_both():
    """A drop the user made is theirs: the file drop next to it doesn't merge into it and vanish."""
    from setcut.analysis.structure import Drop
    st = make_stored(song_bounds=(), drops=[
        Drop(id="d1", t=bar_t(33), bar=33, confidence="high", kind="full", absence_bars=8),
        Drop(id="d2", t=bar_t(110), bar=110, confidence="medium", kind="full"),  # a possible drop, 10 bars on
    ])
    tl = Tracklist(tracks=[Track(title="Only", found_t=0.0, found_end=bar_t(120), found_by="file",
                                 drops=[bar_t(34), bar_t(100)])])
    before = [round(d.t, 3) for d in effective_analysis(st, AnalysisOverrides(), tl).drops if d.visible]
    assert before == [round(bar_t(33), 3), round(bar_t(100), 3)]
    ov = apply_ops(st, AnalysisOverrides(), [AddDrop(op="add_drop", t=bar_t(110))], tl)  # the suggestion's Add
    after = [round(d.t, 3) for d in effective_analysis(st, ov, tl).drops if d.visible]
    assert after == [round(bar_t(33), 3), round(bar_t(100), 3), round(bar_t(110), 3)]


def _two_tracks():
    """Two tracks placed by their files: A over bars 1-60 (drops at bars 34 and 63), B over bars 66-128
    (drops at bars 68 and 100). The analysis has a shown drop at bar 33 and a possible one at bar 81."""
    st = make_stored(song_bounds=(65,))
    tl = Tracklist(tracks=[
        Track(title="A", found_t=0.0, found_end=bar_t(60), found_by="file", drops=[bar_t(34), bar_t(63)]),
        Track(title="B", found_t=bar_t(66), found_end=bar_t(128), found_by="file", drops=[bar_t(68), bar_t(100)]),
    ])
    return st, tl


def _shown(st, ov, tl):
    return [round(d.t, 2) for d in effective_analysis(st, ov, tl).drops if d.visible]


def test_two_tracks_drops_a_few_bars_apart_both_show_and_removing_one_keeps_the_other():
    st, tl = _two_tracks()
    both = _shown(st, AnalysisOverrides(), tl)
    assert round(bar_t(63), 2) in both and round(bar_t(68), 2) in both  # the next track's drop is its own
    ov = apply_ops(st, AnalysisOverrides(), [RemoveDrop(op="remove_drop", t=bar_t(63))], tl)
    left = _shown(st, ov, tl)
    assert round(bar_t(63), 2) not in left and round(bar_t(68), 2) in left


def test_splitting_a_song_keeps_its_file_drops_their_yes_and_what_was_dismissed():
    from setcut.analysis.effective import SplitSong
    st, tl = _two_tracks()
    ov = apply_ops(st, AnalysisOverrides(), [ConfirmDrop(op="confirm_drop", t=bar_t(63))], tl)
    before = effective_analysis(st, ov, tl)
    for t in (bar_t(20), bar_t(50), bar_t(90)):
        after = effective_analysis(st, apply_ops(st, ov, [SplitSong(op="split_song", t=t)], tl), tl)
        assert [(round(d.t, 2), d.visible, d.dismissed, d.confirmed) for d in after.drops] == \
               [(round(d.t, 2), d.visible, d.dismissed, d.confirmed) for d in before.drops]
        assert not any(e["orphaned"] for es in after.overrides.values() for e in es)


def test_merging_two_songs_keeps_both_tracks_drops():
    from setcut.analysis.effective import MergeSongs
    st, tl = _two_tracks()
    before = effective_analysis(st, AnalysisOverrides(), tl)
    b = before.songs[1].start
    after = effective_analysis(st, apply_ops(st, AnalysisOverrides(), [MergeSongs(op="merge_songs", t=b)], tl), tl)
    assert len(after.songs) == len(before.songs) - 1
    assert [(round(d.t, 2), d.visible, d.dismissed) for d in after.drops] == \
           [(round(d.t, 2), d.visible, d.dismissed) for d in before.drops]


def test_a_song_split_one_bar_in_keeps_its_name_on_the_rest_of_the_song():
    from setcut.analysis.effective import SplitSong
    st, tl = _two_tracks()
    eff = effective_analysis(st, AnalysisOverrides(), tl)
    s2 = eff.songs[1]
    ov = apply_ops(st, AnalysisOverrides(), [SplitSong(op="split_song", t=s2.start + BAR)], tl)
    names = [(round(s.start, 2), s.name) for s in effective_analysis(st, ov, tl).songs]
    assert names[1][1] is None and names[2][1] == "B"
