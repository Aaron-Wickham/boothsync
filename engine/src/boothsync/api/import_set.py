"""Bring a set's files in, in the order they need: the music, each camera, the room sound, the track files. The Import
screen does the same with one request for each (ui/src/components/SetFolderDrop.tsx); this is for a caller without a screen.
"""
from __future__ import annotations

from boothsync.api import projects, rooms
from boothsync.api.services import ApiError, Services


def _why(exc: ApiError) -> str:
    return str(exc.body.get("detail") or exc.body.get("path") or exc.body.get("error"))


def import_set(svc: Services, pid: str, *, music: str | None = None, music_parts: list[str] | None = None, cameras: list[dict] | None = None,
               sounds: list[str] | None = None, tracks: list[str] | None = None) -> dict:
    """`cameras`: [{label, files}], or {camera_id, files} to add to one that is there. Answers {added, failed}: names, and why for
    each that failed. The files themselves come in as jobs. What can't be added holds nothing else up; a camera made
    before whose files never came is used again, not made twice."""
    added: list[str] = []
    failed: list[dict] = []

    def attempt(what: str, run) -> None:
        try:
            run()
            added.append(what)
        except ApiError as exc:
            failed.append({"what": what, "why": _why(exc)})

    if music:
        attempt("the music", lambda: projects.set_master(pid, projects.MasterBody(path=music, parts=music_parts or []), svc))

    for cam in cameras or []:
        def bring(cam: dict = cam) -> None:
            cam_id = cam.get("camera_id")
            if cam_id is None:
                empty = next((c for c in svc.load(pid).cameras if c.label == cam["label"] and not c.recordings and not importing(svc, pid, c.id)), None)
                cam_id = (empty or projects.add_camera(pid, projects.CameraCreate(label=cam["label"]), svc)).id
            projects.import_files(pid, cam_id, projects.FilesBody(paths=cam["files"]), svc)
        attempt(cam.get("label") or cam["camera_id"], bring)

    # after the music: a sound file is the music while there is none, and the tracks are found in it
    if sounds:
        if svc.load(pid).master_audio is None:
            failed.append({"what": "the room sound", "why": "Add the music first."})
        else:  # all at once: the parts of one long recording become one
            attempt("the room sound", lambda: rooms.add_sounds(pid, rooms.SoundsBody(paths=sounds), svc))
    if tracks:
        if svc.load(pid).master_audio is None:
            failed.append({"what": "the track files", "why": "Add the music first."})
        else:
            attempt("the track files", lambda: projects.add_track_files(pid, projects.TrackFilesBody(paths=tracks), svc))
    return {"added": added, "failed": failed}


def importing(svc: Services, pid: str, cam_id: str) -> bool:
    return any(j.kind == "import" and j.target == cam_id and j.status in ("queued", "running") for j in svc.jobs.list(pid))
