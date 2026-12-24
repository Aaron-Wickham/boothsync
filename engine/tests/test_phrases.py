"""Sections on the phrase grid (boothsync.analysis.phrases): where they are cut, what they are called."""
from __future__ import annotations

import numpy as np
import pytest

from boothsync.analysis.features import BarFeatures
from boothsync.analysis.phrases import MAX_BARS, energy_level, phrase_lines, phrase_sections

FULL = dict(kick=0.9, bass=0.9, low=0.9, loudness=0.9, other=0.6)
KICK = dict(FULL, bass=0.05, low=0.5, loudness=0.7)  # the kick alone
BREAK = dict(kick=0.05, bass=0.1, low=0.1, loudness=0.35, other=0.6)


def bars(*runs):
    out = []
    for n, f in runs:
        out += [BarFeatures(**{"bar": len(out) + i + 1, "start": 2.0 * (len(out) + i), "end": 2.0 * (len(out) + i + 1),
                               "riser": 0.0, "vocal": 0.0, **f}) for i in range(n)]
    return out


def sections(feats, drops=(), songs=(0,), **kw):
    e = np.array([(f.kick + f.bass + f.loudness) / 3 for f in feats])
    return phrase_sections(feats, [(d, None) for d in drops], list(songs), e, np.zeros(len(feats), bool), **kw)


def test_a_song_is_cut_where_its_stems_change():
    feats = bars((16, KICK), (16, FULL), (8, dict(BREAK, other=0.1)), (8, dict(BREAK, loudness=0.6, other=0.95)), (32, FULL), (16, KICK))
    assert sections(feats, drops=[48]) == [(0, 32, "intro"), (32, 40, "breakdown"), (40, 48, "build"), (48, 80, "drop"),
                                           (80, 96, "outro")]


def test_a_fill_moves_no_line():
    feats = bars((15, FULL), (1, BREAK), (16, dict(FULL, other=0.1)), (7, BREAK), (1, KICK), (24, FULL))
    assert [a for a, _, _ in sections(feats, drops=[40])] == [0, 32, 40]


def test_nothing_is_longer_than_32_bars_and_plain_music_is_cut_in_phrases():
    got = sections(bars((137, FULL)))
    assert max(z - a for a, z, _ in got) <= MAX_BARS and {k for _, _, k in got} <= {"groove", "intro", "outro"}
    assert sum((z - a) % 4 != 0 for a, z, _ in got) == 1  # 137 is odd: only one section carries the odd bar


def test_odd_bars_never_sit_between_two_changes():
    # the DJ brought the song in 3 bars into a phrase: its own lines still hold
    got = sections(bars((13, KICK), (16, FULL), (8, BREAK), (32, FULL)), drops=[37])
    assert [(a, z) for a, z, _ in got][-2:] == [(29, 37), (37, 69)]


def test_every_drop_has_a_build_and_starts_a_drop_section():
    feats = bars((64, FULL))
    for d in (8, 21, 40):
        got = sections(feats, drops=[d])
        assert (d, "drop") in [(a, k) for a, _, k in got]
        assert next(k for _, z, k in got if z == d) == "build"
        assert max(z - a for a, z, k in got if k == "build") <= 16


def test_two_drops_close_together_keep_both():
    got = sections(bars((16, KICK), (12, FULL), (4, BREAK), (32, FULL)), drops=[16, 32])
    assert [(a, k) for a, _, k in got] == [(0, "build"), (16, "drop"), (28, "build"), (32, "drop")]


def test_song_starts_cut_and_name_afresh():
    got = sections(bars((32, FULL), (32, FULL)), songs=[0, 32])
    assert (32, 64, "outro") in got or (32, 64, "groove") in got
    assert [a for a, _, _ in got] == [0, 32]


def test_phrase_lines_need_no_songs():
    assert phrase_lines(bars((16, KICK), (16, FULL), (16, BREAK), (16, FULL)), [48]) == [16, 32, 48]
    assert phrase_lines([], []) == []


@pytest.mark.parametrize("f,level", [(FULL, "high"), (KICK, "mid"), (BREAK, "low")])
def test_energy_level(f, level):
    assert energy_level(bars((8, f))) == level


def test_energy_level_of_nothing_is_the_middle():
    assert energy_level([]) == "mid"


# ---------------------------------------------------------------- rekordbox's phrases

def test_given_phrases_replace_our_lines_where_they_reach():
    feats = bars((32, FULL), (16, BREAK), (48, FULL))
    given = [(0, 12, "intro"), (12, 36, "up"), (36, 48, "down")]
    got = sections(feats, given=given)
    assert [(a, z) for a, z, _ in got][:3] == [(0, 12), (12, 36), (36, 48)]
    assert [k for _, _, k in got][:3] == ["intro", "groove", "breakdown"]
    assert max(z - a for a, z, _ in got) <= MAX_BARS  # ours after it


def test_given_phrases_bend_to_the_shown_drops():
    feats = bars((16, KICK), (24, BREAK), (32, FULL))
    # rekordbox a bar late on the drop, and no build of 24 bars
    got = sections(feats, drops=[40], given=[(0, 16, "intro"), (16, 41, "up"), (41, 72, "chorus")])
    assert got == [(0, 16, "intro"), (16, 24, "breakdown"), (24, 40, "build"), (40, 72, "drop")]


def test_a_chorus_no_drop_starts_is_not_a_drop_section():
    got = sections(bars((64, FULL)), given=[(0, 32, "verse"), (32, 64, "chorus")])
    assert [k for _, _, k in got] == ["groove", "groove"]
    sung = np.ones(64, bool)
    assert [k for _, _, k in sections(bars((64, FULL)), given=[(0, 32, "verse"), (32, 64, "chorus")], vocal=sung)] == ["verse", "hook"]
