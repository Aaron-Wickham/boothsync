"""How Follow the DJ is scored against spans labelled by hand (boothsync.score_follow), on made-up people."""
from __future__ import annotations

import json
from datetime import datetime

import pytest

from boothsync import score_follow
from boothsync.edit.people import PeopleAnalysis, save_people
from boothsync.project.models import Camera, Project, Recording
from boothsync.score_follow import Cut, score_spans, x_at
from test_dj_track import dj
from test_store import make_media

# a 9:16 window over a 16:9 picture is 0.316 of its width: half of it on each side
HALF = (9 / 16) / (16 / 9) / 2


def project(tmp_path, samples) -> Project:
    rec = Recording(id="r", files=["/v/a.mp4"], media=[make_media("/v/a.mp4")], duration_s=len(samples) / 4)
    save_people(tmp_path, PeopleAnalysis(rec_id="r", proxy_mtime_ns=1, samples=samples))
    return Project(id="p", name="P", created_at=datetime(2026, 1, 1), cameras=[Camera(id="c", label="Booth", role="dj_face", recordings=[rec])])


def held(x: float, head):
    return lambda cam, rec, pa, t0, t1, start_x: Cut([(t0, x), (t1, x)], head)


def test_each_label_is_told_apart(tmp_path):
    p = project(tmp_path, [[dj(0.5)]] * 40)
    heads = [{"t": 1, "x": 0.5, "y": 0.4, "w": 0.06},  # in the middle
             {"t": 2, "x": 0.5 + HALF - 0.02, "y": 0.4, "w": 0.06},  # in the window, an ear outside
             {"t": 3, "x": 0.5 + HALF + 0.02, "y": 0.4, "w": 0.06},  # outside it
             {"t": 4, "x": 0.5, "y": 0.4, "w": 0.06},  # nobody followed
             {"t": 5, "x": None}, {"t": 6, "x": None}]  # the DJ is away: someone followed, then nobody
    followed = {1: 0.5, 2: 0.6, 3: 0.68, 4: None, 5: 0.9, 6: None}
    one, both = score_spans(p, tmp_path, [{"rec_id": "r", "t0": 0, "t1": 10, "heads": heads}], held(0.5, followed.get))
    assert (one.labels, one.checked, one.outside, one.cut_off, one.lost, one.wrong) == (4, 6, 1, 2, 1, 1)
    assert one.name == "Booth 0 s" and both.name == "All" and both[1:] == pytest.approx(one[1:])
    assert (one.turns, one.top_speed, one.shake) == (0, 0, 0)


def test_the_wrong_person_is_a_head_away(tmp_path):
    p = project(tmp_path, [[dj(0.5)]] * 40)
    span = {"rec_id": "r", "t0": 0, "t1": 10, "heads": [{"t": 1, "x": 0.5, "y": 0.4, "w": 0.06}]}
    for x, wrong in ((0.57, 0), (0.59, 1), (0.41, 1)):
        assert score_spans(p, tmp_path, [span], held(0.5, lambda t, x=x: x))[0].wrong == wrong


def test_how_the_window_moves(tmp_path):
    p = project(tmp_path, [[dj(0.5)]] * 80)
    way = [(0.0, 0.3), (2.0, 0.7), (4.0, 0.3), (10.0, 0.3)]  # there at 0.2 a second and back: one turn in 10 s
    got, _ = score_spans(p, tmp_path, [{"rec_id": "r", "t0": 0, "t1": 10, "heads": []}], lambda *a: Cut(way, lambda t: None))
    assert got.turns == pytest.approx(6) and got.top_speed == pytest.approx(0.2) and got.shake > 0
    assert [x_at(way, t) for t in (-1, 0, 1, 3, 50)] == pytest.approx([0.3, 0.3, 0.5, 0.5, 0.3])


def test_two_spans_count_together(tmp_path):
    p = project(tmp_path, [[dj(0.5)]] * 80)
    label = {"y": 0.4, "w": 0.06}
    spans = [{"rec_id": "r", "t0": 0, "t1": 5, "heads": [{"t": 1, "x": 0.5, **label}]},
             {"rec_id": "r", "t0": 5, "t1": 20, "heads": [{"t": 6, "x": 0.9, **label}, {"t": 7, "x": 0.9, **label}]}]
    a, b, both = score_spans(p, tmp_path, spans, held(0.5, lambda t: 0.5))
    assert (a.outside, b.outside, both.outside, both.labels, both.seconds) == (0, 2, 2, 3, 20)


def test_as_framed_today_a_dj_who_walks_is_kept_in(tmp_path, capsys):
    """The whole command, on a folder as the app keeps it."""
    n = 80
    xs = [0.3 + 0.4 * i / n for i in range(n)]
    p = project(tmp_path, [[dj(x)] for x in xs])
    (tmp_path / "project.json").write_text(p.model_dump_json())
    heads = [{"t": i / 4, "x": xs[i], "y": 0.4, "w": 0.06} for i in range(4, n - 4, 8)]
    (tmp_path / "labels.json").write_text(json.dumps({"spans": [{"rec_id": "r", "t0": 0, "t1": 20, "heads": heads}]}))
    assert score_follow.main([str(tmp_path), str(tmp_path / "labels.json")]) == 0
    rows = [line.split() for line in capsys.readouterr().out.splitlines()]
    assert rows[1][:3] == ["Booth", "0", "s"] and rows[2][0] == "All"
    assert rows[2][1:5] == ["0.0%"] * 4 and 0 < float(rows[2][6]) < 0.2


def test_without_its_two_files_it_says_how(capsys):
    assert score_follow.main(["one"]) == 2
    assert "labels.json" in capsys.readouterr().out
