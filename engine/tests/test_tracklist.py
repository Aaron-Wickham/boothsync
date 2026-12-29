"""The set's tracklist: parsing, SoundCloud pages, and how it sets the songs and their names."""
from __future__ import annotations

import json

import numpy as np
import pytest
from fastapi.testclient import TestClient

from conftest import TEST_HOSTS
from boothsync.analysis.effective import OpsBody, apply_ops, effective_analysis
from boothsync.app import create_app
from boothsync.project.models import AnalysisOverrides, Track, Tracklist
from boothsync.tracklist import TracklistError, make_tracklist, parse_line, parse_text, tracks_from_hydration
from test_analysis_effective import BAR, bar_t, make_stored


def ops_from(*items):
    return OpsBody.model_validate({"ops": list(items)}).ops

# ------------------------------------------------------------------ parsing


@pytest.mark.parametrize("line, want", [
    ("Fred again.. - Delilah (pull me out of this)", ("Fred again..", "Delilah (pull me out of this)", None)),
    ("1. Disclosure – Latch", ("Disclosure", "Latch", None)),
    ("02) 4:31 Peggy Gou — (It Goes Like) Nanana", ("Peggy Gou", "(It Goes Like) Nanana", 271.0)),
    ("[12:05] Bicep - Glue", ("Bicep", "Glue", 725.0)),
    ("1:02:03 Bicep - Glue", ("Bicep", "Glue", 3723.0)),
    ("#4 Untitled ID", (None, "Untitled ID", None)),
    ("Daft Punk - One More Time - Radio Edit", ("Daft Punk", "One More Time - Radio Edit", None)),
    ("Jamie xx-Gosh", (None, "Jamie xx-Gosh", None)),  # no spaced dash: one title
])
def test_a_line_reads_as_artist_title_and_start_time(line, want):
    t = parse_line(line)
    assert (t.artist, t.title, t.t) == want


def test_blank_lines_are_skipped_and_an_empty_list_says_what_to_paste():
    assert [t.title for t in parse_text("A - x\n\n  \nB - y\n")] == ["x", "y"]
    with pytest.raises(TracklistError, match="one track per line"):
        parse_text("\n \n")


def _page(tracks, title="Live at the booth"):
    data = [{"hydratable": "user", "data": {}}, {"hydratable": "playlist", "data": {"title": title, "tracks": tracks}}]
    return f"<html><script>window.__sc_hydration = {json.dumps(data)};</script></html>"


def test_soundcloud_names_come_from_the_page_and_missing_ones_are_placeholders():
    page = _page([
        {"title": "Delilah", "user": {"username": "fredagain"}, "publisher_metadata": {"artist": "Fred again.."}},
        {"title": "Disclosure - Latch &amp; more", "user": {"username": "someone"}},
        {"id": 3},  # SoundCloud sends only ids after the first few
    ])
    tracks, complete, title, _ = tracks_from_hydration(page)
    assert [(t.artist, t.title) for t in tracks] == [("Fred again..", "Delilah"), ("Disclosure", "Latch & more"), (None, "Track 3")]
    assert complete is False and title == "Live at the booth"
    with pytest.raises(TracklistError, match="public"):
        tracks_from_hydration("<html>nothing here</html>")


def test_a_pasted_soundcloud_link_is_read_as_a_link(monkeypatch):
    with pytest.raises(TracklistError, match="SoundCloud playlist link"):
        make_tracklist(None, "https://example.com/list")  # checked before any fetch
    seen = {}

    def fake(url, timeout=10.0):
        seen["url"] = url
        return [Track(title="A"), Track(title="B")], True

    monkeypatch.setattr("boothsync.tracklist.fetch_soundcloud", fake)
    tl = make_tracklist("  https://soundcloud.com/dj/sets/friday-night \n", None)
    assert seen["url"] == "https://soundcloud.com/dj/sets/friday-night" and tl.source == seen["url"]
    assert make_tracklist("A - x\nB - y", None).source == "paste"


# ------------------------------------------------------------------ songs from the tracklist


def toned(stored, split_bar=65):
    """The stored analysis with two clearly different sounds before / after `split_bar`."""
    rng = np.random.default_rng(1)
    a, b = rng.normal(0, 1, 25), rng.normal(0, 1, 25)
    for f in stored.features:
        base = a if f.bar < split_bar else b
        f.tone = list(base + 0.2 * rng.standard_normal(25))
    return stored


