"""What people bring: histories, lists, tags, libraries and recordings that aren't as tidy as the ones the readers were made on."""
from __future__ import annotations

import http.server
import os
import subprocess
import threading
import time
import urllib.request

import numpy as np
import pytest

from boothsync import acoustid, library, rekordbox, soundcloud, trackfiles
from boothsync.api import media as media_api
from boothsync.clips import apply_ops, drop_clip_span
from boothsync.history_import import read_cue, read_history, read_rekordbox_txt, read_rekordbox_xml, read_serato_csv, read_traktor_nml
from boothsync.project.models import AnalysisOverrides, Track
from boothsync.analysis.effective import effective_analysis
from boothsync.sync.drift import fit_drift
from boothsync.sync import service
from boothsync.sync.service import sync_arrays
from boothsync.tracklist import locate, parse_line, parse_text

from conftest import noise_bursts
from test_api import client, media  # noqa: F401
from test_clips import NOW, ops, stored140
from test_library import fake_describe, make_folder
from test_rekordbox import share  # noqa: F401
from test_tracklist import shape


# ------------------------------------------------------------------ histories


def test_a_history_cut_off_mid_letter_still_gives_its_tracks(tmp_path):
    f = tmp_path / "set.txt"
    f.write_bytes("#\tTrack Title\tArtist\r\n1\tOne\tA\r\n2\tTwo\tB".encode("utf-16") + b"\x41")
    assert [(e.artist, e.title) for e in read_history(f).entries][0] == ("A", "One")


def test_a_traktor_track_with_no_start_time_is_a_track_without_a_time():
    song = '<ENTRY TITLE="{0}" ARTIST="X"><LOCATION DIR="/:m/:" FILE="{0}.mp3" VOLUME="HD"></LOCATION></ENTRY>'
    played = '<ENTRY><PRIMARYKEY KEY="HD/:m/:{0}.mp3"></PRIMARYKEY><EXTENDEDDATA STARTDATE="132777217" STARTTIME="{1}"></EXTENDEDDATA></ENTRY>'
    nml = (f'<NML><COLLECTION>{song.format("a")}{song.format("b")}</COLLECTION><PLAYLISTS><PLAYLIST>'
           f'{played.format("a", "3600")}{played.format("b", "")}</PLAYLIST></PLAYLISTS></NML>')
    got = read_traktor_nml(nml).entries
    assert [e.title for e in got] == ["a", "b"] and got[0].at is not None and got[1].at is None


def test_the_tenth_history_of_a_day_is_newer_than_the_ninth():
    names = ["HISTORY 2026-05-01"] + [f"HISTORY 2026-05-01 ({n})" for n in (1, 2, 9, 10)]
    tracks = "".join(f'<TRACK TrackID="{i}" Name="T{i}"/>' for i in range(len(names)))
    nodes = "".join(f'<NODE Type="1" Name="{n}" KeyType="0"><TRACK Key="{i}"/></NODE>' for i, n in enumerate(names))
    xml = f"<DJ_PLAYLISTS><COLLECTION>{tracks}</COLLECTION><PLAYLISTS>{nodes}</PLAYLISTS></DJ_PLAYLISTS>"
    assert [e.title for e in read_rekordbox_xml(xml).entries] == ["T4"]


@pytest.mark.parametrize("days", [("05/06/2026", "05/07/2026"), ("06/05/2026", "07/05/2026"), ("12/28/2026", "12/29/2026")])
def test_dates_are_read_the_way_round_that_makes_one_night_of_them(days):
    a, b = days
    text = f"name,artist,start time\nOne,A,{a} 23:58:00\nTwo,B,{b} 00:03:00\n"
    at = [e.at for e in read_serato_csv(text).entries]
    assert at[1] - at[0] == 300
    rows = f"Track Title\tArtist\tStart Time\nOne\tA\t{a} 23:58:00\nTwo\tB\t{b} 00:03:00"
    at = [e.at for e in read_rekordbox_txt(rows).entries]
    assert at[1] - at[0] == 300


