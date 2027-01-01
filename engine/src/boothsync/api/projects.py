import filecmp
import os
import threading
import uuid
from pathlib import Path

from fastapi import APIRouter, Depends, Request
from fastapi.concurrency import run_in_threadpool
from pydantic import BaseModel, Field, field_validator

from boothsync import angles
from boothsync.aim import found_for, picks_in
from boothsync.api.edit import get_edit_service
from boothsync.api.edit_service import EditService
from boothsync.api.locate import bring_music
from boothsync.api.removed import Removed
from boothsync.api.services import (
    ApiError, Services, find_camera, find_recording, get_services, project_view, require_path,
    disk_refusal,
)
from boothsync.jobs.failure import classify
from boothsync.jobs.queue import Job, ProgressFn
from boothsync.media.ffmpeg import FFmpegError
from boothsync.media.probe import probe_file
from boothsync.locate import same_samples
from boothsync.media.sphere import is_sphere
from boothsync.music_parts import join
from boothsync.project.models import (
    AnalysisOverrides, Camera, CameraZoom, ColorProfile, Fps, MediaInfo, Motion, Project, ProjectSummary, Recording, Role, SetMusic, Tracklist,
    View, standard_fps,
)
from boothsync.project.store import NotFound, ProjectExistsError, ProjectOpenError
from boothsync.project.sync_state import is_stale, pending_result
from boothsync.set_clock import within_set, zero_of
from boothsync.analysis.beats import decode_mono
from boothsync.tracklist import LOCATE_SR, TracklistError, keep_waveforms, locate, make_tracklist, master_envelope, merge_found

router = APIRouter(prefix="/api/projects")


NAME_MAX = 120


def _name_fits(name: str | None) -> None:
    if name is not None and len(name) > NAME_MAX:
        raise ApiError(400, {"error": "invalid_name", "detail": "That name is too long."})


class NewProject(BaseModel):
    name: str
    folder: str | None = None
    event: bool = False  # a whole night with several sets, rather than one


class ProjectPatch(BaseModel):
    name: str


class MasterBody(BaseModel):
    path: str
    parts: list[str] = Field(default_factory=list, max_length=400)  # every file of it, in order, when its recorder cut it into several


class CameraCreate(BaseModel):
    label: str | None = None


class CameraPatch(BaseModel):
    label: str | None = None
    source: str | None = None  # the 360 camera an angle belongs to
    role: Role | None = None
    motion: Motion | None = None
    zoom: CameraZoom | None = None  # the camera's Motion: full, half or off (the mount's default until set)
    motion_pct: int | None = Field(default=None, ge=0, le=100)  # ... as a % instead; setting `zoom` clears it
    full_set: bool | None = None  # "Use in the full set" (a portrait or odd-shaped camera is left out until set)


class ColorBody(BaseModel):
    profile: ColorProfile | None


class FilesBody(BaseModel):
    paths: list[str]


CHECKED_MAX = 500


class SettingsPatch(BaseModel):
    """The project format. Only a size and rate an edit can be built at is taken (422 otherwise):
    a zero rate or size once saved made every later edit and export call fail."""

    width: int | None = Field(default=None, ge=16, le=16384)
    height: int | None = Field(default=None, ge=16, le=16384)
    fps: Fps | None = None

    @field_validator("width", "height")
    @classmethod
    def _even(cls, v: int | None) -> int | None:
        if v is not None and v % 2:
            raise ValueError("must be an even number of pixels")
        return v

    @field_validator("fps")
    @classmethod
    def _standard(cls, v: Fps | None) -> Fps | None:
        if v is None:
            return None
        fps = standard_fps(v)
        if fps is None:
            raise ValueError("not a frame rate an edit can be built at")
        return fps


