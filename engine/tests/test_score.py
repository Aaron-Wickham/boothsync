from boothsync.score import match


def test_match_pairs_each_truth_time_with_one_found_time():
    m = match(truth=[10.0, 20.0, 30.0], found=[10.4, 21.9, 50.0], tol=1.0)
    assert (m.hits, m.extra, m.missed_at) == (1, 2, [20.0, 30.0])
    assert m.recall == 1 / 3
    assert m.precision == 1 / 3


def test_match_never_counts_one_found_time_twice():
    m = match(truth=[10.0, 10.5], found=[10.2], tol=1.0)
    assert (m.hits, m.extra, m.missed_at) == (1, 0, [10.5])


def test_match_with_nothing_to_find_or_nothing_found():
    assert match([], [], 1.0).recall == 1.0
    assert match([5.0], [], 1.0).precision == 1.0
    assert match([5.0], [], 1.0).recall == 0.0


def _finished(folder, stored, tracklist, overrides=None):
    from datetime import datetime, timezone

    from boothsync.analysis.store import save_analysis
    from boothsync.project.models import AnalysisOverrides, Project
    folder.mkdir(parents=True, exist_ok=True)
    save_analysis(folder, stored)
    p = Project(id="p1", name="Set", created_at=datetime.now(timezone.utc), tracklist=tracklist,
                analysis_overrides=overrides or AnalysisOverrides())
    (folder / "project.json").write_text(p.model_dump_json(), encoding="utf-8")
    return folder


def test_track_files_placed_on_a_copy_are_scored_against_the_project_as_the_user_finished_it(tmp_path):
    """Placing the track files rewrites the copy's tracklist: the truth comes from the finished project
    (--truth), and --with-files scores what BoothSync shows with the files placed and no user changes."""
    from test_analysis_effective import make_stored
    from test_tracklist import _placed, toned

    from boothsync.project.models import Track, Tracklist
    from boothsync.score import main, score_project
    st = toned(make_stored(song_bounds=(), drops=[]), split_bar=73)
    told = _finished(tmp_path / "finished", st, Tracklist(tracks=[Track(title="A"), Track(title="B")]))
    copy = _finished(tmp_path / "copy", st, _placed(76, 62))
    bare = score_project(copy, truth_from=told)
    files = score_project(copy, truth_from=told / "project.json", with_files=True)
    assert bare.songs.truth == files.songs.truth == 1
    assert files.songs.hits == 1  # the files' song change is the one the user kept
    assert main(["--with-files", "--truth", str(told), str(copy)]) == 0
    assert main(["--truth"]) == 2


# ---------------------------------------------------------------- sections

def _labels(*rows, **kw):
    from boothsync.score import Labels
    return Labels(end=240.0, sections=[dict(t=t, kind=k, also=a, inner=i) for t, k, a, i in rows], **kw)


def test_section_edges_count_inner_lines_as_right_but_never_as_missed():
    from boothsync.score import edge_match
    lab = _labels((0, "intro", [], False), (40, "drop", [], False), (60, "drop", [], True), (100, "outro", [], False))
    m = edge_match(lab, [0.0, 41.0, 60.0, 80.0], tol=2.0)
    assert (m.truth, m.hits, m.extra, m.missed_at) == (3, 2, 1, [100.0])


def test_section_names_are_scored_by_time_and_accept_the_other_name():
    from boothsync.analysis.structure import Part
    from boothsync.score import name_match
    lab = _labels((0, "intro", ["groove"], False), (120, "drop", [], False))
    ps = [Part(id="p1", kind="groove", start=0, end=120), Part(id="p2", kind="drop", start=120, end=180),
          Part(id="p3", kind="outro", start=180, end=240)]
    share, wrong = name_match(lab, ps)
    assert abs(share - 0.75) < 0.01 and wrong[0][:2] == ("drop", "outro") and abs(wrong[0][2] - 0.25) < 0.01


def test_sections_are_scored_with_and_without_labels(tmp_path, capsys):
    import json

    from test_analysis_effective import bar_t, make_stored

    from boothsync.project.models import AnalysisOverrides, DropRef, PartEdit
    from boothsync.score import labels_for, main, score_project
    st = make_stored()
    ov = AnalysisOverrides(drops_confirmed=[DropRef(t=bar_t(33))],
                           part_edits=[PartEdit(op="split", t=bar_t(75), on="phrases")])
    folder = _finished(tmp_path / "set", st, None, ov)
    s = score_project(folder).sections
    assert s.names is None and s.edges_from == "confirmed"
    assert (s.edges.truth, s.edges.hits) == (2, 1)  # the drop, and an edge only the user knew
    assert s.count == 5 and s.fours == s.eights == 1.0 and s.longest_bars == 32
    f = tmp_path / "sections_x.json"
    f.write_text(json.dumps(dict(status="machine-assisted", end=240.0, match=dict(duration_s=st.duration_s, music_start=st.music_span[0]),
                                 sections=[dict(t=0, kind="intro"), dict(t=bar_t(33), kind="drop"), dict(t=bar_t(65), kind="groove")])))
    assert labels_for(st, tmp_path) is not None
    assert labels_for(st.model_copy(update={"duration_s": st.duration_s + 9}), tmp_path) is None
    s = score_project(folder, sections_from=f).sections
    assert s.edges_from == "labels" and s.edges.recall == 1.0 and 0.8 < s.names < 1.0
    assert main(["--sections", str(f), str(folder)]) == 0
    assert "labels: machine-assisted" in capsys.readouterr().out


def test_the_labelled_set_reads():
    from boothsync.score import LABELS_DIR, load_labels
    lab = load_labels(LABELS_DIR / "sections_013.json")
    assert "NOT YET CHECKED" in lab.status and len(lab.sections) == 100
    assert [x.t for x in lab.sections] == sorted(x.t for x in lab.sections)