def test_timed_tracks_start_the_songs_at_their_times_and_name_them():
    st = make_stored(song_bounds=())  # the analysis found one song
    tl = Tracklist(tracks=[Track(artist="A", title="One", t=0.0), Track(artist="B", title="Two", t=bar_t(97) + 0.3)])
    eff = effective_analysis(st, AnalysisOverrides(), tl)
    assert [s.start for s in eff.songs] == [0.0, bar_t(97)]  # snapped to the downbeat, not moved to a build
    assert [s.name for s in eff.songs] == ["A – One", "B – Two"]
    assert eff.tracklist_note is None and eff.song_maybes == []


def test_untimed_tracks_cut_the_set_into_that_many_songs_by_their_sound():
    st = toned(make_stored(song_bounds=(), drops=[]), split_bar=81)
    tl = Tracklist(tracks=[Track(title="First"), Track(title="Second")])
    eff = effective_analysis(st, AnalysisOverrides(), tl)
    assert len(eff.songs) == 2 and abs(eff.songs[1].start - bar_t(81)) <= bar_t(3)
    assert [s.name for s in eff.songs] == ["First", "Second"]


def test_a_count_mismatch_names_nothing_and_says_how_to_fix_it_and_a_user_name_wins():
    st = make_stored(song_bounds=())
    tl = Tracklist(tracks=[Track(title="x", t=0.0), Track(title="y", t=bar_t(97))])
    ov = apply_ops(st, AnalysisOverrides(), ops_from({"op": "split_song", "t": bar_t(49)}), tl)
    eff = effective_analysis(st, ov, tl)
    # the list's times still name what they cover: "x" the first song it covers, "y" the last
    assert [s.name for s in eff.songs] == ["x", None, "y"]
    assert eff.tracklist_note == "The tracklist has 2 tracks and the song map has 3 songs. Merge songs until they match, and the names follow."
    ov = apply_ops(st, AnalysisOverrides(), ops_from({"op": "rename_song", "t": bar_t(98), "name": "My edit"}), tl)
    assert [s.name for s in effective_analysis(st, ov, tl).songs] == ["x", "My edit"]


def test_without_tone_or_with_one_track_the_analysis_songs_stay():
    st = make_stored()  # songs split at bar 65, no tone
    assert [s.start for s in effective_analysis(st, AnalysisOverrides(), Tracklist(tracks=[Track(title="a"), Track(title="b"), Track(title="c")])).songs] == [0.0, bar_t(65)]
    one = effective_analysis(st, AnalysisOverrides(), Tracklist(tracks=[Track(title="Only")]))
    assert len(one.songs) == 2 and one.tracklist_note is not None


# ------------------------------------------------------------------ API


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    with TestClient(create_app(data_dir=tmp_path / "projects", allowed_hosts=TEST_HOSTS)) as c:
        yield c


def test_put_and_delete_the_tracklist(client):
    pid = client.post("/api/projects", json={"name": "Set"}).json()["id"]
    r = client.put(f"/api/projects/{pid}/tracklist", json={"text": "1. A - x\n2. B - y"})
    assert r.status_code == 200, r.text
    assert [t["title"] for t in r.json()["tracks"]] == ["x", "y"]
    assert client.get(f"/api/projects/{pid}").json()["tracklist"]["source"] == "paste"
    bad = client.put(f"/api/projects/{pid}/tracklist", json={"text": " "})
    assert bad.status_code == 400 and bad.json()["error"] == "invalid_tracklist"
    assert client.delete(f"/api/projects/{pid}/tracklist").status_code == 200
    assert client.get(f"/api/projects/{pid}").json()["tracklist"] is None


# ------------------------------------------------------------------ finding tracks by their waveform

from boothsync.analysis.effective import song_names  # noqa: E402
from boothsync.analysis.effective import EffectiveSong  # noqa: E402
from boothsync.tracklist import _match, keep_waveforms, locate  # noqa: E402


def shape(seconds, seed):
    """A track's level over time: random sections of loud and quiet, each 8-24 s."""
    rng = np.random.default_rng(seed)
    out = []
    while len(out) < seconds:
        out += [float(rng.uniform(20, 140))] * int(rng.integers(8, 24))
    return np.array(out[:seconds])