@router.get("")
def list_projects(request: Request, svc: Services = Depends(get_services)) -> list[ProjectSummary]:
    """Every project, newest first, each with what the Projects home shows (`home`, boothsync.home) and the
    steps it has done (`home.steps`, as the app bar marks them: boothsync.api.steps)."""
    from boothsync.api.steps import home_steps

    out = []
    for s in svc.store.list():
        # footage on a drive that is away still leaves a project to open: its previews, cuts and sound are here
        home = svc.home_overview(s.id, s.offline_folder) if s.sync_summary is not None else None
        if home and home["stage"]["key"] == "analysing" and not svc.analysis_running(s.id):
            # out of date, not running: it runs when the project is opened
            home = {**home, "stage": {**home["stage"], "label": "Music to analyze", "tone": "muted"}}
        if home:
            done = home_steps(request, s.id)
            home = {**home, "steps": done or []}
            if done is not None and home["stage"]["key"] in ("export", "exported"):
                # the Export step's own rule: a file newer than the edit can still be of other settings
                label, tone = ("Exported", "muted") if "export" in done else ("Ready to export", "ok")
                home["stage"] = {"key": "exported" if "export" in done else "export", "label": label, "tone": tone, "step": "export"}
        out.append(s.model_copy(update={"home": home}))
    return out


@router.get("/{project_id}/thumb")
def project_thumb(project_id: str, svc: Services = Depends(get_services)):
    """The Projects home's picture of the project (boothsync.home): a cached JPEG, 404 when there is none
    yet (no footage). The list's `home.thumb_key` names the current one, so the page can cache it."""
    from fastapi.responses import FileResponse

    from boothsync import home as home_mod
    from boothsync.analysis.store import is_current

    project = svc.load(project_id)
    stored = svc.stored_analysis(project_id)
    a = None
    if stored is not None and project.master_audio is not None and is_current(stored, project.master_audio):
        a = within_set(svc.effective(project_id, stored, project))
    pdir = svc.store.project_dir(project_id)
    src = home_mod.thumb_source(project, a, pdir)
    path = home_mod.render_thumb(pdir, src) if src else None
    if path is None:
        raise ApiError(404, {"error": "no_picture", "detail": "No footage to show yet."})
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "private, max-age=31536000, immutable"})


_NOT_MADE = {
    "disk_full": "The disk that folder is on is full. Free some space, or choose another folder.",
    "read_only": "The disk that folder is on is read-only. Choose another folder.",
    "no_access": "BoothSync isn't allowed to make a project in that folder. Choose another folder.",
    "not_made": "A project can't be made in that folder. Choose another folder.",
}


@router.post("")
def create_project(body: NewProject, svc: Services = Depends(get_services)) -> Project:
    _name_fits(body.name)
    if body.folder and "\0" in body.folder:
        raise ApiError(400, {"error": "not_made", "detail": _NOT_MADE["not_made"]})
    folder = Path(body.folder).expanduser() if body.folder else None
    try:
        return project_view(svc.store.create(body.name, folder, event=body.event))
    except ProjectExistsError as exc:
        raise ApiError(409, {"error": "project_exists", "folder": str(exc.folder)}) from None
    except OSError as exc:
        status, code = disk_refusal(exc) or (400, "not_made")
        raise ApiError(status, {"error": code, "detail": _NOT_MADE[code]}) from None


class OpenBody(BaseModel):
    folder: str


# a folder that isn't a project is the caller's to fix (400); one BoothSync has, or can't read, is a clash (409)
_OPEN_STATUS = {"folder_not_found": 400, "not_a_project": 400}


@router.post("/open")
def open_project(body: OpenBody, svc: Services = Depends(get_services), es: EditService = Depends(get_edit_service)) -> Project:
    """Put an existing project folder (one with a project.json) on the list: a project that was
    removed, or whose folder moved (the same project then points at the new place). Refusals say
    why in `detail`: folder_not_found / not_a_project (400), already_open / project_copy /
    project_unreadable (409)."""
    if not body.folder.strip():
        raise ApiError(400, {"error": "folder_not_found", "detail": "Choose the project's folder."})
    try:
        project, _moved = svc.store.open(Path(body.folder.strip()).expanduser())
    except ProjectOpenError as exc:
        raise ApiError(_OPEN_STATUS.get(exc.code, 409), {"error": exc.code, "detail": exc.detail}) from None
    bring_music(svc, es, project.id)
    project = svc.load(project.id)
    svc.jobs.publish_project_changed(project.id)
    return project_view(project)


@router.delete("/{project_id}")
def remove_project(project_id: str, svc: Services = Depends(get_services)) -> dict:
    """Remove the project from BoothSync's list, and nothing else: its folder, footage and exports
    are not touched (POST /open with `folder` brings it back). Its running jobs stop."""
    if project_id not in svc.store.names():  # one whose folder the list has lost can go too
        raise NotFound(f"unknown project: {project_id}")
    for job in svc.jobs.list(project_id):
        if job.status in ("queued", "running"):
            svc.jobs.cancel(job.id)
    folder = svc.store.forget(project_id)
    svc.forget_project(project_id)  # what was kept in memory for it (caches, its lock)
    return {"ok": True, "folder": str(folder)}


