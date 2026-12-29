"""Clip bank (pure): drop spans, snapping, names and views."""
from __future__ import annotations

from datetime import datetime, timezone

import pytest

from boothsync.analysis.builds import BuildInfo
from boothsync.analysis.effective import EffectivePart, effective_analysis
from boothsync.analysis.features import BarFeatures
from boothsync.analysis.grid import Grid, GridBeat
from boothsync.analysis.store import AnalysisStamp, StoredAnalysis, grid_stats
from boothsync.analysis.structure import Drop, Song, parts
from boothsync import clips
from boothsync.clips import InvalidOp, OpsBody, TooShort, apply_ops, clip_views, drop_clip_span, snap_span
from boothsync.edit.models import Shot
from boothsync.project.models import AnalysisOverrides, Clip, DropRef, Framing, NameOverride, Project, framing_for

BPM = 140.0
P = 60 / BPM
BAR = 4 * P
BARS = 120
NOW = datetime(2026, 1, 1, tzinfo=timezone.utc)


def bt(bar: int) -> float:
    return round((bar - 1) * BAR, 4)


def mm(t: float) -> str:
    return f"{int(t // 60)}:{int(t % 60):02d}"


def stored140(drop_bars=(33, 90), bounds=(61,), unsure=None, tail=5.0, ids=("d", "s"),
              bpm=BPM) -> StoredAnalysis:
    """A 140 BPM set of BARS bars from t=0. `unsure` = (first, last+1) beat indexes at confidence 0.3."""
    P, BAR = 60 / bpm, 240 / bpm

    def bt(bar: int) -> float:
        return round((bar - 1) * BAR, 4)

    beats = [GridBeat(t=round(i * P, 4), bar=i // 4 + 1, beat_in_bar=i % 4 + 1,
                      confidence=0.3 if unsure and unsure[0] <= i < unsure[1] else 0.9) for i in range(BARS * 4)]
    grid = Grid(beats=beats, tempo=[(b.t, bpm) for b in beats if b.beat_in_bar == 1])
    feats = [BarFeatures(bar=b, start=bt(b), end=bt(b + 1), kick=.85, bass=.85, low=.85, riser=0.0, vocal=0.0,
                         loudness=.85, other=.85) for b in range(1, BARS + 1)]
    drops = [Drop(id=f"{ids[0]}{n}", t=bt(b), bar=b, confidence="high", kind="full", absence_bars=0)
             for n, b in enumerate(drop_bars, 1)]
    end = round(BARS * BAR, 4)
    edges = [0.0] + [bt(b) for b in bounds] + [end]
    songs = [Song(id=f"{ids[1]}{i + 1}", start=x, end=z, bpm=bpm) for i, (x, z) in enumerate(zip(edges[:-1], edges[1:]))]
    span = (0.0, end)
    return StoredAnalysis(stamp=AnalysisStamp(master_path="/m.wav", master_mtime_ns=1), created_at=NOW,
                          duration_s=end + tail, music_span=span, grid=grid, grid_stats=grid_stats(grid, span),
                          features=feats, energy=[(f.bar, f.low) for f in feats], mix=[], drops=drops, songs=songs,
                          parts=parts(feats, grid, drops, song_list=songs, mix=[]))


@pytest.fixture
def a():
    return effective_analysis(stored140(), AnalysisOverrides())


def ops(*items):
    return OpsBody.model_validate({"ops": list(items)}).ops


def clip(start, end, **kw):
    kw.setdefault("source", "span")
    kw.setdefault("name", "x")
    return Clip(id=kw.pop("id", "aaaaaaaaaaaa"), start=start, end=end, created_at=NOW, **kw)


def shaped(a, *, bar=33, intensity=None, strength=0.0, build_bars=None, low=None, parts=()):
    """`a` with its first drop's reading set, the low end per bar after it (default steady) and its parts."""
    d = a.drops[0].model_copy(update={
        "intensity": intensity, "build": BuildInfo(strength=strength, bars=build_bars)})
    energy = [(b, (low or {}).get(b - bar, 0.9)) for b in range(1, BARS + 1)]
    return a.model_copy(update={"energy": energy, "parts": list(parts)}), d


