"""Clip bank routes: save a drop, a part or a range as a named clip (project.json `clips`).

Mutating routes (PATCH) pass the app's Host and Origin guards like every other mutating route
(setcut.local_guard). Clip routes never read or write the edit (edit/edit.json). Rendering a clip is
Phase 4; this only keeps the bank."""
from __future__ import annotations

from typing import Any

from fastapi import APIRouter, Body, Depends
from pydantic import ValidationError

from setcut.analysis.effective import EffectiveAnalysis, effective_analysis
from setcut.analysis.store import is_current
from setcut.api.services import ApiError, Services, get_services
from setcut.clips import InvalidOp, OpsBody, apply_ops, clip_views, needs_analysis
from setcut.project.models import Project

router = APIRouter(prefix="/api/projects/{project_id}/clips")


def _current(svc: Services, pid: str, project: Project) -> EffectiveAnalysis | None:
    """The effective analysis, only when the stored one is of the current master."""
    try:
        stored = svc.stored_analysis(pid)
    except ApiError:
        return None
    master = project.master_audio
    if stored is None or master is None or not is_current(stored, master):
        return None
    return effective_analysis(stored, project.analysis_overrides)


@router.get("")
def get_clips(project_id: str, svc: Services = Depends(get_services)) -> dict:
    project = svc.load(project_id)
    a = _current(svc, project_id, project)
    return {"clips": [v.model_dump(mode="json") for v in clip_views(project.clips, a)]}


@router.patch("")
def patch_clips(project_id: str, body: Any = Body(None), svc: Services = Depends(get_services)) -> dict:
    """Body: {"ops": [...]}, applied in order, all or nothing. Ops: add_drop {t} (a visible drop; one that
    already has a clip adds nothing and answers `existing`), add_span {start, end, name?} (ends snap to
    downbeats), rename {id, name | null} (blank = the automatic name), remove {id}, restore {clips}
    (undo / redo). Answers {clips, added, existing}. 400 invalid_op with the failing op's index;
    409 no_analysis for add_drop / add_span without a current analysis."""
    svc.store.project_dir(project_id)  # 404 for unknown projects
    try:
        ops = OpsBody.model_validate(body).ops
    except ValidationError as exc:
        err = exc.errors()[0]
        loc = list(err.get("loc", ()))
        index = loc[1] if len(loc) > 1 and loc[0] == "ops" and isinstance(loc[1], int) else None
        where = ".".join(str(x) for x in loc)
        raise ApiError(400, {"error": "invalid_op", "index": index,
                             "detail": f"{where}: {err.get('msg', 'invalid')}"}) from None

    def apply(p: Project) -> dict:
        a = _current(svc, project_id, p)
        if a is None and needs_analysis(ops):
            raise ApiError(409, {"error": "no_analysis",
                                 "detail": "Wait for the music analysis to finish, then try again."})
        duration = a.duration_s if a is not None else (p.master_audio.duration_s if p.master_audio else None)
        try:
            clips, added, existing = apply_ops(p.clips, a, ops, duration)
        except InvalidOp as exc:
            raise ApiError(400, {"error": "invalid_op", "index": exc.index, "detail": exc.detail}) from None
        p.clips = clips
        return {"clips": [v.model_dump(mode="json") for v in clip_views(clips, a)],
                "added": added, "existing": existing}

    return svc.mutate(project_id, apply)