@router.get("/{project_id}")
def get_project(project_id: str, request: Request, svc: Services = Depends(get_services)) -> Project:
    project = svc.load(project_id)
    request.app.state.tighten.look(project)  # synced by an older BoothSync: lined up closer, in the background
    svc.refresh_previews(project)  # HDR previews from an older BoothSync: their colour was put on twice
    svc.refresh_people(project)  # people found by an older BoothSync: found again with body poses, in the background
    return project_view(project)


@router.patch("/{project_id}")
def rename_project(project_id: str, body: ProjectPatch, svc: Services = Depends(get_services)) -> Project:
    """Rename a project: its display name only (project.json and the registry), never its folder."""
    name = " ".join(body.name.split())
    if not name:
        raise ApiError(400, {"error": "invalid_name", "detail": "Give the project a name."})
    _name_fits(name)

    def set_it(p: Project) -> None:
        p.name = name

    svc.mutate(project_id, set_it)
    svc.store.rename_in_registry(project_id, name)
    return project_view(svc.load(project_id))


@router.get("/{project_id}/jobs")
def project_jobs(project_id: str, svc: Services = Depends(get_services)) -> list[Job]:
    """Current state of every job of the project, so a UI can recover after a websocket reconnect."""
    svc.store.project_dir(project_id)  # 404 for unknown projects
    return svc.jobs.list(project_id)


@router.put("/{project_id}/master")
def set_master(project_id: str, body: MasterBody, svc: Services = Depends(get_services)) -> Project:
    path = joined_music(svc, project_id, [require_path(p) for p in body.parts]) if len(body.parts) > 1 else require_path(body.path)
    try:
        info = probe_file(path)
    except FFmpegError as exc:
        raise ApiError(400, {"error": "unreadable_media", "path": body.path, "detail": exc.stderr_tail}) from None
    if not info.has_audio:
        raise ApiError(400, {"error": "no_audio", "path": body.path})
    current = svc.load(project_id)
    results = list(current.sync.values())
    if current.master_audio == info and results and all(r.master_path and not is_stale(r, info) for r in results):
        # the same file, unchanged since the cameras were synced to it: nothing to redo, and every
        # sync decision (accepts, nudges, offsets set by hand) stays
        return project_view(current)

    before = current.master_audio
    svc.mutate(project_id, lambda p: use_master(p, info))
    return after_master(project_id, before, svc)


def joined_music(svc: Services, project_id: str, parts: list[Path]) -> Path:
    """The files as one, in the project's folder. A job, so its progress shows, that the request waits for: what comes
    after the music (the room sound, the tracks) needs it there."""
    folder = svc.store.project_dir(project_id) / "music"
    got: list[Path] = []
    said: list[BaseException] = []

    def run(progress: ProgressFn) -> None:
        try:
            got.append(join(parts, folder, progress))
        except Exception as exc:
            said.append(exc)
            raise

    svc.jobs.wait(svc.jobs.submit("join", project_id, None, run, lane="import").id)
    if got:
        return got[0]
    no = disk_refusal(said[0]) if said and isinstance(said[0], OSError) else None
    if no is not None or (said and classify(said[0]) == "disk_full"):
        status, code = no or (507, "disk_full")
        raise ApiError(status, {"error": code, "detail": "There isn't enough space on the project's disk to join the music." if code == "disk_full" else _NOT_JOINED})
    if said and isinstance(said[0], FFmpegError):
        raise ApiError(400, {"error": "unreadable_media", "path": str(parts[0]), "detail": said[0].stderr_tail})
    raise ApiError(409, {"error": "not_joined", "detail": _NOT_JOINED})


_NOT_JOINED = "The music's files couldn't be joined. Try again."


