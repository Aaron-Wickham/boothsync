"""How sure each track's place in the set is, and every stretch it is heard (tracklist.locate,
trackfiles.match_detail / match_files)."""
from __future__ import annotations

import numpy as np

from boothsync import trackfiles
from boothsync.project.models import Track, Tracklist
from boothsync.tracklist import keep_waveforms, locate

from test_tracklist import shape


def test_a_waveform_found_track_carries_its_margin_and_where_it_is_heard():
    a, b = shape(240, 1), shape(300, 2)
    env = np.concatenate([a, b]) / 140
    t = Track(title="B", duration_s=300, waveform=[int(x) for x in np.interp(np.linspace(0, 299, 1800), np.arange(300), b)])
    out = locate([t], env)[0]
    assert out.found_margin is not None and 0 < out.found_margin <= out.found_score
    assert out.heard_spans == [(out.found_t, out.found_end)]
    # found again: the old margin doesn't linger on a track not found this time
    gone = locate([out.model_copy(update={"waveform": [1] * 1800})], env)[0]
    assert gone.found_margin is None and gone.heard_spans == []


def _music(rng, n, d=24):
    x = np.cumsum(rng.standard_normal((n, d)), axis=0)
    return x / np.linalg.norm(x, axis=1, keepdims=True)


def test_match_detail_lists_every_stretch_the_track_is_heard_on_its_diagonal():
    rng = np.random.default_rng(2)
    track = _music(rng, 400)
    s = _music(rng, 1200)
    s[300:700] = track  # set beat = track beat + 300 ...
    s[460:560] = _music(rng, 100)  # ... with another record over it for 100 beats in the middle
    sp = trackfiles.Profile(beats=np.arange(1200) * 0.5, feats=s, bpm=120.0)
    tp = trackfiles.Profile(beats=np.arange(400) * 0.5, feats=track, bpm=120.0)
    d = trackfiles.match_detail(sp, tp)
    assert d["offset"] == 300
    assert len(d["spans"]) == 2
    (a0, a1), (b0, b1) = d["spans"]
    assert abs(a0 - 150) <= 2 and 225 <= a1 <= 245 and 265 <= b0 <= 290 and abs(b1 - 349.5) <= 2
    assert d["score"] - d["other"] > 0.3


def test_keep_waveforms_carries_the_margin_spans_and_file_hint():
    old = Tracklist(tracks=[Track(artist="A", title="One", found_t=10, found_end=200, found_score=0.9, found_by="file",
                                  found_margin=0.4, heard_spans=[(5.0, 90.0), (120.0, 210.0)], file_hint="/x/one.mp3")])
    new = keep_waveforms(Tracklist(tracks=[Track(artist="A", title="One")]), old)
    t = new.tracks[0]
    assert t.found_margin == 0.4 and t.heard_spans == [(5.0, 90.0), (120.0, 210.0)] and t.file_hint == "/x/one.mp3"
