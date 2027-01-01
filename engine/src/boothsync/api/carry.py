"""Use one set's settings on the other sets of its night (boothsync.carry).

- GET    /api/projects/{id}/carry        {sets: the other sets of its event, undo: whose settings it was given last, or null}
- POST   /api/projects/{id}/carry        {to: [project ids], groups} -> {done, failed}. One set that can't be changed doesn't stop the others
- POST   /api/projects/{id}/carry/recut  cuts this set again with what it was given; undo brings its cuts back too
- POST   /api/projects/{id}/carry/undo   {sure} takes back what this set was given. 409 changed_since when some of it was changed by now

Cuts that are there stay, the set's and every clip's, and can be exported as before (EditService.keep_cuts).
"""
from __future__ import annotations

import contextlib
import logging
import threading

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from boothsync import carry as c
from boothsync.api import export as ex
from boothsync.api.auto_colour import own_lights
from boothsync.api.edit_service import EditService, GenerateBody
from boothsync.api.services import ApiError, Services, get_services
from boothsync.edit.before import cut_print
from boothsync.edit.store import edit_path
from boothsync.jobs.queue import ProgressFn
from boothsync.project.models import Project, ProjectGrade

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/projects/{project_id}/carry")
_LIGHTS = ["grade", "lights"]
_one = threading.Lock()  # two at once would each remember half


class CarryBody(BaseModel):
    to: list[str] = Field(min_length=1, max_length=100)
    groups: list[c.Group] = Field(min_length=1)


class UndoBody(BaseModel):
    sure: bool = False


def _a_set(p: Project) -> str:
    if p.from_event is None:
        raise ApiError(409, {"error": "not_a_set", "detail": "Only the sets of one event can share settings."})
    return p.from_event.event_id


def _others(svc: Services, p: Project) -> list[dict]:
    """The other sets of the night that are on the list, in its order. One whose folder can't be read is known by its event."""
    event_id, out = _a_set(p), []
    by_event: dict[str, int] = {}
    listed = svc.store.list()
    for s in listed:
        if s.id == event_id and s.event is not None:
            by_event = {x.project_id: i for i, x in enumerate(s.event.sets) if x.project_id}
    for s in listed:
        if s.id == p.id:
            continue
        readable = s.sync_summary is not None  # only its own folder being away leaves this out
        if not readable:
            if s.id in by_event:
                out.append({"id": s.id, "name": s.name, "order": by_event[s.id], "offline": True, "has_cuts": False, "exported": False, "thumb_key": None})
            continue
        try:
            other = svc.load(s.id)
        except ApiError:
            continue
        if other.from_event is not None and other.from_event.event_id == event_id:
            home = svc.home_overview(s.id) or {}
            out.append({"id": s.id, "name": s.name, "order": other.from_event.order, "offline": False,
                        "has_cuts": edit_path(svc.store.project_dir(s.id)).is_file(),
                        "exported": home.get("exported_at") is not None, "thumb_key": home.get("thumb_key")})
    return sorted(out, key=lambda x: x["order"])


@router.get("")
def look(project_id: str, svc: Services = Depends(get_services)) -> dict:
    p = svc.load(project_id)
    had = c.remembered(svc.store.project_dir(project_id))
    return {"sets": _others(svc, p), "undo": {"from_name": had.from_name} if had is not None else None}


def _previews_again(svc: Services, pid: str, changes: list[c.Change]) -> None:
    """A camera filmed another way than it was taken for shows other colors: only then is its preview made again."""
    for cam_id in dict.fromkeys(x.at[1] for x in changes if x.at[0] == "cameras" and x.at[-1] == "color_override"):
        svc.remake_stale_previews(pid, cam_id)


def _light(es: EditService, svc: Services, pid: str, given: ProjectGrade) -> None:
    """Look for this set's own changes of light, in the background: a picture every ten seconds is read."""
    def run(progress: ProgressFn) -> None:
        progress(0.05, "Looking at the room's light")
        if svc.load(pid).grade != given:  # graded, or taken back, while this waited its turn
            return
        found = own_lights(es, svc, pid)
        if not found:
            return
        folder = svc.store.project_dir(pid)
        with _one:
            def put(p: Project) -> None:
                if p.grade != given:
                    return
                p.grade.lights = found
                had = c.remembered(folder)
                if had is not None and "color" in had.groups:
                    now = [x.model_dump(mode="json") for x in found]
                    mine = next((x for x in had.changes if x.at == _LIGHTS), None)
                    if mine is None:
                        had.changes.append(c.Change(at=_LIGHTS, had=False, has=True, now=now))
                    else:
                        mine.has, mine.now = True, now
                    c.remember(folder, had)

            svc.mutate(pid, put)

    svc.jobs.submit("light", pid, None, run, lane="analysis")  # after its music, which says where the set is