def test_a_strong_build_is_heard_from_its_start_and_a_weak_one_is_two_bars(a):
    lead = lambda **kw: clips.drop_clip_bars(*shaped(a, intensity=0.8, **kw))[0]  # noqa: E731
    assert lead(strength=0.7, build_bars=6) == 6
    assert lead(strength=0.7, build_bars=16) == 8  # at most
    assert lead(strength=0.5, build_bars=7) == 4  # a fair one: its last phrase
    assert lead(strength=0.2, build_bars=7) == 2
    x, d = shaped(a, intensity=0.8)
    assert clips.drop_clip_bars(x, d.model_copy(update={"build": None}))[0] == 2


def test_a_bigger_drop_stays_longer(a):
    stay = lambda i: clips.drop_clip_bars(*shaped(a, intensity=i))[1]  # noqa: E731
    assert [stay(i) for i in (0.8, 0.65, 0.5, None)] == [16, 12, 8, 16]


def test_a_drop_clip_ends_where_the_low_end_goes_for_good_but_not_at_a_fill(a):
    stay = lambda low: clips.drop_clip_bars(*shaped(a, intensity=0.9, low=low))[1]  # noqa: E731
    assert stay({b: 0.2 for b in range(8, 40)}) == 8
    assert stay({b: 0.2 for b in range(12, 40)}) == 12
    assert stay({b: 0.2 for b in range(8, 12)}) == 16  # it comes back: a fill


def test_a_drop_clip_ends_with_its_drop_section(a):
    part = EffectivePart(id="p", kind="drop", start=bt(33), end=bt(33 + 12))
    assert clips.drop_clip_bars(*shaped(a, intensity=0.9, parts=[part]))[1] == 12
    short = part.model_copy(update={"end": bt(33 + 4)})  # shorter than a phrase: the clip keeps one
    assert clips.drop_clip_bars(*shaped(a, intensity=0.9, parts=[short]))[1] == 16


def test_a_drop_clip_is_15_to_45_seconds_on_downbeats():
    for bpm in (70, 100, 128, 174):
        s = stored140(bpm=bpm)
        x, d = shaped(effective_analysis(s, AnalysisOverrides()), intensity=0.5)
        big = d.model_copy(update={"intensity": 0.9, "build": BuildInfo(strength=0.9, bars=8)})
        downs = {b.t for b in x.grid.beats if b.beat_in_bar == 1}
        for drop in (d, big):
            t0, t1 = drop_clip_span(x, drop)
            assert 15.0 <= t1 - t0 <= 45.5, bpm
            assert t0 in downs and t1 in downs


def test_a_clip_scores_by_its_drop_and_the_best_is_first():
    a = effective_analysis(stored140(), AnalysisOverrides())
    d1, d2 = a.drops
    a = a.model_copy(update={"drops": [
        d1.model_copy(update={"intensity": 0.5, "build": BuildInfo(strength=0.5)}),
        d2.model_copy(update={"intensity": 0.8, "build": BuildInfo(strength=0.6)})]})
    bank = [clip(10, 40, source="drop", name=None, drop_t=d1.t, id="aaaaaaaaaaaa"),
            clip(100, 130, source="drop", name=None, drop_t=d2.t, id="bbbbbbbbbbbb"),
            clip(50, 80, id="cccccccccccc"),
            clip(5, 35, source="drop", name=None, drop_t=3.0, id="dddddddddddd")]  # its drop is gone
    v = {x.id[0]: (x.score, x.rank) for x in clip_views(bank, a)}
    assert v == {"a": (0.5, 2), "b": (0.76, 1), "c": (None, None), "d": (None, None)}
    assert [x.id[0] for x in clip_views(bank, a)] == ["d", "a", "c", "b"]  # still in set order
    assert all(x.rank is None for x in clip_views(bank, None))


def test_drop_span_clamps_to_zero_and_to_duration():
    a = effective_analysis(stored140(drop_bars=(2, 119), bounds=()), AnalysisOverrides())
    early, late = a.drops
    assert drop_clip_span(a, early)[0] == 0.0
    s, e = drop_clip_span(a, late)
    assert e <= a.duration_s and e == pytest.approx(a.grid.beats[-1].t)


def test_a_drop_near_the_end_still_makes_a_clip_of_15_seconds():
    a = effective_analysis(stored140(drop_bars=(33, 119), bpm=174), AnalysisOverrides())
    s, e = drop_clip_span(a, a.drops[-1])
    assert 15.0 <= e - s <= 17.0 and s < a.drops[-1].t < e == a.grid.beats[-1].t


