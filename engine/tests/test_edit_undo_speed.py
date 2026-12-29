"""Undo answers at once, whatever else the engine is working out."""
import threading
import time
from types import SimpleNamespace

from boothsync.api import edit_service
from boothsync.edit import dj_track as dj
from boothsync.edit.effects import anchors_of
from boothsync.edit.people import Box, PeopleAnalysis


NOBODY = SimpleNamespace(project=SimpleNamespace(cameras=[]))  # nobody said who the DJ is


def _people(rid: str, n: int = 40, x: float = 0.4) -> PeopleAnalysis:
    return PeopleAnalysis(rec_id=rid, proxy_mtime_ns=1, samples=[[Box(x=x, y=0.6, w=0.3, h=0.6, conf=0.9)]] * n)


def test_where_the_dj_stands_is_worked_out_once_per_check(monkeypatch):
    calls = []
    monkeypatch.setattr(edit_service, "anchors_of", lambda people, _f=None: calls.append(list(people)) or anchors_of(people))
    people = {"undo-a": _people("undo-a"), "undo-b": _people("undo-b", x=0.7), "undo-none": PeopleAnalysis(
        rec_id="undo-none", proxy_mtime_ns=1, samples=[[], []])}
    monkeypatch.setattr(edit_service, "_people", lambda c: people)
    assert edit_service._anchors(NOBODY) == anchors_of(people)
    assert edit_service._anchors(NOBODY) == anchors_of(people)
    assert len(calls) == 3  # once per recording, not once per answer
    people["undo-a"] = _people("undo-a", x=0.2)  # looked for again: a new check, a new place
    assert edit_service._anchors(NOBODY) == anchors_of(people)
    assert len(calls) == 4


def test_a_file_asked_for_from_several_places_at_once_is_read_once(tmp_path):
    """A project opening asks for the same megabytes from five routes: one reads, the others wait for it."""
    path, proxy = tmp_path / "a.json", tmp_path / "p.mp4"
    path.write_text("{}")
    proxy.write_text("x")
    reads, got = [], []

    def load():
        reads.append(1)
        time.sleep(0.05)
        return object()

    ts = [threading.Thread(target=lambda: got.append(edit_service._cached("test", path, proxy, load))) for _ in range(5)]
    for t in ts:
        t.start()
    for t in ts:
        t.join()
    assert len(reads) == 1 and len({id(x) for x in got}) == 1


def test_finding_the_dj_steps_aside_for_other_work():
    """The first clip list follows the DJ through every recording: another thread keeps getting its turn."""
    samples = [[Box(x=0.4 + 0.1 * (i % 3), y=0.6, w=0.3, h=0.6, conf=0.9), Box(x=0.8, y=0.5, w=0.1, h=0.3, conf=0.8)]
               for i in range(3000)]
    done = threading.Event()
    t = threading.Thread(target=lambda: (dj.dj_track(samples, 2.0, "dj_face"), done.set()))
    slept = []
    real = time.sleep
    try:
        dj.time.sleep = lambda s: (slept.append(s), real(s))[1]
        t.start()
        t.join()
    finally:
        dj.time.sleep = real
    assert done.is_set()
    assert len(slept) >= 3000 // dj.ASIDE_EVERY
    assert max(slept) < 0.005  # never a real wait
