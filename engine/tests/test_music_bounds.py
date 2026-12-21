"""The user sets where the music starts / ends (music_bounds), over the analysis' music span."""
import pytest

from boothsync.analysis.effective import InvalidOp, apply_ops, effective_analysis
from boothsync.project.models import AnalysisOverrides

from test_analysis_effective import apply, make_stored


def test_music_start_set_earlier_moves_the_span_not_the_songs():
    stored = make_stored(offset=12.0)
    base = effective_analysis(stored, AnalysisOverrides())
    assert base.music_span[0] >= 12.0
    ov = apply(stored, AnalysisOverrides(), {"op": "set_music_start", "t": 0.0})
    eff = effective_analysis(stored, ov)
    assert eff.music_span == (0.0, base.music_span[1])
    assert eff.songs[0].start == base.songs[0].start  # the songs stay the analysis' own (no cut goes stale)
    assert [b.model_dump() for b in ov.music_bounds] == [{"edge": "start", "t": 0.0}]


def test_music_end_and_reset_back_to_the_analysis():
    stored = make_stored(offset=12.0)
    base = effective_analysis(stored, AnalysisOverrides())
    ov = apply(stored, AnalysisOverrides(), {"op": "set_music_end", "t": base.music_span[1] - 30})
    assert effective_analysis(stored, ov).music_span[1] == pytest.approx(base.music_span[1] - 30)
    ov2 = apply(stored, ov, {"op": "set_music_end", "t": None})
    assert ov2.music_bounds == [] and effective_analysis(stored, ov2).music_span == base.music_span


def test_setting_again_replaces_and_too_short_is_refused():
    stored = make_stored(offset=12.0)
    ov = apply(stored, AnalysisOverrides(), {"op": "set_music_start", "t": 1.0}, {"op": "set_music_start", "t": 2.0})
    assert [b.t for b in ov.music_bounds] == [2.0]
    m1 = effective_analysis(stored, ov).music_span[1]
    with pytest.raises(InvalidOp, match="at least 10 s"):
        apply(stored, ov, {"op": "set_music_start", "t": m1 - 5})
    with pytest.raises(InvalidOp):
        apply(stored, ov, {"op": "set_music_start", "t": -1.0})


def test_reset_clears_the_music_bounds_too():
    stored = make_stored(offset=12.0)
    ov = apply(stored, AnalysisOverrides(), {"op": "set_music_start", "t": 0.0}, {"op": "reset"})
    assert ov.music_bounds == []


def test_without_a_set_edge_the_songs_are_the_analysis_own():
    stored = make_stored(offset=12.0)
    stored.music_span = (stored.music_span[0] - 5.0, stored.music_span[1])  # the analysis' music starts before song 1
    from boothsync.analysis.effective import _effective_songs  # noqa: F401  (the same songs, unchanged)
    eff = effective_analysis(stored, AnalysisOverrides())
    assert eff.songs[0].start > eff.music_span[0]