def _place_set(p: Project, info: MediaInfo | None) -> None:
    """One of an event's sets with other music: a file somebody made of the set alone, so all of it is the set. Its own
    music back again: where it was in that."""
    s, old = p.from_event, p.master_audio
    if s is None or (old is not None and info is not None and (old.path == info.path or _moved_here(old.path, info) and same_samples(info, old))):
        return
    cut = s.cut or (SetMusic(path=old.path, zero_s=s.zero_s, end_s=s.end_s, from_s=s.from_s) if old is not None else None)
    if info is None or cut is None:
        now = {"cut": cut}
    elif info.path == cut.path or _moved_here(cut.path, info):
        now = {"zero_s": cut.zero_s, "end_s": cut.end_s, "from_s": cut.from_s, "cut": None}
    else:
        now = {"zero_s": 0.0, "end_s": info.duration_s, "from_s": None, "cut": cut}
    p.from_event = s.model_copy(update=now)
    by = p.from_event.zero_s - s.zero_s
    if by and p.tracklist is not None:  # its times are said from the set's start
        p.tracklist = p.tracklist.model_copy(update={"tracks": [t if t.t is None else t.model_copy(update={"t": t.t + by}) for t in p.tracklist.tracks]})


def _moved_here(was: str, info: MediaInfo) -> bool:
    """`info` is the file that was at `was`: the same name, and nothing there any more."""
    return Path(was).name == Path(info.path).name and not Path(was).exists()


def use_master(p: Project, info: MediaInfo | None) -> None:
    """Make `info` the project's music (None: no music), in place."""
    path = info.path if info is not None else None
    _place_set(p, info)
    if p.master_audio is not None and p.master_audio.path != path:
        # Another file is another set: the analysis edits were about the old one, so
        # they are kept with the old path and come back if that path is set again. A
        # same-path re-export keeps them in place (re-snapped to the new analysis).
        if p.analysis_overrides != AnalysisOverrides():
            p.analysis_overrides_by_master[p.master_audio.path] = p.analysis_overrides
        p.analysis_overrides = AnalysisOverrides()
        if p.tracklist is not None:  # where each track was found was in the old set
            p.tracklist = p.tracklist.model_copy(update={"tracks": [t.model_copy(update=_UNPLACED) for t in p.tracklist.tracks]})
    if path is not None and p.analysis_overrides == AnalysisOverrides():
        p.analysis_overrides = p.analysis_overrides_by_master.pop(path, AnalysisOverrides())
    p.master_audio = info
    # Every result belongs to the old master: start over (offline recordings, which
    # cannot be re-synced now, stay pending rather than keep a stale offset).
    p.sync = {rid: pending_result() for rid in p.sync}


def after_master(project_id: str, before: MediaInfo | None, svc: Services) -> Project:
    """The work a new master brings: every recording synced to it, the music analysed, the tracks found again."""
    project = svc.load(project_id)
    info = project.master_audio
    if info is None:
        return project_view(project)
    svc.sync_recordings(project)
    svc.analyze_if_needed(project_id)  # beside the sync pipeline, on its own lane
    if before is not None and before.path != info.path and project.tracklist is not None:
        project = _find_again(project_id, project, svc)
    return project_view(project)


# a track's place in the set, cleared when the set (the master) is another one
_UNPLACED = {"found_t": None, "found_end": None, "found_score": None, "found_by": None, "found_margin": None,
             "heard": None, "heard_spans": [], "drops": [], "drop_hints": [], "sung": [], "vocals_checked": False}


def _located(tl: Tracklist, project: Project) -> Tracklist:
    """`tl` with its SoundCloud tracks found in the project's master by their waveforms (boothsync.tracklist.locate)."""
    master = project.master_audio
    if master is None or project.master_offline or not any(t.waveform for t in tl.tracks):
        return tl
    try:  # about a second for a 30-minute set
        env = master_envelope(decode_mono(Path(master.path), LOCATE_SR), LOCATE_SR)
        return tl.model_copy(update={"tracks": locate(tl.tracks, env)})
    except (FFmpegError, OSError):
        return tl  # the list still counts and names the songs; nothing is found by sound


def _find_again(project_id: str, project: Project, svc: Services) -> Project:
    """After the master is replaced: the tracks are found again in the new set, by their waveforms
    now and by their files in a job (once its analysis is done)."""
    old = project.tracklist
    tl = _located(old, project)
    if tl is not old:
        def put(p: Project) -> None:
            if p.tracklist == old and p.master_audio == project.master_audio:
                p.tracklist = tl

        svc.mutate(project_id, put)
    files = list(dict.fromkeys(t.file for t in [*old.tracks, *old.not_found] if t.file))
    if files:
        try:
            svc.submit_track_files(project_id, files)
        except ApiError:
            pass  # files gone, or no analysis coming: the tracks stay unplaced until added again
    return svc.load(project_id)


