"""Auto grade: one press that makes one camera look good and brings the others to it (boothsync.auto_grade).

- POST   /api/projects/{id}/colour/auto  {reference_id?, replace?} -> the colour view with `before` and `after`: what to
                                          PUT to take it back or make it again
- DELETE                                  the same, with what Auto grade wrote taken off, and Match colour as it was
- PUT                                     {cameras, auto, match, lights}: one of those states -> the colour view
- POST   .../auto/light                   {start, to}: the stretch of light that starts there starts at `to` instead; null: it is
                                          one with the stretch before it -> as POST

What it writes is ordinary Light settings on each camera. A control changed by hand since is kept, unless `replace`. It
takes Match colour's place, so that is turned off with it. Where the room's light changes for good
(boothsync.light_changes) each stretch is graded by itself: a camera's settings are those of the longest one, and the others
add to them (`ProjectGrade.lights`). BOOTHSYNC_AUTO_GRADE=0 takes it away.
"""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import replace
from itertools import pairwise
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, Depends
from pydantic import BaseModel, ConfigDict, ValidationError

from boothsync import colour_samples, light_changes
from boothsync.api import export as ex
from boothsync.api.edit_service import EditService
from boothsync.api.services import ApiError, Services, get_services
from boothsync.auto_grade import LIGHT, Result, Shots, solve
from boothsync.camera_colour import asked, is_graded, is_log, profile_of
from boothsync.colour_samples import Sampled
from boothsync.edit.footage import recording_spans
from boothsync.grade import as_drawn, file_of, mood_of
from boothsync.looks import is_plain
from boothsync.paths import env
from boothsync.project.grading import AutoCamera, AutoGrade, Grade
from boothsync.project.models import Camera, ColourMatch, LightStretch, Project

router = APIRouter(prefix="/api/projects/{project_id}/colour/auto")

_BESIDE = ("whites", "vibrance")  # the rest of the Light tool: Auto grade never moves them


class State(BaseModel):
    """The part of a project Auto grade changes."""

    model_config = ConfigDict(extra="forbid")
    cameras: dict[str, Grade]
    auto: AutoGrade | None
    match: ColourMatch
    lights: list[LightStretch] = []
    unlit: list[str] = []
    here: list[str] | None = None  # the cameras there were: one split off since keeps what it has


def available() -> bool:
    return env("AUTO_GRADE", "1") != "0"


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
    return State(cameras=dict(p.grade.cameras), auto=p.grade.auto, match=p.colour_match, lights=p.grade.lights, unlit=p.grade.unlit, here=[c.id for c in p.cameras])


def _put(p: Project, s: State) -> None:
    here = {c.id for c in p.cameras}
    new = here - set(s.here) if s.here is not None else set()
    p.grade.cameras = {k: g for k, g in s.cameras.items() if k in here and not g.plain} | {k: g for k, g in p.grade.cameras.items() if k in new}
    p.grade.unlit = sorted({k for k in s.unlit if k in here} | (new & set(p.grade.unlit)))
    had = {x.start: x.cameras for x in p.grade.lights}
    p.grade.auto = s.auto.model_copy(update={"cameras": {k: c for k, c in s.auto.cameras.items() if k in here}}) if s.auto else None
    p.colour_match = s.match
    p.grade.lights = [x.model_copy(update={"cameras": {k: g for k, g in (x.cameras | {k: g for k, g in had.get(x.start, {}).items() if k in new}).items() if k in here}}) for x in sorted(s.lights, key=lambda x: x.start)]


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


def _edited(es: EditService, project_id: str, music: tuple[float, float]) -> tuple[float, float]:
    """From the first cut of the set to the end of its last one; the music before there are any."""
    from boothsync.api.colour import set_shots

    shots = set_shots(es, project_id)
    return (min(s.start for s in shots), max(s.end for s in shots)) if shots else music


