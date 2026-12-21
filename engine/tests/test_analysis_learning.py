"""Drop scores learned from the user's answers (boothsync.analysis.learning)."""
from __future__ import annotations

import json

import numpy as np
import pytest

from boothsync import music_settings
from boothsync.analysis import learning as L
from boothsync.analysis.effective import effective_analysis
from boothsync.analysis.store import save_analysis
from boothsync.analysis.structure import Drop
from boothsync.project.models import AnalysisOverrides, DropMove, DropRef

from test_analysis_effective import bar_t, make_stored

N_DROPS = 24


def many_drops():
    """Possible drops every 4 bars from bar 5: even ones full/medium, odd ones kick-only."""
    out = []
    for k in range(N_DROPS):
        b = 5 + 4 * k
        full = k % 2 == 0
        out.append(Drop(id=f"d{k + 1}", t=bar_t(b), bar=b, confidence="medium", kind="full" if full else "kick_only",
                        absence_bars=8, score=0.7 if full else 0.2))
    return out


def answers(drops, real=lambda d: d.kind == "full") -> AnalysisOverrides:
    ov = AnalysisOverrides()
    for d in drops:
        (ov.drops_promoted if real(d) else ov.drops_dismissed).append(DropRef(t=d.t))
    return ov


def test_answers_label_the_candidates_they_name():
    st = make_stored()
    d1, d2 = st.drops
    ov = AnalysisOverrides(drops_removed=[DropRef(t=d1.t + 0.1)], drops_promoted=[DropRef(t=d2.t)])
    assert [(d.id, y) for d, y in L.labelled(st, ov)] == [("d1", 0), ("d2", 1)]
    ov = AnalysisOverrides(drops_moved=[DropMove(from_t=d1.t, to_t=d1.t + 2)], drops_dismissed=[DropRef(t=d2.t)])
    assert [(d.id, y) for d, y in L.labelled(st, ov)] == [("d1", 1), ("d2", 0)]
    # a drop the user added back where the analysis had one is a yes for it; an unanswered one is no label
    assert [(d.id, y) for d, y in L.labelled(st, AnalysisOverrides(drops_added=[DropRef(t=d2.t + 1.0)]))] == [("d2", 1)]
    assert L.labelled(st, AnalysisOverrides()) == []


def test_fit_learns_a_separable_rule():
    rng = np.random.default_rng(0)
    X = rng.standard_normal((80, 3))
    y = (X[:, 0] - 0.5 * X[:, 2] > 0).astype(float)
    mean, std, w, b = L.fit(X, y)
    p = 1 / (1 + np.exp(-(((X - mean) / std) @ w + b)))
    assert np.mean((p > 0.5) == (y == 1)) > 0.95
    assert w[0] > 0 and w[2] < 0


def _project(tmp_path, name, stored, ov):
    from datetime import datetime, timezone
    from boothsync.project.models import Project

    folder = tmp_path / name
    folder.mkdir()
    p = Project(id=name, name=name, created_at=datetime.now(timezone.utc), analysis_overrides=ov)
    (folder / "project.json").write_text(p.model_dump_json(), encoding="utf-8")
    save_analysis(folder, stored)
    return folder


def test_train_needs_enough_answers_of_both_kinds(tmp_path):
    st = make_stored(drops=many_drops())
    few = _project(tmp_path, "few", st, answers(st.drops[:6]))
    assert L.train([few]) is None  # 6 answers
    one_kind = _project(tmp_path, "yes", st, answers(st.drops, real=lambda d: True))
    assert L.train([one_kind]) is None
    both = _project(tmp_path, "both", st, answers(st.drops))
    m = L.train([both, few, tmp_path / "missing"])
    assert m is not None and m.n == N_DROPS + 6 and m.projects == 2 and m.positives == N_DROPS // 2 + 3
    full, kick = st.drops[0], st.drops[1]
    pf, pk = m.predict(np.vstack([L.candidate_features(st, full), L.candidate_features(st, kick)]))
    assert pf > 0.8 > 0.2 > pk


def test_blend_share_grows_with_answers_and_is_nothing_under_twenty():
    assert L.share(19) == 0.0 and L.blend(0.7, 0.0, 19) == 0.7
    assert 0 < L.share(20) < L.share(200) < L.MAX_SHARE
    assert L.blend(0.5, 1.0, 40) == pytest.approx(0.5 + 0.5 * L.MAX_SHARE * 0.5)