def test_a_cue_sheet_with_a_file_for_each_track_gives_their_order_and_no_times():
    def cue(*files):
        return "\n".join(f'FILE "{f}" WAVE\n  TRACK {i:02d} AUDIO\n    TITLE "T{i}"\n    INDEX 01 00:00:00' for i, f in enumerate(files, 1))

    h = read_cue(cue("a.wav", "b.wav", "c.wav"))
    assert [(e.title, e.at, e.file) for e in h.entries] == [("T1", None, "a.wav"), ("T2", None, "b.wav"), ("T3", None, "c.wav")]
    assert not h.timed
    one = read_cue('FILE "set.wav" WAVE\n  TRACK 01 AUDIO\n    TITLE "A"\n    INDEX 01 00:00:00\n  TRACK 02 AUDIO\n    TITLE "B"\n    INDEX 01 04:00:00')
    assert [(e.at, e.file) for e in one.entries] == [(0.0, None), (240.0, None)]


# ------------------------------------------------------------------ pasted lists


def test_an_artist_whose_name_is_a_number_keeps_it():
    assert [(t.artist, t.title) for t in parse_text("311 - Amber\n1. 112 - Cupid\n3 - Bicep - Glue\n4 - Untitled")] == \
        [("311", "Amber"), ("112", "Cupid"), ("Bicep", "Glue"), (None, "Untitled")]


def test_a_line_with_only_a_time_is_no_track():
    assert [(t.title, t.t) for t in parse_text("12:34\n[1:02:03]\n2. 5:00\n0:30 A - x")] == [("x", 30.0)]
    assert parse_line("12:34") is None


def test_a_track_the_recording_starts_partway_into_is_found():
    found = 0
    for seed in range(12):
        a, b, c = shape(300, 3 * seed + 100), shape(300, 3 * seed + 101), shape(300, 3 * seed + 102)
        env = np.concatenate([a[45:], b, c]) / 140  # the first 45 s of the first track are missing
        track = Track(title="A", duration_s=300, waveform=[int(x) for x in np.interp(np.linspace(0, 299, 1800), np.arange(300), a)])
        out, = locate([track], env)
        if out.found_t is not None:
            found += 1
            assert out.found_t == 0.0 and abs(out.found_end - 255) <= 6
    assert found == 12


# ------------------------------------------------------------------ names from outside


def test_one_failed_song_lookup_keeps_the_names_of_the_others(monkeypatch):
    monkeypatch.setattr(acoustid, "fingerprint", lambda master, start, *a, **k: (20, f"{start:.0f}"))
    asked: list[str] = []

    def lookup(key, dur, fp, *a):
        asked.append(fp)
        if fp in fail:
            raise acoustid.LookupError_("AcoustID said no (500). Try again later.")
        return {"artist": "A", "title": fp, "score": 0.9, "id": "x"}

    monkeypatch.setattr(acoustid, "lookup", lookup)
    songs = [(f"s{i}", i * 100.0, i * 100.0 + 100) for i in range(6)]
    fail = {"140"}
    out = acoustid.identify_songs("m.wav", songs, "KEY", fpcalc="fpcalc")
    assert [(s["found"] or {}).get("title") for s in out] == ["40", None, "240", "340", "440", "540"]
    assert out[1]["error"].startswith("AcoustID said no") and "error" not in out[0]
    fail, asked[:] = {str(i * 100 + 40) for i in range(6)}, []
    with pytest.raises(acoustid.LookupError_, match="said no"):
        acoustid.identify_songs("m.wav", songs, "KEY", fpcalc="fpcalc")
    assert len(asked) == 3  # not every song is waited for when nothing answers


