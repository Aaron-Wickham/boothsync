"""Heavy Python work done in a helper process, so the engine keeps answering at once.

A thread doesn't help with work that is all Python: it holds the interpreter, and an Undo pressed meanwhile
waits its turn over and over. `run` does the call in a helper process (started when first needed, gone
after IDLE_S without work), so the answer is the same and the engine stays free. Where no helper can be
started, or it dies, the call is made right here instead: slower to share, never a different answer.

`fn` must be a module's own function and its arguments and answer plain data (they cross to the helper).
"""
from __future__ import annotations

import logging
import multiprocessing
import os
import pickle
import threading
import time
from collections.abc import Callable
from concurrent.futures import ProcessPoolExecutor
from concurrent.futures.process import BrokenProcessPool
from typing import Any

log = logging.getLogger(__name__)

IDLE_S = 20.0
WORKERS = 1  # a second one only took processor time from the edits it is here to protect (measured); started as needed

_guard = threading.Lock()
_pool: ProcessPoolExecutor | None = None
_busy = 0
_timer: threading.Timer | None = None


def _leave_with(parent: int) -> None:
    """In the helper: gone when the engine is, however it went (a force quit doesn't say goodbye)."""
    def watch() -> None:
        while os.getppid() == parent:
            time.sleep(1)
        os._exit(0)

    threading.Thread(target=watch, name="boothsync-parent-watch", daemon=True).start()


def _take() -> ProcessPoolExecutor:
    global _pool, _busy, _timer
    with _guard:
        if _timer is not None:
            _timer.cancel()
            _timer = None
        if _pool is None:
            _pool = ProcessPoolExecutor(max_workers=WORKERS, mp_context=multiprocessing.get_context("spawn"),
                                        initializer=_leave_with, initargs=(os.getpid(),))
        _busy += 1
        return _pool


def _give_back() -> None:
    global _busy, _timer
    with _guard:
        _busy -= 1
        if _busy == 0 and _pool is not None:
            _timer = threading.Timer(IDLE_S, stop, kwargs={"idle_only": True})
            _timer.daemon = True
            _timer.start()


def stop(*, idle_only: bool = False) -> None:
    """End the helper (the engine is closing, or it had nothing to do for a while)."""
    global _pool, _timer
    with _guard:
        if idle_only and _busy:
            return
        pool, _pool = _pool, None
        if _timer is not None:
            _timer.cancel()
            _timer = None
    if pool is not None:
        pool.shutdown(wait=False, cancel_futures=True)


def _drop(pool: ProcessPoolExecutor) -> None:
    """A helper that died: the next call starts a new one."""
    global _pool
    with _guard:
        if _pool is pool:
            _pool = None
    pool.shutdown(wait=False)


def run(fn: Callable[..., Any], *args: Any) -> Any:
    """`fn(*args)`, worked out in the helper process. What `fn` raises is raised here."""
    try:
        pickle.dumps((fn, args))
    except (pickle.PicklingError, AttributeError, TypeError):  # can't cross to another process
        return fn(*args)
    pool = _take()
    try:
        try:
            future = pool.submit(fn, *args)
        except (RuntimeError, OSError):  # closing down, or no process to be had
            log.warning("no helper process, working in the engine", exc_info=True)
            _drop(pool)
            return fn(*args)
        try:
            return future.result()
        except BrokenProcessPool:
            log.warning("the helper process ended early, working in the engine")
            _drop(pool)
            return fn(*args)
    finally:
        _give_back()