def test_the_kept_model_reorders_possible_drops_but_never_shows_or_hides_one(tmp_path):
    st = make_stored(drops=many_drops())
    # the user says the kick-only ones are the real drops here
    folder = _project(tmp_path, "p", st, answers(st.drops, real=lambda d: d.kind == "kick_only"))
    m = L.train([folder])
    L.save_model(m)
    assert L.active_model() is not None
    eff = effective_analysis(st, AnalysisOverrides())
    plain = effective_analysis(st, AnalysisOverrides(), learned=None)
    kick = [d for d in eff.drops if d.kind == "kick_only"]
    assert all(d.learned is not None and d.learned > 0.5 for d in kick)
    assert min(d.score for d in kick) > max(d.score for d in plain.drops if d.kind == "kick_only")
    assert [d.visible for d in eff.drops] == [d.visible for d in plain.drops]
    # switched off in settings: the analysis' own scores
    music_settings.update_settings(learn_from_answers=False)
    assert L.active_model() is None
    assert [d.score for d in effective_analysis(st, AnalysisOverrides()).drops] == [d.score for d in plain.drops]


def test_a_model_from_another_version_is_ignored(tmp_path):
    st = make_stored(drops=many_drops())
    m = L.train([_project(tmp_path, "p", st, answers(st.drops))])
    L.model_path().parent.mkdir(parents=True, exist_ok=True)
    L.model_path().write_text(json.dumps({**json.loads(m.model_dump_json()), "names": ["x"]}), encoding="utf-8")
    assert L.load_model() is None
    L.model_path().write_text("not json", encoding="utf-8")
    assert L.load_model() is None


def test_retrain_reads_every_registered_project_and_forgets_a_thin_model(tmp_path):
    class Store:
        def __init__(self, folders):
            self.folders = folders

        def names(self):
            return {k: k for k in self.folders}

        def project_dir(self, pid):
            return self.folders[pid]

    st = make_stored(drops=many_drops())
    good = _project(tmp_path, "good", st, answers(st.drops))
    assert L.retrain(Store({"good": good})) is not None and L.model_path().is_file()
    assert L.retrain(Store({})) is None and not L.model_path().exists()


def test_the_answers_are_counted_from_the_files_and_read_again_only_when_they_change(tmp_path, monkeypatch):
    class Store:
        def __init__(self, folders):
            self.folders = folders

        def names(self):
            return {k: k for k in self.folders}

        def project_dir(self, pid):
            return self.folders[pid]

    st = make_stored(drops=many_drops())
    a = _project(tmp_path, "a", st, answers(st.drops))
    b = _project(tmp_path, "b", st, answers(st.drops[:4]))
    store = Store({"a": a, "b": b})
    assert L.summary(store) == {"answers": N_DROPS + 4, "positives": N_DROPS // 2 + 2, "projects": 2}
    reads = []
    real = L.project_samples
    monkeypatch.setattr(L, "project_samples", lambda f: reads.append(f) or real(f))
    stamp = L.answers_stamp(store)
    assert L.summary(store)["answers"] == N_DROPS + 4 and reads == []  # nothing changed: nothing read
    _project_json = b / "project.json"
    from boothsync.project.models import Project
    p = Project.model_validate_json(_project_json.read_text(encoding="utf-8"))
    p.analysis_overrides = answers(st.drops[:6])
    _project_json.write_text(p.model_dump_json(), encoding="utf-8")
    assert L.summary(store)["answers"] == N_DROPS + 6 and reads == [b]
    assert L.answers_stamp(store) != stamp
    # forget: the answers so far stop counting
    L.forget(store)
    assert L.summary(store)["answers"] == 0 and L.retrain(store) is None


def test_the_auto_learner_learns_once_per_change_and_only_when_switched_on(tmp_path):
    class Store:
        def __init__(self, folders):
            self.folders = folders

        def names(self):
            return {k: k for k in self.folders}

        def project_dir(self, pid):
            return self.folders[pid]

    st = make_stored(drops=many_drops())
    store = Store({"a": _project(tmp_path, "a", st, answers(st.drops))})
    learner = L.AutoLearner(store, delay=0.0)
    music_settings.update_settings(learn_from_answers=False)
    learner.schedule()
    assert learner.wait(10) and not L.model_path().exists() and learner.stale()
    music_settings.update_settings(learn_from_answers=True)
    learner.nudge()
    assert learner.wait(10) and L.model_path().is_file() and not learner.stale()
    first = L.model_path().stat().st_mtime_ns
    learner.schedule()  # nothing changed: not learned again
    assert learner.wait(10) and L.model_path().stat().st_mtime_ns == first
    learner.stop()
    learner.schedule()  # stopped: never again
    assert not learner.busy()