def test_a_drop_clip_keeps_its_drop_when_a_new_analysis_moves_it_a_little(a):
    d = a.drops[0]
    moved = a.model_copy(update={"drops": [d.model_copy(update={"t": d.t + 0.06, "anchor_t": d.t + 0.06}), *a.drops[1:]]})
    c = clip(*drop_clip_span(a, d), source="drop", name=None, drop_t=d.t)
    assert clip_views([c], moved)[0].drop_missing is False
    # ... so adding that drop again finds the clip it has
    cur, added, existing = apply_ops([c], moved, ops({"op": "add_drop", "t": d.t + 0.06}), a.duration_s)
    assert (len(cur), added, existing) == (1, None, c.id)
    away = a.model_copy(update={"drops": [d.model_copy(update={"t": d.t + 2 * P, "anchor_t": d.t + 2 * P})]})
    assert clip_views([c], away)[0].drop_missing is True  # two beats on is another drop


def test_every_drop_makes_one_clip_of_two_drops_on_top_of_each_other(a):
    d1, d2 = a.drops
    twin = d1.model_copy(update={"id": "x", "t": d1.t + 2 * P, "anchor_t": d1.t + 2 * P})
    far = d1.model_copy(update={"id": "y", "t": d1.t + 16 * P, "anchor_t": d1.t + 16 * P})
    for extra, want in ((twin, [d1.t, d2.t]), (far, [d1.t, far.t, d2.t])):
        x = a.model_copy(update={"drops": [d1, extra, d2]})
        cur, _, _ = apply_ops([], x, ops({"op": "add_every_drop"}), a.duration_s)
        assert [c.drop_t for c in cur] == pytest.approx(want)


def test_snap_goes_to_downbeats(a):
    assert snap_span(a, bt(10) + 0.3 * P, bt(20) - 0.2 * P) == (bt(10), bt(20))


def test_snap_skips_unsure_downbeats():
    # bar 10's downbeat (beat 36) is unsure: a start just after it snaps to bar 11's, 3.x beats away
    a = effective_analysis(stored140(unsure=(36, 37)), AnalysisOverrides())
    s, _ = snap_span(a, bt(10) + 0.1 * P, bt(30))
    assert s == bt(11)


def test_snap_leaves_an_end_with_no_downbeat_in_reach():
    b = effective_analysis(stored140(unsure=(0, BARS * 4)), AnalysisOverrides())  # no confident downbeat at all
    assert snap_span(b, 10.123, 30.456) == (10.123, 30.456)


def test_too_short_below_four_beats(a):
    with pytest.raises(TooShort):
        snap_span(a, bt(10), bt(10) + 2 * P)
    with pytest.raises(TooShort):
        snap_span(a, 10.0, 9.0)


def test_add_drop_then_duplicate_returns_existing(a):
    clips, added, existing = apply_ops([], a, ops({"op": "add_drop", "t": a.drops[0].t}), a.duration_s, now=NOW)
    assert added and existing is None and clips[0].name is None and clips[0].source == "drop"
    assert clips[0].drop_t == a.drops[0].t and len(clips[0].id) == 12
    again, added2, existing2 = apply_ops(clips, a, ops({"op": "add_drop", "t": a.drops[0].t + 0.04}), a.duration_s)
    assert added2 is None and existing2 == added and again == clips


def test_add_drop_needs_a_visible_drop(a):
    with pytest.raises(InvalidOp) as e:
        apply_ops([], a, ops({"op": "add_drop", "t": a.drops[0].t + 1.0}), a.duration_s)
    assert e.value.index == 0


def test_add_span_snaps_and_names(a):
    clips, added, _ = apply_ops([], a, ops({"op": "add_span", "start": bt(10) + .1, "end": bt(20) - .1}), a.duration_s)
    c = clips[0]
    assert (c.start, c.end, c.source, c.drop_t) == (bt(10), bt(20), "span", None)
    assert c.name == f"Song 1 · {mm(bt(10))}–{mm(bt(20))}"
    named, _, _ = apply_ops([], a, ops({"op": "add_span", "start": bt(10), "end": bt(20), "name": " Intro · Build "}),
                            a.duration_s)
    assert named[0].name == "Intro · Build"


def test_add_span_with_the_same_snapped_ends_returns_existing(a):
    first, added, _ = apply_ops([], a, ops({"op": "add_span", "start": bt(10) + .1, "end": bt(20) - .1}), a.duration_s)
    again, added2, existing2 = apply_ops(first, a, ops({"op": "add_span", "start": bt(10) - .2, "end": bt(20) + .2}),
                                         a.duration_s)
    assert added2 is None and existing2 == added and again == first


