"""Music analysis routes: the effective analysis, re-run, user overrides, stem cache.

Mutating routes (POST / PATCH / DELETE) pass the app's Host and Origin guards like every other
mutating route (boothsync.local_guard)."""
from __future__ import annotations

import logging
from typing import Any

from fastapi import APIRouter, Body, Depends
from pydantic import ValidationError

from boothsync.analysis.effective import InvalidOp, OpsBody
from boothsync.api.services import ApiError, Services, get_services
from boothsync.jobs.queue import Job

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/projects/{project_id}/analysis")


@router.get("")
def get_analysis(project_id: str, svc: Services = Depends(get_services)) -> dict:
    return svc.analysis_view(project_id)


@router.post("")
def rerun_analysis(project_id: str, svc: Services = Depends(get_services)) -> Job:
    return svc.reanalyze(project_id)


@router.patch("/overrides")
def patch_overrides(project_id: str, body: Any = Body(None), svc: Services = Depends(get_services)) -> dict:
    """Body: {"ops": [{"op": ...}, ...]}, applied in order, all or nothing. Ops: add_drop {t},
    remove_drop {t}, move_drop {t, to}, promote_drop {t}, split_song {t}, merge_songs {t},
    rename_song {t, name}, rename_part {t, name}, shift_bars {start, end, shift: -1|1},
    confirm_bars {start, end} (the bar lines there are right: no longer contested),
    confirm_drop {t} (the drop's time is right: it counts as timed), move_part_edge {t, to},
    split_part {t, kind?}, delete_part {t}, set_part_kind {t, kind} (sections), reset, and
    restore {overrides} (replace every override with a snapshot: undo / redo / reset).
    Times are seconds on the master; a drop is named by its current time. 400 invalid_op with
    the failing op's index and a detail; 409 no_analysis without a current analysis."""
    svc.store.project_dir(project_id)  # 404 for unknown projects
    try:
        ops = OpsBody.model_validate(body).ops
    except ValidationError as exc:
        err = exc.errors()[0]
        loc = list(err.get("loc", ()))
        index = loc[1] if len(loc) > 1 and loc[0] == "ops" and isinstance(loc[1], int) else None
        where = ".".join(str(x) for x in loc)
        log.warning("song map edit refused for %s: op %s: %s: %s", project_id, index, where, err.get("msg"))
        raise ApiError(400, {"error": "invalid_op", "index": index,
                             "detail": f"{where}: {err.get('msg', 'invalid')}"}) from None
    try:
        svc.patch_overrides(project_id, ops)
    except InvalidOp as exc:
        op = ops[exc.index].op if isinstance(exc.index, int) and 0 <= exc.index < len(ops) else "?"
        log.warning("song map edit refused for %s: op %s (%s): %s", project_id, exc.index, op, exc.detail)
        raise ApiError(400, {"error": "invalid_op", "index": exc.index, "detail": exc.detail}) from None
    return svc.analysis_view(project_id)


@router.delete("/stems")
def delete_stems(project_id: str, svc: Services = Depends(get_services)) -> dict:
    return svc.delete_stems(project_id)
