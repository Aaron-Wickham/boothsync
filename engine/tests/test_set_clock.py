"""One of an event's sets: its own clock, and its neighbours' minutes left out (boothsync.set_clock)."""
from __future__ import annotations

import pytest

from boothsync import home
from boothsync.ai import toolbox
from boothsync.ai.toolbox import TOOLS, Moment, Refused, into_music, onto_clock
from boothsync.analysis.effective import effective_analysis, music_span_of
from boothsync.api.projects import use_master
from boothsync.project.models import AnalysisOverrides, FromEvent, Track, Tracklist
from boothsync.set_clock import clock, within_set

from test_ai_tools import Ai, cuts
from test_analysis_effective import apply, bar_t, make_stored
from test_api import client, media, project  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import rig  # noqa: F401

ZERO, END = bar_t(41), bar_t(121)


def of(zero=ZERO, end=END) -> FromEvent:
    return FromEvent(event_id="e", event_name="Night", set_id="s", order=1, zero_s=zero, end_s=end)


@pytest.fixture
def a_set(client, rig):  # noqa: F811
    """The made-up set with a drop at bar 33, which is the set before this one's."""
    pid, cams = rig
    client.app.state.services.mutate(pid, lambda p: setattr(p, "from_event", of()))
    return pid


def test_the_clock():
    assert [clock(t, 300) for t in (300, 210, 299.5, 298.9, 4200, 0)] == ["0:00", "−1:30", "0:00", "−0:01", "1:05:00", "−5:00"]
    assert (clock(75.9), clock(-3), clock(3600)) == ("1:15", "0:00", "1:00:00")


def test_a_project_of_its_own_is_left_as_it_is():
    a = effective_analysis(make_stored(), AnalysisOverrides())
    assert a.zero_s is None and within_set(a) is a


def test_the_neighbours_are_left_out_and_come_back_with_the_edge():
    stored, drops = make_stored(song_bounds=(20, 65)), lambda a: [d.t for d in within_set(a).drops]
    a = effective_analysis(stored, AnalysisOverrides(), of_set=of())
    assert a.music_span == (ZERO, END) and bar_t(33) in [d.t for d in a.drops] and drops(a) == [bar_t(81)]
    assert [s.start for s in within_set(a).songs] == [bar_t(25), bar_t(65)]  # the one over the edge stays
    shown = within_set(a).grid_stats
    assert (shown.music_start, shown.music_end) == (ZERO, END) and a.grid_stats == stored.grid_stats
    ov = apply(stored, AnalysisOverrides(), {"op": "set_music_start", "t": bar_t(31)})
    assert drops(effective_analysis(stored, ov, of_set=of())) == [bar_t(33), bar_t(81)]


def test_a_reset_goes_back_to_the_sets_own_edges():
    stored = make_stored()
    ov = apply(stored, AnalysisOverrides(), {"op": "set_music_start", "t": bar_t(31)}, {"op": "reset"})
    assert music_span_of(stored, ov, of()) == (ZERO, END)


@pytest.mark.parametrize("timed", [False, True])
def test_a_tracklist_is_of_what_plays_in_the_set(timed):
    stored = make_stored(song_bounds=(20, 65))
    tl = Tracklist(tracks=[Track(title="One", t=ZERO if timed else None), Track(title="Two", t=bar_t(81) if timed else None)], source="paste", complete=True)
    shown = within_set(effective_analysis(stored, AnalysisOverrides(), tl, of_set=of()))
    assert [s.name for s in shown.songs] == ["One", "Two"] and shown.tracklist_note is None
    assert shown.songs[1].start >= ZERO


def test_everything_counts_the_sets_own(client, a_set):  # noqa: F811
    svc, at = client.app.state.services, f"/api/projects/{a_set}"
    shown = client.get(f"{at}/analysis").json()
    assert shown["zero_s"] == ZERO and all(ZERO <= d["t"] < END for d in shown["drops"])
    assert client.get(f"{at}/steps").json()["drops_todo"] == sum(d["visible"] for d in shown["drops"])
    o = home.overview(svc.load(a_set), svc.store.project_dir(a_set), svc.stored_analysis(a_set))
    assert o["drops"] == sum(d["visible"] for d in shown["drops"]) and o["duration_s"] == round(END - ZERO, 1)
    ai = Ai(client)
    got = ai("list_drops_and_songs", project_id=a_set)
    assert all(0 <= d["t"] < END - ZERO for d in got["drops"]) and got["music"]["start"] == {"t": 0.0, "at": "0:00"}


def test_moving_an_edge_leaves_the_cuts(client, a_set):  # noqa: F811
    at = f"/api/projects/{a_set}"
    assert client.post(f"{at}/edit/generate", json={}).status_code == 200
    was = cuts(client, a_set)
    f = client.app.state.services.store.project_dir(a_set) / "edit" / "edit.json"
    before = f.read_bytes()
    assert client.patch(f"{at}/analysis/overrides", json={"ops": [{"op": "set_music_start", "t": ZERO - 20}]}).status_code == 200
    assert cuts(client, a_set) == was and f.read_bytes() == before