def test_add_drop_without_a_beat_grid_is_invalid(a):
    no_grid = a.model_copy(update={"grid": a.grid.model_copy(update={"beats": []})})
    with pytest.raises(InvalidOp) as e:
        apply_ops([], no_grid, ops({"op": "add_drop", "t": a.drops[0].t}), a.duration_s)
    assert e.value.index == 0 and e.value.detail == "No beat grid here"


def test_add_span_too_short_or_outside_is_invalid(a):
    for body in ({"start": bt(10), "end": bt(10) + P}, {"start": -1.0, "end": 20.0},
                 {"start": 20.0, "end": a.duration_s + 9}):
        with pytest.raises(InvalidOp):
            apply_ops([], a, ops({"op": "add_span", **body}), a.duration_s)


def test_rename_trims_and_blank_returns_to_automatic(a):
    (c,), _, _ = apply_ops([], a, ops({"op": "add_drop", "t": a.drops[0].t}), a.duration_s)
    (r,), _, _ = apply_ops([c], a, ops({"op": "rename", "id": c.id, "name": "  Big one "}), a.duration_s)
    assert r.name == "Big one"
    for blank in ("   ", None, ""):
        (b,), _, _ = apply_ops([r], a, ops({"op": "rename", "id": c.id, "name": blank}), a.duration_s)
        assert b.name is None


def test_rename_blank_on_a_span_falls_back_to_its_time_range(a):
    (c,), _, _ = apply_ops([], a, ops({"op": "add_span", "start": bt(10), "end": bt(20), "name": "Mine"}), a.duration_s)
    (b,), _, _ = apply_ops([c], a, ops({"op": "rename", "id": c.id, "name": " "}), a.duration_s)
    assert b.name == f"Song 1 · {mm(bt(10))}–{mm(bt(20))}"


def test_name_over_80_is_invalid(a):
    (c,), _, _ = apply_ops([], a, ops({"op": "add_drop", "t": a.drops[0].t}), a.duration_s)
    apply_ops([c], a, ops({"op": "rename", "id": c.id, "name": "x" * 80}), a.duration_s)
    with pytest.raises(InvalidOp):
        apply_ops([c], a, ops({"op": "rename", "id": c.id, "name": "x" * 81}), a.duration_s)


def test_batch_is_atomic_and_never_mutates(a):
    base = [clip(bt(1), bt(9), id="bbbbbbbbbbbb")]
    before = [c.model_copy() for c in base]
    with pytest.raises(InvalidOp) as e:
        apply_ops(base, a, ops({"op": "remove", "id": "bbbbbbbbbbbb"}, {"op": "remove", "id": "nope"}), a.duration_s)
    assert e.value.index == 1 and base == before


def test_remove_and_restore(a):
    base = [clip(bt(1), bt(9), id="bbbbbbbbbbbb")]
    assert apply_ops(base, a, ops({"op": "remove", "id": "bbbbbbbbbbbb"}), a.duration_s)[0] == []
    snap = [c.model_dump(mode="json") for c in base]
    assert apply_ops([], a, ops({"op": "restore", "clips": snap}), a.duration_s)[0] == base


def test_restore_keeps_each_clips_settings_and_export_state(a):
    from boothsync.project.models import EditSettings, EffectSettings, LastExport

    own = clip(bt(1), bt(9), id="bbbbbbbbbbbb", fade_out_s=3.5, edit_settings=EditSettings(energy=2),
               effect_settings=EffectSettings(),
               last_export=LastExport(path="/x/exports/a.xml", at=NOW, fingerprint="f" * 16))
    (view,) = clip_views([own], a)
    snap = [view.model_dump(mode="json")]  # what the UI sends back for undo: the view, as it read it
    (back,) = apply_ops([], a, ops({"op": "restore", "clips": snap}), a.duration_s)[0]
    assert back.edit_settings == own.edit_settings and back.effect_settings == own.effect_settings
    assert back.last_export == own.last_export and back.fade_out_s == 3.5
    (unset,) = clip_views([clip(bt(1), bt(9))], a)
    assert unset.edit_settings is None and unset.effect_settings is None and unset.last_export is None