def test_tracks_are_found_where_their_waveform_plays_even_out_of_list_order():
    a, b, c = shape(240, 1), shape(300, 2), shape(200, 3)
    env = np.concatenate([a, b, c]) / 140  # the set plays a, then b, then c
    tracks = [Track(title="C", duration_s=200, waveform=[int(x) for x in np.interp(np.linspace(0, 199, 1800), np.arange(200), c)]),
              Track(title="A", duration_s=240, waveform=[int(x) for x in np.interp(np.linspace(0, 239, 1800), np.arange(240), a)]),
              Track(title="Unknown")]
    out = locate(tracks, env)
    assert abs(out[0].found_t - 540) <= 3 and abs(out[1].found_t - 0) <= 3
    assert out[0].found_score > 0.9 and out[2].found_t is None


def test_a_song_is_named_after_the_track_found_in_it_and_list_order_is_trusted_only_when_it_holds():
    songs = [EffectiveSong(id=f"s{i}", start=i * 100.0, end=(i + 1) * 100.0, bpm=128) for i in range(3)]
    # found: "Last" plays first; the list is not in play order, but "Middle" is the only track left for
    # the only song left, so it names it
    tl = Tracklist(tracks=[Track(title="Middle"), Track(title="First", found_t=100, found_end=195),
                           Track(title="Last", found_t=0, found_end=98)])
    assert song_names(songs, tl) == ["Last", "First", "Middle"]
    # found in list order: the one left takes its place by the list
    tl = Tracklist(tracks=[Track(title="One", found_t=0, found_end=99), Track(title="Two"),
                           Track(title="Three", found_t=205, found_end=300)])
    assert song_names(songs, tl) == ["One", "Two", "Three"]


def test_editing_a_soundcloud_list_as_text_keeps_each_tracks_waveform():
    old = Tracklist(tracks=[Track(artist="A", title="x", duration_s=200, waveform=[1] * 100)], source="https://soundcloud.com/a/sets/b")
    new = Tracklist(tracks=[Track(artist="a", title="X"), Track(artist="B", title="y")], source="paste")
    kept = keep_waveforms(new, old)
    assert kept.tracks[0].waveform == [1] * 100 and kept.tracks[0].duration_s == 200 and kept.tracks[1].waveform is None


def test_editing_a_list_as_text_even_unchanged_keeps_where_each_track_was_found_by_its_file():
    from boothsync.tracklist import make_tracklist
    placed = Track(artist="NIMO", title="Harbor Lane Dub", found_t=97.2, found_end=240.0, found_score=0.8, found_by="file",
                   file="/t/nimo.mp3", heard=(90.0, 246.0), drops=[150.5], sung=[(100.0, 120.0)], vocals_checked=True)
    old = Tracklist(tracks=[placed, Track(artist="B", title="y")], source="files")
    kept = keep_waveforms(make_tracklist("NIMO – Harbor Lane Dub\nB – y", None), old)  # the Edit… text, as is
    assert kept.tracks[0].model_dump(exclude={"t"}) == placed.model_dump(exclude={"t"})
    assert kept.tracks[1].found_by is None


def test_a_go_plus_preview_length_is_replaced_by_the_whole_length_from_its_page(monkeypatch):
    from boothsync import tracklist as T
    monkeypatch.setattr(T, "full_duration", lambda link, timeout=10.0: 233.779 if "no-sleep" in link else None)
    tr, _ = T.track_from_api({"title": "No Sleep", "duration": 30000, "permalink_url": "https://soundcloud.com/x/no-sleep"})
    assert tr.duration_s == 233.779
    tr, _ = T.track_from_api({"title": "Gone", "duration": 30000, "permalink_url": "https://soundcloud.com/x/gone"})
    assert tr.duration_s is None  # unknown: not matched rather than matched at the wrong length
    tr, _ = T.track_from_api({"title": "Full", "duration": 200000})
    assert tr.duration_s == 200.0


def test_tracks_left_are_found_in_the_gaps_the_found_ones_leave():
    # a and c are found at once; b is short and plain, alike in many places, but only one gap is left
    a, c = shape(240, 1), shape(240, 3)
    b = np.tile(shape(60, 7), 3)[:180]
    env = np.concatenate([a, b, c, b[:60] * 0.98]) / 140
    wave = lambda x: [int(v) for v in np.interp(np.linspace(0, len(x) - 1, 1800), np.arange(len(x)), x)]
    out = locate([Track(title="A", duration_s=240, waveform=wave(a)), Track(title="B", duration_s=180, waveform=wave(b)),
                  Track(title="C", duration_s=240, waveform=wave(c))], env)
    assert abs(out[0].found_t - 0) <= 3 and abs(out[2].found_t - 420) <= 3
    assert out[1].found_t is not None and abs(out[1].found_t - 240) <= 5