@router.post("/{project_id}/cameras")
def add_camera(project_id: str, body: CameraCreate | None = None, svc: Services = Depends(get_services)) -> Camera:
    _name_fits(body.label if body else None)

    def add(p: Project) -> Camera:
        label = body.label if body and body.label else None
        if label is None:
            n = len(p.cameras) + 1
            taken = {c.label for c in p.cameras}
            while f"Cam {n}" in taken:
                n += 1
            label = f"Cam {n}"
        cam = Camera(id=uuid.uuid4().hex[:8], label=label)
        p.cameras.append(cam)
        return cam

    return svc.mutate(project_id, add)


@router.get("/{project_id}/cameras/{cam_id}/thumb")
def camera_thumb(project_id: str, cam_id: str, svc: Services = Depends(get_services)):
    """One frame of the camera's footage for its Import card (boothsync.home): 404 no_picture until a
    recording has a proxy. Sent no-cache: the browser revalidates (it changes when footage does)."""
    from fastapi.responses import FileResponse

    from boothsync import home as home_mod

    project = svc.load(project_id)
    find_camera(project, cam_id)
    pdir = svc.store.project_dir(project_id)
    src = home_mod.camera_thumb_source(project, cam_id, pdir)
    path = home_mod.render_thumb(pdir, src, prefix=f"cam-{cam_id}") if src else None
    if path is None:
        raise ApiError(404, {"error": "no_picture", "detail": "No footage to show yet."})
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "no-cache"})


@router.get("/{project_id}/cameras/{cam_id}/sphere")
def camera_sphere(project_id: str, cam_id: str, svc: Services = Depends(get_services)):
    """Everything a 360 camera sees at the time of its Import picture, 1920 wide: its angles are aimed in it.
    404 no_picture for any other camera, and until there is footage. Sent no-cache, as the thumbs."""
    from fastapi.responses import FileResponse

    from boothsync import home as home_mod

    project = svc.load(project_id)
    lead = angles.family(project, find_camera(project, cam_id))[0].id
    pdir = svc.store.project_dir(project_id)
    src = home_mod.sphere_source(project, lead, pdir)
    path = home_mod.render_thumb(pdir, src, prefix=f"sphere-{lead}", width=1920) if src else None
    if path is None:
        raise ApiError(404, {"error": "no_picture", "detail": "No 360 footage to show yet."})
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "no-cache"})


@router.get("/{project_id}/frame")
def set_frame(project_id: str, t: float, svc: Services = Depends(get_services)):
    """A small picture of the set at master time `t` (the camera the edit shows there): the Drops cards'
    frames (boothsync.home.frame_source). Cached by recording and time; 404 no_picture without footage."""
    from fastapi.responses import FileResponse

    from boothsync import home as home_mod

    project = svc.load(project_id)
    pdir = svc.store.project_dir(project_id)
    src = home_mod.frame_source(project, pdir, t)
    path = home_mod.render_thumb(pdir, src, prefix="frame", width=320, keep_others=True) if src else None
    if path is None:
        raise ApiError(404, {"error": "no_picture", "detail": "No footage there."})
    return FileResponse(path, media_type="image/jpeg", headers={"Cache-Control": "private, no-cache"})


class FolderBody(BaseModel):
    path: str
    files: list[str] | None = None  # files dropped without their folder: only these are sorted


@router.post("/{project_id}/sort-folder")
def sort_set_folder(project_id: str, body: FolderBody, svc: Services = Depends(get_services)) -> dict:
    """What a dropped set folder holds, sorted (boothsync.setfolder): the master, a camera per device
    with its files, the track files. Changes nothing; Import shows it, then adds them with the usual
    routes. 400 not_a_folder / no_media."""
    from boothsync.setfolder import FolderError, sort_folder

    svc.load(project_id)
    path = require_path(body.path)
    files = None
    if not path.is_dir():
        if not body.files:
            raise ApiError(400, {"error": "not_a_folder", "detail": "Drop a folder, or add files to a camera."})
        files = [require_path(f) for f in body.files]
        path = Path(os.path.commonpath([f.parent for f in files]))
    try:
        return sort_folder(path, files)
    except FolderError as exc:
        raise ApiError(400, {"error": "no_media", "detail": str(exc)}) from None