def test_restore_keeps_a_present_clips_own_export_state(a):
    from boothsync.project.models import LastExport

    before = [clip(bt(1), bt(9), id="bbbbbbbbbbbb", name="Old")]
    snap = [c.model_dump(mode="json") for c in before]
    renamed, _, _ = apply_ops(before, a, ops({"op": "rename", "id": "bbbbbbbbbbbb", "name": "New"}), a.duration_s)
    exported = [renamed[0].model_copy(update={"last_export": LastExport(path="/x/a.xml", at=NOW, fingerprint="f" * 16)})]
    (back,) = apply_ops(exported, a, ops({"op": "restore", "clips": snap}), a.duration_s)[0]
    assert back.name == "Old" and back.last_export == exported[0].last_export


def test_restore_keeps_a_present_clips_span_and_settings_from_its_edit(a):
    from boothsync.project.models import EditSettings, EffectSettings

    old = clip(bt(1), bt(9), id="bbbbbbbbbbbb", name="Old", fade_out_s=1.0)
    snap = [old.model_dump(mode="json")]
    now = old.model_copy(update={"name": "New", "fade_out_s": 3.0, "start": bt(2), "end": bt(12),
                                 "edit_settings": EditSettings(energy=2), "effect_settings": EffectSettings()})
    (back,) = apply_ops([now], a, ops({"op": "restore", "clips": snap}), a.duration_s)[0]
    assert (back.name, back.fade_out_s) == ("Old", 1.0)  # the bank's own fields come back
    assert (back.start, back.end) == (bt(2), bt(12))  # the clip's own edit keeps its span and settings
    assert back.edit_settings == now.edit_settings and back.effect_settings == now.effect_settings


def test_restore_brings_a_removed_clip_back_whole(a):
    from boothsync.project.models import EditSettings, LastExport

    gone = clip(bt(1), bt(9), id="bbbbbbbbbbbb", edit_settings=EditSettings(energy=2),
                last_export=LastExport(path="/x/a.xml", at=NOW, fingerprint="f" * 16))
    (back,) = apply_ops([], a, ops({"op": "restore", "clips": [gone.model_dump(mode="json")]}), a.duration_s)[0]
    assert back == gone


def test_adds_stop_at_the_clip_limit(a, monkeypatch):
    monkeypatch.setattr(clips, "MAX_CLIPS", 1)
    full = [clip(bt(100), bt(108), id="bbbbbbbbbbbb")]
    for op in ({"op": "add_every_drop"}, {"op": "add_drop", "t": a.drops[0].t},
               {"op": "add_span", "start": bt(1), "end": bt(9)}):
        with pytest.raises(InvalidOp) as e:
            apply_ops(full, a, ops(op), a.duration_s)
        assert e.value.index == 0 and "at most 1 clips" in e.value.detail


def test_restore_rejects_duplicates_and_bad_ranges(a):
    one = clip(bt(1), bt(9), id="bbbbbbbbbbbb").model_dump(mode="json")
    for bad in ([one, one], [{**one, "start": 5.0, "end": 5.0}], [{**one, "start": 9.0, "end": 3.0}],
                [{**one, "start": -1.0}], [{**one, "end": a.duration_s + 1}], [{**one, "id": "short"}],
                [{**one, "source": "drop", "drop_t": None, "name": None}], [{**one, "name": None}]):
        with pytest.raises(InvalidOp):
            apply_ops([], a, ops({"op": "restore", "clips": bad}), a.duration_s)


# ------------------------------------------------------------------ views

def test_views_resolve_song_drop_and_bars(a):
    d1, d2 = a.drops
    c = clip(*drop_clip_span(a, d1), source="drop", name=None, drop_t=d1.t, id="aaaaaaaaaaaa")
    c2 = clip(*drop_clip_span(a, d2), source="drop", name=None, drop_t=d2.t, id="bbbbbbbbbbbb")
    v1, v2 = clip_views([c2, c], a)  # sorted by start
    assert (v1.id, v1.name, v1.auto_name, v1.song_id, v1.song_label, v1.drop_n) == (
        "aaaaaaaaaaaa", "Song 1 · Drop 1", True, "s1", "Song 1", 1)
    assert v2.name == "Song 2 · Drop 1" and v2.song_id == "s2" and v2.drop_n == 1
    assert v1.bars == 10.0 and not v1.drop_missing