@pytest.mark.parametrize("bar", [35, 31, 47])
def test_moving_an_edge_leaves_the_cuts_with_a_list_without_times(client, a_set, bar, monkeypatch):  # noqa: F811
    monkeypatch.setenv("BOOTHSYNC_AUTO_UPDATE", "1")
    svc, at = client.app.state.services, f"/api/projects/{a_set}"
    for f in svc.stored_analysis(a_set).features:  # four tones, so the list is cut by sound
        k = (f.bar >= 30) + (f.bar >= 62) + (f.bar >= 95)
        f.tone = [float(i == k) for i in range(12)] + [0.1 * k] * 8
    tl = Tracklist(tracks=[Track(title=x) for x in "ABC"], source="paste", complete=True)
    svc.mutate(a_set, lambda p: setattr(p, "tracklist", tl))
    assert client.post(f"{at}/edit/generate", json={}).status_code == 200
    was, songs = cuts(client, a_set), [s["start"] for s in client.get(f"{at}/analysis").json()["songs"]]
    assert len(songs) == 3
    assert client.patch(f"{at}/analysis/overrides", json={"ops": [{"op": "set_music_start", "t": bar_t(bar)}]}).status_code == 200
    assert cuts(client, a_set) == was


def test_other_music_is_all_the_set_and_its_own_is_as_it_was(client, a_set):  # noqa: F811
    p = client.app.state.services.load(a_set).model_copy(deep=True)
    was, own = p.from_event.model_copy(update={"from_s": 900.0}), p.master_audio
    p.from_event = was
    use_master(p, own.model_copy(update={"duration_s": 200.0}))
    assert p.from_event == was  # made again at the same path
    for path, length in (("/mastered.wav", 80.0), ("/again.wav", 90.0)):
        use_master(p, own.model_copy(update={"path": path, "duration_s": length}))
        assert (p.from_event.zero_s, p.from_event.end_s, p.from_event.from_s) == (0.0, length, None)
    use_master(p, None)
    use_master(p, own)
    assert p.from_event == was


def test_a_pasted_list_counts_from_the_sets_start(client, a_set):  # noqa: F811
    r = client.put(f"/api/projects/{a_set}/tracklist", json={"text": "0:00 A - One\n1:00 B - Two"})
    assert [t["t"] for t in r.json()["tracks"]] == [ZERO, ZERO + 60]


def test_a_clip_is_named_by_the_sets_clock(client, a_set):  # noqa: F811
    r = client.patch(f"/api/projects/{a_set}/clips", json={"ops": [{"op": "add_span", "start": bar_t(49), "end": bar_t(65)}]})
    assert "0:15–0:45" in r.json()["clips"][0]["name"]


def test_an_ai_speaks_the_sets_clock_both_ways(client, a_set):  # noqa: F811
    ai = Ai(client)
    got = ai("change_drops", project_id=a_set, changes=[{"do": "add", "t": bar_t(61) - ZERO}])
    assert round(bar_t(61) - ZERO, 3) in [d["t"] for d in got["drops"]]
    assert any(abs(d["t"] - bar_t(61)) < 0.01 for d in project(client, a_set)["analysis_overrides"]["drops_added"])
    assert "or later" in ai.no("change_drops", project_id=a_set, changes=[{"do": "add", "t": -ZERO - 1}])


def _numbers(s: dict, at: str):
    if s["type"] == "object":
        for k, v in s["properties"].items():
            yield from _numbers(v, f"{at}.{k}")
    elif s["type"] == "array":
        yield from _numbers(s["items"], f"{at}[]")
    elif s["type"] in ("number", "integer"):
        yield at, s


def test_every_time_an_ai_gives_is_on_the_sets_clock():
    found = 0
    for name, t in TOOLS.items():
        for k, v in t.takes.items():
            for at, s in _numbers(v, f"{name}.{k}"):
                if "points[]" in at:  # of a color curve
                    continue
                last = at.rsplit(".", 1)[-1]
                time = last in ("t", "to", "start", "end", "drops[]") or last.endswith("_at") or "on the set" in s["description"] or "time" in s["description"].lower().split()
                assert isinstance(s, Moment) == time, at
                found += time
    assert found > 30


def test_times_in_and_out():
    takes = toolbox.thing("x", {"t": toolbox.moment("x"), "n": toolbox.num("x")})
    assert into_music({"t": -5.0, "n": 3, "gone": None} | {"n": 3}, {**takes, "properties": {**takes["properties"], "gone": toolbox.num("x")}}, 300, "x") == {"t": 295.0, "n": 3, "gone": None}
    with pytest.raises(Refused, match="-300 or later"):
        into_music({"t": -301}, takes, 300, "x")
    assert onto_clock({"t": 210.0, "at": "3:30", "seconds": 9, "to": {"right": 3}, "points": [{"from": 0.2, "to": 0.3}], "list": [{"start": 300, "end": 301.5}]}, 300) == {
        "t": -90.0, "at": "−1:30", "seconds": 9, "to": {"right": 3}, "points": [{"from": 0.2, "to": 0.3}], "list": [{"start": 0, "end": 1.5}]}