def test_two_tracks_left_with_the_list_out_of_order_are_asked_about_by_song():
    st = make_stored(song_bounds=(33, 65, 97))
    tl = Tracklist(tracks=[Track(title="Z", found_t=bar_t(97), found_end=bar_t(128)),
                           Track(title="W", found_t=0.0, found_end=bar_t(32)),
                           Track(title="Y"), Track(title="X")])
    eff = effective_analysis(st, AnalysisOverrides(), tl)
    assert len(eff.songs) == 4
    assert [s.name for s in eff.songs] == ["W", None, None, "Z"]
    assert eff.tracklist_note == "Couldn't tell by sound which of “Y” and “X” plays in Song 2 and Song 3. Name them on the song map."


def test_a_timed_list_out_of_order_names_each_song_by_its_time():
    st = make_stored(song_bounds=())
    tl = Tracklist(tracks=[Track(title="Third", t=bar_t(65)), Track(title="First", t=0.0), Track(title="Second", t=bar_t(33))])
    eff = effective_analysis(st, AnalysisOverrides(), tl)
    assert [s.name for s in eff.songs] == ["First", "Second", "Third"]


def test_a_name_says_the_artist_once_when_the_title_already_starts_with_it():
    from boothsync.project.models import Track, Tracklist
    tl = Tracklist(tracks=[Track(artist="NIMO", title="NIMO - Harbor Lane Dub"), Track(artist="nimo", title="Nimo – Other"),
                           Track(artist="Cold Plate Records", title="Perry Nolan - TURN IT"), Track(title="Solo")])
    assert [tl.name(i) for i in range(4)] == ["NIMO – Harbor Lane Dub", "nimo – Other", "Cold Plate Records – Perry Nolan - TURN IT", "Solo"]


def test_editing_a_list_whose_names_repeat_the_artist_keeps_where_each_track_plays():
    """The Edit box shows "NIMO – Harbor Lane Dub" for a file tagged NIMO / "NIMO - Harbor Lane Dub":
    taking the text back keeps that track's placement."""
    from boothsync.project.models import Track, Tracklist
    from boothsync.tracklist import keep_waveforms, make_tracklist
    old = Tracklist(tracks=[Track(artist="NIMO", title="NIMO - Harbor Lane Dub", found_t=10.0, found_end=90.0,
                                  found_by="file", drops=[40.0]), Track(artist="B", title="Two", found_t=100.0, found_end=200.0, found_by="file")])
    text = "\n".join(old.name(i) for i in range(len(old.tracks)))
    new = keep_waveforms(make_tracklist(text, None), old)
    assert [(t.found_by, t.found_t, t.drops) for t in new.tracks] == [("file", 10.0, [40.0]), ("file", 100.0, [])]


# ------------------------------------------------------------------ a list with some times (audit N8)

def test_a_time_over_99_minutes_is_read():
    t = parse_line("100:05 Bicep - Glue")
    assert (t.artist, t.title, t.t) == ("Bicep", "Glue", 6005.0)
    t = parse_line("2. 125:30 Overmono - So U Kno")
    assert (t.artist, t.title, t.t) == ("Overmono", "So U Kno", 7530.0)


def test_a_list_with_one_untimed_line_keeps_the_times_it_has():
    # "ID - ID" has no time: the tracks around it still start where the list says, and the song
    # without a time is cut between them by its sound
    st = toned(make_stored(bars=192, song_bounds=(), drops=[]), split_bar=49)
    tl = Tracklist(tracks=[Track(artist="A", title="One", t=0.0), Track(artist="ID", title="ID"),
                           Track(artist="C", title="Three", t=bar_t(129) + 0.3)])
    assert not tl.timed and tl.some_timed
    eff = effective_analysis(st, AnalysisOverrides(), tl)
    assert len(eff.songs) == 3
    assert abs(eff.songs[1].start - bar_t(49)) <= bar_t(3)  # by its sound
    assert eff.songs[2].start == bar_t(129)  # the list's own time, on the downbeat
    assert [s.name for s in eff.songs] == ["A – One", "ID – ID", "C – Three"]