def test_renaming_a_song_renames_its_auto_clips():
    a = effective_analysis(stored140(), AnalysisOverrides(names=[NameOverride(target="song", t=bt(33), name="Opener")]))
    c = clip(0.0, 10.0, source="drop", name=None, drop_t=a.drops[0].t)
    assert clip_views([c], a)[0].name == "Opener · Drop 1"


def test_two_drops_in_a_song_count_in_time_order():
    a = effective_analysis(stored140(drop_bars=(33, 50), bounds=()), AnalysisOverrides())
    cs = [clip(0.0, 10.0, source="drop", name=None, drop_t=d.t, id=f"{i:012x}") for i, d in enumerate(a.drops)]
    assert [v.drop_n for v in clip_views(cs, a)] == [1, 2]


def test_missing_drop_keeps_times_and_a_fallback_name():
    d = effective_analysis(stored140(), AnalysisOverrides()).drops[0]
    gone = effective_analysis(stored140(), AnalysisOverrides(drops_removed=[DropRef(t=d.t)]))
    c = clip(10.0, 90.0, source="drop", name=None, drop_t=d.t)
    (v,) = clip_views([c], gone)
    assert v.drop_missing and (v.start, v.end) == (10.0, 90.0)
    assert v.name == f"Drop at {mm(d.t)}" and v.drop_n is None


def test_no_analysis_falls_back_to_time_names():
    c = clip(10.0, 90.0, source="drop", name=None, drop_t=65.0)
    (v,) = clip_views([c], None)
    assert v.name == "Drop at 1:05" and v.song_id is None and v.bars is None and v.drop_missing


def test_span_view_and_bars_outside_grid_is_none(a):
    c = clip(bt(10), bt(18), id="bbbbbbbbbbbb", name="Mine")
    (v,) = clip_views([c], a)
    assert v.name == "Mine" and not v.auto_name and v.bars == 8.0 and v.drop_n is None and not v.drop_missing
    out = clip(a.grid.beats[-1].t + 5, a.grid.beats[-1].t + 20)
    assert clip_views([out], a)[0].bars is None


def test_clip_view_carries_drop_t_and_created_at_for_restore():
    from datetime import datetime, timezone

    from boothsync.clips import clip_views
    from boothsync.project.models import Clip

    now = datetime(2026, 1, 1, tzinfo=timezone.utc)
    (v,) = clip_views([Clip(id="a" * 12, start=1.0, end=9.0, name=None, source="drop", drop_t=5.0, created_at=now)], None)
    assert v.drop_t == 5.0 and v.created_at == now and v.drop_missing


def test_clip_new_fields_default_and_fade_out_validates():
    c = clip(0.0, 20.0)
    assert (c.edit_settings, c.effect_settings, c.last_export, c.fade_out_s) == (None, None, None, 2.0)
    assert clip(0.0, 20.0, fade_out_s=4.0).fade_out_s == 4.0
    for bad in (4.5, 0.75, -0.5):
        with pytest.raises(ValueError):
            clip(0.0, 20.0, fade_out_s=bad)


def test_framing_bounds_and_project_default():
    assert Framing().mode == "fixed" and Framing().x == 0.5
    with pytest.raises(ValueError):
        Framing(x=1.2)
    p = Project(id="p", name="n", created_at=NOW, vertical_framing={"c1": Framing(mode="follow", x=0.2)})
    assert framing_for(p, "c1").mode == "follow"
    assert framing_for(p, "other") == Framing()


def test_shot_without_framing_loads():
    s = Shot.model_validate({"start": 0, "end": 2, "camera_id": "c1", "recording_id": "r1", "cut": "start"})
    assert s.framing is None
    assert Shot.model_validate({**s.model_dump(), "framing": {"x": 0.3}}).framing == Framing(x=0.3)


def test_clip_span_constants():
    assert (clips.CLIP_MIN_S, clips.CLIP_MAX_S, clips.FIT_MAX_S) == (15.0, 60.0, 45.5)


# ------------------------------------------------------------------ add every drop, fade out, list states

def test_add_every_drop_adds_only_missing_drops_in_one_op(a):
    d1, d2 = a.drops
    have = clip(*drop_clip_span(a, d1), source="drop", name=None, drop_t=d1.t, id="aaaaaaaaaaaa")
    cur, added, existing = apply_ops([have], a, ops({"op": "add_every_drop"}), a.duration_s, now=NOW)
    assert len(cur) == 2 and existing is None and isinstance(added, list) and len(added) == 1
    new = next(c for c in cur if c.id == added[0])
    assert new.source == "drop" and new.drop_t == pytest.approx(d2.t)
    again, added2, _ = apply_ops(cur, a, ops({"op": "add_every_drop"}), a.duration_s)
    assert again == cur and added2 == []
    from boothsync.clips import needs_analysis
    assert needs_analysis(ops({"op": "add_every_drop"}))


