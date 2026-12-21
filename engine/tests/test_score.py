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
