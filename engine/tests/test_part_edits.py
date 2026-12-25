"""Editable sections: part_edits (move an edge, split, delete, set the kind) over the analysed parts."""
from __future__ import annotations

import pytest

from boothsync.analysis.effective import InvalidOp, effective_analysis
from boothsync.project.models import AnalysisOverrides, NameOverride, PartEdit

from test_analysis_effective import BAR, P, apply, bar_t, make_stored
from test_api import client, media, new_project, wait_for  # noqa: F401  (fixtures + helpers)
from test_api_analysis import fake, patch, wait_status, with_master  # noqa: F401

EMPTY = AnalysisOverrides()
# make_stored's parts: intro bars 1-25 | build 25-33 | drop 33-65 (song 1) | groove 65-97 | groove 97-129 (song 2: no
# drop, no calm, so no intro / outro; a section is at most 32 bars)
ON = {"on": "phrases"}  # what today's edits are made on (PartEdit.on)


@pytest.fixture
def stored():
    return make_stored()


def spans(eff):
    return [(p.kind, round(p.start / BAR) + 1, round(p.end / BAR) + 1, p.song_id) for p in eff.parts]


def view(stored, ov):
    return effective_analysis(stored, ov)


def assert_contiguous(eff):
    for a, b in zip(eff.parts, eff.parts[1:]):
        assert a.end == b.start and a.start < a.end
    assert len({p.id for p in eff.parts}) == len(eff.parts)


def test_no_part_edits_leaves_the_view_alone(stored):
    eff = view(stored, EMPTY)
    assert [p.id for p in eff.parts] == ["p1", "p2", "p3", "p4", "p5"]
    assert eff.overrides["part_edits"] == []
    assert [(p.kind, p.start, p.end) for p in eff.parts] == [(p.kind, p.start, p.end) for p in stored.parts]


def test_move_edge_changes_both_neighbours(stored):
    before = view(stored, EMPTY)
    ov = apply(stored, EMPTY, {"op": "move_part_edge", "t": bar_t(25) + 0.1, "to": bar_t(21)})
    assert ov.part_edits == [PartEdit(op="move_edge", t=bar_t(25), to=bar_t(21), **ON)]
    eff = view(stored, ov)
    assert spans(eff)[:2] == [("intro", 1, 21, "s1"), ("build", 21, 33, "s1")]
    assert [p.id for p in eff.parts] == [p.id for p in before.parts]  # ids survive the move
    assert_contiguous(eff)


def test_move_edge_clamps_to_one_bar(stored):
    ov = apply(stored, EMPTY, {"op": "move_part_edge", "t": bar_t(33), "to": bar_t(70)})
    assert ov.part_edits[0].to == pytest.approx(bar_t(64))  # the drop keeps one bar
    assert spans(view(stored, ov))[1:3] == [("build", 25, 64, "s1"), ("drop", 64, 65, "s1")]
    ov = apply(stored, EMPTY, {"op": "move_part_edge", "t": bar_t(33), "to": 0.0})
    assert spans(view(stored, ov))[1] == ("build", 25, 26, "s1")


def test_move_edge_needs_an_edge_nearby(stored):
    with pytest.raises(InvalidOp, match="no section edge near"):
        apply(stored, EMPTY, {"op": "move_part_edge", "t": bar_t(25) + P, "to": bar_t(21)})
    assert apply(stored, EMPTY, {"op": "move_part_edge", "t": bar_t(25), "to": bar_t(25)}).part_edits == []


def test_move_edge_across_a_song_boundary_takes_the_midpoint_song(stored):
    ov = apply(stored, EMPTY, {"op": "move_part_edge", "t": bar_t(65), "to": bar_t(96)})
    eff = view(stored, ov)
    assert spans(eff)[2:] == [("drop", 33, 96, "s1"), ("groove", 96, 97, "s2"), ("groove", 97, 129, "s2")]
    ov = apply(stored, EMPTY, {"op": "delete_part", "t": bar_t(100)}, {"op": "move_part_edge", "t": bar_t(65), "to": bar_t(120)})
    assert spans(view(stored, ov))[2:] == [("drop", 33, 120, "s2"), ("groove", 120, 129, "s2")]


def test_split_keeps_the_kind_by_default(stored):
    ov = apply(stored, EMPTY, {"op": "split_part", "t": bar_t(81)})
    eff = view(stored, ov)
    assert spans(eff)[3:] == [("groove", 65, 81, "s2"), ("groove", 81, 97, "s2"), ("groove", 97, 129, "s2")]
    assert eff.parts[3].id == "p4" and eff.parts[4].id == f"pt{round(bar_t(81) * 1000)}"
    assert view(stored, ov).parts[4].id == eff.parts[4].id  # stable across reads
    assert_contiguous(eff)


def test_split_with_a_kind(stored):
    ov = apply(stored, EMPTY, {"op": "split_part", "t": bar_t(81), "kind": "breakdown"})
    assert ov.part_edits == [PartEdit(op="split", t=bar_t(81), kind="breakdown", **ON)]
    assert spans(view(stored, ov))[4] == ("breakdown", 81, 97, "s2")


