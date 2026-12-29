"""What the engine tidies in every project when it starts, in the background (boothsync.app's lifespan):

  - proxy encodes a crash or a kill left half-written (`proxies/*.mp4.part`, GBs each on a long set:
    boothsync.media.proxy.sweep_parts);
  - crowd stems no export uses any more (boothsync.crowd_prune).

A project whose folder isn't there (a drive not plugged in) is skipped; nothing here ever raises.
"""
from __future__ import annotations

import logging
import threading
from pathlib import Path

from boothsync.crowd_prune import prune_crowd_stems
from boothsync.media.proxy import sweep_parts

log = logging.getLogger(__name__)


def sweep_projects(store, stop: threading.Event | None = None) -> dict[str, int]:
    """Tidy every registered project now. Returns {"parts": n, "stems": n, "skipped": n} (skipped:
    offline projects). `stop`, once set, ends it before the next project."""
    counts = {"parts": 0, "stems": 0, "skipped": 0}
    try:
        ids = list(store.names())
    except Exception:  # an unreadable registry: the app says so elsewhere
        log.warning("startup sweep skipped: the project list can't be read", exc_info=True)
        return counts
    for pid in ids:
        if stop is not None and stop.is_set():
            break
        try:
            folder = Path(store.project_dir(pid))
            if not folder.is_dir():
                counts["skipped"] += 1
                continue
            proxies = folder / "proxies"
            if proxies.is_dir():
                counts["parts"] += sweep_parts(proxies)
            counts["stems"] += prune_crowd_stems(folder)
        except Exception:
            log.warning("startup sweep of project %s stopped", pid, exc_info=True)
    if counts["parts"] or counts["stems"]:
        log.info("startup sweep: %d unfinished proxies and %d unused crowd stems deleted", counts["parts"], counts["stems"])
    return counts


def start_sweep(store, stop: threading.Event | None = None) -> threading.Thread:
    """`sweep_projects` on a daemon thread: the engine answers at once, however many projects there are. Set `stop`
    and join it when the app closes."""
    t = threading.Thread(target=sweep_projects, args=(store, stop), name="boothsync-startup-sweep", daemon=True)
    t.start()
    return t
