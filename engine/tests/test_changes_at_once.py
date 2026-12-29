"""Two changes made at the same moment: neither is lost."""
from __future__ import annotations

import threading

from boothsync.project import store as project_store
from boothsync.project.models import Fps
from boothsync.project.store import ProjectStore
from test_api import client, new_project  # noqa: F401


def together(monkeypatch, where, name: str, *changes) -> None:
    """Runs the changes at once, each held between reading (`where.name`) and what comes next until the other has read
    too, or until it is clear that it waits its turn."""
    met, real = threading.Barrier(len(changes)), getattr(where, name)

    def read(*a, **k):
        got = real(*a, **k)
        if threading.current_thread() in threads:
            try:
                met.wait(0.5)
            except threading.BrokenBarrierError:
                pass  # the other waits for this one to finish
        return got

    failed: list[Exception] = []

    def run(change):
        try:
            change()
        except Exception as exc:
            failed.append(exc)

    threads = [threading.Thread(target=run, args=(c,)) for c in changes]
    monkeypatch.setattr(where, name, read)
    for t in threads:
        t.start()
    for t in threads:
        t.join(30)
    monkeypatch.setattr(where, name, real)
    assert not failed and not any(t.is_alive() for t in threads)


def test_two_projects_renamed_at_once_both_keep_their_new_name(tmp_path, monkeypatch):
    store = ProjectStore(tmp_path / "projects")
    a, b = store.create("One").id, store.create("Two").id
    together(monkeypatch, project_store, "_read_registry",
             lambda: store.rename_in_registry(a, "First"), lambda: store.rename_in_registry(b, "Second"))
    listed = store._registry()
    assert (listed[a]["name"], listed[b]["name"]) == ("First", "Second")


def test_two_changes_to_one_project_are_both_saved(client, monkeypatch):  # noqa: F811
    svc, pid = client.app.state.services, new_project(client, "Gig")

    def change(**what):
        return lambda: svc.mutate(pid, lambda p: [setattr(p, k, v) for k, v in what.items()])

    faster = svc.load(pid).settings.model_copy(update={"fps": Fps(num=24, den=1)})
    together(monkeypatch, svc.store, "load", change(name="Late set"), change(settings=faster))
    after = svc.load(pid)
    assert after.name == "Late set" and after.settings.fps == Fps(num=24, den=1)


def test_the_two_do_meet(monkeypatch):
    """The tests above can fail: without a lock both read before either writes, and one change is lost."""
    class Kept:
        value = {"a": 0, "b": 0}

        def read(self):
            return dict(self.value)

        def write(self, key):
            got = self.read()
            self.value = got | {key: 1}

    kept = Kept()
    together(monkeypatch, kept, "read", lambda: kept.write("a"), lambda: kept.write("b"))
    assert sorted(kept.value.values()) == [0, 1]
