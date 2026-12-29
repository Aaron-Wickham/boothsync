"""Effective analysis = stored analysis + overrides (pure), and the PATCH ops that edit overrides."""
from __future__ import annotations

import json
from datetime import datetime, timezone

import pytest

from boothsync.analysis.effective import (
    AddDrop, InvalidOp, MergeSongs, MoveDrop, OpsBody, PromoteDrop, RemoveDrop, RenamePart, RenameSong,
    Reset, ShiftBars, SplitSong, apply_ops, effective_analysis,
)
from boothsync.analysis.features import BarFeatures
from boothsync.analysis.grid import Grid, GridBeat
from boothsync.analysis.store import AnalysisStamp, StoredAnalysis, grid_stats
from boothsync.analysis.structure import Drop, Song, parts
from boothsync.project.models import AnalysisOverrides, BarShift, DropMove, DropRef, NameOverride, SongCut

P = 60 / 128  # beat period, s
BAR = 4 * P
BARS = 128


def bar_t(bar: int, offset: float = 0.0) -> float:
    """Time of downbeat `bar` (1-based)."""
    return round((bar - 1) * BAR + offset, 4)


def make_stored(offset: float = 0.0, bars: int = BARS, unsure_bars=(40, 44), contested_bars=(60, 64),
                drops=None, song_bounds=(65,)) -> StoredAnalysis:
    """A 128 BPM set: beats from t=offset, `unsure_bars` beats unsure, `contested_bars` contested,
    a breakdown in bars 25-32 (low energy) before the visible drop at bar 33, a possible
    (medium, untimed) drop at bar 81, songs split at `song_bounds`."""
    beats = []
    ua, ub = bar_t(unsure_bars[0], offset), bar_t(unsure_bars[1], offset)
    for i in range(bars * 4):
        t = round(offset + i * P, 4)
        beats.append(GridBeat(t=t, bar=i // 4 + 1, beat_in_bar=i % 4 + 1, confidence=0.3 if ua <= t < ub else 0.9))
    end = round(offset + bars * BAR, 4)
    grid = Grid(beats=beats, tempo=[(b.t, 128.0) for b in beats if b.beat_in_bar == 1],
                unsure=[(ua - P / 2, ub - P / 2)],
                contested=[(bar_t(contested_bars[0], offset), bar_t(contested_bars[1], offset))])
    feats = []
    for b in range(1, bars + 1):
        lvl = 0.1 if 25 <= b <= 32 else 0.85
        feats.append(BarFeatures(bar=b, start=bar_t(b, offset), end=bar_t(b + 1, offset), kick=lvl, bass=lvl,
                                 low=lvl, riser=0.0, vocal=0.0, loudness=lvl, other=lvl))
    if drops is None:
        drops = [
            Drop(id="d1", t=bar_t(33, offset), bar=33, confidence="high", kind="full", absence_bars=8),
            Drop(id="d2", t=bar_t(81, offset), bar=81, confidence="medium", kind="bass_only", timed=False),
        ]
    edges = [0.0 + offset] + [bar_t(b, offset) for b in song_bounds] + [end]
    songs = [Song(id=f"s{i + 1}", start=a, end=z, bpm=128.0) for i, (a, z) in enumerate(zip(edges[:-1], edges[1:]))]
    span = (offset, end)
    return StoredAnalysis(
        stamp=AnalysisStamp(master_path="/m.wav", master_mtime_ns=1), created_at=datetime.now(timezone.utc),
        duration_s=end + 5, music_span=span, grid=grid, grid_stats=grid_stats(grid, span), features=feats,
        energy=[(f.bar, f.low) for f in feats], mix=[], drops=drops, songs=songs,
        parts=parts(feats, grid, drops, song_list=songs, mix=[]),
    )


def ops(*items):
    return OpsBody.model_validate({"ops": list(items)}).ops


def apply(stored, ov, *items) -> AnalysisOverrides:
    return apply_ops(stored, ov, ops(*items))


def drop_at(eff, t, tol=0.01):
    return next((d for d in eff.drops if abs(d.t - t) <= tol), None)


@pytest.fixture
def stored():
    return make_stored()


EMPTY = AnalysisOverrides()


# ------------------------------------------------------------------ the view itself

def test_without_overrides_the_view_is_the_stored_analysis(stored):
    eff = effective_analysis(stored, EMPTY)
    assert [(d.t, d.kind, d.visible, d.source, d.timed) for d in eff.drops] == [
        (bar_t(33), "full", True, "auto", True), (bar_t(81), "bass_only", False, "auto", False)]
    assert [(s.start, s.end, s.bpm) for s in eff.songs] == [(s.start, s.end, s.bpm) for s in stored.songs]
    assert [(p.kind, p.start, p.end) for p in eff.parts] == [(p.kind, p.start, p.end) for p in stored.parts]
    assert eff.grid == stored.grid
    assert all(v == [] for v in eff.overrides.values())
    assert "drop" in {p.kind for p in eff.parts} and "build" in {p.kind for p in eff.parts}


def test_view_is_pure(stored):
    ov = AnalysisOverrides(
        drops_added=[DropRef(t=bar_t(50))], drops_moved=[DropMove(from_t=bar_t(33), to_t=bar_t(35))],
        drops_promoted=[DropRef(t=bar_t(81))], song_splits=[SongCut(t=bar_t(97))],
        names=[NameOverride(target="song", t=10.0, name="Intro")],
        bar_shifts=[BarShift(start=bar_t(70), end=bar_t(80), shift=1)])
    before_s, before_o = stored.model_dump(), ov.model_dump()
    a = effective_analysis(stored, ov)
    b = effective_analysis(stored, ov)
    assert a == b
    assert stored.model_dump() == before_s and ov.model_dump() == before_o
    assert stored.grid.beats[70 * 4].beat_in_bar == 1  # the stored grid is untouched by the shift


# ------------------------------------------------------------------ drops

def test_add_drop_snaps_to_the_downbeat_and_makes_parts(stored):
    ov = apply(stored, EMPTY, {"op": "add_drop", "t": bar_t(97) + 0.3})
    assert ov.drops_added == [DropRef(t=bar_t(97))]
    eff = effective_analysis(stored, ov)
    d = drop_at(eff, bar_t(97))
    assert (d.source, d.visible, d.timed, d.bar, d.beat_unsure) == ("user", True, True, 97, False)
    assert any(p.kind == "drop" and p.start == bar_t(97) for p in eff.parts)
    assert EMPTY == AnalysisOverrides()  # input untouched


def test_added_drop_in_an_unsure_span_is_untimed(stored):
    eff = effective_analysis(stored, apply(stored, EMPTY, {"op": "add_drop", "t": bar_t(42)}))
    d = drop_at(eff, bar_t(42))
    assert d.visible and not d.timed and d.beat_unsure


def test_adding_a_drop_back_brings_it_back_however_often_it_was_removed(stored):
    """Undoing back and forth can leave the same removal twice, or one that names no drop any more: adding a drop
    there used to take one of them away and show nothing."""
    twice = AnalysisOverrides(drops_removed=[DropRef(t=bar_t(33)), DropRef(t=bar_t(33))])
    ov = apply(stored, twice, {"op": "add_drop", "t": bar_t(33)})
    assert ov == EMPTY and drop_at(effective_analysis(stored, ov), bar_t(33)).visible
    gone = AnalysisOverrides(drops_removed=[DropRef(t=bar_t(97))])  # nothing was heard at bar 97
    ov = apply(stored, gone, {"op": "add_drop", "t": bar_t(97)})
    assert ov == AnalysisOverrides(drops_added=[DropRef(t=bar_t(97))])
    assert drop_at(effective_analysis(stored, ov), bar_t(97)).source == "user"
    possible = AnalysisOverrides(drops_removed=[DropRef(t=bar_t(81))])  # a possible drop: back as a real one
    ov = apply(stored, possible, {"op": "add_drop", "t": bar_t(81)})
    assert drop_at(effective_analysis(stored, ov), bar_t(81)).visible


def test_splitting_a_song_splits_it_whatever_merges_are_left_over(stored):
    for left in ([bar_t(65), bar_t(65)], [bar_t(97)]):
        ov = AnalysisOverrides(song_merges=[SongCut(t=t) for t in left])
        out = apply(stored, ov, {"op": "split_song", "t": left[0]})
        assert out.song_merges == []
        assert left[0] in [s.start for s in effective_analysis(stored, out).songs]


def test_add_drop_where_one_is_or_where_there_is_no_grid_is_invalid(stored):
    with pytest.raises(InvalidOp) as e:
        apply(stored, EMPTY, {"op": "add_drop", "t": bar_t(33) + 0.2})
    assert e.value.index == 0 and "already a drop" in e.value.detail
    with pytest.raises(InvalidOp, match="no downbeat"):
        apply(stored, EMPTY, {"op": "add_drop", "t": stored.duration_s - 1})  # after the last beat
    for t in (-30.0, stored.duration_s + 1):
        with pytest.raises(InvalidOp, match="outside the master"):
            apply(stored, EMPTY, {"op": "add_drop", "t": t})
    with pytest.raises(InvalidOp, match="outside the master"):
        apply(stored, EMPTY, {"op": "shift_bars", "start": 10.0, "end": 1e9, "shift": 1})


def test_adding_on_a_possible_drop_promotes_it(stored):
    ov = apply(stored, EMPTY, {"op": "add_drop", "t": bar_t(81)})
    assert ov.drops_added == [] and ov.drops_promoted == [DropRef(t=bar_t(81))]


def test_remove_auto_drop_and_add_it_back(stored):
    ov = apply(stored, EMPTY, {"op": "remove_drop", "t": bar_t(33) + 0.1})
    assert ov.drops_removed == [DropRef(t=bar_t(33))]
    eff = effective_analysis(stored, ov)
    assert drop_at(eff, bar_t(33)) is None and "drop" not in {p.kind for p in eff.parts}
    ov = apply(stored, ov, {"op": "add_drop", "t": bar_t(33)})
    assert ov == AnalysisOverrides()  # undo, not a second override


def test_remove_user_drop_removes_the_override(stored):
    ov = apply(stored, EMPTY, {"op": "add_drop", "t": bar_t(97)}, {"op": "remove_drop", "t": bar_t(97)})
    assert ov == AnalysisOverrides()
    with pytest.raises(InvalidOp, match="no drop"):
        apply(stored, EMPTY, {"op": "remove_drop", "t": bar_t(100)})


def test_move_drop_timed_only_on_a_confident_downbeat(stored):
    ov = apply(stored, EMPTY, {"op": "move_drop", "t": bar_t(33), "to": bar_t(35) + 0.2})
    assert ov.drops_moved == [DropMove(from_t=bar_t(33), to_t=bar_t(35))]
    d = drop_at(effective_analysis(stored, ov), bar_t(35))
    assert (d.moved, d.timed, d.bar, d.anchor_t) == (True, True, 35, bar_t(33))
    # into the unsure span: untimed
    ov2 = apply(stored, ov, {"op": "move_drop", "t": bar_t(35), "to": bar_t(41)})
    assert ov2.drops_moved == [DropMove(from_t=bar_t(33), to_t=bar_t(41))]  # one override per drop
    d = drop_at(effective_analysis(stored, ov2), bar_t(41))
    assert not d.timed and d.beat_unsure
    # moved back home: no override left
    assert apply(stored, ov2, {"op": "move_drop", "t": bar_t(41), "to": bar_t(33)}) == AnalysisOverrides()


def test_move_drop_contested_and_clash(stored):
    d = drop_at(effective_analysis(stored, apply(stored, EMPTY, {"op": "move_drop", "t": bar_t(33), "to": bar_t(61)})),
                bar_t(61))
    assert d.timed and d.phase_contested
    ov = apply(stored, EMPTY, {"op": "add_drop", "t": bar_t(97)})
    with pytest.raises(InvalidOp, match="already a drop"):
        apply(stored, ov, {"op": "move_drop", "t": bar_t(33), "to": bar_t(97)})
    ov = apply(stored, ov, {"op": "move_drop", "t": bar_t(97), "to": bar_t(101)})  # a user drop moves itself
    assert ov.drops_added == [DropRef(t=bar_t(101))] and ov.drops_moved == []


def test_promote_keeps_timed_and_makes_parts(stored):
    ov = apply(stored, EMPTY, {"op": "promote_drop", "t": bar_t(81)})
    assert ov.drops_promoted == [DropRef(t=bar_t(81))]
    eff = effective_analysis(stored, ov)
    d = drop_at(eff, bar_t(81))
    assert (d.visible, d.promoted, d.timed) == (True, True, False)  # untimed stays untimed
    assert any(p.kind == "drop" and p.start == bar_t(81) for p in eff.parts)
    assert apply(stored, EMPTY, {"op": "promote_drop", "t": bar_t(33)}) == AnalysisOverrides()  # already shown
    # removing a promoted drop drops the promote override with it
    ov = apply(stored, ov, {"op": "remove_drop", "t": bar_t(81)})
    assert ov.drops_promoted == [] and ov.drops_removed == [DropRef(t=bar_t(81))]


# ------------------------------------------------------------------ songs and names

def test_split_and_merge_songs(stored):
    ov = apply(stored, EMPTY, {"op": "split_song", "t": bar_t(97) + 0.4})
    assert ov.song_splits == [SongCut(t=bar_t(97))]
    eff = effective_analysis(stored, ov)
    assert [(s.id, s.start) for s in eff.songs] == [("s1", 0.0), ("s2", bar_t(65)), ("s3", bar_t(97))]
    assert {p.song_id for p in eff.parts} == {"s1", "s2", "s3"}
    assert apply(stored, ov, {"op": "merge_songs", "t": bar_t(97)}) == AnalysisOverrides()  # undo the split
    ov = apply(stored, EMPTY, {"op": "merge_songs", "t": bar_t(65) - 0.5})
    assert ov.song_merges == [SongCut(t=bar_t(65))]
    assert [s.start for s in effective_analysis(stored, ov).songs] == [0.0]
    assert apply(stored, ov, {"op": "split_song", "t": bar_t(65)}) == AnalysisOverrides()  # undo the merge
    with pytest.raises(InvalidOp, match="no song boundary"):
        apply(stored, EMPTY, {"op": "merge_songs", "t": bar_t(20)})
    with pytest.raises(InvalidOp, match="not inside a song"):
        apply(stored, EMPTY, {"op": "split_song", "t": bar_t(65)})


def test_rename_song_and_part(stored):
    ov = apply(stored, EMPTY, {"op": "rename_song", "t": 5.0, "name": " Opener "},
               {"op": "rename_part", "t": bar_t(34), "name": "Big one"})
    eff = effective_analysis(stored, ov)
    assert eff.songs[0].name == "Opener" and eff.songs[1].name is None
    part = next(p for p in eff.parts if p.start <= bar_t(34) < p.end)
    assert part.kind == "drop" and part.name == "Big one"
    ov = apply(stored, ov, {"op": "rename_song", "t": 50.0, "name": "Renamed"})
    assert [n.name for n in ov.names if n.target == "song"] == ["Renamed"]  # replaces, never stacks
    ov = apply(stored, ov, {"op": "rename_song", "t": 1.0, "name": ""})
    assert [n.target for n in ov.names] == ["part"]  # an empty name clears it
    with pytest.raises(InvalidOp, match="no part"):
        apply(stored, EMPTY, {"op": "rename_part", "t": stored.duration_s - 1, "name": "x"})
    with pytest.raises(InvalidOp, match="longer than"):
        apply(stored, EMPTY, {"op": "rename_song", "t": 1.0, "name": "x" * 81})


# ------------------------------------------------------------------ bar shifts

def test_shift_bars_moves_bar_lines_and_resolves_contested(stored):
    ov = apply(stored, EMPTY, {"op": "shift_bars", "start": bar_t(58) + 0.05, "end": bar_t(66), "shift": 1})
    assert ov.bar_shifts == [BarShift(start=bar_t(58), end=bar_t(66), shift=1)]
    g = effective_analysis(stored, ov).grid
    by_t = {b.t: b for b in g.beats}
    assert by_t[bar_t(58)].beat_in_bar == 4 and by_t[round(bar_t(58) + P, 4)].beat_in_bar == 1  # beat 1 one beat later
    assert by_t[bar_t(66)].beat_in_bar == 1  # outside the range: unchanged
    bar57 = [b for b in g.beats if b.bar == by_t[bar_t(57)].bar]
    assert len(bar57) == 5  # the bar before the shift grows by a beat; the last shifted one shrinks
    assert g.contested == []  # 60-64 was inside the shifted range
    downs = [b.t for b in g.beats if b.beat_in_bar == 1]
    assert [t for t, _ in g.tempo] == downs and [b.bar for b in g.beats if b.beat_in_bar == 1] == list(range(1, len(downs) + 1))
    # the same shift the other way undoes it
    assert apply(stored, ov, {"op": "shift_bars", "start": bar_t(58), "end": bar_t(66), "shift": -1}) == AnalysisOverrides()
    with pytest.raises(InvalidOp, match="end > start"):
        apply(stored, EMPTY, {"op": "shift_bars", "start": 10.0, "end": 10.0, "shift": 1})


def test_ops_are_all_or_nothing_and_reset(stored):
    with pytest.raises(InvalidOp) as e:
        apply(stored, EMPTY, {"op": "add_drop", "t": bar_t(97)}, {"op": "remove_drop", "t": bar_t(120)})
    assert e.value.index == 1
    ov = apply(stored, EMPTY, {"op": "add_drop", "t": bar_t(97)}, {"op": "split_song", "t": bar_t(97)})
    assert apply(stored, ov, {"op": "reset"}) == AnalysisOverrides()


def test_op_schema():
    assert isinstance(ops({"op": "reset"})[0], Reset)
    kinds = [AddDrop, RemoveDrop, MoveDrop, PromoteDrop, SplitSong, MergeSongs, RenameSong, RenamePart, ShiftBars]
    assert len(kinds) == 9
    for bad in ({"op": "explode"}, {"op": "add_drop"}, {"op": "shift_bars", "start": 1, "end": 2, "shift": 2},
                {"op": "add_drop", "t": 1, "extra": 1}):
        with pytest.raises(ValueError):
            ops(bad)
    with pytest.raises(ValueError):
        OpsBody.model_validate({"ops": []})


# ------------------------------------------------------------------ re-analysis

def test_overrides_survive_reanalysis_and_resnap_to_the_new_grid(stored):
    ov = apply(stored, EMPTY,
               {"op": "move_drop", "t": bar_t(33), "to": bar_t(36)},
               {"op": "promote_drop", "t": bar_t(81)},
               {"op": "add_drop", "t": bar_t(100)},
               {"op": "split_song", "t": bar_t(97)},
               {"op": "rename_song", "t": 5.0, "name": "Opener"})
    # a re-analysis: grid 23 ms later, the drop found 30 ms later, the possible drop gone
    new = make_stored(offset=0.023, drops=[
        Drop(id="d1", t=bar_t(33, 0.053), bar=33, confidence="high", kind="full", absence_bars=8)])
    eff = effective_analysis(new, ov)
    moved = drop_at(eff, bar_t(36, 0.023), tol=1e-6)
    assert moved is not None and moved.moved and moved.anchor_t == bar_t(33, 0.053)  # re-snapped
    user = drop_at(eff, bar_t(100, 0.023), tol=1e-6)
    assert user is not None and user.source == "user" and user.timed
    assert [s.start for s in eff.songs] == [0.023, bar_t(65, 0.023), bar_t(97, 0.023)]
    assert eff.songs[0].name == "Opener"
    flags = {k: [e["orphaned"] for e in v] for k, v in eff.overrides.items() if v}
    assert flags == {"drops_moved": [False], "drops_promoted": [True], "drops_added": [False],
                     "song_splits": [False], "names": [False]}
    assert eff.overrides["drops_promoted"][0]["t"] == bar_t(81)  # kept, just without effect


def test_override_whose_target_is_gone_is_orphaned_not_dropped(stored):
    ov = apply(stored, EMPTY, {"op": "add_drop", "t": bar_t(120)}, {"op": "remove_drop", "t": bar_t(33)},
               {"op": "shift_bars", "start": bar_t(110), "end": bar_t(115), "shift": -1},
               {"op": "rename_part", "t": bar_t(121), "name": "Outro"})
    short = make_stored(bars=96, song_bounds=(65,), drops=[])  # shorter set, no drops found
    eff = effective_analysis(short, ov)
    assert {k: [e["orphaned"] for e in v] for k, v in eff.overrides.items() if v} == {
        "drops_added": [True], "drops_removed": [True], "bar_shifts": [True], "names": [True]}
    assert eff.drops == [] and eff.grid == short.grid


def test_reanalysis_drop_where_the_user_added_one_is_not_doubled(stored):
    ov = apply(stored, EMPTY, {"op": "add_drop", "t": bar_t(97)})
    new = make_stored(drops=[Drop(id="d1", t=bar_t(97), bar=97, confidence="high", kind="full")])
    eff = effective_analysis(new, ov)
    assert [(d.t, d.source) for d in eff.drops] == [(bar_t(97), "user")]


# ------------------------------------------------------------------ fix round 1

def test_move_drop_onto_a_possible_drop_is_invalid(stored):
    with pytest.raises(InvalidOp, match="already a drop"):
        apply(stored, EMPTY, {"op": "move_drop", "t": bar_t(33), "to": bar_t(81)})


def test_ops_reject_nan_inf_and_more_than_100_ops():
    for bad in (float("nan"), float("inf"), float("-inf")):
        with pytest.raises(ValueError):
            ops({"op": "add_drop", "t": bad})
        with pytest.raises(ValueError):
            ops({"op": "shift_bars", "start": 0.0, "end": bad, "shift": 1})
    assert len(ops(*[{"op": "reset"}] * 100)) == 100
    with pytest.raises(ValueError):
        ops(*[{"op": "reset"}] * 101)


def _shifted(stored, start_bar, end_bar, shift=1):
    ov = AnalysisOverrides(bar_shifts=[BarShift(start=bar_t(start_bar), end=bar_t(end_bar), shift=shift)])
    return effective_analysis(stored, ov)


def test_shift_flags_analysed_drops_off_the_effective_downbeat(stored):
    eff = _shifted(stored, 30, 40)  # the visible drop at bar 33 is now on beat 4
    d = drop_at(eff, bar_t(33))
    assert d.off_downbeat and not d.timed
    other = drop_at(eff, bar_t(81))  # outside the range: unchanged
    assert not other.off_downbeat
    plain = drop_at(effective_analysis(stored, EMPTY), bar_t(33))
    assert not plain.off_downbeat and plain.timed
    # a user-moved drop lands on an effective downbeat, so it is never off one
    ov = AnalysisOverrides(bar_shifts=[BarShift(start=bar_t(30), end=bar_t(40), shift=1)],
                           drops_moved=[DropMove(from_t=bar_t(33), to_t=bar_t(35) + P)])
    m = drop_at(effective_analysis(stored, ov), round(bar_t(35) + P, 4))
    assert m is not None and not m.off_downbeat and m.timed


def test_shift_snaps_part_boundaries_to_effective_downbeats(stored):
    eff = _shifted(stored, 30, 40)
    downs = {b.t for b in eff.grid.beats if b.beat_in_bar == 1}
    inner = [p.start for p in eff.parts[1:]] + [p.end for p in eff.parts[:-1]]
    assert all(t in downs for t in inner), sorted(set(inner) - downs)
    assert all(a.end == b.start for a, b in zip(eff.parts, eff.parts[1:]))  # still contiguous
    assert all(p.end > p.start for p in eff.parts)
    assert eff.parts[0].start == stored.parts[0].start and eff.parts[-1].end == stored.parts[-1].end
    d = next(p for p in eff.parts if p.kind == "drop")
    assert d.start == round(bar_t(33) + P, 4)  # the build -> drop line moved with the bar line


def test_shift_renumbers_energy_with_the_effective_bars(stored):
    assert effective_analysis(stored, EMPTY).energy == stored.energy
    # one beat (bar 30's beat 2) becomes a downbeat: one more bar from there on
    ov = AnalysisOverrides(bar_shifts=[BarShift(start=round(bar_t(30) + P, 4), end=round(bar_t(30) + 2 * P, 4), shift=1)])
    eff = effective_analysis(stored, ov)
    downs = [b for b in eff.grid.beats if b.beat_in_bar == 1 and b.bar >= 1]
    assert len(downs) == BARS + 1
    assert [bar for bar, _ in eff.energy] == [b.bar for b in downs]
    by_bar, old = dict(eff.energy), dict(stored.energy)
    assert by_bar[34] == old[33] and by_bar[29] == old[29]  # values follow the music, not the old numbers
    assert by_bar[33] == old[32] == 0.1


# ------------------------------------------------------------------ Task 9: restore, confirm_bars, confirm_drop

def test_restore_replaces_all_overrides_with_the_snapshot(stored):
    ov = apply(stored, EMPTY, {"op": "add_drop", "t": bar_t(97)}, {"op": "split_song", "t": bar_t(97)})
    snap = {"names": [{"target": "song", "t": 5.0, "name": "Opener"}],
            "drops_moved": [{"from_t": bar_t(33), "to_t": bar_t(35), "orphaned": False}]}  # GET shape is fine
    out = apply(stored, ov, {"op": "restore", "overrides": snap})
    assert out == AnalysisOverrides(names=[NameOverride(target="song", t=5.0, name="Opener")],
                                    drops_moved=[DropMove(from_t=bar_t(33), to_t=bar_t(35))])
    assert apply(stored, ov, {"op": "restore", "overrides": {}}) == AnalysisOverrides()  # reset
    # a restore can be followed by more ops in the same PATCH, all or nothing
    out = apply(stored, ov, {"op": "restore", "overrides": {}}, {"op": "add_drop", "t": bar_t(101)})
    assert out.drops_added == [DropRef(t=bar_t(101))]
    with pytest.raises(InvalidOp) as e:
        apply(stored, ov, {"op": "restore", "overrides": {}}, {"op": "remove_drop", "t": bar_t(120)})
    assert e.value.index == 1


def test_restore_is_validated_like_overrides(stored):
    for bad, needle in [
        ({"drops_added": [{"t": -1.0}]}, "outside the master"),
        ({"drops_moved": [{"from_t": 1.0, "to_t": 1e9}]}, "outside the master"),
        ({"names": [{"target": "song", "t": 1.0, "name": "x" * 81}]}, "longer than"),
        ({"names": [{"target": "song", "t": 1.0, "name": "  "}]}, "empty name"),
        ({"bar_shifts": [{"start": 5.0, "end": 5.0, "shift": 1}]}, "end > start"),
        ({"bars_confirmed": [{"start": 9.0, "end": 2.0}]}, "end > start"),
        ({"drops_added": [{"t": 1.0}] * 1001}, "too many"),
    ]:
        with pytest.raises(InvalidOp, match=needle):
            apply(stored, EMPTY, {"op": "restore", "overrides": bad})
    for bad in ({"drops_added": [{"t": float("nan")}]}, {"explode": []}, {"bar_shifts": [{"start": 1, "end": 2, "shift": 2}]},
                {"names": [{"target": "drop", "t": 1.0, "name": "x"}]}):
        with pytest.raises(ValueError):
            ops({"op": "restore", "overrides": bad})


def test_confirm_bars_clears_contested_without_shifting(stored):
    before = effective_analysis(stored, EMPTY)
    ov = apply(stored, EMPTY, {"op": "confirm_bars", "start": bar_t(60) + 0.05, "end": bar_t(64)})
    assert [(r.start, r.end) for r in ov.bars_confirmed] == [(bar_t(60), bar_t(64))]
    eff = effective_analysis(stored, ov)
    assert eff.grid.contested == []
    assert [(b.t, b.bar, b.beat_in_bar) for b in eff.grid.beats] == [(b.t, b.bar, b.beat_in_bar) for b in before.grid.beats]
    assert eff.overrides["bars_confirmed"][0]["orphaned"] is False
    # confirming again is no stretch to confirm; outside any stretch is invalid too
    with pytest.raises(InvalidOp, match="no bar start unsure"):
        apply(stored, ov, {"op": "confirm_bars", "start": bar_t(60), "end": bar_t(64)})
    with pytest.raises(InvalidOp, match="no bar start unsure"):
        apply(stored, EMPTY, {"op": "confirm_bars", "start": bar_t(10), "end": bar_t(12)})
    with pytest.raises(InvalidOp, match="end > start"):
        apply(stored, EMPTY, {"op": "confirm_bars", "start": bar_t(62), "end": bar_t(61)})
    # part of a stretch: only that part stops being contested
    eff = effective_analysis(stored, apply(stored, EMPTY, {"op": "confirm_bars", "start": bar_t(60), "end": bar_t(62)}))
    assert eff.grid.contested == [(bar_t(62), bar_t(64))]
    # reset clears it like every other override
    assert apply(stored, ov, {"op": "reset"}) == AnalysisOverrides()


def test_a_checked_stretch_leaves_no_sliver_to_check(stored):
    """Stretches are stored to the millisecond, beats aren't: a real one's answer left 0.5 ms "0 bars" stretches."""
    a, b = bar_t(60) - 0.0004, bar_t(64) + 0.0004
    stored.grid.contested = [(a, b)]
    for op in ({"op": "confirm_bars", "start": a, "end": b}, {"op": "shift_bars", "start": a, "end": b, "shift": 1}):
        assert effective_analysis(stored, apply(stored, EMPTY, op)).grid.contested == []


def test_confirm_bars_clears_the_contested_flag_of_drops_inside(stored):
    contested = Drop(id="d1", t=bar_t(61), bar=61, confidence="medium", kind="full", phase_contested=True, timed=False)
    s = make_stored(drops=[contested])
    ov = apply(s, EMPTY, {"op": "promote_drop", "t": bar_t(61)})
    d = drop_at(effective_analysis(s, ov), bar_t(61))
    assert d.phase_contested and not d.timed
    ov = apply(s, ov, {"op": "confirm_bars", "start": bar_t(60), "end": bar_t(64)})
    d = drop_at(effective_analysis(s, ov), bar_t(61))
    assert not d.phase_contested and d.timed  # on a confident, now confirmed bar line


def test_confirm_bars_survives_reanalysis_and_orphans_without_a_stretch(stored):
    ov = apply(stored, EMPTY, {"op": "confirm_bars", "start": bar_t(60), "end": bar_t(64)})
    eff = effective_analysis(make_stored(offset=0.023), ov)  # a slightly later grid, same stretch
    assert eff.grid.contested == [] and eff.overrides["bars_confirmed"][0]["orphaned"] is False
    eff = effective_analysis(make_stored(contested_bars=(100, 104)), ov)  # the stretch moved elsewhere
    assert eff.grid.contested == [(bar_t(100), bar_t(104))]
    assert eff.overrides["bars_confirmed"][0]["orphaned"] is True


def test_confirm_drop_makes_a_drop_needing_a_check_timed(stored):
    ov = apply(stored, EMPTY, {"op": "promote_drop", "t": bar_t(81)})
    assert not drop_at(effective_analysis(stored, ov), bar_t(81)).timed
    ov = apply(stored, ov, {"op": "confirm_drop", "t": bar_t(81) + 0.1})
    assert ov.drops_confirmed == [DropRef(t=bar_t(81))]
    d = drop_at(effective_analysis(stored, ov), bar_t(81))
    assert (d.timed, d.beat_unsure, d.phase_contested, d.confirmed) == (True, False, False, True)
    assert apply(stored, ov, {"op": "confirm_drop", "t": bar_t(81)}) == ov  # already confirmed: no second entry
    # a drop moved into the unsure span and confirmed
    ov = apply(stored, EMPTY, {"op": "move_drop", "t": bar_t(33), "to": bar_t(41)}, {"op": "confirm_drop", "t": bar_t(41)})
    d = drop_at(effective_analysis(stored, ov), bar_t(41))
    assert d.timed and d.confirmed
    assert d.beat_unsure  # kept: Phase 2b still places the cut on the kick there (R12)
    # moving or removing a confirmed drop forgets the confirmation
    assert apply(stored, ov, {"op": "move_drop", "t": bar_t(41), "to": bar_t(36)}).drops_confirmed == []
    assert apply(stored, ov, {"op": "remove_drop", "t": bar_t(41)}).drops_confirmed == []
    with pytest.raises(InvalidOp, match="no drop"):
        apply(stored, EMPTY, {"op": "confirm_drop", "t": bar_t(100)})



def test_song_boundary_inside_a_bar_shift_resnaps_to_an_effective_downbeat(stored):
    # the analysed boundary at bar 65 sits inside the shifted range
    ov = apply(stored, EMPTY, {"op": "shift_bars", "start": bar_t(58), "end": bar_t(66), "shift": 1})
    eff = effective_analysis(stored, ov)
    downs = {b.t for b in eff.grid.beats if b.beat_in_bar == 1}
    assert eff.songs[1].start in downs
    assert eff.songs[0].end == eff.songs[1].start
    assert abs(eff.songs[1].start - bar_t(65)) < BAR / 2  # the nearest one
    # a boundary outside any shift stays where it was
    eff = effective_analysis(make_stored(song_bounds=(90,)), ov)
    assert eff.songs[1].start == bar_t(90)


def test_confirm_drop_keeps_the_contested_flag_and_sets_only_confirmed_and_timed():
    s = make_stored(contested_bars=(80, 84), drops=[
        Drop(id="d2", t=bar_t(81), bar=81, confidence="medium", kind="bass_only", timed=False, phase_contested=True)])
    ov = apply(s, EMPTY, {"op": "promote_drop", "t": bar_t(81)})
    before = drop_at(effective_analysis(s, ov), bar_t(81))
    assert before.phase_contested and not before.confirmed
    d = drop_at(effective_analysis(s, apply(s, ov, {"op": "confirm_drop", "t": bar_t(81)})), bar_t(81))
    assert d.confirmed and d.timed and d.phase_contested
    assert d.beat_unsure == before.beat_unsure


def test_confirm_drop_survives_reanalysis_and_orphans(stored):
    ov = apply(stored, EMPTY, {"op": "promote_drop", "t": bar_t(81)}, {"op": "confirm_drop", "t": bar_t(81)})
    new = make_stored(offset=0.023, drops=[
        Drop(id="d2", t=bar_t(81, 0.03), bar=81, confidence="medium", kind="bass_only", timed=False)])
    d = drop_at(effective_analysis(new, ov), bar_t(81, 0.03), tol=1e-6)
    assert d.visible and d.timed and d.confirmed
    eff = effective_analysis(make_stored(drops=[]), ov)
    assert eff.overrides["drops_confirmed"][0]["orphaned"] is True


# ------------------------------------------------------------------ Task 9 fix round 1

def test_a_bar_shift_over_a_confirmed_range_does_not_orphan_the_confirm(stored):
    ov = apply(stored, EMPTY, {"op": "confirm_bars", "start": bar_t(60), "end": bar_t(64)})
    ov = apply(stored, ov, {"op": "shift_bars", "start": bar_t(58), "end": bar_t(66), "shift": 1})
    eff = effective_analysis(stored, ov)
    assert eff.grid.contested == []
    assert [e["orphaned"] for e in eff.overrides["bars_confirmed"]] == [False]
    assert [e["orphaned"] for e in eff.overrides["bar_shifts"]] == [False]


def test_confirm_drop_records_a_sure_drop_too(stored):
    # Phase 4a Drops: "Yes, it's right" confirms every found drop, not only the unsure ones
    d0 = drop_at(effective_analysis(stored, EMPTY), bar_t(33))
    assert d0.timed and not d0.beat_unsure and not d0.phase_contested and not d0.confirmed
    ov = apply(stored, EMPTY, {"op": "confirm_drop", "t": bar_t(33)})
    assert ov.drops_confirmed == [DropRef(t=bar_t(33))]
    d = drop_at(effective_analysis(stored, ov), bar_t(33))
    assert d.confirmed and d.timed
    assert apply(stored, ov, {"op": "confirm_drop", "t": bar_t(33)}) == ov  # already confirmed: no second entry


def test_confirm_drop_off_the_bar_line_is_refused(stored):
    ov = AnalysisOverrides(bar_shifts=[BarShift(start=bar_t(30), end=bar_t(40), shift=1)])
    with pytest.raises(InvalidOp, match="off the bar line"):
        apply(stored, ov, {"op": "confirm_drop", "t": bar_t(33)})


# ------------------------------------------------------------------ Phase 4a: not a drop, missed drops

def test_dismiss_possible_marks_it_and_restore_undoes(stored):
    before = effective_analysis(stored, EMPTY)
    assert all(d.dismissed is False for d in before.drops)
    ov = apply(stored, EMPTY, {"op": "dismiss_possible", "t": bar_t(81) + 0.1})
    assert ov.drops_dismissed == [DropRef(t=bar_t(81))]
    eff = effective_analysis(stored, ov)
    d = drop_at(eff, bar_t(81))
    assert d is not None and d.dismissed and not d.visible  # still a possible drop, not removed
    assert [x.t for x in eff.drops] == [x.t for x in before.drops]
    assert eff.overrides["drops_dismissed"] == [{"t": bar_t(81), "orphaned": False}]
    assert apply(stored, ov, {"op": "dismiss_possible", "t": bar_t(81)}) == ov  # twice = once
    undone = apply(stored, ov, {"op": "restore", "overrides": before.overrides})
    assert undone == EMPTY and not drop_at(effective_analysis(stored, undone), bar_t(81)).dismissed


def test_dismiss_only_a_possible_drop(stored):
    with pytest.raises(InvalidOp, match="not a possible drop"):
        apply(stored, EMPTY, {"op": "dismiss_possible", "t": bar_t(33)})
    with pytest.raises(InvalidOp, match="no drop"):
        apply(stored, EMPTY, {"op": "dismiss_possible", "t": bar_t(100)})


def test_dismissal_survives_reanalysis_at_the_same_time(stored):
    ov = apply(stored, EMPTY, {"op": "dismiss_possible", "t": bar_t(81)})
    new = make_stored(offset=0.023, drops=[
        Drop(id="d1", t=bar_t(33, 0.023), bar=33, confidence="high", kind="full", absence_bars=8),
        Drop(id="d2", t=bar_t(81, 0.04), bar=81, confidence="medium", kind="bass_only", timed=False)])
    new = new.model_copy(update={"stamp": new.stamp.model_copy(update={"master_mtime_ns": 2})})
    eff = effective_analysis(new, ov)
    assert drop_at(eff, bar_t(81, 0.04)).dismissed
    gone = effective_analysis(make_stored(drops=[]), ov)  # no possible drop there any more
    assert gone.overrides["drops_dismissed"][0]["orphaned"] is True


def test_promoting_or_adding_a_dismissed_drop_clears_the_dismissal(stored):
    ov = apply(stored, EMPTY, {"op": "dismiss_possible", "t": bar_t(81)})
    for op in ("promote_drop", "add_drop"):
        out = apply(stored, ov, {"op": op, "t": bar_t(81)})
        assert out.drops_dismissed == [] and out.drops_promoted == [DropRef(t=bar_t(81))]
        d = drop_at(effective_analysis(stored, out), bar_t(81))
        assert d.visible and not d.dismissed
    removed = apply(stored, ov, {"op": "remove_drop", "t": bar_t(81)})
    assert removed.drops_dismissed == [] and removed.drops_removed == [DropRef(t=bar_t(81))]


def _bass_jump(at: int, bars: int = BARS, quiet=0.2, loud=0.85) -> StoredAnalysis:
    """make_stored with the low band quiet for the 8 bars before `at` and loud from `at` on (for 12 bars)."""
    s = make_stored(bars=bars)
    feats = [f.model_copy(update={"low": quiet if at - 8 <= f.bar < at else (loud if at <= f.bar < at + 12 else f.low)})
             for f in s.features]
    return s.model_copy(update={"features": feats})


def test_missed_drop_where_the_bass_comes_back_away_from_drops():
    eff = effective_analysis(_bass_jump(105), EMPTY)
    assert [(m.t, m.bar, m.song_id) for m in eff.missed] == [(bar_t(105), 105, "s2")]
    assert effective_analysis(make_stored(), EMPTY).missed == []  # the bar-33 jump is a drop


def test_no_missed_drop_within_8_bars_of_a_drop_or_possible_drop():
    s = _bass_jump(105)
    ov = apply(s, EMPTY, {"op": "add_drop", "t": bar_t(112)})
    assert effective_analysis(s, ov).missed == []
    near_possible = _bass_jump(88)  # 7 bars after the possible drop at bar 81
    assert effective_analysis(near_possible, EMPTY).missed == []


def test_missed_needs_the_bass_to_stay_up_4_bars():
    s = _bass_jump(105)
    feats = [f.model_copy(update={"low": 0.2}) if f.bar >= 107 else f for f in s.features]
    assert effective_analysis(s.model_copy(update={"features": feats}), EMPTY).missed == []


def test_missed_is_empty_without_stored_features():
    s = _bass_jump(105).model_copy(update={"features": []})
    assert effective_analysis(s, EMPTY).missed == []


def test_missed_does_not_re_suggest_a_removed_drop(stored):
    ov = apply(stored, EMPTY, {"op": "remove_drop", "t": bar_t(33)})
    assert effective_analysis(stored, ov).missed == []  # the bar-33 bass jump was just rejected


def test_missed_clearance_boundary_is_8_bars():
    s = _bass_jump(105)
    at8 = apply(s, EMPTY, {"op": "add_drop", "t": bar_t(113)})
    assert effective_analysis(s, at8).missed == []
    at9 = apply(s, EMPTY, {"op": "add_drop", "t": bar_t(114)})
    assert [m.bar for m in effective_analysis(s, at9).missed] == [105]


# ------------------------------------------------------------------ possible song changes (3.0)

def with_maybes(*ts):
    return make_stored().model_copy(update={"song_maybes": list(ts)})


def test_song_maybes_snap_to_downbeats_and_hide_near_a_song_start():
    s = with_maybes(bar_t(97) + 0.1, bar_t(65) + 0.5, bar_t(20), bar_t(69))
    eff = effective_analysis(s, EMPTY)
    # the one within a bar of song 2's start (bar 65) is that song: hidden
    assert eff.song_maybes == [bar_t(97), bar_t(20), bar_t(69)]
    assert effective_analysis(make_stored(), EMPTY).song_maybes == []
    # an accepted one (split there) is a song start: hidden
    ov = apply(s, EMPTY, {"op": "split_song", "t": bar_t(97)})
    assert effective_analysis(s, ov).song_maybes == [bar_t(20), bar_t(69)]


def test_dismiss_song_maybe_hides_it_and_is_idempotent():
    s = with_maybes(bar_t(97), bar_t(20))
    ov = apply(s, EMPTY, {"op": "dismiss_song_maybe", "t": bar_t(97) + 0.5})
    assert ov.song_maybes_dismissed == [SongCut(t=bar_t(97))]  # by the analysed time
    eff = effective_analysis(s, ov)
    assert eff.song_maybes == [bar_t(20)]
    assert [e["orphaned"] for e in eff.overrides["song_maybes_dismissed"]] == [False]
    assert apply(s, ov, {"op": "dismiss_song_maybe", "t": bar_t(97)}) == ov
    with pytest.raises(InvalidOp, match="no possible song change"):
        apply(s, EMPTY, {"op": "dismiss_song_maybe", "t": bar_t(50)})
    # a re-analysis without it: the dismissal is kept but orphaned
    again = with_maybes(bar_t(20))
    eff = effective_analysis(again, ov)
    assert eff.song_maybes == [bar_t(20)]
    assert [e["orphaned"] for e in eff.overrides["song_maybes_dismissed"]] == [True]
    # reset clears it
    assert apply(s, ov, {"op": "reset"}).song_maybes_dismissed == []


def test_an_analysis_before_3_0_has_no_song_maybes_and_scores_drops():
    d = json.loads(make_stored().model_dump_json())
    d.pop("song_maybes")
    for x in d["drops"]:
        x.pop("score")
    old = StoredAnalysis.model_validate(d)
    assert old.song_maybes == [] and all(x.score == 0.0 for x in old.drops)
    eff = effective_analysis(old, AnalysisOverrides.model_validate({}))
    assert eff.song_maybes == []
    ov = apply(old, EMPTY, {"op": "add_drop", "t": bar_t(97)})
    assert next(x for x in effective_analysis(old, ov).drops if x.source == "user").score == 1.0


def test_a_song_boundary_near_a_shown_drop_moves_to_its_build_and_a_merge_follows_it():
    # boundary at bar 65; a drop at bar 70 with an 8-bar build: the song starts at bar 62 (the build start)
    st = make_stored(drops=[Drop(id="d1", t=bar_t(70), bar=70, confidence="high", kind="full", absence_bars=8)])
    eff = effective_analysis(st, EMPTY)
    assert [s.start for s in eff.songs] == [0.0, bar_t(62)]
    # a merge saved where the boundary was analysed, and one saved where it is shown, both still merge
    for t in (bar_t(65), bar_t(62)):
        ov = AnalysisOverrides(song_merges=[SongCut(t=t)])
        e = effective_analysis(st, ov)
        assert [s.start for s in e.songs] == [0.0]
        assert e.overrides["song_merges"][0]["orphaned"] is False


def _three_parts(shift: float = 0.0):
    from boothsync.analysis.effective import EffectivePart
    a, b = bar_t(17) + shift, bar_t(33) + shift
    return [EffectivePart(id="p1", kind="groove", start=0.0, end=a), EffectivePart(id="p2", kind="build", start=a, end=b),
            EffectivePart(id="p3", kind="drop", start=b, end=bar_t(49))]


def test_a_moved_section_edge_still_applies_when_the_parts_regenerate_a_beat_or_two_off():
    """A drop edit elsewhere can regenerate the parts and shift the analysed edge; the user's move stays."""
    from boothsync.analysis.effective import apply_part_edits
    from boothsync.project.models import PartEdit
    g = make_stored().grid
    edit = PartEdit(op="move_edge", t=bar_t(17), to=bar_t(15))
    flags = [False]
    out = apply_part_edits(_three_parts(shift=3 * P), [edit], g, [], flags)  # the edge is now 3 beats later
    assert flags == [False] and abs(out[1].start - bar_t(15)) < 1e-3


def test_a_section_split_next_to_an_edge_already_there_is_done_not_orphaned():
    """A song split a beat from a section split puts an edge there: the section split is already done."""
    from boothsync.analysis.effective import apply_part_edits
    from boothsync.project.models import PartEdit
    g = make_stored().grid
    flags = [False]
    out = apply_part_edits(_three_parts(), [PartEdit(op="split", t=bar_t(17) - P, kind="drop")], g, [], flags)
    assert flags == [False] and len(out) == 3


def test_saying_no_to_a_bass_jump_keeps_it_off_the_suggestions_and_undo_brings_it_back():
    from boothsync.analysis.effective import DismissMissed
    s = _bass_jump(105)
    ov = apply_ops(s, EMPTY, [DismissMissed(op="dismiss_missed", t=bar_t(105) + 0.3)])
    eff = effective_analysis(s, ov)
    assert eff.missed == [] and eff.overrides["missed_dismissed"] == [{"t": bar_t(105), "orphaned": False}]
    assert [m.t for m in effective_analysis(s, EMPTY).missed] == [bar_t(105)]  # restoring the overrides
    with pytest.raises(InvalidOp):
        apply_ops(s, EMPTY, [DismissMissed(op="dismiss_missed", t=bar_t(60))])  # no bass jump there


def test_no_on_a_possible_drop_a_track_file_passed_over_is_kept():
    """A file-dismissed possible drop reads dismissed already: the user's own no still has to be stored,
    or it keeps coming back as a suggestion."""
    from boothsync.analysis.effective import DismissPossible
    from boothsync.project.models import Track, Tracklist
    s = make_stored(song_bounds=())  # a possible drop at bar 81
    tl = Tracklist(tracks=[Track(title="Only", found_t=0.0, found_end=bar_t(120), found_by="file", drops=[bar_t(34)])])
    passed = next(d for d in effective_analysis(s, EMPTY, tl).drops if not d.visible)
    assert passed.dismissed and passed.from_file  # a suggestion: the file has no drop there
    ov = apply_ops(s, EMPTY, [DismissPossible(op="dismiss_possible", t=passed.t)], tl)
    said_no = next(d for d in effective_analysis(s, ov, tl).drops if not d.visible)
    assert said_no.dismissed and not said_no.from_file and len(ov.drops_dismissed) == 1