@router.patch("/{project_id}/cameras/{cam_id}")
def patch_camera(project_id: str, cam_id: str, body: CameraPatch, svc: Services = Depends(get_services)) -> Camera:
    _name_fits(body.label)
    _name_fits(body.source)
    # null is an answer only where nothing picked is a state of its own (an undo of the first pick)
    changes = {k: v for k, v in body.model_dump(exclude_unset=True).items() if v is not None or k in ("zoom", "motion_pct", "full_set")}

    def patch(p: Project) -> Camera:
        cam = find_camera(p, cam_id)
        for k, v in changes.items():
            if k == "label":
                angles.rename(p, cam, v)
            elif k == "source":
                angles.rename_source(p, cam, v)
            else:  # how it was held is the camera's, whichever angle says so
                setattr(angles.family(p, cam)[0] if k == "motion" else cam, k, v)
        if "zoom" in changes and "motion_pct" not in changes:
            cam.motion_pct = None
        return cam.model_copy(deep=True)

    return svc.mutate(project_id, patch)


class AngleBody(BaseModel):
    label: str | None = None
    view: View | None = None  # None: turned away from the angles there are


@router.post("/{project_id}/cameras/{cam_id}/angles")
def add_angle(project_id: str, cam_id: str, body: AngleBody | None = None, svc: Services = Depends(get_services)) -> Camera:
    """Another angle of a 360 camera: a camera of its own, cut out of the same recordings."""
    body = body or AngleBody()
    _name_fits(body.label)
    return svc.add_angle(project_id, cam_id, body.label, body.view)


class AimBody(View):
    follow: bool | None = None  # None: as it was


@router.put("/{project_id}/cameras/{cam_id}/view")
def aim_camera(project_id: str, cam_id: str, body: AimBody, svc: Services = Depends(get_services)) -> Camera:
    """Where an angle of a 360 camera looks, in all its recordings, and whether it turns with the DJ."""
    return svc.aim(project_id, cam_id, View(**body.model_dump(exclude={"follow"})), body.follow)


class FollowBody(BaseModel):
    rec_id: str
    view: View
    again: bool = False


@router.post("/{project_id}/follow")
def follow_dj(project_id: str, body: FollowBody, svc: Services = Depends(get_services)) -> dict:
    """The DJ's way around a 360 recording, for a view that looks about there: {status, progress, path}. `path`: {yaw, pitch: corners
    [recording time, degrees], middle}. `picks`: who the DJ is, where the user said so there (kept in the framing). Status "finding" (looking, or waiting to), "found", "nobody", "failed" (`again` tries once
    more) or "no_preview". Asking starts the look."""
    project = svc.load(project_id)
    rec = find_recording(project, body.rec_id)
    if not is_sphere(rec):
        raise ApiError(409, {"error": "not_360", "detail": "Only a 360 camera can be aimed."})
    got = found_for(project, rec, body.view)
    if got is not None:
        path = {"yaw": got.path.yaw, "pitch": got.path.pitch, "middle": got.path.middle} if got.path is not None else None
        return {"status": "found" if path else "nobody", "progress": 1.0, "path": path,
                "picks": [pick.model_dump(mode="json") for pick, _at in picks_in(project, angles.lead_recording(project, rec.id), got.area)]}
    job = svc.find_dj(project_id, body.rec_id, body.view, again=body.again)
    if job is None:
        return {"status": "finding" if svc.has_proxy_file(rec) else "no_preview", "progress": 0.0, "path": None}
    return {"status": "failed" if job.status in ("failed", "cancelled") else "finding", "progress": job.progress, "path": None}


class SphereBody(BaseModel):
    on: bool


@router.put("/{project_id}/cameras/{cam_id}/sphere")
def set_360(project_id: str, cam_id: str, body: SphereBody, svc: Services = Depends(get_services)) -> Camera:
    """Take a camera's 2:1 files as 360 (or not), whatever BoothSync told them to be."""
    return svc.set_360(project_id, cam_id, body.on)


@router.delete("/{project_id}/cameras/{cam_id}")
def delete_camera(project_id: str, cam_id: str, svc: Services = Depends(get_services)) -> dict:
    find_camera(svc.load(project_id), cam_id)
    return {"ok": True, "removed": svc.take_out(project_id, row_id=cam_id)}


