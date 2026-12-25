"""Heavy work beside the engine: the same answer, whatever happens to the helper."""
import os
import threading

import pytest

from boothsync import aside
from boothsync.edit import people as pm
from boothsync.edit.people import Box, PeopleAnalysis


@pytest.fixture(autouse=True)
def _no_helper_left():
    yield
    aside.stop()


def _boom(x):
    raise ValueError(f"no {x}")


def _die():
    if os.getpid() != int(os.environ["ASIDE_TEST_PID"]):
        os._exit(1)
    return "here"


def test_the_work_is_done_in_another_process_and_its_error_comes_back():
    assert aside.run(os.getpid) != os.getpid()
    with pytest.raises(ValueError, match="no luck"):
        aside.run(_boom, "luck")


def test_a_helper_that_dies_leaves_the_work_to_the_engine(monkeypatch):
    monkeypatch.setenv("ASIDE_TEST_PID", str(os.getpid()))
    assert aside.run(_die) == "here"
    assert aside.run(os.getpid) != os.getpid()  # and the next call has a new helper


def test_what_cannot_cross_is_done_here():
    lock = threading.Lock()
    assert aside.run(lambda: os.getpid()) == os.getpid()
    assert aside.run(id, lock) == id(lock)


def _saved(tmp_path, n):
    proxy = tmp_path / "p.mp4"
    proxy.write_bytes(b"x")
    pa = PeopleAnalysis(rec_id="r1", proxy_mtime_ns=proxy.stat().st_mtime_ns, samples=[
        [Box(x=0.4 + 0.1 * (i % 3), y=0.6, w=0.3, h=0.6, conf=0.9), Box(x=0.8, y=0.5, w=0.1, h=0.3, conf=0.8)]
        for i in range(n)])
    pm.save_people(tmp_path, pa)
    return pm.load_people(tmp_path, "r1", proxy)


def test_following_the_dj_beside_the_engine_gives_the_very_same_track(tmp_path):
    pa = _saved(tmp_path, pm.ASIDE_FROM + 100)
    pins = [(10.0, 0.5, None)]
    here = pm.dj_track(pa.samples, pa.rate, "dj_face", pins, pm.LAG_S)
    asked = []
    run = aside.run
    aside.run = lambda *a: asked.append(a) or run(*a)
    try:
        assert pa.track("dj_face", pins) == here
        assert pa.track("dj_face", pins) is pa.track("dj_face", pins)
    finally:
        aside.run = run
    assert len(asked) == 1


def test_a_check_replaced_meanwhile_is_followed_as_it_was_read(tmp_path):
    pa = _saved(tmp_path, pm.ASIDE_FROM + 100)
    pm.people_path(tmp_path, "r1").unlink()
    assert pa.track("booth") == pm.dj_track(pa.samples, pa.rate, "booth", (), pm.LAG_S)