def _added(there: list[Result], most: list[Result], kept: Mapping[str, frozenset[str]]) -> dict[str, Grade]:
    """What one stretch of light needs on top of the settings of the longest. A control set by hand is the same in all."""
    base = {r.camera_id: r.grade for r in most}
    out = {}
    for r in there:
        if r.state == "needs_look" or r.camera_id not in kept:
            continue
        own = base[r.camera_id]
        more = {n: round(getattr(r.grade, n) - getattr(own, n), 2) for n in LIGHT if n != "saturation" and n not in kept[r.camera_id]}
        if "saturation" not in kept[r.camera_id] and own.saturation:
            more["saturation"] = round(100 * r.grade.saturation / own.saturation, 1)
        if not (g := Grade(**more)).plain:
            out[r.camera_id] = g
    return out


def _stretches(starts: list[float], whole: tuple[float, float]) -> list[tuple[float, float]]:
    return list(pairwise([whole[0], *(t for t in starts if whole[0] < t < whole[1]), whole[1]]))


def _shots(project: Project, folder: Path, cams: list[Camera], held: Mapping[str, frozenset[str]], seen: Mapping[str, Sampled]) -> list[Shots]:
    out = []
    for cam in cams:
        got = seen[cam.id]
        own = _light_on(project.grade.cameras.get(cam.id)).live
        mood = mood_of(project, cam.id)
        look = replace(got.look, mood=None if is_plain(mood) else mood, file=file_of(project, folder, mood))
        # what was done with the other tools stays under the new settings, and they are solved with it on
        hand = _with(own, Grade(), held[cam.id], _unused(project, cam.id))
        thin = any(is_log(profile_of(r)) and (r.media[0].bit_depth or 8) <= 8 for r in _filmed(cam))
        out.append(Shots(cam.id, look, got.moments, thin=thin, hand=hand, held=held[cam.id], done=is_graded(cam)))
    return out


def own_lights(es: EditService, svc: Services, project_id: str) -> list[LightStretch]:
    """Where this set's own light changes, with what each stretch needs on top of the grade its cameras have, which stays as
    it is: that of the longest stretch. For a set whose grade came from another set of its night (boothsync.carry)."""
    c = es.context(project_id)
    folder = svc.store.project_dir(project_id)
    project = as_drawn(svc.load(project_id), folder)
    auto = project.grade.auto
    cams = [x for x in project.cameras if _filmed(x)]
    if c.a is None or auto is None or not available() or any(asked(r) for x in cams for r in x.recordings):
        return []
    spans, whole = recording_spans(project), _edited(es, project_id, c.a.music_span)
    lights = _stretches(light_changes.find_once(project, folder, whole, spans), whole)
    if len(lights) < 2:
        return []
    each = colour_samples.sample_stretches(project, folder, lights, spans)
    most = max(range(len(lights)), key=lambda i: lights[i][1] - lights[i][0])
    held = {x.id: by_hand(project, x.id) for x in cams}
    lead, results = solve(_shots(project, folder, cams, held, each[most]), auto.reference_id)
    if lead is None:
        return []
    kept = {k: h for k, h in held.items() if k in auto.cameras}
    return [LightStretch(start=start, cameras={} if i == most else _added(solve(_shots(project, folder, cams, held, each[i]), lead)[1], results, kept))
            for i, (start, _) in enumerate(lights)]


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
        raise es.svc.no_analysis(c.project)
    folder = svc.store.project_dir(project_id)
    project = as_drawn(svc.load(project_id), folder)
    cams = [x for x in project.cameras if _filmed(x)]
    if body.reference_id is not None and body.reference_id not in {x.id for x in cams}:
        raise ApiError(404, {"error": "unknown_camera", "detail": "That camera isn't in the project any more."})
    unsure = next((x for x in cams if any(asked(r) for r in x.recordings)), None)
    if unsure is not None:
        raise ApiError(409, {"error": "how_filmed", "detail": f"Say how {unsure.label} was filmed first.", "camera_id": unsure.id})

    spans = recording_spans(project)
    held = {x.id: frozenset() if body.replace else by_hand(project, x.id) for x in cams}
    # the user's own choice stands until they make another
    was = project.grade.auto
    chosen = body.reference_id or (was.reference_id if was and was.chosen else None)
    whole = _edited(es, project_id, c.a.music_span)
    if was is not None and was.lights_kept:
        starts = [x.start for x in project.grade.lights[1:]]
    else:
        starts = light_changes.find_once(project, folder, whole, spans)
    lights = _stretches(starts, whole)
    if len(lights) > 1:
        each = colour_samples.sample_stretches(project, folder, lights, spans)
    else:
        each = [colour_samples.sample(project, folder, c.a.music_span, spans)]
    most = max(range(len(lights)), key=lambda i: lights[i][1] - lights[i][0])
    lead, results = solve(_shots(project, folder, cams, held, each[most]), chosen)
    if lead is None:
        raise ApiError(409, {"error": "nothing_to_see", "detail": "There's too little picture during the music to grade by."})
    others = {i: solve(_shots(project, folder, cams, held, seen), lead)[1] for i, seen in enumerate(each) if i != most}

    def change(p: Project) -> None:
        if p.grade.lights != project.grade.lights or bool(p.grade.auto and p.grade.auto.lights_kept) != bool(was and was.lights_kept):
            raise ApiError(409, {"error": "light_moved", "detail": "The light was changed while it was grading. Try again."})
        here = {x.id for x in p.cameras}
        done: dict[str, AutoCamera] = {}
        kept = {x: frozenset() if body.replace else by_hand(p, x) for x in here}
        for r in results:
            if r.camera_id not in here:
                continue
            held = kept[r.camera_id]
            new = _with(_light_on(p.grade.cameras.get(r.camera_id)), r.grade, held, _unused(p, r.camera_id))
            # a control kept by hand is by hand again next time: what was written there is what it had before it was moved
            before = p.grade.auto.cameras.get(r.camera_id) if p.grade.auto else None
            wrote = {n: getattr(before.wrote if before else Grade(), n) if n in held else getattr(r.grade, n) for n in LIGHT}
            done[r.camera_id] = AutoCamera(state=r.state, wrote=Grade(**wrote), held_dark=r.held_dark)
            if new.plain:
                p.grade.cameras.pop(r.camera_id, None)
            else:
                p.grade.cameras[r.camera_id] = new
        p.grade.auto = AutoGrade(reference_id=lead, chosen=chosen is not None and chosen == lead, cameras=done, lights_kept=was is not None and was.lights_kept,
                                 matched=p.colour_match.on or bool(p.grade.auto and p.grade.auto.matched))
        p.grade.lights = [] if len(lights) < 2 else [
            LightStretch(start=start, cameras=_added(others[i], results, kept) if i != most else {}) for i, (start, _) in enumerate(lights)]
        p.grade.unlit = []
        if p.colour_match.on:
            p.colour_match = p.colour_match.model_copy(update={"on": False})

    before, after = _changed(svc, project_id, change)
    return _answer(es, svc, project_id, before, after)


