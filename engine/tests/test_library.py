"""The music library index and finding its tracks in a set (boothsync.library)."""
from __future__ import annotations

import numpy as np
import pytest

from boothsync import library, trackfiles


def fake_describe(calls):
    def describe(path):
        calls.append(path.name)
        if path.name.startswith("bad"):
            raise ValueError("can't read it")
        rng = np.random.default_rng(abs(hash(path.name)) % 2**32)
        return {"feats": rng.standard_normal((60, 24)).astype(np.float16), "artist": "A", "title": path.stem,
                "duration_s": 60.0}
    return describe


def make_folder(tmp_path, names):
    root = tmp_path / "Music"
    for n in names:
        p = root / n
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(b"ID3" + n.encode())
    return root


def test_index_reads_new_files_only_and_keeps_what_it_read(tmp_path):
    root = make_folder(tmp_path, ["a.mp3", "sub/b.flac", "bad.mp3", ".hidden.mp3", "clip.mp4", "notes.txt"])
    calls = []
    r = library.index_folder(root, describe_fn=fake_describe(calls))
    assert r == {"files": 3, "new": 2, "kept": 0, "failed": 1}
    assert sorted(calls) == ["a.mp3", "b.flac", "bad.mp3"]
    calls.clear()
    assert library.index_folder(root, describe_fn=fake_describe(calls)) == {"files": 3, "new": 0, "kept": 3, "failed": 0}
    assert calls == []  # an unreadable file isn't read again until it changes either
    (root / "a.mp3").write_bytes(b"ID3 changed")
    library.index_folder(root, describe_fn=fake_describe(calls))
    assert calls == ["a.mp3"]
    st = library.status(str(root))
    assert st["indexed"] == 2 and st["failed"] == 1


def test_a_removed_file_leaves_the_index(tmp_path):
    root = make_folder(tmp_path, ["a.mp3", "b.mp3"])
    library.index_folder(root, describe_fn=fake_describe([]))
    key = library.load_manifest()[str(root / "b.mp3")]["key"]
    (root / "b.mp3").unlink()
    library.index_folder(root, describe_fn=fake_describe([]))
    assert str(root / "b.mp3") not in library.load_manifest()
    assert not (library.library_dir() / f"{key}.npz").exists()


def test_a_cancelled_index_keeps_what_it_read(tmp_path):
    root = make_folder(tmp_path, [f"t{k:02d}.mp3" for k in range(30)])

    class Stop(Exception):
        pass

    def progress(f, msg):
        if "(28 of" in msg:
            raise Stop()

    with pytest.raises(Stop):
        library.index_folder(root, progress=progress, describe_fn=fake_describe([]))
    calls = []
    r = library.index_folder(root, describe_fn=fake_describe(calls))
    assert r["kept"] == 27 and r["new"] == 3 and len(calls) == 3


def test_a_missing_folder_says_so(tmp_path):
    with pytest.raises(ValueError, match="isn't there"):
        library.index_folder(tmp_path / "nope")


def _music(rng, n):
    """A sequence of per-second features that moves like music (smooth, not noise)."""
    x = np.cumsum(rng.standard_normal((n, 24)), axis=0)
    return x / (np.linalg.norm(x, axis=1, keepdims=True) + 1e-9)


def test_coarse_score_finds_a_track_played_faster_inside_a_set_and_not_one_that_wasnt():
    rng = np.random.default_rng(3)
    track = _music(rng, 240)
    other = _music(rng, 240)
    set_raw = _music(rng, 900)
    # the track plays from set second 400 at 1.04x (the DJ's pitch): 240 track s in ~231 set s
    k = 1.04
    idx = np.round(np.arange(0, 240 / k) * k).astype(int)
    set_raw[400: 400 + len(idx)] = track[idx[idx < 240]]
    sf = trackfiles.detrend(set_raw, library.DETREND_STEPS)
    score, elsewhere, off, speed = library.coarse_score(sf, track)
    assert score >= library.COARSE_MIN and score - elsewhere >= library.COARSE_MARGIN
    assert abs(off - 400) <= 2 and speed == pytest.approx(1.04)
    s2, e2, _, _ = library.coarse_score(sf, other)
    assert s2 < library.COARSE_MIN or s2 - e2 < library.COARSE_MARGIN


def test_find_in_set_returns_the_played_tracks_from_the_index(tmp_path):
    rng = np.random.default_rng(5)
    played, unplayed = _music(rng, 200), _music(rng, 200)
    feats = {"played.mp3": played, "unplayed.mp3": unplayed}

    def describe(path):
        return {"feats": feats[path.name].astype(np.float16), "artist": "A", "title": path.stem, "duration_s": 200.0}

    root = make_folder(tmp_path, list(feats))
    library.index_folder(root, describe_fn=describe)
    set_raw = _music(rng, 700)
    set_raw[150:350] = played
    found = library.find_in_set(tmp_path / "master.wav", str(root),
                                set_feats=trackfiles.detrend(set_raw, library.DETREND_STEPS))
    assert [f["title"] for f in found] == ["played"]
    assert found[0]["at"] == pytest.approx(150, abs=2) and found[0]["path"] == str(root / "played.mp3")


def test_describe_reads_a_real_file_on_a_time_grid(tmp_path):
    from conftest import make_wav

    sr = 22050
    t = np.arange(int(sr * 30)) / sr
    y = (0.3 * np.sin(2 * np.pi * 220 * t) * (1 + np.sign(np.sin(2 * np.pi * 2 * t))) / 2).astype(np.float32)
    p = make_wav(tmp_path, "Artist - Tune.wav", y, sr=sr)
    d = library.describe(p)
    assert d["feats"].shape == (29, 24) and d["title"] == "Tune" and d["artist"] == "Artist"
