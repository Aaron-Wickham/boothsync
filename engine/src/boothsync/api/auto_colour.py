"""Auto grade: one press that makes one camera look good and brings the others to it (boothsync.auto_grade).

- POST   /api/projects/{id}/colour/auto  {reference_id?, replace?} -> the colour view with `before` and `after`: what to
                                          PUT to take it back or make it again
- DELETE                                  the same, with what Auto grade wrote taken off, and Match colour as it was
- PUT                                     {cameras, auto, match}: one of those states -> the colour view

What it writes is ordinary Light settings on each camera. A control changed by hand since is kept, unless `replace`. It
takes Match colour's place, so that is turned off with it. Until its look is signed off it is off: BOOTHSYNC_AUTO_GRADE=1.
"""
from __future__ import annotations

from dataclasses import replace
from typing import Any

from fastapi import APIRouter, Body, Depends
from pydantic import BaseModel, ConfigDict, ValidationError

from boothsync import colour_samples
from boothsync.api import export as ex
from boothsync.api.edit_service import EditService
from boothsync.api.services import ApiError, Services, get_services
from boothsync.auto_grade import LIGHT, Shots, solve
from boothsync.camera_colour import asked, is_graded, is_log, profile_of
from boothsync.edit.footage import recording_spans
from boothsync.grade import as_drawn, file_of, mood_of
from boothsync.looks import is_plain
from boothsync.paths import env
from boothsync.project.grading import AutoCamera, AutoGrade, Grade
from boothsync.project.models import Camera, ColourMatch, Project

router = APIRouter(prefix="/api/projects/{project_id}/colour/auto")

_BESIDE = ("whites", "vibrance")  # the rest of the Light tool: Auto grade never moves them


class State(BaseModel):
    """The part of a project Auto grade changes."""

    model_config = ConfigDict(extra="forbid")
    cameras: dict[str, Grade]
    auto: AutoGrade | None
    match: ColourMatch


def available() -> bool:
    return env("AUTO_GRADE", "0") == "1"


def _unused(project: Project, camera_id: str) -> bool:
    """Light was already switched off when Auto grade first came: drawn nowhere, so nothing on it counts. Switched off
    since, to compare, everything on it does."""
    grade, auto = project.grade.cameras.get(camera_id), project.grade.auto
    return grade is not None and "light" in grade.off and not (auto and camera_id in auto.cameras)


def by_hand(project: Project, camera_id: str) -> frozenset[str]:
    """The controls that say something else than Auto grade left there (or than a new camera has)."""
    if _unused(project, camera_id):
        return frozenset()
    grade = project.grade.cameras.get(camera_id) or Grade()  # none: everything was put back to nothing
    done = project.grade.auto.cameras.get(camera_id) if project.grade.auto else None
    wrote = done.wrote if done else Grade()
    return frozenset(n for n in LIGHT if getattr(grade, n) != getattr(wrote, n))


def _with(grade: Grade | None, light: Grade, held: frozenset[str], unused: bool = False) -> Grade:
    """The camera's grade with `light`'s settings on every control that isn't held. `unused`: nothing on Light counted."""
    new = Grade()
    change: dict[str, Any] = {n: getattr(light, n) for n in LIGHT if n not in held}
    if unused:
        change |= {n: getattr(new, n) for n in _BESIDE}
    return Grade.model_validate((grade or new).model_dump() | change)


def _light_on(grade: Grade | None) -> Grade:
    grade = grade or Grade()
    return Grade.model_validate(grade.model_dump() | {"off": [t for t in grade.off if t != "light"]})


def _state(p: Project) -> State:
    return State(cameras=dict(p.grade.cameras), auto=p.grade.auto, match=p.colour_match)


def _put(p: Project, s: State) -> None:
    here = {c.id for c in p.cameras}
    p.grade.cameras = {k: g for k, g in s.cameras.items() if k in here and not g.plain}
    p.grade.auto = s.auto.model_copy(update={"cameras": {k: c for k, c in s.auto.cameras.items() if k in here}}) if s.auto else None
    p.colour_match = s.match


def view(project: Project) -> dict:
    """What the screen says about it: whether it can be used, and each camera it graded."""
    auto = project.grade.auto
    out: dict = {"available": available(), "done": None}
    if auto is not None:
        out["done"] = {"reference_id": auto.reference_id, "chosen": auto.chosen,
                       "cameras": [{"camera_id": c.id, "state": auto.cameras[c.id].state, "held_dark": auto.cameras[c.id].held_dark,
                                    "kept": len(by_hand(project, c.id))} for c in project.cameras if c.id in auto.cameras]}
    return out


def _filmed(cam: Camera) -> list:
    return [r for r in cam.recordings if r.media and r.media[0].width]


def _answer(es: EditService, svc: Services, project_id: str, before: State | None = None, after: State | None = None) -> dict:
    from boothsync.api.colour import _view

    states = {k: s.model_dump(mode="json") for k, s in (("before", before), ("after", after)) if s is not None}
    return _view(es, svc, project_id) | states


def _changed(svc: Services, project_id: str, change) -> tuple[State, State]:
    def apply(p: Project) -> tuple[State, State]:
        before = _state(p).model_copy(deep=True)
        change(p)
        return before, _state(p).model_copy(deep=True)

    return svc.mutate(project_id, apply)