def test_the_soundcloud_token_is_not_sent_to_another_address():
    heard: list[str | None] = []

    class Other(http.server.BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/away":
                self.send_response(302)
                self.send_header("Location", f"http://127.0.0.1:{port}/other")
                self.end_headers()
                return
            heard.append(self.headers.get("Authorization"))
            self.send_response(200)
            self.end_headers()
            self.wfile.write(b"{}")

        def log_message(self, *a):
            pass

    server = http.server.HTTPServer(("127.0.0.1", 0), Other)
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        with pytest.raises(soundcloud.SoundCloudError, match="won't follow"):
            soundcloud._request(urllib.request.Request(f"http://127.0.0.1:{port}/away", headers={"Authorization": "OAuth secret"}), 5)
    finally:
        server.shutdown()
        server.server_close()
    assert heard == []


# ------------------------------------------------------------------ the music folder


def test_a_file_whose_disk_failed_is_read_again_next_time_and_a_broken_one_a_day_later(tmp_path, monkeypatch):
    root = make_folder(tmp_path, ["bad.mp3"])
    calls: list[str] = []

    def index() -> int:
        calls.clear()
        library.index_folder(root, describe_fn=fake_describe(calls))
        return len(calls)

    os.chmod(root / "bad.mp3", 0)
    assert index() == 1
    os.chmod(root / "bad.mp3", 0o644)
    assert (index(), index()) == (1, 0)
    now = time.time()
    monkeypatch.setattr(time, "time", lambda: now + 25 * 3600)
    assert index() == 1


@pytest.mark.parametrize("text", ['{"files": []}', '{"files": {"/x/a.mp3": null}}', '{"files": null}', "[]"])
def test_a_damaged_music_index_reads_as_empty(text):
    library.library_dir().mkdir(parents=True, exist_ok=True)
    (library.library_dir() / "index.json").write_text(text)
    assert library.status("/x") == {"folder": "/x", "indexed": 0, "failed": 0}


@pytest.mark.parametrize(("ext", "codec"), [("opus", "libopus"), ("mp3", "libmp3lame"), ("flac", "flac")])
def test_the_names_in_an_opus_file_are_read_like_the_others(tmp_path, ext, codec):
    f = tmp_path / f"01 whatever.{ext}"
    subprocess.run(["ffmpeg", "-v", "error", "-f", "lavfi", "-i", "sine=duration=1:sample_rate=48000", "-c:a", codec,
                    "-metadata", "artist=Bicep", "-metadata", "title=Glue = Mix", str(f)], check=True, capture_output=True)
    assert trackfiles.read_tags(f) == ("Bicep", "Glue = Mix")


def test_rekordboxs_folders_are_not_walked_for_every_track(share, monkeypatch):  # noqa: F811
    from pathlib import Path

    share("a", "Song.mp3")
    share("b", "Other.mp3")
    walks: list = []
    real = Path.rglob
    monkeypatch.setattr(Path, "rglob", lambda self, pat, **k: (walks.append(pat), real(self, pat, **k))[1])
    assert [rekordbox.knows(Path(n)) for n in ("Song.mp3", "Other.mp3", "No.mp3") * 5] == [True, True, False] * 5
    assert len(walks) == 1


# ------------------------------------------------------------------ stills, jobs


def test_old_stills_are_let_go(tmp_path, monkeypatch):
    monkeypatch.setattr(media_api, "MAX_STILLS", 3)
    for i in range(6):
        (tmp_path / f"r-{i}-601.jpg").write_bytes(b"x")
        os.utime(tmp_path / f"r-{i}-601.jpg", (1000 + i, 1000 + i))
    media_api._keep_newest(tmp_path)
    assert sorted(f.name for f in tmp_path.iterdir()) == ["r-3-601.jpg", "r-4-601.jpg", "r-5-601.jpg"]


def test_a_preview_of_a_recording_taken_out_meanwhile_is_no_failure(client):  # noqa: F811
    pid = client.post("/api/projects", json={"name": "x"}).json()["id"]
    job = client.app.state.services.submit_proxy(pid, "gone")
    assert client.app.state.jobs.wait(job.id, 20)
    assert client.app.state.jobs.get(job.id).status == "cancelled"


# ------------------------------------------------------------------ clips


def test_a_drop_a_new_analysis_moves_a_little_is_still_its_clips_drop():
    s = stored140()
    a = effective_analysis(s, AnalysisOverrides())
    cur, _, _ = apply_ops([], a, ops({"op": "add_drop", "t": a.drops[0].t}), a.duration_s, now=NOW)
    moved = s.model_copy(deep=True)
    for d in moved.drops:
        d.t += 0.06
    for b in moved.grid.beats:
        b.t += 0.06
    after = effective_analysis(moved, AnalysisOverrides())
    again, _, existing = apply_ops(cur, after, ops({"op": "add_drop", "t": after.drops[0].t}), after.duration_s, now=NOW)
    assert existing == cur[0].id and again == cur


def test_every_drop_makes_no_clip_twice_and_none_too_short():
    a = effective_analysis(stored140(drop_bars=(33, 34, 117)), AnalysisOverrides())
    assert [d.visible for d in a.drops] == [True, True, True]
    cur, added, _ = apply_ops([], a, ops({"op": "add_every_drop"}), a.duration_s, now=NOW)
    assert len(added) == len(cur) == 2
    assert all(c.end - c.start >= 15.0 for c in cur)
    assert drop_clip_span(a, a.drops[2])[1] <= a.duration_s


# ------------------------------------------------------------------ sync


def test_a_long_recording_of_something_else_gets_no_made_up_place():
    sr = 16000
    music, other = noise_bursts(400, sr, seed=1), noise_bursts(120, sr, seed=2)
    out = sync_arrays(music, other, sr, 30.0, lambda *a: None)
    assert (out.status, out.offset_s, [r.code for r in out.reasons]) == ("manual_required", 0.0, ["music_not_heard"])
    right = sync_arrays(music, music[100 * sr:220 * sr], sr, 30.0, lambda *a: None)
    assert right.status == "ok" and abs(right.offset_s - 100) < 0.001


# (seconds in, how far the check point is from its place, how well it matches). Made-up numbers in the shape real ones
# have: weak points on one line, 40 ppm of clock, for a camera under a loud crowd; weak points anywhere for another set's
CROWD = [(4, 0.0002, 0.05), (34, 0.0014, 0.0), (64, 0.0026, 0.14), (94, 0.0038, 0.0), (124, 0.005, 0.2)]
ELSEWHERE = [(4, 0.31, 0.03), (34, -0.42, 0.0), (64, 0.08, 0.05), (94, 0.47, 0.0), (124, -0.19, 0.02)]


@pytest.mark.parametrize(("points", "status", "offset"), [(CROWD, "needs_review", 100.0), (ELSEWHERE, "manual_required", 0.0)])
def test_a_camera_in_a_loud_crowd_keeps_the_place_its_check_points_agree_on(monkeypatch, points, status, offset):
    sr = 16000
    said = {float(t): (100.0 + away, score) for t, away, score in points}
    monkeypatch.setattr(service, "coarse_offset", lambda *a: (100.0, 1.05))
    monkeypatch.setattr(service, "fine_offset", lambda master, rec, sr, t, *a: said[float(t)])
    out = sync_arrays(noise_bursts(400, sr, seed=1), noise_bursts(130, sr, seed=2), sr, 30.0, lambda *a: None)
    assert out.status == status and abs(out.offset_s - offset) < 0.001


@pytest.mark.parametrize("seconds", [30, 200])
def test_a_steady_tone_is_never_sure_of_its_place(seconds):
    sr = 16000
    t = np.arange(500 * sr) / sr
    tone = (0.3 * np.sin(2 * np.pi * 440 * t)).astype(np.float32)
    out = sync_arrays(tone, tone[: seconds * sr], sr, 30.0, lambda *a: None)
    assert (out.status, [r.code for r in out.reasons]) == ("manual_required", ["music_not_heard"])


def test_the_line_through_a_long_recording_is_the_one_every_pair_would_find_and_sooner():
    """The search pair by pair, as it was, is the reference: the same line, in a fraction of the time."""
    def pairs(x, y, s, thr):
        best, key = None, (-1, -1.0)
        for i in range(len(x)):
            for j in range(i + 1, len(x)):
                b = (y[j] - y[i]) / (x[j] - x[i])
                near = np.abs(y - (y[i] - b * x[i] + b * x)) <= thr
                got = (int(near.sum()), float(s[near].sum()))
                if got > key:
                    key, best = got, near
        return best

    rng = np.random.default_rng(3)

    def recording(n):
        x = np.arange(n) * 30.0 + 4
        y = 12.5 + x * 40e-6 + rng.normal(0, 0.002, n)
        y[::4] += rng.uniform(-0.3, 0.3, len(y[::4]))
        return x, y, rng.uniform(0.4, 1.0, n)

    for n in (3, 7, 20, 45):
        x, y, s = recording(n)
        offset, ppm, _, inliers = fit_drift(list(zip(x, y, s)), 30.0)
        near = pairs(x, y, s, 0.5 / 30)
        b, a = np.polyfit(x[near], y[near], 1, w=np.sqrt(s[near]))
        assert abs(offset - a) < 0.004 and abs(ppm - b * 1e6) < 12 and sum(inliers) >= near.sum() - 1
    x, y, s = recording(600)  # five hours
    t0 = time.process_time()
    fit_drift(list(zip(x, y, s)), 30.0)
    t1 = time.process_time()
    pairs(x, y, s, 0.5 / 30)
    assert (t1 - t0) * 1.7 < time.process_time() - t1
