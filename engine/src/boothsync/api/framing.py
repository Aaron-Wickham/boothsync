"""Vertical framing routes: each camera framed Fixed (a slider position) or Follow the DJ, finding
the people a follow path needs, and the people samples the UI computes its own path from.

`unknown_camera` is 400 when the camera is a body key (PATCH) and 404 when it is in the path
(find-people).

Mutating routes (PATCH, POST) pass the app's Host and Origin guards like every other mutating
route (boothsync.local_guard)."""
from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, Depends, Query
from pydantic import ValidationError

from boothsync.api.edit_service import cached_people
from boothsync.api.services import ApiError, Services, find_recording, get_services
from boothsync.clips_framing import dj_of
from boothsync.edit.people import LAG_S
from boothsync.follow import way_of
from boothsync.export.video import cut_frame
from boothsync.project.models import Framing, Project, framing_for

router = APIRouter(prefix="/api/projects/{project_id}")


def _state(svc: Services, project: Project) -> dict:
    return {
        "framing": {c.id: framing_for(project, c.id).model_dump(mode="json") for c in project.cameras},
        "people": svc.people_status(project),
        "frame": cut_frame(project, "clip"),  # the size a clip's cuts are framed for
    }


@router.get("/framing")
def get_framing(project_id: str, svc: Services = Depends(get_services)) -> dict:
    """{framing: {camera_id: {mode, x, dj?}}, people: {camera_id: "none"|"running"|"done"|"failed"},
    frame: [width, height]}."""
    return _state(svc, svc.load(project_id))


@router.patch("/framing")
def patch_framing(project_id: str, body: Any = Body(None), svc: Services = Depends(get_services)) -> dict:
    """Body {camera_id: {mode?, x?, dj?}}: each given field replaces the camera's own, all or nothing.
    `dj`: every "this is the DJ" pick, [{rec_id, t, x, y}] ([] forgets them).
    400 invalid_framing (bad shape or value), 400 unknown_camera (a body key). Answers as GET."""
    svc.store.project_dir(project_id)  # 404 for unknown projects
    if not isinstance(body, dict):
        raise ApiError(400, {"error": "invalid_framing", "detail": "body must be {camera_id: {mode?, x?, dj?}}"})

    def apply(p: Project) -> None:
        cams = {c.id for c in p.cameras}
        merged: dict[str, Framing] = {}
        for cam_id, part in body.items():
            if cam_id not in cams:
                raise ApiError(400, {"error": "unknown_camera", "camera_id": cam_id})
            if not isinstance(part, dict) or not set(part) <= {"mode", "x", "dj"}:
                raise ApiError(400, {"error": "invalid_framing", "camera_id": cam_id,
                                     "detail": "expected {mode?, x?, dj?}"})
            try:
                merged[cam_id] = Framing.model_validate({**framing_for(p, cam_id).model_dump(), **part})
            except ValidationError as exc:
                raise ApiError(400, {"error": "invalid_framing", "camera_id": cam_id,
                                     "detail": exc.errors(include_url=False, include_context=False)}) from None
        p.vertical_framing.update(merged)  # only after every camera validated

    svc.mutate(project_id, apply)
    return _state(svc, svc.load(project_id))


@router.post("/framing/{camera_id}/find-people")
def find_people(project_id: str, camera_id: str, svc: Services = Depends(get_services)) -> dict:
    """Queue a people job per recording of the camera (skipping ones already done or running).
    Answers {jobs, no_proxy: [recording ids without a proxy file, framed Fixed]}. 404
    unknown_camera (a path parameter)."""
    jobs, no_proxy = svc.find_people(project_id, camera_id)
    return {"jobs": [j.model_dump(mode="json") for j in jobs], "no_proxy": no_proxy}


@router.get("/people/{rec_id}/dj")
def get_dj(project_id: str, rec_id: str, t: float = Query(..., ge=0.0, le=86400.0), svc: Services = Depends(get_services)) -> dict:
    """{x, y}: where the DJ's head is (shares of the picture) at recording time `t`, for an area that is to follow them
    (boothsync.follow). 404 no_people while nobody has been looked for in it, no_dj when they are never seen."""
    project = svc.load(project_id)
    rec = find_recording(project, rec_id)
    folder = svc.store.project_dir(project_id)
    way = way_of(project, folder, rec)
    if way is None:
        looked = rec.proxy_path and cached_people(folder, rec_id, Path(rec.proxy_path)) is not None
        raise ApiError(404, {"error": "no_dj" if looked else "no_people", "rec_id": rec_id})
    x, y = way.at(t)
    return {"x": round(x, 4), "y": round(y, 4)}


@router.get("/people/{rec_id}")
def get_people(project_id: str, rec_id: str, svc: Services = Depends(get_services)) -> dict:
    """{rate, lag, samples, track} of the recording's proxy: everyone seen in each sample, and the DJ among them
    ([head x, head y, box x, y, w, h], or null). 404 no_people when missing or stale."""
    project = svc.load(project_id)
    rec = find_recording(project, rec_id)  # KeyError -> 404
    pa = None
    if rec.proxy_path:
        pa = cached_people(svc.store.project_dir(project_id), rec_id, Path(rec.proxy_path))
    if pa is None:
        raise ApiError(404, {"error": "no_people", "rec_id": rec_id})
    return {"rate": pa.rate, "lag": LAG_S, "samples": [[b.model_dump(mode="json") for b in s] for s in pa.samples],
            "track": dj_of(project, rec_id, pa)}
