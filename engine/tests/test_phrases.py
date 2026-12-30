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


def test_every_drop_starts_a_drop_section_after_a_build():
    for d in (8, 21, 40):
        got = sections(bars((d, KICK), (64 - d, FULL)), drops=[d])
        assert (d, "drop") in [(a, k) for a, _, k in got]
        assert next(k for _, z, k in got if z == d) == "build"
        assert max(z - a for a, z, k in got if k == "build") <= 16


def test_no_build_before_a_drop_the_lows_play_right_up_to():
    # a drop the user marked in the middle of a groove: nothing builds up to it
    for d in (8, 21, 40):
        got = sections(bars((64, FULL)), drops=[d])
        assert (d, "drop") in [(a, k) for a, _, k in got]
        assert next(k for _, z, k in got if z == d) == "groove"
        assert not {"build", "breakdown"} & {k for _, _, k in got}


def test_a_build_that_is_heard_is_one_with_the_lows_in_too():
    feats = bars((64, FULL))
    e = np.full(64, 0.9)
    got = phrase_sections(feats, [(40, 16)], [0], e, np.zeros(64, bool))
    assert [(a, z) for a, z, k in got if k == "build"][0][0] == 24 and "breakdown" not in {k for _, _, k in got}


def test_a_groove_whose_kick_the_splitter_took_for_bass_is_no_breakdown():
    deep = dict(FULL, kick=0.1)
    feats = bars((16, KICK), (16, BREAK), (16, FULL), (24, deep), (16, BREAK), (32, FULL))
    got = sections(feats, drops=[32, 88])
    for a, z, k in got:
        quiet = np.median([f.low for f in feats[a:z]]) < 0.5
        assert quiet or k not in ("breakdown", "build"), got
    kinds = {b: k for a, z, k in got for b in range(a, z)}
    assert kinds[50] == "drop" and kinds[66] == "groove"  # the drop goes on for its 32 bars, then a groove
    assert kinds[75] in ("breakdown", "build") and kinds[90] == "drop"


def test_a_breakdown_with_a_quiet_bassline_is_still_one():
    feats = bars((32, FULL), (16, dict(BREAK, bass=0.6, low=0.55)), (32, FULL))
    assert (32, 48, "breakdown") in sections(feats)


def test_the_new_names_take_no_line_away():
    # section edits the user made hang on the lines: two pieces that were a groove and a breakdown stay two
    deep = dict(FULL, kick=0.1)
    got = sections(bars((32, FULL), (16, deep), (32, FULL)), songs=[0])
    assert {32, 48} <= {a for a, _, _ in got} and "breakdown" not in {k for _, _, k in got}


def test_a_breakdown_of_rekordboxs_stands():
    got = sections(bars((64, FULL)), given=[(0, 32, "up"), (32, 48, "down"), (48, 64, "up")])
    assert (32, 48, "breakdown") in got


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