def test_split_refuses_a_piece_shorter_than_a_bar(stored):
    with pytest.raises(InvalidOp, match="at least one bar"):
        apply(stored, EMPTY, {"op": "split_part", "t": bar_t(65) + 2 * P})
    with pytest.raises(InvalidOp, match="at least one bar"):
        apply(stored, EMPTY, {"op": "split_part", "t": bar_t(129) - 3 * P})


def test_delete_joins_the_part_before(stored):
    ov = apply(stored, EMPTY, {"op": "delete_part", "t": bar_t(28)})
    eff = view(stored, ov)
    assert spans(eff) == [("intro", 1, 33, "s1"), ("drop", 33, 65, "s1"), ("groove", 65, 97, "s2"),
                          ("groove", 97, 129, "s2")]
    assert [p.id for p in eff.parts] == ["p1", "p3", "p4", "p5"]
    assert_contiguous(eff)


def test_delete_the_first_part_joins_the_next(stored):
    ov = apply(stored, EMPTY, {"op": "delete_part", "t": 1.0})
    eff = view(stored, ov)
    assert spans(eff)[0] == ("build", 1, 33, "s1") and eff.parts[0].id == "p2"


def test_delete_the_only_part_is_refused(stored):
    ov = apply(stored, EMPTY, *[{"op": "delete_part", "t": 1.0}] * 4)
    assert len(view(stored, ov).parts) == 1
    with pytest.raises(InvalidOp, match="only section"):
        apply(stored, ov, {"op": "delete_part", "t": 1.0})
    with pytest.raises(InvalidOp, match="no section at"):
        apply(stored, EMPTY, {"op": "delete_part", "t": bar_t(129) + 1})


def test_set_kind(stored):
    ov = apply(stored, EMPTY, {"op": "set_part_kind", "t": bar_t(70), "kind": "mix"})
    assert [(e.op, e.kind) for e in ov.part_edits] == [("set_kind", "mix")]
    assert ov.part_edits[0].t == pytest.approx((bar_t(65) + bar_t(97)) / 2)
    assert spans(view(stored, ov))[3] == ("mix", 65, 97, "s2")
    assert apply(stored, ov, {"op": "set_part_kind", "t": bar_t(70), "kind": "mix"}).part_edits == ov.part_edits


def test_edits_apply_in_order_and_names_follow(stored):
    ov = apply(stored, EMPTY,
               {"op": "split_part", "t": bar_t(81), "kind": "breakdown"},
               {"op": "move_part_edge", "t": bar_t(81), "to": bar_t(85)},
               {"op": "set_part_kind", "t": bar_t(90), "kind": "drop"},
               {"op": "delete_part", "t": bar_t(28)},
               {"op": "rename_part", "t": bar_t(90), "name": "Last drop"})
    assert [e.op for e in ov.part_edits] == ["split", "move_edge", "set_kind", "delete"]
    eff = view(stored, ov)
    assert spans(eff) == [("intro", 1, 33, "s1"), ("drop", 33, 65, "s1"), ("groove", 65, 85, "s2"),
                          ("drop", 85, 97, "s2"), ("groove", 97, 129, "s2")]
    assert eff.parts[-2].name == "Last drop"
    assert all(not e["orphaned"] for e in eff.overrides["part_edits"])
    assert_contiguous(eff)


def test_an_edit_whose_target_is_gone_is_kept_but_orphaned(stored):
    ov = apply(stored, EMPTY, {"op": "split_part", "t": bar_t(45)}, {"op": "move_part_edge", "t": bar_t(45), "to": bar_t(41)},
               {"op": "set_part_kind", "t": bar_t(70), "kind": "mix"})
    del ov.part_edits[0]  # no edge at bar 45 any more
    again = make_stored(drops=[])
    eff = view(again, ov)
    assert [e["orphaned"] for e in eff.overrides["part_edits"]] == [True, False]
    assert ("mix", 65, 97, "s2") in spans(eff)
    # a split left too short by an earlier edit has no effect either
    ov = AnalysisOverrides(part_edits=[PartEdit(op="delete", t=bar_t(70)),
                                       PartEdit(op="split", t=bar_t(129) - P)])
    eff = view(stored, ov)
    assert [e["orphaned"] for e in eff.overrides["part_edits"]] == [False, True]


# ---------------------------------------------------------------- edits made before the phrase grid

def old(*edits):
    """Overrides saved before PartEdit.on: made on intro 1-25 | build 25-33 | drop 33-65 | groove 65-129."""
    return AnalysisOverrides(part_edits=[PartEdit(**e) for e in edits])


