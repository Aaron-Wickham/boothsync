"""POST /api/projects/{id}/locate: the project's missing files, found where they are now (boothsync.locate)."""
from __future__ import annotations

import logging
from pathlib import Path

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from boothsync import locate
from boothsync.api.edit import get_edit_service
from boothsync.api.edit_service import EditService
from boothsync.api.services import ApiError, Services, find_recording, get_services, project_view, require_path
from boothsync.media.ffmpeg import FFmpegError
from boothsync.media.probe import probe_file
from boothsync.media.sphere import files_of
from boothsync.project.models import Project

router = APIRouter(prefix="/api/projects/{project_id}")
log = logging.getLogger(__name__)


class LocateBody(BaseModel):
    paths: list[str]  # files, folders, or both
    rec_id: str | None = None  # one recording's files, or "master": only the music's. None: everything that is missing


def _exported(svc: Services, es: EditService, project_id: str) -> dict[str | None, str]:
    """{clip id, or None for the full set: what its finished video would be noted as now} (`last_video.fingerprint`). A
    file for an editor isn't here: it names the files where they were, so it is out of date once they move."""
    from boothsync.api.export import clip_fingerprints, export_fingerprint, video_fingerprint
    from boothsync.export.video import at_video_rate
    from boothsync.grade import as_drawn

    out: dict[str | None, str] = {}
    try:
        p = svc.load(project_id)
        if p.export_settings.last_video is not None:
            edit, c = es.current(project_id)
            drawn = at_video_rate(as_drawn(p, c.project_dir), "set")
            out[None] = video_fingerprint(p, export_fingerprint(drawn, edit.shots, c.a))
        made = {c.id for c in p.clips if c.last_export is not None and not c.last_export.path.endswith(".xml")}
        if made:
            out |= {k: v for k, v in clip_fingerprints(es, project_id, p).items() if k in made}
    except Exception:  # noqa: BLE001 - only whether a video still reads as exported
        log.info("could not tell which videos of %s are up to date", project_id, exc_info=True)
    return out


def _still_exported(p: Project, before: dict[str | None, str], after: dict[str | None, str]) -> None:
    def kept(last, key):
        same = last is not None and key in after and last.fingerprint == before.get(key)
        return last.model_copy(update={"fingerprint": after[key]}) if same else last

    p.export_settings.last_video = kept(p.export_settings.last_video, None)
    for c in p.clips:
        c.last_export = kept(c.last_export, c.id)


@router.post("/locate")
def locate_files(project_id: str, body: LocateBody, svc: Services = Depends(get_services), es: EditService = Depends(get_edit_service)) -> dict:
    """Look for the missing files in `paths` and point the project at the ones found. Only project.json is written (and
    the project's own notes of which file its preview and analysis came from): originals are only read.

    {project, found: [{rec_id, was, now}], left: [{rec_id, file, why}]}, rec_id null for the music. `why`: not_there;
    different (a file of that name is another recording: `length_s` is that one's, `was_s` the missing one's); two_fit;
    in_use (`by`: the camera that has it, null for the music); beside (a 360 camera's second file: it belongs next to the first). 400 no_paths / not_found."""
    if not body.paths:
        raise ApiError(400, {"error": "no_paths"})
    paths = [require_path(p) for p in body.paths]
    project = svc.load(project_id)
    if body.rec_id not in (None, locate.MUSIC):
        find_recording(project, body.rec_id)
    want = locate.wanted(project, body.rec_id)
    got = locate.search(project, want, paths) if want else locate.Answer()

    if got.found:
        _point_at(svc, es, project_id, got)
    heard = {f for row in [*project.room_sounds, *project.cameras] for r in row.recordings for f in r.missing}
    if project.master_audio is not None:
        heard.add(project.master_audio.path)
    return {
        "project": project_view(svc.load(project_id)),
        "found": [{"rec_id": r, "was": w.path, "now": got.found[w.path][0]} for w in want if w.path in got.found for r in w.recs],
        # a recorder's track that is turned off isn't missed
        "left": [{"rec_id": r, "file": w.gone, "why": x.why,
                  **({"by": x.by} if x.why == "in_use" else {"length_s": x.length_s, "was_s": w.info.duration_s} if x.why == "different" else {})}
                 for w in want if (x := got.left.get(w.path)) is not None and any(str(f) in heard for f in files_of(w.path, w.info.lenses)) for r in w.recs],
    }


def bring_music(svc: Services, es: EditService, project_id: str) -> None:
    """Music made in the project's own folder (a set's piece, a recorder's parts as one) comes along when the folder is
    moved or renamed, as its previews do. Left as it is, and asked for on the screen, when it can't be read."""
    p = svc.load(project_id)
    here = svc.store.project_dir(project_id) / "music"
    try:
        if p.from_event is not None and (cut := p.from_event.cut) is not None and not Path(cut.path).exists() and (now := here / Path(cut.path).name).is_file():
            svc.mutate(project_id, lambda p: setattr(p.from_event.cut, "path", str(now)))
        if p.master_audio is None or not p.master_offline or not (now := here / Path(p.master_audio.path).name).is_file():
            return
        info = probe_file(now)
        if locate.same_samples(info, p.master_audio):
            _point_at(svc, es, project_id, locate.Answer(found={p.master_audio.path: (str(now), info)}))
    except (FFmpegError, OSError):
        log.info("could not bring the music of %s along", project_id, exc_info=True)


def _point_at(svc: Services, es: EditService, project_id: str, got: locate.Answer) -> None:
    before = _exported(svc, es, project_id)
    notes = locate.Rekeyed()
    pdir = svc.store.project_dir(project_id)

    def put(p: Project) -> set[str]:
        was, files = p.master_audio, locate.with_seconds(p, got.found)
        locate.move(p, got.found)
        # before the project says so: whoever reads it next finds the analysis of this very file
        if was is not None and was.path in got.found and locate.same_samples(got.found[was.path][1], was):
            notes.music(pdir, was.path, got.found[was.path][0])
        notes.previews(pdir, p, files)
        return {r.id for row in [*p.room_sounds, *p.cameras] for r in row.recordings}

    try:
        recs = svc.mutate(project_id, put)
    except BaseException:
        notes.undo()
        raise
    if before:
        after = _exported(svc, es, project_id)
        if after != before:
            svc.mutate(project_id, lambda p: _still_exported(p, before, after))
    # what was never made for want of the files: previews, places on the music, the analysis
    project = svc.load(project_id)
    here = {r.id for row in [*project.room_sounds, *project.cameras] for r in row.recordings if not r.offline}
    came = {r.id for row in [*project.room_sounds, *project.cameras] for r in row.recordings
            if any(f in {now for now, _ in got.found.values()} for f in r.files)}
    live = {j.target for j in svc.jobs.list(project_id) if j.kind == "proxy" and j.status in ("queued", "running")}
    for rid in (recs & here & came) - live:
        if not (rec := find_recording(project, rid)).proxy_path and rec.angle_of is None:
            svc.submit_proxy(project_id, rid)
    music = project.master_audio is not None and any(now == project.master_audio.path for now, _ in got.found.values())
    svc._sync_missing(project_id, sorted(recs & here if music else recs & here & came))
    svc.analyze_if_needed(project_id)