def test_set_fade_out_validates_steps(a):
    base = [clip(bt(1), bt(9), id="bbbbbbbbbbbb")]
    (c,), _, _ = apply_ops(base, a, ops({"op": "set_fade_out", "id": "bbbbbbbbbbbb", "seconds": 3.5}), a.duration_s)
    assert c.fade_out_s == 3.5 and base[0].fade_out_s == 2.0
    for bad in (4.5, -0.5, 1.2):
        with pytest.raises(InvalidOp) as e:
            apply_ops(base, a, ops({"op": "set_fade_out", "id": "bbbbbbbbbbbb", "seconds": bad}), a.duration_s)
        assert e.value.index == 0
    with pytest.raises(InvalidOp):
        apply_ops(base, a, ops({"op": "set_fade_out", "id": "nope", "seconds": 1}), a.duration_s)


@pytest.mark.parametrize("seconds,ok", [(14.9, False), (15.0, True), (60.0, True), (60.1, False)])
def test_views_in_range_edges(a, seconds, ok):
    (v,) = clip_views([clip(10.0, 10.0 + seconds)], a)
    assert v.in_range is ok and v.seconds == pytest.approx(seconds)


def test_view_list_states(a):
    from boothsync.project.models import LastExport
    c = clip(10.0, 40.0, fade_out_s=1.5)
    (v,) = clip_views([c], a)
    assert (v.has_edit, v.stale, v.export_state, v.fade_out_s) == (False, False, "never", 1.5)
    (v,) = clip_views([c], a, edit_states={c.id: (True, True)})
    assert (v.has_edit, v.stale) == (True, True)
    le = LastExport(path="/x.mp4", at=NOW, fingerprint="f1")
    c = c.model_copy(update={"last_export": le})
    assert clips.export_state_of(c, "f1") == "current"
    assert clips.export_state_of(c, "f2") == "changed"
    assert clips.export_state_of(c, None) == "changed"
    assert clip_views([c], a)[0].export_state == "changed"
    assert clip_views([c], a, fingerprints={c.id: "f1"})[0].export_state == "current"


def test_control_characters_are_kept_out_of_saved_clip_names(a):
    (c,), _, _ = apply_ops([], a, ops({"op": "add_span", "start": bt(10), "end": bt(20), "name": "Drop\x0b one\x01"}),
                           a.duration_s)
    assert c.name == "Drop one"
    (r,), _, _ = apply_ops([c], a, ops({"op": "rename", "id": c.id, "name": "\x01\x02"}), a.duration_s)
    assert r.name == f"Song 1 · {mm(bt(10))}–{mm(bt(20))}"  # nothing left: back to its time range
    bad = a.model_copy(update={"songs": [s.model_copy(update={"name": "Bad\x01Name"}) for s in a.songs]})
    (s,), _, _ = apply_ops([], bad, ops({"op": "add_span", "start": bt(10), "end": bt(20)}), a.duration_s)
    assert s.name == f"BadName · {mm(bt(10))}–{mm(bt(20))}"


def test_a_long_song_name_is_shortened_in_a_range_name_never_the_time(a):
    """An automatic range name fits in NAME_MAX characters by shortening the song label, never the times."""
    long = a.model_copy(update={"songs": [s.model_copy(update={"name": "Very long track title " * 6})
                                          for s in a.songs]})
    span = f"{mm(bt(10))}–{mm(bt(20))}"
    (c,), _, _ = apply_ops([], long, ops({"op": "add_span", "start": bt(10), "end": bt(20)}), a.duration_s)
    assert len(c.name) == clips.NAME_MAX and c.name.startswith("Very long") and c.name.endswith(f"… · {span}")
    mine = c.model_copy(update={"name": "Mine"})
    (r,), _, _ = apply_ops([mine], long, ops({"op": "rename", "id": c.id, "name": None}), a.duration_s)
    assert r.name == c.name
    assert clips.range_name(long, 600.0, 2003.0, 12) == "10:00–33:23"  # no room for a label: the times alone
