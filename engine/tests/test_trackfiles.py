"""The user's own track files, found in the set by their sound (synthetic music, real decoding)."""
from __future__ import annotations

import subprocess

import numpy as np
import pytest

from boothsync import trackfiles as T
from boothsync.analysis.effective import (AddDrop, ConfirmDrop, MoveDrop, RemoveDrop, apply_ops, effective_analysis)
from boothsync.project.models import AnalysisOverrides, Track, Tracklist
from test_analysis_effective import BAR, P, bar_t, make_stored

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
    tracks = [Track(artist="Velda, MORROW", title="Alive"), Track(artist="Palace By The Sea", title="Alive (DJ LANTERNS Remix)"),
              Track(artist="Q.TWO", title="RRXL")]
    files = [(None, "Palace By The Sea - Alive (DJ LANTERNS Remix)", "Palace By The Sea_Palace By The Sea - Alive (DJ LANTERNS Remix)"),
             ("Q.TWO", "RRXL (Extended Mix)", "Q.TWO_RRXL"),
             ("Velda", "Alive", "Velda, MORROW_Velda, MORROW - Alive"),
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


def test_a_dj_historys_alignment_stays_when_the_files_are_found_and_merged(made):
    from boothsync.project.models import HistoryAlignment
    from boothsync.tracklist import keep_waveforms, merge_found

    d, the_set, beats, b_file, set_file = made
    al = HistoryAlignment(format="cue", offset_s=12.0, confidence="medium", anchors=1, timed=True)
    tl = Tracklist(tracks=[Track(artist="Artist B", title="Middle Song", t=150.0)], source="cue", alignment=al)
    out = T.match_files(tl, [str(b_file)], set_file, beats)
    assert out.tracks[0].found_by == "file" and out.alignment == al
    assert merge_found(tl, out).alignment == al and keep_waveforms(tl, out).alignment == al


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
    # the one that plays nowhere is named, not dropped without a word (the copy was found: not named)
    assert [(t.title, t.file) for t in out.not_found] == [("Unplayed Song", str(unplayed))]
    assert [t.title for t in alone.not_found] == ["Unplayed Song"]
    # a later batch keeps saying so; a list that names the track itself takes its file over
    assert [t.title for t in T.match_files(alone, [str(b_file)], set_file, beats).not_found] == ["Unplayed Song"]
    from boothsync.tracklist import keep_waveforms, merge_found

    named = keep_waveforms(Tracklist(tracks=[Track(artist="Nobody", title="Unplayed Song")]), alone)
    assert named.not_found == [] and named.tracks[0].file == str(unplayed)
    assert [t.title for t in merge_found(tl, out).not_found] == ["Unplayed Song"]
    with pytest.raises(ValueError, match="None of those tracks play"):
        T.match_files(None, [str(unplayed)], set_file, beats)


def tagged(path, artist, title):
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "anullsrc=r=11025:cl=mono",
                    "-t", "0.2", "-metadata", f"artist={artist}", "-metadata", f"title={title}", str(path)], check=True)
    return path