@router.post("/{project_id}/cameras/{cam_id}/files")
def import_files(project_id: str, cam_id: str, body: FilesBody, svc: Services = Depends(get_services)) -> Job:
    find_camera(svc.load(project_id), cam_id)  # 404 before queueing
    if not body.paths:
        raise ApiError(400, {"error": "no_paths"})
    paths = [require_path(p) for p in body.paths]
    return svc.submit_import(project_id, cam_id, paths)


@router.patch("/{project_id}/settings")
def patch_settings(project_id: str, body: SettingsPatch, svc: Services = Depends(get_services)) -> Project:
    changes = body.model_dump(exclude_none=True)

    def patch(p: Project) -> None:
        p.settings = p.settings.model_copy(update={k: (body.fps if k == "fps" else v) for k, v in changes.items()})

    svc.mutate(project_id, patch)
    return project_view(svc.load(project_id))


class CheckedBody(BaseModel):
    key: str = Field(min_length=1, max_length=120)
    on: bool


@router.put("/{project_id}/checked")
def set_checked(project_id: str, body: CheckedBody, svc: Services = Depends(get_services)) -> Project:
    """One warning marked as fine, or waiting again. The oldest go once there are more than CHECKED_MAX: a cut's key holds
    its time, so each new edit leaves its own behind."""

    def mark(p: Project) -> None:
        rest = [k for k in p.checked if k != body.key]
        p.checked = [*rest, body.key][-CHECKED_MAX:] if body.on else rest

    svc.mutate(project_id, mark)
    return project_view(svc.load(project_id))


@router.put("/{project_id}/recordings/{rec_id}/color")
def set_color(project_id: str, rec_id: str, body: ColorBody, svc: Services = Depends(get_services)) -> Recording:
    return svc.set_color_override(project_id, rec_id, body.profile)


@router.delete("/{project_id}/recordings/{rec_id}")
def delete_recording(project_id: str, rec_id: str, svc: Services = Depends(get_services)) -> dict:
    return {"ok": True, "removed": svc.take_out(project_id, rec_id=rec_id)}


class PutBackBody(BaseModel):
    removed: list[Removed]


@router.post("/{project_id}/put-back")
def put_back(project_id: str, body: PutBackBody, svc: Services = Depends(get_services)) -> dict:
    """Put cameras, room sounds and recordings back exactly as their DELETE handed them over (Undo on Import)."""
    return {"ok": True, "recordings": svc.put_back(project_id, body.removed)}


@router.post("/{project_id}/imports/{job_id}/undo")
def undo_import(project_id: str, job_id: str, svc: Services = Depends(get_services)) -> dict:
    """Take back what an import added (or stop it): `removed` is what put-back takes to add it again."""
    return {"ok": True, "removed": svc.undo_import(project_id, job_id)}


class MoveBody(BaseModel):
    camera_id: str | None = None  # an existing camera; None: one of its own
    camera: Camera | None = None  # ... made as this one was (its recordings are ignored), for an undo or redo
    at: int | None = Field(default=None, ge=0)  # its place among the camera's recordings (None: by filming time)
    camera_at: int | None = Field(default=None, ge=0)  # the made camera's place among the cameras


@router.post("/{project_id}/recordings/{rec_id}/move")
def move_recording(project_id: str, rec_id: str, body: MoveBody, svc: Services = Depends(get_services)) -> Camera:
    """Two cameras' files came in as one, or one camera's as two: the recording goes to another camera."""
    return svc.move_recording(project_id, rec_id, body.camera_id, body.camera, body.at, body.camera_at)


@router.post("/{project_id}/recordings/{rec_id}/process")
def process_recording(project_id: str, rec_id: str, svc: Services = Depends(get_services)) -> list[Job]:
    return svc.process_recording(project_id, rec_id)


class TracklistBody(BaseModel):
    text: str | None = None
    url: str | None = None


