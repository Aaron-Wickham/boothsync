"""The angles of a 360 camera. Each is a camera of its own in the project, so cuts, motion, color and clips treat it as one.

The first is the camera the files were added to. The others name it in `Camera.angle_of`, and hold one recording for each
of its 360 ones: same files, same preview, same place on the music, another view. `settle` brings them in step after every
change to the project, so nothing else has to know: a file added to the first is in all of them, and with the first gone
the next one takes its place."""
from __future__ import annotations

import hashlib
import uuid

from boothsync.media.sphere import is_sphere
from boothsync.project.models import PICKED, Camera, Project, Recording, View

MOST = 8  # more tiles than anyone can tell apart
# where the next angle looks first: across from the ones there are
_TURNS = (0.0, 180.0, 90.0, -90.0, 45.0, -135.0, 135.0, -45.0)
# what every angle takes from the first one's recording
_SHARED = ("files", "media", "duration_s", "offline", "missing", "drive_away", "color_override", "proxy_path")


def is_360(cam: Camera) -> bool:
    return any(is_sphere(r) for r in cam.recordings)


def camera_view(cam: Camera) -> View:
    return cam.view or next((r.view for r in cam.recordings if is_sphere(r) and r.view is not None), None) or View()


def source_name(cam: Camera) -> str:
    """What the camera that filmed it is called: an angle's own name says where it looks."""
    return cam.source or cam.label


def family(p: Project, cam: Camera) -> list[Camera]:
    """The camera's angles, the first one first; only itself for a camera that isn't 360."""
    lead = cam.angle_of or cam.id
    return [c for c in p.cameras if c.id == lead] + [c for c in p.cameras if c.angle_of == lead]


def lead_recording(p: Project, rec_id: str) -> str:
    """The recording whose files, preview and sync this one uses: itself, but for another angle's."""
    return next((r.angle_of or r.id for c in p.cameras for r in c.recordings if r.id == rec_id), rec_id)


def all_angles(p: Project, rec_id: str) -> list[str]:
    """Every recording that shares this one's preview, itself first."""
    lead = lead_recording(p, rec_id)
    ids = [r.id for c in p.cameras for r in c.recordings if lead in (r.id, r.angle_of)]
    return sorted(ids, key=lambda i: i != rec_id) or [rec_id]


def _id_for(cam: Camera, rec: Recording) -> str:
    """The same one each time, so a cut finds its recording again when a file that was taken out is put back."""
    return hashlib.sha256(f"{cam.id}|{rec.id}".encode()).hexdigest()[:12]


def _files(cam: Camera) -> set[str]:
    return {r.files[0] for r in cam.recordings if is_sphere(r) and r.files}


def settle(p: Project) -> None:
    """Bring every angle in step with its first one, in place."""
    for cam in p.cameras:  # a file added later, or moved here, looks where the others do
        if cam.angle_of is None and is_360(cam):
            view = camera_view(cam)
            cam.view = None if view == View() else view
            for r in cam.recordings:
                if is_sphere(r):
                    r.view = cam.view
    if not any(c.angle_of for c in p.cameras):
        return
    leads = {c.id: c for c in p.cameras if c.angle_of is None}
    for cam in p.cameras:
        if cam.angle_of is None or cam.angle_of in leads:
            continue
        gone = cam.angle_of
        new = next((c for c in leads.values() if _files(c) & _files(cam)), None)
        if new is None:  # the first one was taken out: this one is it now
            new, cam.angle_of = cam, None
            leads[cam.id] = cam
            for r in cam.recordings:
                for pick in (x for f in p.vertical_framing.values() for x in f.dj):
                    if pick.rec_id == f"{r.angle_of}{PICKED}":  # who the DJ is was said on the one that is gone
                        pick.rec_id = r.id + PICKED
                r.angle_of = None
        for c in p.cameras:
            if c is not new and c.angle_of == gone:
                c.angle_of = new.id
    here: set[str] = set()
    for cam in p.cameras:
        if cam.angle_of is None:
            continue
        lead, view = leads[cam.angle_of], camera_view(cam)
        cam.view = view  # kept with the camera: its recordings can all be taken out, and put back
        # one camera on one stand: how it was held, how far it was from the speakers and its name are every angle's
        cam.motion, cam.mic_distance_m, cam.source = lead.motion, lead.mic_distance_m, source_name(lead)
        mine = {r.files[0]: r for r in cam.recordings if r.files}
        was = {r.id for r in cam.recordings}
        now = []
        for r in lead.recordings:
            if not is_sphere(r):
                continue
            shared = {k: getattr(r, k) for k in _SHARED}
            old = mine.get(r.files[0]) or next((x for x in cam.recordings if x.angle_of == r.id), None)
            rec = (old or Recording(id=_id_for(cam, r), **shared)).model_copy(update={**shared, "angle_of": r.id, "view": view, "warnings": []})
            now.append(rec)
            if r.id in p.sync:
                p.sync[rec.id] = p.sync[r.id].model_copy(deep=True)
            else:
                p.sync.pop(rec.id, None)
        cam.recordings = now
        here |= was - {r.id for r in now}
    for rid in here:
        p.sync.pop(rid, None)


def add_angle(p: Project, cam: Camera, label: str, view: View, role: str = "other", cam_id: str | None = None) -> Camera:
    """Another angle of a 360 camera, after the ones it has."""
    group = family(p, cam)
    new = Camera(id=cam_id or uuid.uuid4().hex[:8], label=label, role=role, motion=group[0].motion, mic_distance_m=group[0].mic_distance_m,
                 angle_of=group[0].id, view=view, recordings=[])
    new.recordings = [Recording(id=_id_for(new, r), angle_of=r.id, view=view, **{k: getattr(r, k) for k in _SHARED})
                      for r in group[0].recordings if is_sphere(r)]
    p.cameras.insert(p.cameras.index(group[-1]) + 1, new)
    settle(p)
    return new


def next_name(p: Project, lead: Camera) -> str:
    taken = {c.label for c in p.cameras}
    base = source_name(lead)[:60]
    return next(name for n in range(2, 1000) if (name := f"{base}, angle {n}") not in taken)


def next_view(group: list[Camera]) -> View:
    """Where a new angle starts: the turn furthest from where the others look, level, as wide as the first."""
    at = [camera_view(c).yaw for c in group]
    first = camera_view(group[0])

    def away(turn: float) -> float:
        return min(abs((turn - y + 180) % 360 - 180) for y in at)

    turn = max(((first.yaw + t + 180) % 360 - 180 for t in _TURNS), key=away)
    return View(yaw=turn, fov=first.fov)


def rename(p: Project, cam: Camera, label: str) -> None:
    """Name one angle. The camera keeps the name it had."""
    if is_360(cam) and cam.source is None and label != cam.label and len(family(p, cam)) > 1:
        cam.source = cam.label
    cam.label = label


def rename_source(p: Project, cam: Camera, name: str) -> None:
    """Name the camera itself: its one angle too, while that has no name of its own."""
    lead = family(p, cam)[0]
    if lead.source is None:
        lead.label = name
    else:
        lead.source = name


def set_view(cam: Camera, view: View) -> list[str]:
    """Aim an angle, in all its recordings; the ids of those that look somewhere else now."""
    out = []
    cam.view = view
    for r in cam.recordings:
        if is_sphere(r) and (r.view or View()) != view:
            r.view = view
            out.append(r.id)
    return out