def test_untimed_tracks_at_either_end_share_what_the_timed_ones_leave():
    st = toned(make_stored(bars=192, song_bounds=(), drops=[]), split_bar=145)
    tl = Tracklist(tracks=[Track(title="First"), Track(title="Second", t=bar_t(65)), Track(title="Third"), Track(title="Fourth")])
    eff = effective_analysis(st, AnalysisOverrides(), tl)
    assert len(eff.songs) == 4 and eff.songs[1].start == bar_t(65)
    assert abs(eff.songs[3].start - bar_t(145)) <= bar_t(3)  # the sound changes there: the last two tracks part on it
    assert bar_t(65) < eff.songs[2].start < eff.songs[3].start


def test_times_that_run_backwards_down_the_list_are_not_trusted_as_anchors():
    st = toned(make_stored(bars=192, song_bounds=(), drops=[]), split_bar=97)
    tl = Tracklist(tracks=[Track(title="First", t=bar_t(129)), Track(title="Second"), Track(title="Third", t=bar_t(33))])
    eff = effective_analysis(st, AnalysisOverrides(), tl)
    assert len(eff.songs) == 3  # still that many songs, cut by their sound


def test_the_masters_level_has_a_shape_even_when_every_second_peaks_at_full_scale():
    # a limited master (audit N11): a full-scale click every second, loud and quiet stretches under it
    from boothsync.tracklist import master_envelope

    sr = 4000
    rng = np.random.default_rng(0)
    y = np.concatenate([g * rng.standard_normal(10 * sr) for g in (0.3, 0.03, 0.3)]).astype(np.float32)
    y[::sr] = 1.0
    env = master_envelope(y, sr)
    assert len(env) == 30
    assert env[10:20].mean() < 0.3 * env[:10].mean()  # the quiet stretch shows; by peak it was flat


# ------------------------------------------------------------------ every track placed by its file


def _placed(a_end_heard: int, b_start_heard: int, **b_over):
    return Tracklist(tracks=[
        Track(title="A", found_t=0.0, found_end=bar_t(70), found_by="file", heard=(0.0, bar_t(a_end_heard))),
        Track(title="B", found_t=bar_t(66), found_end=bar_t(128), found_by="file", heard=(bar_t(b_start_heard), bar_t(128)), **b_over),
    ])


def test_with_every_track_placed_the_song_turns_over_where_the_sound_changes_inside_their_blend():
    """B is found from bar 66 while A plays on to bar 76: the song changes where the sound does (bar 73),
    not where B is first found (the start of the blend)."""
    st = toned(make_stored(song_bounds=(), drops=[]), split_bar=73)
    eff = effective_analysis(st, AnalysisOverrides(), _placed(76, 62))
    assert len(eff.songs) == 2 and abs(eff.songs[1].start - bar_t(73)) <= 2 * BAR
    assert [s.name for s in eff.songs] == ["A", "B"]


def test_with_every_track_placed_and_no_change_heard_near_the_blend_the_song_starts_where_the_one_before_ends():
    # the sound changes at bar 20, far from where the files hand over: it isn't that change
    st = toned(make_stored(song_bounds=(), drops=[]), split_bar=20)
    eff = effective_analysis(st, AnalysisOverrides(), _placed(76, 62))
    assert [s.start for s in eff.songs] == [0.0, bar_t(76)]


def test_a_tracks_file_drop_after_the_next_track_is_found_playing_is_not_a_drop():
    """A's file has drops at bars 33 and 68, but B is found playing from bar 66: the DJ has handed over."""
    st = toned(make_stored(song_bounds=(), drops=[]), split_bar=73)
    tl = _placed(76, 62)
    tl.tracks[0].drops = [bar_t(33), bar_t(68)]
    shown = [d.t for d in effective_analysis(st, AnalysisOverrides(), tl).drops if d.visible]
    assert shown == [bar_t(33)]


def test_a_track_cut_off_at_the_start_scores_by_its_best_place_not_its_last_one_tried():
    """Every place where the track starts before the set does counts as a start at 0: the best of them is kept."""
    a, b = shape(300, 11), shape(400, 12)
    env = np.concatenate([a[20:], b]) / 140  # the recording starts 20 s into the track
    t = Track(title="A", duration_s=300, waveform=[int(x) for x in np.interp(np.linspace(0, 299, 1800), np.arange(300), a)])
    start, end, score, other = _match(env, t)
    assert start == 0.0 and score > 0.95 and score > other + 0.1