def test_a_title_that_repeats_its_artist_drops_it_and_a_number_in_a_name_stays(tmp_path):
    assert T.read_tags(tagged(tmp_path / "z.mp3", "NIMO", "NIMO - Harbor Lane Dub [FREE DOWNLOAD]")) == ("NIMO", "Harbor Lane Dub")
    assert T.read_tags(tagged(tmp_path / "s.mp3", "SKEPTIC", "Skeptic – Jump Around")) == ("SKEPTIC", "Jump Around")
    # a label uploaded it: the artist is the one in the title
    assert T.read_tags(tagged(tmp_path / "h.mp3", "Cold Plate Records", "Perry Nolan - TURN IT DOWN")) == ("Perry Nolan", "TURN IT DOWN")
    named = {n: T.read_tags(write(tmp_path / n, np.zeros(SR // 10, np.float32))) for n in
             ("2 Unlimited - No Limit.wav", "808 State - Pacific State.wav", "01 Song.wav", "3. A - B.wav", "12) C - D.wav", "07 - E - F.wav")}
    assert named == {"2 Unlimited - No Limit.wav": ("2 Unlimited", "No Limit"), "808 State - Pacific State.wav": ("808 State", "Pacific State"),
                     "01 Song.wav": (None, "Song"), "3. A - B.wav": ("A", "B"), "12) C - D.wav": ("C", "D"), "07 - E - F.wav": ("E", "F")}


@pytest.mark.parametrize("artist,title,want", [
    # what an upload adds
    ("Mara Voss", "Low Tide [Remapped] Out Now", ("Mara Voss", "Low Tide")),
    ("Mara Voss", "Low Tide (Extended Mix) [OUT NOW]", ("Mara Voss", "Low Tide (Extended Mix)")),
    ("Mara Voss", "Low Tide (Free Download)", ("Mara Voss", "Low Tide")),
    ("Mara Voss", "Low Tide FREE DL", ("Mara Voss", "Low Tide")),
    ("Mara Voss", "Low Tide - Out Now!", ("Mara Voss", "Low Tide")),
    ("Mara Voss", "Low Tide | Out now on Cold Plate", ("Mara Voss", "Low Tide")),
    ("Mara Voss", "Low Tide [Cold Plate Records]", ("Mara Voss", "Low Tide")),
    ("Mara Voss", "Low Tide [CPR012]", ("Mara Voss", "Low Tide")),
    ("Mara  Voss ", "Low   Tide", ("Mara Voss", "Low Tide")),
    # the song's own
    ("Mara Voss", "Low Tide (Radio Mix)", ("Mara Voss", "Low Tide (Radio Mix)")),
    ("Mara Voss", "Low Tide [Nimo Remix]", ("Mara Voss", "Low Tide [Nimo Remix]")),
    ("Mara Voss", "Low Tide [VIP]", ("Mara Voss", "Low Tide [VIP]")),
    ("Mara Voss", "Low Tide (feat. Nimo)", ("Mara Voss", "Low Tide (feat. Nimo)")),
    ("Mara Voss", "Low Tide [Live 2019]", ("Mara Voss", "Low Tide [Live 2019]")),
    ("Mara Voss", "Get Out Now", ("Mara Voss", "Get Out Now")),
    ("Mara Voss", "Out Now", ("Mara Voss", "Out Now")),
    ("Mara Voss", "[Out Now]", ("Mara Voss", "[Out Now]")),
    (None, "Low Tide", (None, "Low Tide")),
    # a label where the artist goes
    ("HARBOR", "Mara Voss & Perry Nolan  - Let's Stay", ("Mara Voss & Perry Nolan", "Let's Stay")),
    ("HARBOR", "Mara Voss & Perry Nolan - Let's Stay (Club Mix) [Free DL]", ("Mara Voss & Perry Nolan", "Let's Stay (Club Mix)")),
    ("Cold Plate Records", "Perry Nolan - Turn", ("Perry Nolan", "Turn")),
    # an artist whose title has a dash in it
    ("Mara Voss", "Salt & Stone - Night", ("Mara Voss", "Salt & Stone - Night")),
    ("NIMO", "Low Tide - Night", ("NIMO", "Low Tide - Night")),
    ("NIMO", "Salt & Stone - Extended Mix", ("NIMO", "Salt & Stone - Extended Mix")),
])
def test_a_name_loses_what_its_upload_added_and_keeps_its_own(artist, title, want):
    from boothsync.tracklist import clean_name

    assert clean_name(artist, title) == want
    assert clean_name(*want) == want


def test_a_file_named_label_artist_title(tmp_path):
    f = write(tmp_path / "HARBOR – Mara Voss & Perry Nolan  - Let's Stay.wav", np.zeros(SR // 10, np.float32))
    assert T.read_tags(f) == ("Mara Voss & Perry Nolan", "Let's Stay")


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
    from boothsync.app import create_app
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    with TestClient(create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)) as c:
        pid = c.post("/api/projects", json={"name": "Set"}).json()["id"]
        f = tmp_path / "a.wav"
        f.write_bytes(b"x")
        r = c.post(f"/api/projects/{pid}/tracklist/files", json={"paths": [str(f)]})
        assert r.status_code == 409 and r.json()["error"] == "no_master"
        assert c.post(f"/api/projects/{pid}/tracklist/files", json={"paths": [str(tmp_path / "gone.mp3")]}).status_code == 400


def test_a_file_fills_a_track_soundcloud_left_unnamed(made, tmp_path):
    _, the_set, beats, b_file, set_file = made
    tl = Tracklist(tracks=[Track(artist="A", title="Known"), Track(title="Track 2")], source="https://soundcloud.com/a/sets/b", complete=False)
    out = T.match_files(tl, [str(b_file)], set_file, beats)
    assert [(t.artist, t.title) for t in out.tracks] == [("A", "Known"), ("Artist B", "Middle Song")]
    assert out.complete is True and out.tracks[1].found_by == "file"
    # one that plays nowhere leaves the track unnamed, and is named as not found
    unplayed = write(tmp_path / "Nobody - Unplayed Song.wav", piece(9, 160))
    out = T.match_files(tl, [str(unplayed)], set_file, beats)
    assert [t.title for t in out.tracks] == ["Known", "Track 2"] and [t.title for t in out.not_found] == ["Unplayed Song"]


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


def test_a_shorter_breakdown_is_a_return_but_not_a_drop_on_its_own():
    y = bassless(30, 4)  # nine beats: too short for a drop of the file's own
    beats, bpm = T.steady_beats(y, BPM)
    prof = T.Profile(beats, np.zeros((len(beats), 2)), bpm, y)
    got = T.file_returns(prof)
    assert T.file_drops(prof) == [] and len(got) == 1 and abs(beats[got[0]] - 34.0) < 1.0


def test_a_chorus_that_comes_back_in_stages_is_where_its_low_end_is_full():
    x = np.concatenate([np.ones(64), np.full(32, 0.05), np.full(24, 0.45), np.ones(64)])
    prof = T.Profile(np.arange(len(x)) * 0.5, np.zeros((len(x), 2)), 120.0)
    assert T.file_drops(prof, x) == [] and T.file_returns(prof, x) == [64 + 32 + 24]


def test_a_possible_full_drop_is_one_where_the_file_has_a_return_too():
    st = make_stored(song_bounds=())  # a possible drop at bar 81
    maybe = next(d for d in effective_analysis(st, AnalysisOverrides()).drops if not d.visible)
    def shown(kind, at):
        for d in st.drops:
            if abs(d.t - maybe.t) < 0.01:
                d.kind = kind
        tl = Tracklist(tracks=[Track(title="Only", found_t=0.0, found_end=bar_t(120), found_by="file", drops=[bar_t(33)], drop_hints=[at])])
        return any(d.visible and abs(d.t - maybe.t) < 0.01 for d in effective_analysis(st, AnalysisOverrides(), tl).drops)
    assert shown("full", bar_t(82)) and not shown("full", bar_t(86)) and not shown("bass_only", bar_t(82))


def test_a_drop_only_the_file_has_needs_the_set_to_lift_unless_the_user_said_yes():
    st, tl = _file_set()
    assert st.features
    for f in st.features:
        f.low = 0.8 if f.start < bar_t(100) - 0.01 else 0.1  # mixed out right there
    at = lambda ov: any(d.source == "file" and d.visible for d in effective_analysis(st, ov, tl).drops)
    assert not at(AnalysisOverrides()) and at(AnalysisOverrides(drops_confirmed=[{"t": bar_t(100)}]))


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
    st = lifted(make_stored(song_bounds=()), 100)  # a shown drop at bar 33, a possible one at bar 81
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


def lifted(st, *bars):
    """The set with its low end down for the four bars before each of `bars`: something drops there."""
    for f in st.features:
        if any(b - 4 <= f.bar < b for b in bars):
            f.low = 0.5
    return st


def _file_set():
    st = lifted(make_stored(song_bounds=()), 100)  # a shown drop at bar 33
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
    from boothsync.analysis.structure import _file_vocal
    from test_analysis_structure import section_feats
    feats = section_feats(16, vocal=[-30.0] * 16)
    base = np.zeros(16, bool)
    out = _file_vocal(feats, base, [(4.0, 8.0)], [(0.0, 12.0)])
    assert list(np.flatnonzero(out)) == [4, 5, 6, 7]  # bars 12-15 are outside what the files cover: the set's guess
    assert _file_vocal(feats, base, [], []) is base


def test_a_dropped_file_is_kept_in_the_project_and_only_audio_is_taken(tmp_path, monkeypatch):
    from fastapi.testclient import TestClient
    from conftest import TEST_HOSTS
    from boothsync.app import create_app
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    with TestClient(create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)) as c:
        pid = c.post("/api/projects", json={"name": "Set"}).json()["id"]
        r = c.put(f"/api/projects/{pid}/tracklist/upload", params={"name": "../Artist - Song.mp3"}, content=b"ID3data")
        assert r.status_code == 200
        p = r.json()["path"]
        assert p.endswith("/tracks/Artist - Song.mp3") and open(p, "rb").read() == b"ID3data"
        assert c.put(f"/api/projects/{pid}/tracklist/upload", params={"name": "notes.txt"}, content=b"x").status_code == 400
        assert c.put(f"/api/projects/{pid}/tracklist/upload", params={"name": "empty.wav"}, content=b"").status_code == 400


def test_only_a_person_at_the_djs_spot_counts_as_the_dj():
    from boothsync.edit.footage import _presence, dj_spot
    from boothsync.edit.people import Box, PeopleAnalysis
    dj, friend = Box(x=0.5, w=0.3, h=0.6, conf=0.9), Box(x=0.9, w=0.2, h=0.5, conf=0.9)
    samples = [[dj]] * 8 + [[friend]] * 4  # 3 s of the DJ, then 1 s with only a friend at the side
    pa = PeopleAnalysis(rec_id="r", proxy_mtime_ns=1, rate=4.0, samples=samples)
    assert dj_spot(pa) == (0.5, 0.6)
    pr = _presence(pa, np.array([0.0, 1.0, 2.0]), np.array([1.0, 2.0, 3.0]), "dj_face")
    assert list(pr) == [1.0, 1.0, 0.0]


def test_adding_a_drop_near_a_file_drop_keeps_both():
    """A drop the user made is theirs: the file drop next to it doesn't merge into it and vanish."""
    from boothsync.analysis.structure import Drop
    st = make_stored(song_bounds=(), drops=[
        Drop(id="d1", t=bar_t(33), bar=33, confidence="high", kind="full", absence_bars=8),
        Drop(id="d2", t=bar_t(110), bar=110, confidence="medium", kind="full"),  # a possible drop, 10 bars on
    ])
    lifted(st, 100)
    tl = Tracklist(tracks=[Track(title="Only", found_t=0.0, found_end=bar_t(120), found_by="file",
                                 drops=[bar_t(34), bar_t(100)])])
    before = [round(d.t, 3) for d in effective_analysis(st, AnalysisOverrides(), tl).drops if d.visible]
    assert before == [round(bar_t(33), 3), round(bar_t(100), 3)]
    ov = apply_ops(st, AnalysisOverrides(), [AddDrop(op="add_drop", t=bar_t(110))], tl)  # the suggestion's Add
    after = [round(d.t, 3) for d in effective_analysis(st, ov, tl).drops if d.visible]
    assert after == [round(bar_t(33), 3), round(bar_t(100), 3), round(bar_t(110), 3)]


def test_a_file_drop_on_a_drop_already_there_is_that_drop_and_keeps_its_answers():
    """Files placed after the drops were answered: a file drop within a bar of a drop the user made,
    confirmed is that drop (no second one beside it), as is one a few bars from a drop the user promoted
    (as far as a found drop may be), and one on a possible drop the user
    said no to adds nothing."""
    from boothsync.analysis.effective import ConfirmDrop, DismissPossible, PromoteDrop
    from boothsync.analysis.structure import Drop
    st = make_stored(song_bounds=(), drops=[
        Drop(id="d1", t=bar_t(33), bar=33, confidence="high", kind="full", absence_bars=8),
        Drop(id="d2", t=bar_t(65), bar=65, confidence="medium", kind="full"),
        Drop(id="d3", t=bar_t(97), bar=97, confidence="medium", kind="full"),
    ])
    ov = apply_ops(st, AnalysisOverrides(), [
        AddDrop(op="add_drop", t=bar_t(49)), PromoteDrop(op="promote_drop", t=bar_t(65)),
        DismissPossible(op="dismiss_possible", t=bar_t(97)),
        ConfirmDrop(op="confirm_drop", t=bar_t(33)), ConfirmDrop(op="confirm_drop", t=bar_t(49)),
        ConfirmDrop(op="confirm_drop", t=bar_t(65))])
    before = [(round(d.t, 3), d.confirmed) for d in effective_analysis(st, ov).drops if d.visible]
    assert len(before) == 3 and all(c for _, c in before)
    tl = Tracklist(tracks=[Track(title="Only", found_t=0.0, found_end=bar_t(120), found_by="file",
                                 drops=[bar_t(33), bar_t(50), bar_t(67) + P, bar_t(97)])])  # 2 bars past the promoted one
    eff = effective_analysis(st, ov, tl)
    shown = [(round(d.t, 3), d.confirmed) for d in eff.drops if d.visible]
    assert shown == before
    assert not any(d.source == "file" for d in eff.drops)
    assert next(d for d in eff.drops if abs(d.t - bar_t(97)) < 0.01).dismissed


def _two_tracks():
    """Two tracks placed by their files: A over bars 1-60 (drops at bars 34 and 63), B over bars 66-128
    (drops at bars 68 and 100). The analysis has a shown drop at bar 33 and a possible one at bar 81."""
    st = make_stored(song_bounds=(65,))
    tl = Tracklist(tracks=[
        Track(title="A", found_t=0.0, found_end=bar_t(60), found_by="file", drops=[bar_t(34), bar_t(63)]),
        Track(title="B", found_t=bar_t(66), found_end=bar_t(128), found_by="file", drops=[bar_t(68), bar_t(100)]),
    ])
    lifted(st, 63, 68)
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
    from boothsync.analysis.effective import SplitSong
    st, tl = _two_tracks()
    ov = apply_ops(st, AnalysisOverrides(), [ConfirmDrop(op="confirm_drop", t=bar_t(63))], tl)
    before = effective_analysis(st, ov, tl)
    for t in (bar_t(20), bar_t(50), bar_t(90)):
        after = effective_analysis(st, apply_ops(st, ov, [SplitSong(op="split_song", t=t)], tl), tl)
        assert [(round(d.t, 2), d.visible, d.dismissed, d.confirmed) for d in after.drops] == \
               [(round(d.t, 2), d.visible, d.dismissed, d.confirmed) for d in before.drops]
        assert not any(e["orphaned"] for es in after.overrides.values() for e in es)


def test_merging_two_songs_keeps_both_tracks_drops():
    from boothsync.analysis.effective import MergeSongs
    st, tl = _two_tracks()
    before = effective_analysis(st, AnalysisOverrides(), tl)
    b = before.songs[1].start
    after = effective_analysis(st, apply_ops(st, AnalysisOverrides(), [MergeSongs(op="merge_songs", t=b)], tl), tl)
    assert len(after.songs) == len(before.songs) - 1
    assert [(round(d.t, 2), d.visible, d.dismissed) for d in after.drops] == \
           [(round(d.t, 2), d.visible, d.dismissed) for d in before.drops]


def test_a_song_split_one_bar_in_keeps_its_name_on_the_rest_of_the_song():
    from boothsync.analysis.effective import SplitSong
    st, tl = _two_tracks()
    eff = effective_analysis(st, AnalysisOverrides(), tl)
    s2 = eff.songs[1]
    ov = apply_ops(st, AnalysisOverrides(), [SplitSong(op="split_song", t=s2.start + BAR)], tl)
    names = [(round(s.start, 2), s.name) for s in effective_analysis(st, ov, tl).songs]
    assert names[1][1] is None and names[2][1] == "B"


# ------------------------------------------------------------------ long tracks (audit N1)

@pytest.mark.parametrize("ratio", [1.03, 1.0, 0.985])
def test_a_six_minute_track_is_found_over_its_whole_span(ratio):
    # a tempo read 0.3-1 % off drifts 2-8 beats over a 6-minute track, and the span found was cut short
    a, b, c = piece(11, 256), piece(12, 768), piece(13, 256)
    the_set = np.concatenate([a, b, c])
    beats = np.arange(0, len(the_set) / SR, 60 / BPM)
    sp = T.set_profile(the_set, beats)
    y = piece(12, 768, BPM / ratio)
    tb, bpm = T.steady_beats(y, sp.bpm)
    true_bpm = 60.0 / (int(60.0 / (BPM / ratio) * SR) / SR)  # `piece` rounds a beat to whole samples
    assert abs(bpm - true_bpm) < 0.02  # under a quarter beat of drift over the whole track
    start, end, score, other = T.match(sp, T.Profile(tb, T._features(y, tb), bpm, y))
    b_start, b_end = 256 * 60 / BPM, (256 + 768) * 60 / BPM
    assert abs(start - b_start) < 8 and abs(end - b_end) < 8
    assert score >= T.MIN_SCORE and score - other >= T.MIN_MARGIN


# ------------------------------------------------------------------ audit N2, N10, N11

def test_titles_in_other_scripts_pair_with_the_list():
    tracks = [Track(artist="Кино", title="Группа крови"), Track(artist="坂本龍一", title="千のナイフ"),
              Track(artist="Röyksopp", title="Épilogue")]
    files = [(None, "坂本龍一 - 千のナイフ", "02 坂本龍一 - 千のナイフ"), ("Кино", "Группа Крови (Remix)", "kino"),
             ("ROYKSOPP", "Épilogue", "royksopp_epilogue")]
    assert T.pair_files(tracks, files) == {0: 1, 1: 0, 2: 2}


def test_the_sets_profile_is_described_once_for_the_same_master_and_beats(made, monkeypatch):
    _, the_set, beats, _, set_file = made
    calls = []
    real = T.decode
    monkeypatch.setattr(T, "decode", lambda p: calls.append(p) or real(p))
    T._SET_CACHE.clear()
    a = T.master_profile(set_file, beats)
    b = T.master_profile(set_file, beats)
    assert a is b and len(calls) == 1
    T.master_profile(set_file, beats[:-4])  # other beats (a re-analysis): described again
    assert len(calls) == 2


def test_a_long_signal_is_described_in_blocks_with_the_same_numbers(monkeypatch):
    y = piece(5, 96)
    whole = T._frames(y)
    monkeypatch.setattr(T, "BLOCK_S", 7.0)  # several blocks
    blocks = T._frames(y)
    assert blocks.shape == whole.shape
    assert np.allclose(blocks, whole, atol=1e-3)


def test_a_set_that_changes_pace_looks_for_a_track_near_any_tempo_it_holds():
    # the set plays 120 BPM, then 150: its median is one of them, and a track at the other tempo
    # was looked for (and tracked) within 10 % of the median only
    beats = np.concatenate([np.arange(0, 200, 0.5), 200 + np.arange(0, 100, 0.4)])
    sp = T.set_profile(np.zeros(int(300 * SR), dtype=np.float32), beats)
    assert sp.span[0] == pytest.approx(120, abs=1) and sp.span[1] == pytest.approx(150, abs=1)
    for bpm in (120.0, 150.0):
        tb, got = T.steady_beats(piece(7, 128, bpm), sp.bpm, sp.span)
        assert abs(got - 60.0 / (int(60.0 / bpm * SR) / SR)) < 0.05


def test_a_tracks_stems_are_deleted_once_its_vocals_are_read_and_not_separated_twice(made, tmp_path):
    _, the_set, beats, b_file, _ = made
    sp = T.set_profile(the_set, beats)
    tp = T.track_profile(b_file, sp.bpm)
    d = T.match_detail(sp, tp)
    cache = tmp_path / "trackstems"
    (cache / "0123456789abcdef").mkdir(parents=True)  # stems an earlier version left behind
    (cache / "0123456789abcdef" / "vocals.wav").write_bytes(b"x" * 1000)
    calls = []

    def separate(path, out, progress):
        calls.append(path)
        out.mkdir(parents=True, exist_ok=True)
        y = T.decode(path)
        paths = {}
        for name, gain in (("vocals", 1.0), ("drums", 0.1), ("bass", 0.1), ("other", 0.1)):
            paths[name] = write(out / f"{name}.wav", (gain * y).astype(np.float32))
        return type("Stems", (), {"paths": paths})()

    tr = Track(title="Middle Song")
    T.sing_pass([(tr, b_file, tp, d, sp)], cache, separate)
    assert tr.vocals_checked and tr.sung  # the "vocals" are the whole track here: sung throughout
    assert [p for p in cache.iterdir() if p.is_dir()] == []  # no stems kept, old ones swept
    assert len(list(cache.glob("*.npz"))) == 1
    again = Track(title="Middle Song")
    T.sing_pass([(again, b_file, tp, d, sp)], cache, separate)
    assert again.sung == tr.sung and len(calls) == 1  # read from the kept levels


def test_a_missing_separation_model_is_raised_and_another_failure_is_logged(made, tmp_path, caplog):
    from boothsync.analysis.models import ModelUnavailable

    _, the_set, beats, b_file, _ = made
    sp = T.set_profile(the_set, beats)
    tp = T.track_profile(b_file, sp.bpm)
    d = T.match_detail(sp, tp)

    def no_model(path, out, progress):
        raise ModelUnavailable("Could not load the demucs model: offline")

    with pytest.raises(ModelUnavailable):
        T.sing_pass([(Track(title="x"), b_file, tp, d, sp)], tmp_path / "a", no_model)

    def broken(path, out, progress):
        raise ValueError("stem file unreadable")

    tr = Track(title="x", vocals_checked=True)
    with caplog.at_level("WARNING"):
        T.sing_pass([(tr, b_file, tp, d, sp)], tmp_path / "b", broken)
    assert not tr.vocals_checked and "stem file unreadable" in caplog.text


@pytest.mark.parametrize("every", [0.75, 1.25])
def test_a_broken_beat_is_read_near_the_sets_tempo_not_at_its_strongest_repeat(every):
    # a loud hit every 3/4 (or 5/4) of a beat over a quieter kick: that repeat lies just past the tempo
    # range, whose ends were rounded outward, so the track was read at about 171 (or 106) BPM (#014)
    beat, n = 60.0 / 130.0, int(150 * SR)
    y = np.zeros(n, dtype=np.float32)
    hit = np.random.default_rng(3).normal(size=int(0.03 * SR)) * np.exp(-np.arange(int(0.03 * SR)) / (0.008 * SR))
    for step, level in ((beat, 0.6), (beat * every, 0.7)):
        for at in np.arange(0, n - len(hit), step * SR).astype(int):
            y[at : at + len(hit)] += level * hit
    _, bpm = T.steady_beats(y, 131.0, (128.1, 131.1))
    assert abs(bpm - 130.0) < 0.05


def test_a_sample_that_is_no_number_is_silence_not_the_whole_answer(tmp_path):
    """A 32-bit float WAV can hold one, and it would spread over everything worked out from the file."""
    import soundfile as sf

    y = np.sin(np.arange(T.SR * 2) / 20).astype(np.float32)
    y[1000], y[2000] = np.nan, np.inf
    sf.write(tmp_path / "odd.wav", y, T.SR, subtype="FLOAT")
    got = T.decode(tmp_path / "odd.wav")
    assert np.isfinite(got).all() and np.abs(got).max() > 0.5