def _give(es: EditService, svc: Services, src: Project, pid: str, groups: list[c.Group]) -> dict:
    folder, src_dir = svc.store.project_dir(pid), svc.store.project_dir(src.id)
    there = svc.load(pid)
    if there.from_event is None or src.from_event is None or there.from_event.event_id != src.from_event.event_id or pid == src.id:
        raise ApiError(409, {"error": "other_event", "detail": "It isn't a set of the same event."})
    if "color" in groups:
        c.bring_color_files(src, src_dir, c.carry(src, there, ["color"]), folder)
    made: list[c.Change] = []
    given: list[ProjectGrade] = []
    had = c.remembered(folder)

    def change(p: Project) -> None:
        before = p.model_copy(deep=True)
        new = c.carry(src, before, groups)
        made.extend(c.changes(before, new))
        given.append(new.grade.model_copy(deep=True))
        # first the way back: without it nothing is changed
        c.remember(folder, c.Carried(from_id=src.id, from_name=src.name, groups=list(groups), changes=made))
        c.become(p, new)

    def change_or_forget() -> None:
        try:
            svc.mutate(pid, change)
        except BaseException:
            if given:
                with contextlib.suppress(OSError):
                    c.forget(folder) if had is None else c.remember(folder, had)
            raise

    es.keep_cuts(pid, change_or_forget)
    try:  # it has the settings by now, whatever becomes of these
        _previews_again(svc, pid, made)
        if "color" in groups and c.wants_own_light(src):
            _light(es, svc, pid, given[0])
    except (ApiError, OSError):
        log.warning("previews or light of %s were not started", pid, exc_info=True)
    cut = any(x.at[0] == "edit_settings" for x in made) and edit_path(folder).is_file()
    return {"id": pid, "name": there.name, "kept_cuts": cut}


@router.post("")
def give(project_id: str, body: CarryBody, es: EditService = Depends(ex.get_edit_service), svc: Services = Depends(get_services)) -> dict:
    src = svc.load(project_id)
    _a_set(src)
    names, done, failed = svc.store.names(), [], []
    with _one:
        for pid in dict.fromkeys(body.to):
            try:
                done.append(_give(es, svc, src, pid, body.groups))
            except ApiError as exc:
                failed.append({"id": pid, "name": names.get(pid, pid), "detail": exc.body.get("detail") or "Its drive isn't connected."})
            except (OSError, ValueError) as exc:
                log.warning("settings of %s could not be used on %s", project_id, pid, exc_info=True)
                failed.append({"id": pid, "name": names.get(pid, pid), "detail": getattr(exc, "strerror", None) or "Its settings couldn't be saved."})
    return {"done": done, "failed": failed}


@router.post("/recut")
def recut(project_id: str, es: EditService = Depends(ex.get_edit_service), svc: Services = Depends(get_services)) -> dict:
    with _one:
        folder = svc.store.project_dir(project_id)
        had, before = c.remembered(folder), es.cuts(project_id)
        if had is None or before is None:
            raise ApiError(409, {"error": "nothing_to_recut", "detail": "It has no copied settings to cut with."})
        es.generate(project_id, GenerateBody(keep_seed=True))
        made = es.cuts(project_id)
        if made is not None:
            # cut twice: undo goes back to the cuts from before the first, unless they were changed by hand in between
            first = had.recut.before if had.recut is not None and had.recut.made == cut_print(before) else before
            c.remember(folder, had.model_copy(update={"recut": c.Recut(made=cut_print(made), before=first)}))
    return {"ok": True}


@router.post("/undo")
def undo(project_id: str, body: UndoBody, es: EditService = Depends(ex.get_edit_service), svc: Services = Depends(get_services)) -> dict:
    with _one:
        p, folder = svc.load(project_id), svc.store.project_dir(project_id)
        had = c.remembered(folder)
        if had is None:
            raise ApiError(409, {"error": "nothing_to_undo", "detail": "There is nothing to take back."})
        if not body.sure and c.changed_since(p, had):
            raise ApiError(409, {"error": "changed_since"})

        def in_use(file_id: str) -> bool:  # a cut made since may have it as its look
            return any(file_id in f.read_text(encoding="utf-8", errors="ignore") for f in (folder / "edit").rglob("*.json") if f.name != "carried.json")

        if had.recut is not None:
            es.put_back_cuts(project_id, had.recut.before, had.recut.made)
        es.keep_cuts(project_id, lambda: svc.mutate(project_id, lambda p: c.become(p, c.put_back(p, had, in_use))))
        c.forget(folder)
    _previews_again(svc, project_id, had.changes)
    return {"ok": True}