def test_an_old_edit_keeps_what_the_user_changed_and_nothing_else(stored):
    # named by the middle of the 64-bar groove there was then, which is an edge now
    ov = old({"op": "set_kind", "t": bar_t(97), "kind": "breakdown"})
    eff = view(stored, ov)
    assert spans(eff) == [("intro", 1, 25, "s1"), ("build", 25, 33, "s1"), ("drop", 33, 65, "s1"), ("breakdown", 65, 129, "s2")]
    assert eff.overrides["part_edits"][0]["orphaned"] is False
    assert_contiguous(eff)


def test_an_old_moved_edge_stays_where_it_was_put(stored):
    eff = view(stored, old({"op": "move_edge", "t": bar_t(33), "to": bar_t(31)}))
    assert spans(eff)[:3] == [("intro", 1, 25, "s1"), ("build", 25, 31, "s1"), ("drop", 31, 65, "s1")]
    # moved twice: the last place counts
    eff = view(stored, old({"op": "move_edge", "t": bar_t(65), "to": bar_t(80)}, {"op": "move_edge", "t": bar_t(80), "to": bar_t(73)}))
    assert spans(eff)[2:] == [("drop", 33, 73, "s1"), ("groove", 73, 97, "s2"), ("groove", 97, 129, "s2")]
    assert_contiguous(eff)


def test_an_old_split_and_delete_stay(stored):
    eff = view(stored, old({"op": "split", "t": bar_t(77)}, {"op": "delete", "t": bar_t(28)}))
    assert spans(eff) == [("intro", 1, 33, "s1"), ("drop", 33, 65, "s1"), ("groove", 65, 77, "s2"), ("groove", 77, 97, "s2"),
                          ("groove", 97, 129, "s2")]
    assert_contiguous(eff)


def test_new_edits_go_on_top_of_old_ones(stored):
    ov = apply(stored, old({"op": "move_edge", "t": bar_t(33), "to": bar_t(31)}),
               {"op": "move_part_edge", "t": bar_t(31), "to": bar_t(29)}, {"op": "set_part_kind", "t": bar_t(100), "kind": "mix"})
    assert [e.on for e in ov.part_edits] == [None, "phrases", "phrases"]
    eff = view(stored, ov)
    assert spans(eff)[1:3] == [("build", 25, 29, "s1"), ("drop", 29, 65, "s1")] and spans(eff)[-1] == ("mix", 97, 129, "s2")
    assert not any(e["orphaned"] for e in eff.overrides["part_edits"])


def test_reset_and_restore(stored):
    ov = apply(stored, EMPTY, {"op": "split_part", "t": bar_t(81)},
               {"op": "set_part_kind", "t": bar_t(85), "kind": "breakdown"})
    assert apply(stored, ov, {"op": "reset"}).part_edits == []
    snap = view(stored, ov).overrides  # GET shape, with orphaned flags
    back = apply(stored, EMPTY, {"op": "restore", "overrides": snap})
    assert back.part_edits == ov.part_edits
    assert apply(stored, back, {"op": "restore", "overrides": {}}).part_edits == []
    with pytest.raises(InvalidOp, match="outside the master"):
        apply(stored, EMPTY, {"op": "restore", "overrides": {"part_edits": [{"op": "move_edge", "t": 1.0, "to": -3}]}})
    with pytest.raises(InvalidOp, match="needs to"):
        apply(stored, EMPTY, {"op": "restore", "overrides": {"part_edits": [{"op": "move_edge", "t": bar_t(25)}]}})


def test_names_still_apply_without_part_edits(stored):
    ov = AnalysisOverrides(names=[NameOverride(target="part", t=bar_t(40), name="Big one")])
    assert view(stored, ov).parts[2].name == "Big one"


def test_patch_route_edits_sections(client, media, fake):
    master, _ = media
    pid = with_master(client, master)
    a = wait_status(client, pid, "ready")
    assert a["overrides"]["part_edits"] == [] and len(a["parts"]) == 5
    r = patch(client, pid, {"op": "split_part", "t": bar_t(81), "kind": "breakdown"},
              {"op": "move_part_edge", "t": bar_t(25), "to": bar_t(21)})
    assert r.status_code == 200, r.text
    a = r.json()
    assert [(p["kind"], p["start"]) for p in a["parts"]] == [
        ("intro", 0.0), ("build", bar_t(21)), ("drop", bar_t(33)), ("groove", bar_t(65)), ("breakdown", bar_t(81)), ("groove", bar_t(97))]
    assert [(e["op"], e["orphaned"]) for e in a["overrides"]["part_edits"]] == [("split", False), ("move_edge", False)]
    assert client.app.state.store.load(pid).analysis_overrides.part_edits
    r = patch(client, pid, {"op": "delete_part", "t": bar_t(129) + 1})
    assert r.status_code == 400 and r.json()["error"] == "invalid_op" and "no section" in r.json()["detail"]
    for kind in ("loud", "calm"):  # "calm" is a kind saved before 3.0: read, never written
        r = patch(client, pid, {"op": "set_part_kind", "t": 1.0, "kind": kind})
        assert r.status_code == 400 and r.json()["error"] == "invalid_op", kind