class Ask(BaseModel):
    model_config = ConfigDict(extra="forbid")
    reference_id: str | None = None
    replace: bool = False


@router.post("")
def grade(project_id: str, body: Ask, es: EditService = Depends(ex.get_edit_service), svc: Services = Depends(get_services)) -> dict:
    if not available():
        raise ApiError(404, {"error": "not_available", "detail": "Auto grade isn't in this version yet."})
    c = es.context(project_id)
    if c.a is None:
        raise ApiError(409, {"error": "no_analysis", "detail": "Wait for the music analysis to finish, then try again."})
    folder = svc.store.project_dir(project_id)
    project = as_drawn(svc.load(project_id), folder)
    cams = [x for x in project.cameras if _filmed(x)]
    if body.reference_id is not None and body.reference_id not in {x.id for x in cams}:
        raise ApiError(404, {"error": "unknown_camera", "detail": "That camera isn't in the project any more."})
    unsure = next((x for x in cams if any(asked(r) for r in x.recordings)), None)
    if unsure is not None:
        raise ApiError(409, {"error": "how_filmed", "detail": f"Say how {unsure.label} was filmed first.", "camera_id": unsure.id})

    seen = colour_samples.sample(project, folder, c.a.music_span, recording_spans(project))
    shots = []
    for cam in cams:
        got, held = seen[cam.id], frozenset() if body.replace else by_hand(project, cam.id)
        own = _light_on(project.grade.cameras.get(cam.id)).live
        mood = mood_of(project, cam.id)
        look = replace(got.look, mood=None if is_plain(mood) else mood, file=file_of(project, folder, mood))
        # what was done with the other tools stays under the new settings, and they are solved with it on
        hand = _with(own, Grade(), held, _unused(project, cam.id))
        thin = any(is_log(profile_of(r)) and (r.media[0].bit_depth or 8) <= 8 for r in _filmed(cam))
        shots.append(Shots(cam.id, look, got.moments, thin=thin, hand=hand, held=held, done=is_graded(cam)))
    # the user's own choice stands until they make another
    was = project.grade.auto
    chosen = body.reference_id or (was.reference_id if was and was.chosen else None)
    lead, results = solve(shots, chosen)
    if lead is None:
        raise ApiError(409, {"error": "nothing_to_see", "detail": "There's too little picture during the music to grade by."})

    def change(p: Project) -> None:
        here = {x.id for x in p.cameras}
        done: dict[str, AutoCamera] = {}
        for r in results:
            if r.camera_id not in here:
                continue
            held = frozenset() if body.replace else by_hand(p, r.camera_id)
            new = _with(_light_on(p.grade.cameras.get(r.camera_id)), r.grade, held, _unused(p, r.camera_id))
            # a control kept by hand is by hand again next time: what was written there is what it had before it was moved
            before = p.grade.auto.cameras.get(r.camera_id) if p.grade.auto else None
            wrote = {n: getattr(before.wrote if before else Grade(), n) if n in held else getattr(r.grade, n) for n in LIGHT}
            done[r.camera_id] = AutoCamera(state=r.state, wrote=Grade(**wrote), held_dark=r.held_dark)
            if new.plain:
                p.grade.cameras.pop(r.camera_id, None)
            else:
                p.grade.cameras[r.camera_id] = new
        p.grade.auto = AutoGrade(reference_id=lead, chosen=chosen is not None and chosen == lead, cameras=done,
                                 matched=p.colour_match.on or bool(p.grade.auto and p.grade.auto.matched))
        if p.colour_match.on:
            p.colour_match = p.colour_match.model_copy(update={"on": False})

    before, after = _changed(svc, project_id, change)
    return _answer(es, svc, project_id, before, after)


@router.delete("")
def remove(project_id: str, es: EditService = Depends(ex.get_edit_service), svc: Services = Depends(get_services)) -> dict:
    """What Auto grade wrote, taken off; what was changed by hand since stays."""
    def change(p: Project) -> None:
        for cam_id in p.grade.auto.cameras if p.grade.auto else ():
            grade = p.grade.cameras.get(cam_id)
            if grade is None:
                continue
            new = _with(grade, Grade(), by_hand(p, cam_id))
            if new.plain:
                p.grade.cameras.pop(cam_id)
            else:
                p.grade.cameras[cam_id] = new
        if p.grade.auto and p.grade.auto.matched:
            p.colour_match = p.colour_match.model_copy(update={"on": True})
        p.grade.auto = None

    before, after = _changed(svc, project_id, change)
    return _answer(es, svc, project_id, before, after)


@router.put("")
def put(project_id: str, body: Any = Body(None), es: EditService = Depends(ex.get_edit_service), svc: Services = Depends(get_services)) -> dict:
    try:
        state = State.model_validate(body)
    except ValidationError as exc:
        first = exc.errors()[0]
        raise ApiError(400, {"error": "invalid_body", "detail": f"{'.'.join(map(str, first.get('loc', ())))}: {first.get('msg')}"}) from None
    svc.mutate(project_id, lambda p: _put(p, state))
    return _answer(es, svc, project_id)