NEAREST_S = 5.0  # a stretch of light is never shorter than this


class MoveLight(BaseModel):
    model_config = ConfigDict(extra="forbid")
    start: float
    to: float | None


@router.post("/light")
def move_light(project_id: str, body: MoveLight, es: EditService = Depends(ex.get_edit_service), svc: Services = Depends(get_services)) -> dict:
    """Moved, or one with the stretch before it. Auto grade then keeps the stretches as they are."""
    c = es.context(project_id)
    last = _edited(es, project_id, c.a.music_span)[1] if c.a is not None else float("inf")

    def change(p: Project) -> None:
        lights = p.grade.lights
        i = next((i for i, x in enumerate(lights) if i and abs(x.start - body.start) < 0.01), None)
        if i is None:
            raise ApiError(404, {"error": "no_light", "detail": "That change of light is no longer there."})
        if body.to is None:
            lights = lights[:i] + lights[i + 1:]
            only = lights[0] if len(lights) == 1 else None
            if only is not None and not only.cameras:
                lights = []
        else:
            low, high = lights[i - 1].start + NEAREST_S, lights[i + 1].start - NEAREST_S if i + 1 < len(lights) else last - NEAREST_S
            if not low <= body.to <= high:
                raise ApiError(400, {"error": "invalid_body", "detail": "to: too near the next change of light, or the end"})
            lights = [x.model_copy(update={"start": body.to}) if x is lights[i] else x for x in lights]
        p.grade.lights = lights
        if p.grade.auto is not None:
            p.grade.auto = p.grade.auto.model_copy(update={"lights_kept": True})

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
        p.grade.auto, p.grade.lights, p.grade.unlit = None, [], []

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