@router.put("/{project_id}/tracklist")
def set_tracklist(project_id: str, body: TracklistBody, svc: Services = Depends(get_services)) -> Tracklist:
    """The set's tracklist from pasted text or a SoundCloud playlist link (boothsync.tracklist). The
    song map then has as many songs as tracks, named from it. 400 invalid_tracklist says what to do."""
    project = svc.load(project_id)  # 404 first: never fetch for a project that isn't there
    try:
        tl = make_tracklist(body.text, body.url)  # outside the lock: a fetch can take seconds
    except TracklistError as exc:
        raise ApiError(400, {"error": "invalid_tracklist", "detail": str(exc)}) from None
    for t in tl.tracks:  # a list's times count from the set's start
        if t.t is not None:
            t.t += zero_of(project)
    tl = _located(keep_waveforms(tl, project.tracklist), project)  # each track found by its waveform

    seen = project.tracklist

    def put(p: Project) -> Tracklist:
        # A find-tracks job may have saved where the files play while this list was being read
        # (the fetch and the waveform search run outside the lock): its finding goes onto the new
        # list rather than being written over.
        p.tracklist = tl if p.tracklist is None or p.tracklist == seen else merge_found(tl, p.tracklist)
        return p.tracklist.model_copy(deep=True)

    return svc.mutate(project_id, put)


class TrackFilesBody(BaseModel):
    paths: list[str]


@router.post("/{project_id}/tracklist/files")
def add_track_files(project_id: str, body: TrackFilesBody, svc: Services = Depends(get_services)) -> Job:
    """Find the user's own track files in the set (a job): each pairs with its track on the list by
    name, or becomes one; songs then start and are named where each plays (boothsync.trackfiles)."""
    return svc.submit_track_files(project_id, [str(require_path(p)) for p in body.paths][:200])


UPLOAD_MAX = 400 * 1024 * 1024  # bytes: one track file


@router.put("/{project_id}/tracklist/upload")
async def upload_track_file(project_id: str, name: str, request: Request, svc: Services = Depends(get_services)) -> dict:
    """A track file dropped on the Tracklist card (a browser can't say where a file is): its bytes,
    kept in the project's tracks/ folder under its own name; {path} for tracklist/files."""
    from boothsync.trackfiles import AUDIO_EXT

    svc.load(project_id)
    base = Path(name).name.strip()
    if not base or base.startswith(".") or Path(base).suffix.lower() not in AUDIO_EXT:
        raise ApiError(400, {"error": "not_audio", "detail": f"{base or 'That file'} isn't an audio file BoothSync reads."})
    folder = svc.store.project_dir(project_id) / "tracks"
    folder.mkdir(parents=True, exist_ok=True)
    tmp = folder / f".{uuid.uuid4().hex}.part"
    size = 0
    try:
        with open(tmp, "wb") as f:
            async for chunk in request.stream():
                size += len(chunk)
                if size > UPLOAD_MAX:
                    raise ApiError(413, {"error": "too_big", "detail": f"{base} is over 400 MB."})
                await run_in_threadpool(f.write, chunk)  # a slow disk holds up this file, not the whole app
        if size == 0:
            raise ApiError(400, {"error": "empty", "detail": f"{base} is empty."})
        dest = await run_in_threadpool(_keep_track_file, folder, base, tmp)
    finally:
        tmp.unlink(missing_ok=True)
    return {"path": str(dest)}


_keeping = threading.Lock()


def _keep_track_file(folder: Path, base: str, tmp: Path) -> Path:
    """Where the uploaded file is now. The same file again takes the first one's place; another file of that
    name goes into a folder of its own ("2", "3"...), under its own name: that is what the song is found by."""
    with _keeping:
        n, dest = 1, folder / base
        while dest.exists() and not filecmp.cmp(dest, tmp, shallow=False):
            n += 1
            dest = folder / str(n) / base
        dest.parent.mkdir(exist_ok=True)
        tmp.replace(dest)
        return dest


@router.delete("/{project_id}/tracklist")
def clear_tracklist(project_id: str, svc: Services = Depends(get_services)) -> dict:
    """Remove the tracklist. `removed` is the list as it was (None when there was none): what
    PUT tracklist/restore takes to undo it."""
    def clear(p: Project) -> Tracklist | None:
        removed, p.tracklist = p.tracklist, None
        return removed

    return {"ok": True, "removed": svc.mutate(project_id, clear)}


@router.put("/{project_id}/tracklist/restore")
def restore_tracklist(project_id: str, body: Tracklist, svc: Services = Depends(get_services)) -> Tracklist:
    """Put back a tracklist exactly as DELETE handed it over (the undo of Remove tracklist): its
    files and where each track plays come back too, with nothing fetched or searched again."""
    def put(p: Project) -> Tracklist:
        p.tracklist = body
        return body.model_copy(deep=True)

    return svc.mutate(project_id, put)
