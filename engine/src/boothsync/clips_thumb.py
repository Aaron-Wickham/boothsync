"""A clip's picture thumbnail for the Clips list: one 360 x 640 (9:16) JPEG of its first cut.

The first cut is the first shot of the clip's own edit inside the clip, else the full set's shot at the
clip's start; with neither, or a cut without picture (no_footage, no recording, no sync, no proxy file),
there is no picture. The frame is taken from the recording's proxy (proxy time = recording time) a
short way into the cut, cropped to the cut's vertical window at zoom 1: the window is ih * 9/16 wide,
centred at `clamp_x` of the cut's framing x (its own, else its camera's), so it sits where the export's
window does at its first frame. Follow the DJ centres on the DJ's head in that frame when the caller gives
the people found (`people`: recording id -> PeopleAnalysis or None), else on the framing's x.

Thumbnails are cached under analysis/thumbs/<clip_id>-<key>.jpg; the key hashes what the picture is
made of, so the list can carry it (`ClipView.thumb_key`) and the browser re-fetches only when it
changes. Reading the key never runs ffmpeg.
"""
from __future__ import annotations

import hashlib
import os
import re
import secrets
from collections.abc import Callable
from dataclasses import dataclass, replace
from pathlib import Path

from boothsync.areas import in_all
from boothsync.camera_colour import lut_tag, rec_lut
from boothsync.clips_framing import clamp_x, dj_of, follow_x
from boothsync.edit import store as edit_store
from boothsync.edit.models import Edit, Shot
from boothsync.edit.people import PeopleAnalysis
from boothsync.grade import Look, look_filters
from boothsync.media.ffmpeg import AS_JPEG, run_ffmpeg
from boothsync.media.probe import probe_file
from boothsync.media.sphere import view_filter, view_name
from boothsync.project.models import Clip, Project, Recording, View, framing_for, Framing
from boothsync.sync.service import to_recording
from boothsync.aim import view_then

People = Callable[[str], PeopleAnalysis | None]

THUMB_W, THUMB_H = 360, 640  # sharp on a card at 2x; in the key, so a smaller one made before is replaced
OFFSET_S = 0.5  # the frame is taken this far into the cut (not past its end)
QUALITY = 4  # ffmpeg -q:v for the JPEG
_CLIP_ID = re.compile(r"^[0-9a-f]{12}$")  # as boothsync.clips: safe in a file name


@dataclass(frozen=True)
class ThumbSource:
    rec_id: str
    proxy: Path
    proxy_t: float  # proxy (= recording) time of the frame, s
    cx: float  # the window's centre across the picture, 0..1 (clamped)
    key: str
    view: View | None = None  # where an angle of a 360 camera looks


def thumbs_dir(project_dir: Path) -> Path:
    return project_dir / "analysis" / "thumbs"


def looks_dir(project_dir: Path) -> Path:
    folder = project_dir / "exports" / "looks"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def first_cut(project_dir: Path, clip: Clip, set_edit: Edit | None = None, *, set_read: bool = False) -> Shot | None:
    """The clip's first cut: its own edit's first shot inside it, else the full set's shot at its start.
    `set_edit` / `set_read`: the full set's edit already read by the caller (None when it has none)."""
    own, _ = edit_store.read_edit(project_dir, clip.id)
    shot = _first_inside(own, clip) if own is not None else None
    if shot is not None:
        return shot
    if not set_read:
        set_edit, _ = edit_store.read_edit(project_dir)
    return _first_inside(set_edit, clip) if set_edit is not None else None


def _first_inside(edit: Edit, clip: Clip) -> Shot | None:
    live = [s for s in edit.shots if s.end > clip.start and s.start < clip.end]
    return min(live, key=lambda s: s.start, default=None)


def _recording(project: Project, rec_id: str) -> Recording | None:
    return next((r for cam in project.cameras for r in cam.recordings if r.id == rec_id), None)


def _proxy(project_dir: Path, rec: Recording) -> Path | None:
    """The recording's proxy file, only inside the project's proxies folder."""
    if not rec.proxy_path:
        return None
    path = Path(rec.proxy_path).resolve()
    if not path.is_relative_to((project_dir / "proxies").resolve()) or not path.is_file():
        return None
    return path


