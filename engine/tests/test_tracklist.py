"""The set's tracklist: parsing, SoundCloud pages, and how it sets the songs and their names."""
from __future__ import annotations

import json

import numpy as np
import pytest
from fastapi.testclient import TestClient

from conftest import TEST_HOSTS
from setcut.analysis.effective import OpsBody, apply_ops, effective_analysis
from setcut.app import create_app
from setcut.project.models import AnalysisOverrides, Track, Tracklist
from setcut.tracklist import TracklistError, make_tracklist, parse_line, parse_text, tracks_from_hydration
from test_analysis_effective import bar_t, make_stored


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
    tracks, complete, title = tracks_from_hydration(page)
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

    monkeypatch.setattr("setcut.tracklist.fetch_soundcloud", fake)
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
    assert len(eff.songs) == 3 and all(s.name is None for s in eff.songs)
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
    monkeypatch.setenv("SETCUT_HOME", str(tmp_path / "home"))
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