def thumb_source(project: Project, project_dir: Path, clip: Clip, shot: Shot | None,
                 people: People | None = None, colour: str = "") -> ThumbSource | None:
    """What the clip's thumbnail is made of (and its key), or None when it has no picture. No ffmpeg. `colour`: what the
    project's match, grades and looks are now, as text (api/export.py `colour_state`)."""
    if shot is None or "no_footage" in shot.flags or shot.recording_id is None or shot.camera_id is None:
        return None
    rec = _recording(project, shot.recording_id)
    sync = project.sync.get(shot.recording_id)
    if rec is None or sync is None:
        return None
    proxy = _proxy(project_dir, rec)
    if proxy is None:
        return None
    a = min(max(shot.start, clip.start), clip.end)
    b = min(shot.end, clip.end)
    master_t = min(a + OFFSET_S, max(a, b - 1e-3))
    rec_t = to_recording(sync, master_t)
    rec_t = min(max(rec_t, 0.0), max(0.0, rec.duration_s - 0.05)) if rec.duration_s > 0 else max(rec_t, 0.0)
    view = view_then(project, rec, rec_t, shot, (shot.start, shot.end))
    framing = shot.framing or framing_for(project, shot.camera_id)
    if view is not None:  # made in the clip's own shape
        framing = Framing()
    x = framing.x
    seen = people(rec.id) if people is not None and framing.mode == "follow" else None
    if seen is not None:
        x = follow_x(dj_of(project, rec.id, seen), seen.rate, rec_t, x)
    if rec.media:
        m = rec.media[0]  # the proxy has the source's aspect
        cx = clamp_x(x, m.width, m.height, 1.0)
    else:
        cx = x  # the crop below still keeps the window inside the picture
    proxy_t = round(rec_t, 2)
    cx = round(cx, 4)
    mtime = proxy.stat().st_mtime_ns
    raw = f"{rec.id}|{mtime}|{proxy_t:.2f}|{cx:.4f}|{THUMB_W}x{THUMB_H}"
    lut = rec_lut(rec)
    if lut is not None:
        raw += f"|{lut_tag(lut)}"
    if view is not None:
        raw += f"|{view_name(view)}|own"
    key = hashlib.sha256(f"{raw}|{colour}|601".encode()).hexdigest()[:12]
    return ThumbSource(rec_id=rec.id, proxy=proxy, proxy_t=proxy_t, cx=cx, key=key, view=view)


def thumb_keys(project: Project, project_dir: Path, people: People | None = None, colour: str = "") -> dict[str, str]:
    """{clip id: thumb key} for every clip with a picture (the full set's edit read once)."""
    set_edit, _ = edit_store.read_edit(project_dir)
    out: dict[str, str] = {}
    for clip in project.clips:
        try:
            src = thumb_source(project, project_dir, clip, first_cut(project_dir, clip, set_edit, set_read=True), people, colour)
        except (OSError, ValueError):  # an unreadable file or a bad stored id: that clip has no picture
            src = None
        if src is not None:
            out[clip.id] = src.key
    return out


def thumb_path(project_dir: Path, clip_id: str, key: str) -> Path | None:
    """The cached thumbnail's path; None for a clip id that is not 12 hex chars."""
    if not _CLIP_ID.match(clip_id):
        return None
    return thumbs_dir(project_dir) / f"{clip_id}-{key}.jpg"


def render_thumb(project_dir: Path, clip_id: str, src: ThumbSource, look: Look | None = None) -> Path | None:
    """The cached thumbnail, made first when missing (written atomically; the clip's older thumbnails
    are removed). None when ffmpeg gave no frame (e.g. the time is past the proxy's end) or the clip id
    is not a valid one. `look`: what the proxy's picture still needs (grade.shown_look). Safe to call concurrently: each call writes its own temporary file."""
    path = thumb_path(project_dir, clip_id, src.key)
    if path is None:
        return None
    if path.is_file():
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.stem}.{os.getpid()}-{secrets.token_hex(4)}.tmp.jpg")
    # the 9:16 window at zoom 1 (narrower pictures keep their full width), kept inside the picture
    crop = (f"crop=w='min(iw,ih*9/16)':h='min(ih,iw*16/9)'"
            f":x='max(0,min(iw-ow,iw*{src.cx:.4f}-ow/2))':y='(ih-oh)/2'")
    fit = f"{crop},scale={THUMB_W}:{THUMB_H}"
    if src.view is not None and look is not None:
        look = replace(look, round=True).framed(THUMB_W / THUMB_H)
    size = probe_file(src.proxy) if look is not None and look.areas else None
    flat = [view_filter(src.view, 2 * THUMB_W, 2 * THUMB_H, smooth=False)] if src.view is not None else []
    colour = look_filters(look.at(src.proxy_t) if look is not None else None, looks_dir(project_dir), THUMB_W, THUMB_H, grain=False, picture=(THUMB_W, THUMB_H) if src.view is not None else (size.width, size.height) if size and size.width and size.height else None, place=lambda *_: f"{fit},{in_all()}")
    try:
        run_ffmpeg(["-ss", f"{src.proxy_t:.3f}", "-i", str(src.proxy), "-an", "-frames:v", "1",
                    "-vf", ",".join([*flat, fit, *colour, AS_JPEG]), "-q:v", str(QUALITY), "-f", "image2", str(tmp)])
        if not tmp.is_file() or tmp.stat().st_size == 0:
            return path if path.is_file() else None  # another request may have written it meanwhile
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)
    for old in path.parent.glob(f"{clip_id}-*.jpg"):
        if old != path:
            old.unlink(missing_ok=True)
    return path
