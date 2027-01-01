"""Export routes: the Premiere (FCP7 XML) full-set export, its settings, a preview of the intro and
outro sound, the vertical clips export, revealing the written file and opening it in Premiere.

Mutating routes (POST / PATCH) pass the app's Host and Origin guards (boothsync.local_guard).
`GET ""` answers `{status: ready|blocked, blocked_reason, settings, effective, limits, music,
cameras, room_camera_id, last_export, done}`; PATCH /settings answers the same view. `done` compares
a fingerprint of what the export is made from (`export_fingerprint`): the view builds no sequence.

With the crowd on, the export also writes the room camera's sound on the master's clock to
`exports/crowd/` (export/crowd_stem.py) and the XML plays that one file; "Hear it" reads the same bed.
"""
from __future__ import annotations

import dataclasses
import hashlib
import itertools
import json
import logging
import math
import shutil
import threading
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import Any, NamedTuple

import numpy as np
from fastapi import APIRouter, Body, Depends, Query, Request
from fastapi.responses import Response
from pydantic import ValidationError

from boothsync import watermarks
from boothsync.angles import is_360, source_name
from boothsync.api import system as system_api
from boothsync.api.edit_service import Ctx, EditService, GenerateBody, cached_people
from boothsync.api import export_saving as saving
from boothsync.api.export_saving import fit as _fit, safe_name as _safe_name
from boothsync.api.services import ApiError, Services, get_services
from boothsync.camera_colour import as_normal, picture_at, preview_lut, profile_of, rec_lut
from boothsync.defaults import change_defaults, load_defaults
from boothsync.clips import CLIP_MAX_S, CLIP_MIN_S, clip_views, mmss
from boothsync.edit.people import PeopleAnalysis
from boothsync.edit.store import read_edit
from boothsync.colour_files import ColourFiles, editor_notes, name_files, save_beside
from boothsync.export.chapters import FEW_NOTE, chapter_list
from boothsync.colour_match import CameraMatch, apply as apply_lumetri, at_strength, decode_frame, default_reference, describe, match_cameras, moments
from boothsync.export.clip import ClipExtras, clip_fingerprint, clip_sequence, clip_window, unfollowed_cameras
from boothsync.export.common import SEE_MARKERS, drop_names, not_carried, not_carried_notes, picture_lengths
from boothsync.export.crowd_ride import Ride, crowd_ride
from boothsync.export import color_chip
from boothsync.export.crowd_stem import Bed, Stem, Stretch, bed_stretches, edge_gain, ensure_stem, stops_early
from boothsync.export.lufs import Loudness, plan_trim, target_lufs
from boothsync.export.mixdown import apply_trim, measure_sequence
from boothsync.export.timeline import LEVEL_MAX
from boothsync.export.fades import fade_plan, master_gain, room_level
from boothsync.export.full_set import default_room_camera, effective, full_set_sequence, limits, room_camera_for, room_cameras, sequence_window, sound_reach
from boothsync.export.loudness import MAX_DB, master_peak_db, measured_room_gain_db
from boothsync.export.rate import export_fps, rate_view
from boothsync.export.xmeml import write_xmeml
from boothsync.export.extras import song_sequences, stacked_sequence
from boothsync.export.render import SOUND_STOPS, cut_short, is_still, pieces, project_looks, without_picture
from boothsync.export.framed import Framed
from boothsync.export.video import at_video_rate, clip_mark, cut_frame, mark, spec_of
from boothsync.export.text_outputs import text_outputs
from boothsync.paths import app_dir
from boothsync.room import find_room, heard_tracks, row_name, sound_rows, sound_view, with_room_audio
from boothsync.grade import as_drawn, saved_state
from boothsync.looks import is_plain
from boothsync.media.audio_clip import CLIP_SR, MAX_CLIP_S, clip_samples, soft_limit, to_wav
from boothsync.media.ffmpeg import FFmpegError, one_shot
from boothsync.media.probe import audio_channels
from boothsync.media.sphere import view_name, view_of
from boothsync.edit.footage import recording_spans
from boothsync.export.mixdown import seq_fps
from boothsync.export.graded_clips import GradedClip, has_360, make as make_graded, older as older_graded, plan as plan_graded, size_of as graded_size
from boothsync.export.timeline import ClipItem, ExportSequence, Lumetri
from boothsync.project.sync_state import current_result
from boothsync.project.models import crowd_offset, ColourMatch, ExportSettings, LastExport, Project, Recording, View
from boothsync.set_clock import within_set
from boothsync.aim import path_of
from boothsync.sync.service import to_master, to_recording

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/projects/{project_id}/export")

WINDOW_S = 5.0  # the stretch of intro / outro the room sound is matched over
CEILING_DB = -1.0  # master plus crowd should peak no higher (true peak): room for the encode after Premiere
SETTINGS_KEYS = [k for k in ExportSettings.model_fields if k not in ("last_export", "last_video", "last_editor")]


def get_edit_service(request: Request) -> EditService:
    return request.app.state.edit


def now() -> datetime:
    """The clock for export file names and `last_export.at` (tests replace it)."""
    return datetime.now()


def run_reveal(path: Path) -> None:
    """Show `path` selected in Finder (tests replace it: they must never open Finder)."""
    one_shot(["open", "-R", str(path)])


def run_open(app: Path, path: Path) -> None:
    """Open `path` in the app at `app` (tests replace it: they must never launch Premiere)."""
    one_shot(["open", "-a", str(app), str(path)])


# ------------------------------------------------------------------ the sequence


def _master_path(project: Project) -> Path:
    info = project.master_audio
    if info is None or project.master_offline or not Path(info.path).is_file():
        raise ApiError(409, {"error": "master_offline",
                             "detail": "The music is offline. Connect its drive, then export."})
    return Path(info.path)


def _room_recording(project: Project, cam_id: str | None, t0: float, t1: float) -> Recording | None:
    """The room camera's recording with sound that overlaps master [t0, t1] most."""
    project = sound_view(project)
    cam = next((c for c in project.cameras if c.id == cam_id), None)
    if cam is None:
        return None
    spans = recording_spans(project)
    best, best_len = None, 0.0
    for rec in cam.recordings:
        if rec.id not in spans or not any(m.has_audio for m in rec.media):
            continue
        lo, hi = spans[rec.id]
        overlap = min(hi, t1) - max(lo, t0)
        if overlap > best_len:
            best, best_len = rec, overlap
    return best


_GAINS: dict[str, float | None] = {}


def _matched_gain(project: Project, master: Path, cam_id: str | None, t0: float, t1: float,
                  unread: list[str] | None = None) -> float:
    """The room sound's matched gain (dB); 0 dB where there is nothing to measure. A decode failure
    is not cached: 0 dB, and the camera's label is added to `unread` so the caller can say so."""
    gain = _measured_gain(project, master, cam_id, t0, t1, unread)
    return 0.0 if gain is None else gain


def _measured_gain(project: Project, master: Path, cam_id: str | None, t0: float, t1: float,
                   unread: list[str] | None = None) -> float | None:
    """The room sound's matched gain (dB) over master [t0, t1]; None when it can't be measured
    there: the camera has no recording, either side is near silent, or the decode failed."""
    project = sound_view(project)
    rec = _room_recording(project, cam_id, t0, t1)
    if rec is None:
        return None
    paths = [str(master), rec.proxy_path or "", *rec.files]
    stamps = []
    for p in paths:
        try:
            stamps.append(Path(p).stat().st_mtime_ns if p else 0)
        except OSError:
            stamps.append(-1)
    key = repr((paths, stamps, project.sync[rec.id].model_dump(mode="json"), t0, t1))
    if key not in _GAINS:
        try:
            _GAINS[key] = measured_room_gain_db(master, rec, project.sync[rec.id], t0, t1)
        except (FFmpegError, ValueError):
            cam = next((c for c in project.cameras if c.id == cam_id), None)
            if unread is not None and cam is not None and cam.label not in unread:
                unread.append(cam.label)
            return None
    return _GAINS[key]


def _headroom_of(project: Project, cam_id: str, t0: float, t1: float) -> float:
    """The most (dB) a room sound can be turned up over master [t0, t1] with its peaks at CEILING_DB."""
    rec = _room_recording(sound_view(project), cam_id, t0, t1)
    if rec is None or not rec.proxy_path:
        return MAX_DB
    sync = project.sync[rec.id]
    try:
        key = repr(("peak", rec.proxy_path, Path(rec.proxy_path).stat().st_mtime_ns, sync.offset_s, sync.nudge_s, sync.drift_ppm, t0, t1))
        if key not in _GAINS:
            x = clip_samples(Path(rec.proxy_path), to_recording(sync, t0), to_recording(sync, t1), 48000, channels=2)
            _GAINS[key] = float(np.abs(x).max(initial=0.0))
    except (OSError, FFmpegError, ValueError):
        return MAX_DB
    peak = _GAINS[key]
    return MAX_DB if not peak else CEILING_DB - 20 * math.log10(peak)


def _gains(project: Project, settings: ExportSettings, master: Path, span: tuple[float, float],
           unread: list[str], capped: list[str]) -> tuple[float, float]:
    """The intro and outro room gains (dB); the camera's label goes in `capped` when either hit
    Premiere's Level ceiling, or a room sound's own peaks (the room then stays quieter than the master there)."""
    cam = room_camera_for(project, settings, span)
    m0, m1 = span
    gains = (_matched_gain(project, master, cam, m0, m0 + WINDOW_S, unread),
             _matched_gain(project, master, cam, m1 - WINDOW_S, m1, unread))
    room = find_room(project, cam)
    if room is not None:  # a recorder's quiet file is turned up a lot: a clap before the music must not clip
        before, after = (m0 - settings.lead_s, m0 + settings.crossfade_s), (m1 - settings.crossfade_s, m1 + settings.tail_s)
        free = tuple(min(g, _headroom_of(project, cam, *w)) for g, w in zip(gains, (before, after)))
    else:
        free = gains
    held = free != gains
    gains = free
    if held or max(gains) >= MAX_DB - 1e-9:
        label = next((row_name(c) for c in sound_rows(project) if c.id == cam), None)
        if label is not None:
            capped.append(label)
    return gains


# Where in the music the crowd's gain is measured. Nine stretches, so one in a breakdown, or a
# few where the camera wasn't recording, don't decide the level.
CROWD_AT = (0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9)


def crowd_db(project: Project, master: Path, cam: str | None, level: str, span: tuple[float, float],
             unread: list[str] | None = None, custom_db: int = -15) -> float | None:
    """The crowd's gain (dB) under the music: the camera matched to the master's loudness over
    stretches of the music (the median of those that could be measured: a stretch the camera didn't
    record, or where either side is silent, has no say), plus the level's offset, capped at
    Premiere's ceiling. None when the level is off or there is no camera."""
    offset = crowd_offset(level, custom_db)
    if offset is None or cam is None:
        return None
    m0, m1 = span
    measured = [_measured_gain(project, master, cam, m0 + (m1 - m0) * f - WINDOW_S / 2,
                               m0 + (m1 - m0) * f + WINDOW_S / 2, unread) for f in CROWD_AT]
    gains = [g for g in measured if g is not None]
    matched = float(np.median(gains)) if gains else 0.0
    return min(MAX_DB, matched + offset)


_COLOUR: dict[str, list[CameraMatch]] = {}
_COLOUR_LOCK = threading.Lock()  # held for a look-up only, never while cameras are measured
_MATCHING: dict[str, threading.Lock] = {}  # one per match being worked out: a second asker waits for that one
_SUGGESTING: set[str] = set()  # the matches being worked out in the background, for the suggestion


def _mtime(path: Path | None) -> int:
    try:
        return path.stat().st_mtime_ns if path is not None else 0
    except OSError:
        return -1


def colour_reference(project: Project, shots) -> str | None:
    ids = {c.id for c in project.cameras}
    chosen = project.colour_match.reference_id
    return chosen if chosen in ids else default_reference(project, shots)


def _match_version(project: Project) -> int:
    return project.colour_match.version if project.colour_match.on else 3  # off: what turning it on would do


def _match_key(project: Project, ref: str, span: tuple[float, float]) -> str:
    """What a match depends on: the pictures, their syncs and the music span."""
    recs = []
    for cam in project.cameras:
        for r in cam.recordings:
            try:
                stamp = Path(r.proxy_path).stat().st_mtime_ns if r.proxy_path else 0
            except OSError:
                stamp = -1
            sync = project.sync.get(r.id)
            recs.append((cam.id, r.id, r.proxy_path, stamp, [(f, _mtime(Path(f))) for f in r.files], sync.model_dump(mode="json") if sync else None,
                         profile_of(r), str(rec_lut(r)), _mtime(rec_lut(r)), *((view_name(v),) if (v := view_of(r)) else ())))
    return repr((ref, tuple(round(x, 3) for x in span), recs, _match_version(project)))


def _match_file(project: Project, key: str) -> Path:
    return app_dir() / "colour-match" / f"{project.id}-{hashlib.sha256(key.encode()).hexdigest()[:16]}.json"


def _known_matches(project: Project, key: str) -> list[CameraMatch] | None:
    """The match if it was worked out before, in memory or on disk; never measures."""
    with _COLOUR_LOCK:
        if key not in _COLOUR:
            found = _kept_matches(_match_file(project, key))
            if found is None:
                return None
            _COLOUR[key] = found
        return _COLOUR[key]


def colour_matches(project: Project, ref: str | None, span: tuple[float, float]) -> list[CameraMatch]:
    """Each camera against the reference, kept in memory and on disk. Measured the first time: seconds, a frame at a time."""
    if ref is None:
        return []
    key = _match_key(project, ref, span)
    with _COLOUR_LOCK:
        turn = _MATCHING.setdefault(key, threading.Lock())
    with turn:  # two askers at once: worked out once
        found = _known_matches(project, key)
        if found is None:
            found = match_cameras(project, ref, span, recording_spans(project), version=_match_version(project))
            if all(m.sure for m in found):  # a drive that dropped out is no reason to remember it
                _keep_matches(_match_file(project, key), project.id, found)
            with _COLOUR_LOCK:
                _COLOUR[key] = found
    with _COLOUR_LOCK:
        if _COLOUR.get(key) is found:
            _MATCHING.pop(key, None)
    return found


def _kept_matches(path: Path) -> list[CameraMatch] | None:
    try:
        return [CameraMatch(m["camera_id"], m["status"], Lumetri(**m["lumetri"]) if m["lumetri"] else None) for m in json.loads(path.read_text())]
    except (OSError, ValueError, KeyError, TypeError):
        return None


def _keep_matches(path: Path, project_id: str, found: list[CameraMatch]) -> None:
    """Seconds of reading, every time the app starts. The last few of a project are kept: another reference, or on and off."""
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_suffix(".tmp")
        tmp.write_text(json.dumps([{"camera_id": m.camera_id, "status": m.status, "lumetri": m.lumetri and m.lumetri.model_dump()} for m in found]))
        tmp.replace(path)
        for old in sorted(path.parent.glob(f"{project_id}-*.json"), key=_mtime)[:-6]:
            old.unlink(missing_ok=True)
    except OSError as exc:
        log.warning("color match not kept: %s", exc)


def colour_lumetri(project: Project, shots, span: tuple[float, float]) -> dict[str, Lumetri]:
    """{camera id: Lumetri}, at the chosen strength, when matching is on, else {}."""
    if not project.colour_match.on or project.colour_match.strength == 0:
        return {}
    return {m.camera_id: at_strength(m.lumetri, project.colour_match.strength) for m in colour_matches(project, colour_reference(project, shots), span)
            if m.lumetri is not None}


def clip_extras(project: Project, shots, span: tuple[float, float], master: Path | None, a=None) -> ClipExtras:
    """The crowd and colour every clip gets (the full set's shots pick the default colour reference); with
    the analysis `a`, the crowd's ride too (when on)."""
    cc = project.clip_crowd
    cam = cc.camera_id or room_camera_for(project, project.export_settings, span)
    db = crowd_db(project, master, cam, cc.level, span, custom_db=cc.custom_db) if master is not None else None
    ride = ride_for(a, cc.ride) if db is not None else None
    return ClipExtras(crowd_camera_id=cam, crowd_db=db, colour=colour_lumetri(project, shots, span), ride=ride)


def settings_fingerprint(project: Project, set_shots) -> str:
    """The clip-wide settings a clip's export depends on beyond its own edit; "" when all are off, so
    clips exported before these settings existed still read as exported. With colour matching on, the
    reference camera is the one in use (the automatic one follows the full set's cuts, `set_shots`)."""
    look = "" if is_plain(project.colour_look) else ":" + project.colour_look.model_dump_json()
    more = {k: v for k, v in saved_state(project, set_shots).items() if k != "look"}
    look += ":" + json.dumps(more, sort_keys=True) if more else ""
    if project.clip_crowd.level == "off" and not project.colour_match.on:
        return look
    colour = project.colour_match
    if colour.on:
        colour = colour.model_copy(update={"reference_id": colour_reference(project, set_shots)})
    return ":" + project.clip_crowd.model_dump_json() + colour.model_dump_json() + look


def colour_state(project: Project, set_shots) -> str:
    """The match, the grades and the looks as they are set now: a clip's picture is named after it."""
    match = project.colour_match
    now = saved_state(project) | ({"match": match.model_dump(mode="json") | {"reference_id": colour_reference(project, set_shots)}} if match.on else {})
    return json.dumps(now, sort_keys=True) if now else ""


def _too_short(exc: ValueError) -> ApiError:
    return ApiError(409, {"error": "music_too_short", "detail": str(exc)})


def _label(project: Project, cam_id: str | None) -> str:
    return next((row_name(c) for c in sound_rows(project) if c.id == cam_id), "The room camera")


def _crowd_folder(project_dir: Path) -> Path:
    return project_dir / "exports" / "crowd"


def pa_clean(on: bool, method: str) -> str | None:
    """How the bed has the PA taken out (export/crowd_clean.py): "subtract", "high_pass", or None (off)."""
    return method if on else None


def ride_for(a, on: bool) -> Ride | None:
    """The crowd's ride over the music (export/crowd_ride.py), None when off."""
    return crowd_ride(a) if on and a is not None else None


_LOUD: dict[str, Loudness] = {}


def _audio_key(seq: ExportSequence) -> str:
    """What a sequence's mix depends on: its sound items and their files (path, size, time written)."""
    media = {m.id: m for m in seq.media}
    files = []
    for m in seq.media:
        try:
            st = Path(m.path).stat()
            files.append((m.path, st.st_size, st.st_mtime_ns))
        except OSError:
            files.append((m.path, -1, -1))
    what = [seq.rate.model_dump(), seq.duration, [[i.model_dump(mode="json") for i in t] for t in seq.audio],
            sorted(files), sorted((k, v.audio_channels) for k, v in media.items())]
    return hashlib.sha256(json.dumps(what, sort_keys=True, default=str).encode()).hexdigest()


def loudness_of(seq: ExportSequence, cancel: Callable[[], bool] | None = None) -> Loudness:
    """The sequence's mix measured (integrated LUFS, true peak), kept per mix."""
    key = _audio_key(seq)
    if key not in _LOUD:
        _LOUD[key] = measure_sequence(seq, cancel)
    return _LOUD[key]


LIMITER = " A limiter in Premiere can take it the rest of the way."
PREMIERE_LEVEL = "Premiere's Level goes"


def for_video(notes: list[str]) -> list[str]:
    """What was said about a sequence, for the video made from it: nobody opens Premiere."""
    return [n.removesuffix(LIMITER).removesuffix(SEE_MARKERS).replace(PREMIERE_LEVEL, "it goes") for n in dict.fromkeys(notes)]


def land_loudness(seq: ExportSequence, mode: str, custom: float, cancel: Callable[[], bool] | None = None) -> tuple[dict | None, list[str]]:
    """With a loudness target, every sound item gets the master trim that lands the mix on it (never over
    -1 dBTP). Answers ({target, measured_lufs, measured_true_peak_db, trim_db, lufs, true_peak_db,
    peak_limited}, warnings); (None, []) when the target is off."""
    target = target_lufs(mode, custom)
    if target is None:
        return None, []
    measured = loudness_of(seq, cancel)
    trim = plan_trim(measured, target)
    notes: list[str] = []
    capped = apply_trim(seq, trim.db, LEVEL_MAX)
    if measured.lufs is None:
        notes.append("The mix is silent, so its loudness was left as it is.")
    elif trim.peak_limited:
        notes.append(f"The mix lands at {trim.lufs:.1f} LUFS, not {target:.0f}: louder would peak over -1 dB.{LIMITER}")
    if capped:
        notes.append(f"Some sound was already as loud as {PREMIERE_LEVEL}, so it is a little under the target.")
    info = {"target": target, "measured_lufs": measured.lufs, "measured_true_peak_db": measured.true_peak_db,
            "trim_db": trim.db, "lufs": trim.lufs, "true_peak_db": trim.true_peak_db,
            "peak_limited": trim.peak_limited}
    return info, notes


def bed_stops(project: Project, cam: str | None, start: float, seconds: float) -> list[str]:
    """What to say about a room sound whose file stops partway (a copy that was interrupted): its bed is silent from there."""
    return [f"{name} {SOUND_STOPS}" for name in stops_early(project, cam, start, start + seconds)]


def _headroom(master: Path, crowd_db_: float, stem: Stem) -> list[str]:
    """What to say when the master and the crowd can peak over CEILING_DB together: the master's true
    peak plus the stem's own peak at the crowd's gain (the bed is the same music a little late, so the
    two do add up)."""
    peak = master_peak_db(master)
    if peak is None:
        return []
    total = 10 ** (peak / 20) + 10 ** (crowd_db_ / 20) * stem.peak
    db = 20 * math.log10(total)
    if db <= CEILING_DB + 0.05:
        return []
    return [f"The master and the crowd together can peak at about {db:+.1f} dB. Lower the mix by "
            f"{db - CEILING_DB:.1f} dB in Premiere (or pick a lower crowd level) so it doesn't clip."]


class Built(NamedTuple):
    """What `_sequence` builds. Read it by name: the fields have grown over time, and a caller unpacking
    it by position broke (500 "too many values to unpack") the moment one was added."""
    seq: ExportSequence
    xml: str
    ctx: Any
    eff: Any
    unread: list[str]  # labels of cameras whose sound could not be read
    capped: list[str]  # labels of cameras whose sound sits at Premiere's Level ceiling
    notes: list[str]  # further warnings
    fingerprint: str  # the export's fingerprint (last_export.fingerprint)
    loud: dict | None  # the loudness landing (land_loudness; None when off or not rendering)
    edit: Any  # the cuts it was built from (None: a sound with no camera)


class Steps:
    """A full-set export's progress, step by step ("Crowd sound", "Loudness", "Writing files", "Posters"),
    for GET .../export/progress: each step present gets a share of the bar by how long it usually takes
    (the crowd sound most of it). Calling it with a step it doesn't have does nothing."""

    WEIGHTS = {"Crowd sound": 8.0, "Loudness": 1.5, "Writing files": 0.5, "Posters": 1.5}

    def __init__(self, project_id: str, steps: list[str], registry=None):
        from boothsync.api.export_watch import ACTIVE

        self.project_id, self.registry = project_id, registry if registry is not None else ACTIVE
        total = sum(self.WEIGHTS[s] for s in steps) or 1.0
        self.at: dict[str, tuple[float, float]] = {}
        acc = 0.0
        for st in steps:
            self.at[st] = (acc / total, self.WEIGHTS[st] / total)
            acc += self.WEIGHTS[st]

    def __call__(self, step: str, frac: float = 0.0) -> None:
        if step in self.at:
            a, w = self.at[step]
            self.registry.report(self.project_id, "premiere", step, a + w * frac)


def export_steps(settings: ExportSettings) -> list[str]:
    """The steps a full-set export with these settings goes through, in order."""
    out = ["Crowd sound"] if settings.crowd_level != "off" else []
    if settings.loudness != "off":
        out.append("Loudness")
    out.append("Writing files")
    if settings.posters:
        out.append("Posters")
    return out


def _sequence(es: EditService, pid: str, render: bool = False,
              steps: Callable[[str, float], None] | None = None, to_file: bool = False, video: bool = False,
              cancel: Callable[[], bool] | None = None, sound: bool = False) -> Built:
    """The full set's sequence, its XML and what goes with them (Built). `sound`: only its sound is wanted, so it needs no
    camera (EditService.for_sound).
    `render`: also write what the XML points at (held frames' stills, the crowd stem); without it they
    are only named. `to_file`: for an XML, where a room sound is the recorder's own file (full_set_sequence's
    `room_file`), not for the MP4 or its loudness. `video`: at the saved video's frame rate, not the editors' files'. `steps`: told the step and its fraction done as the crowd sound renders (Steps). `cancel`: asked meanwhile (StemCancelled, MixCancelled)."""
    step = steps or (lambda _s, _f=0.0: None)
    edit, c = es.for_sound(pid) if sound else es.current(pid)
    shots = edit.shots if edit is not None else []
    if video:
        c = dataclasses.replace(c, project=at_video_rate(c.project, "set"))
    master = _master_path(c.project)
    settings = c.project.export_settings
    assert c.a is not None
    try:
        eff = effective(settings, limits(c.project, settings, c.a.music_span), c.a.music_span)
    except ValueError as exc:
        raise _too_short(exc) from None
    unread: list[str] = []
    capped: list[str] = []
    notes: list[str] = []
    span = c.a.music_span
    cam = room_camera_for(c.project, settings, span)
    room = find_room(c.project, cam)
    drawn = as_drawn(c.project, c.project_dir)
    project = with_room_audio(drawn, c.project_dir, cam) if render else drawn
    cdb = crowd_db(project, master, cam, settings.crowd_level, span, unread, settings.crowd_custom_db)
    stem: Stem | None = None
    clean = pa_clean(settings.crowd_remove_pa, settings.crowd_pa_method) if cdb is not None else None
    # a room sound's file is on an XML's timeline itself, and only the MP4 needs its bed with the crowd off
    bed = (clean is not None if to_file else True) if room is not None else cdb is not None

    def room_bed() -> Stem | None:
        step("Crowd sound", 0.0)
        return ensure_stem(project, cam, start, seconds, _crowd_folder(c.project_dir),
                           f"{_fit(_safe_name(c.project.name))} full set", clean=clean, master=master,
                           cancel=cancel, progress=lambda f: step("Crowd sound", f))

    start, seconds = sequence_window(project, settings, span)
    reached = any(st.b > start and st.a < start + seconds for st in bed_stretches(project, cam))
    if render and bed:
        if reached:
            stem = room_bed()
            if stem is None:  # nothing to point the XML at: the room sound as without the crowd
                cdb = None
                notes.append(f"{_label(c.project, cam)}'s sound could not be read, so the crowd was left out.")
            else:
                notes += bed_stops(project, cam, start, seconds)
                if settings.loudness == "off" and cdb is not None and not video:  # with a target, the trim keeps it under the ceiling instead; a video's mix is limited
                    notes += _headroom(master, cdb, stem)

    gains = _gains(project, settings, master, span, unread, capped)

    framed = framed_for(c.project, c.project_dir) if video else None

    def sequence(bed: Stem | None, problems: list[str]) -> ExportSequence:
        return full_set_sequence(project, shots, c.a, settings, gains,
                                 channels=audio_channels, crowd_db=cdb,
                                 colour=colour_lumetri(c.project, shots, span),
                                 stills=c.project_dir / "exports" / "stills" if render else None,
                                 crowd_stem=bed, problems=problems,
                                 ride=ride_for(c.a, settings.crowd_ride) if cdb is not None else None, room_file=to_file, framed=framed)

    said_before = len(notes)
    seq = sequence(stem, notes)
    if render and to_file and room is not None and stem is None and reached and _at_most(seq.audio[1:]):
        # a 32-bit float recorder's file can sit 20 dB lower than an editor's Level reaches: its sound at the right
        # level is a file of its own, and the recorder's waits under it, switched off
        if (stem := room_bed()) is not None:
            del notes[said_before:]  # said again as it is built again
            if settings.loudness == "off" and cdb is not None:
                notes += _headroom(master, cdb, stem)
            seq = sequence(stem, notes)
    if to_file and room is not None and stem is None and _at_most(seq.audio[1:]):  # its rendered sound is as loud as the video's
        notes.append(f"{_label(c.project, cam)} was recorded very quietly, and an editor turns a sound up by 12 dB at most. "
                     "Turn it up more in your editor, or use the saved video.")
    loud = None
    if render:
        step("Loudness", 0.0)
        loud, said = land_loudness(seq, settings.loudness, settings.loudness_custom_lufs, cancel)
        notes += said
    return Built(seq, write_xmeml([seq]), c, eff, unread, capped, notes, export_fingerprint(drawn, shots, c.a), loud, edit)


def _at_most(tracks: list[list[ClipItem]]) -> bool:
    """Whether a sound that plays is as loud as an editor's Level goes, so it may be quieter than asked."""
    return any(k.value >= LEVEL_MAX - 1e-6 for t in tracks for i in t if i.enabled
               for p in i.params if p.name == "level" for k in p.keys or [p])


def _way_name(project: Project, rec: Recording, view: View | None) -> str:
    path = path_of(project, rec, view or View())
    return path.name if path is not None else ""


def _aimed(project: Project, shots) -> list[str]:
    """The ways the cuts that follow the DJ by themselves go: they are found after the cut is aimed."""
    recs = {r.id: r for c in project.cameras for r in c.recordings}
    return [_way_name(project, recs[s.recording_id], s.aim.view) for s in shots if s.aim is not None and s.aim.mode == "follow" and s.recording_id in recs]


def export_fingerprint(project: Project, shots, a) -> str:
    """What `last_export.fingerprint` holds for the full set: a hash of everything the export is made
    from (the cuts, the music's map, the cameras and where they sit on the master, the settings), so
    "changed since export" is answered without building the sequence. Files are named, not read: a
    drive that is away does not make an export read as changed."""
    cams = []
    for cam in project.cameras:
        recs = []
        for r in cam.recordings:
            sync = project.sync.get(r.id)
            place = [sync.status, repr(to_master(sync, 0.0)), repr(to_master(sync, 1.0))] if sync else None
            view = view_of(r)
            recs.append([r.id, r.files, r.color_override, place,
                         [[m.path, m.duration_s, m.width, m.height, m.has_audio, m.color_profile] for m in r.media]] + ([view_name(view)] if view else []) + (["follow", _way_name(project, r, view)] if cam.follow else []))
        cams.append([cam.id, cam.label, recs] + ([cam.mic_distance_m] if cam.mic_distance_m else []))
    rooms = []
    for room in project.room_sounds:
        recs = [[r.id, r.files if len(heard_tracks(r)) == 1 else [h.files for h in heard_tracks(r)], r.audio_pair, [repr(to_master(project.sync[r.id], t)) for t in (0.0, 1.0)]
                 if r.id in project.sync else None] for r in room.recordings]
        rooms.append([room.id, recs, room.mic_distance_m])
    master = project.master_audio
    what = {
        "v": 2, "name": project.name, "format": project.settings.model_dump(mode="json"),
        "master": [master.path, master.duration_s] if master else None,
        "settings": _fingerprint_settings(project.export_settings), "colour": project.colour_match.model_dump(mode="json"),
        "cameras": cams, **({"rooms": rooms} if rooms else {}), "shots": [x.model_dump(mode="json") for x in shots],
        "music": [list(a.music_span), [[d.t, d.visible] for d in a.drops],
                  [[x.start, x.end, x.name] for x in a.songs], [[x.start, x.kind, x.name] for x in a.parts]],
    }
    if aimed := _aimed(project, shots):
        what["aimed"] = aimed
    what |= saved_state(project, shots)
    return hashlib.sha256(json.dumps(what, sort_keys=True, default=str).encode()).hexdigest()


def room_for(need: int, folder: Path) -> None:
    """409 no_room when `folder`'s disk hasn't `need` bytes free."""
    try:
        free = shutil.disk_usage(folder).free
    except OSError:  # said when it is written
        return
    if free < need:
        raise ApiError(409, {"error": "no_room", "detail": f"This needs about {_size(need)} free while it saves, and that disk has {_size(free)}."})


def _size(n: float) -> str:
    return f"{n / 1e9:.0f} GB" if n >= 1e10 else f"{n / 1e9:.1f} GB" if n >= 1e9 else f"{max(1, n / 1e6):.0f} MB"


GRADED_FROM = "graded.json"  # in the project's folder: {a camera's file: [its size, its time]} as the graded clips were made from it


@dataclasses.dataclass
class GradedSet:
    """The full set with a graded file for each clip that has a colour: what is to be made, and the sequence that uses it.
    Not `graded`: only the angles of 360 cameras have a file, as filmed."""

    seq: ExportSequence
    clips: list[GradedClip]
    folder: Path
    graded: bool = True
    stacked: ExportSequence | None = None  # every camera on its own track, when that is on

    def missing(self) -> list[GradedClip]:
        return [x for x in self.clips if not x.made]

    def check(self) -> None:
        """409 graded_away when some can't be made: an export that quietly left their colour out would be found out in the editor."""
        away = sorted({Path(x.media.path).parent.name for x in self.clips if x.away})
        if away:
            raise ApiError(409, {"error": "graded_away", "detail": f"Can't find the files in {', '.join(away)}. Connect their drive{', or turn off Graded clips' if self.graded else ''}."})


def stacked_of(built: Built) -> ExportSequence | None:
    """The sequence of all cameras, as they were filmed; None when it is off."""
    c = built.ctx
    settings = c.project.export_settings
    if not settings.multicam_sequence:
        return None
    start, _ = sequence_window(c.project, settings, c.a.music_span)
    return stacked_sequence(c.project, built.seq, c.a, start, export_fps(c.project),
                            colour_lumetri(c.project, built.edit.shots, c.a.music_span), audio_channels)


def needs_clips(built: Built) -> bool:
    """Whether an editors' file of the full set points at clips made for it: Graded clips is on, or a 360 camera is used."""
    settings = built.ctx.project.export_settings
    if settings.graded_clips or has_360(built.seq):
        return True
    stacked = stacked_of(built)
    return stacked is not None and has_360(stacked)


def graded_set(built: Built) -> GradedSet:
    project, project_dir = built.ctx.project, built.ctx.project_dir
    stacked = stacked_of(built)
    return _clips_for(project, project_dir, built.seq, project.export_settings.graded_clips, stacked)


def flat_clips(project: Project, project_dir: Path, seqs: list[ExportSequence]) -> tuple[list[GradedClip], list[ExportSequence]]:
    """The files the 360 angles in the vertical clips' sequences need, and the sequences that use them."""
    clips: dict[Path, GradedClip] = {}
    out = []
    for seq in seqs:
        if has_360(seq):
            cut = _clips_for(project, project_dir, seq, False, None)
            clips.update((x.path, x) for x in cut.clips)
            seq = cut.seq
        out.append(seq)
    return list(clips.values()), out


def make_flat(project: Project, project_dir: Path, seqs: list[ExportSequence]) -> tuple[list[ExportSequence], list[str]]:
    """The vertical clips' sequences with every 360 angle as a flat file, made now where it isn't there (they are short),
    and what to say."""
    clips, out = flat_clips(project, project_dir, seqs)
    if not clips:
        return seqs, []
    cut = GradedSet(out[0], clips, clips[0].path.parent, False)
    cut.check()
    room_for(round(1.05 * graded_size(cut.missing(), seq_fps(out[0].rate))), cut.folder.parent)
    notes = make_graded(clips, out[0], project_dir / "exports" / "looks")
    return out, [*notes, "Keep the 360 clips folder with this file."]


def _clips_for(project: Project, project_dir: Path, seq: ExportSequence, graded: bool, stacked: ExportSequence | None) -> GradedSet:
    folder = saving.save_folder(project, project_dir) / f"{_fit(_safe_name(project.name))} {'graded' if graded else '360'} clips"
    names = {r.id: _fit(_safe_name(c.label), 60) for c in project.cameras for r in c.recordings}
    book = project_dir / GRADED_FROM
    try:
        known = {k: v for k, v in json.loads(book.read_text("utf-8")).items() if isinstance(v, list)}
    except (OSError, ValueError, AttributeError):
        known = {}
    was = json.dumps(known)
    looks = project_looks(as_drawn(project, project_dir), project_dir)

    def name_of(rec_id: str) -> str:
        return names.get(rec_id, "Clip")

    clips, out = plan_graded(seq, looks, folder, name_of, known, graded)
    if stacked is not None:  # as filmed, as always: only its 360 angles need files
        more, stacked = plan_graded(stacked, looks, folder, name_of, known, False)
        clips = list({x.path: x for x in [*clips, *more]}.values())
    if json.dumps(known) != was:
        try:
            saving.write_over(book, json.dumps(known, indent=1, ensure_ascii=False).encode())
        except OSError as exc:  # only needed while a drive is away
            log.warning("could not note the cameras' files: %s", exc)
    return GradedSet(out, clips, folder, graded, stacked)


def graded_view(built: Built) -> dict | None:
    """What the graded clips come to: {clips, seconds, bytes, render_s}, for those still to be made (estimates), and
    `away`: how many of them can't be, their camera's files not being there. `flat`: they are only 360 angles, as filmed."""
    try:
        cut = graded_set(built)
    except ApiError:  # the folder is away: the export says so
        return None
    todo = cut.missing()
    fps = seq_fps(built.seq.rate)
    cost = sum(render_cost(built.ctx.project, c.w, c.h) * c.frames / fps for c in todo)
    return {"clips": len(todo), "away": sum(x.away for x in todo), "seconds": sum(c.frames for c in todo) / fps, "bytes": graded_size(todo, fps), "render_s": round(render_pace() * cost),
            "flat": not cut.graded}


def graded_ready(built: Built) -> GradedSet | None:
    """The full set on its graded clips, for an editors' file; None when it needs none. 409 graded_first when they aren't all
    made (POST …/render {graded: true})."""
    if not needs_clips(built):
        return None
    cut = graded_set(built)
    cut.check()
    todo = cut.missing()
    stills = [x for x in todo if is_still(x.media)]
    if len(todo) > len(stills):
        raise ApiError(409, {"error": "graded_first", "detail": f"The {'graded' if cut.graded else '360'} clips aren't made yet."})
    make_graded([x for x in stills if Path(x.media.path).is_file()], cut.seq, built.ctx.project_dir / "exports" / "looks")  # a moment's work
    return cut


def editor_fingerprint(project: Project, fingerprint: str) -> str:
    """What `last_export` and `last_editor` hold: the full set's export fingerprint, and whether its clips are graded."""
    return f"{fingerprint}:graded" if project.export_settings.graded_clips else fingerprint


def video_fingerprint(project: Project, fingerprint: str) -> str:
    """What `last_video.fingerprint` holds: the full set's export fingerprint and what only the MP4 follows."""
    return f"{fingerprint}:{mark(project)}"


def little_picture(project: Project, seq: ExportSequence) -> tuple[str | None, bool]:
    """What to say when no camera has picture for most of `seq` (None: they have enough), and whether to refuse a video
    of it: with no picture at all, or when a camera left out until its sync is checked may be the reason."""
    gone, total = without_picture(seq), max(1, seq.duration)
    if 2 * gone <= total:
        return None, False
    waiting = [source_name(c) for c in project.cameras
               if c.angle_of is None and any((r := current_result(project, x.id)) is not None and r.status == "needs_review" for x in c.recordings)]
    fps = seq_fps(seq.rate)
    said = ("No camera has picture in this video." if gone >= total
            else f"No camera has picture for {mmss(gone / fps)} of this video's {mmss(total / fps)}.")
    if waiting:
        said += f" Check the sync of {' and '.join(waiting)} in the Sync step, then make the cuts again."
    return said, gone >= total or bool(waiting)


def _media_warnings(project: Project, seqs: list[ExportSequence]) -> list[str]:
    """Little or no picture, a camera whose files are offline, and one smaller than a sequence (scaled up), once each."""
    out = list(dict.fromkeys(said for seq in seqs if (said := little_picture(project, seq)[0]) is not None))
    owner: dict[str, str] = {}
    for cam in sound_rows(project):
        for rec in cam.recordings:
            for m in rec.media:
                owner.setdefault(m.path, getattr(cam, "source", None) or cam.label)
    seen: set[str] = set()
    for seq in seqs:
        for m in seq.media:
            label = owner.get(m.path)
            if label is not None and label not in seen and not Path(m.path).is_file():
                seen.add(label)
                out.append(f"{label}'s files are offline: Premiere will ask you to find them.")
    from boothsync.edit.guard import fps_text, rate_mismatch

    # a picked rate was a choice: the panel's Frame rate says once what it does to the motion
    pfps = export_fps(project) if project.cameras and project.export_settings.fps == "source" else None
    used = {m.path for seq in seqs for m in seq.media}
    for cam in project.cameras:
        for rec in cam.recordings if cam.angle_of is None else ():
            fps = next((m.fps for m in rec.media if m.fps is not None), None)
            if any(m.path in used for m in rec.media) and rate_mismatch(fps, pfps):
                out.append(f"{source_name(cam)} runs at {fps_text(fps)} fps, the set at {fps_text(pfps)}: "
                           "its motion may stutter.")
                break
    up: set[str] = set()
    for seq in seqs:
        for m in seq.media:
            label = owner.get(m.path)
            if label and label not in up and m.width and m.height and (m.width < seq.width or m.height < seq.height):
                up.add(label)
                out.append(f"{label} is smaller than the sequence ({m.width}x{m.height} in {seq.width}x{seq.height}): "
                           "Premiere will scale it up.")
    return out


def lights_lost(seqs: list[ExportSequence]) -> list[dict]:
    """`common.not_carried` for the sequences written (only what is inside them)."""
    n = sum(1 for s in seqs for x in s.lights if x.kind == "split")
    return [{"effect": "split", "name": "Color split", "count": n}] if n else []


def _warnings(c: Ctx, seq, eff, settings: ExportSettings, unread: list[str], capped: list[str],
              notes: list[str] = ()) -> list[str]:
    out = _media_warnings(c.project, [seq])
    out += list(notes)
    out += [f"{label}'s sound could not be read, so its level was not matched." for label in unread]
    out += [f"{label}'s sound is much quieter than the master, so it stays a little quieter in Premiere."
            for label in capped]
    # a handle raised to the fades' minimum, or shortened to where the cameras or the room sound reach
    lim = limits(c.project, settings, c.a.music_span)

    def room_sound(label: str, at_start: bool) -> str:
        reach = sound_reach(c.project, room_camera_for(c.project, settings, c.a.music_span))
        if at_start:
            return f"the room sound ({label}) starts " + ("after the music does." if reach[0] > c.a.music_span[0] else "there.")
        return f"the room sound ({label}) stops " + ("before the music does." if reach[1] < c.a.music_span[1] else "there.")

    if eff.lead_clamped and eff.lead_s > settings.lead_s:
        out.append(f"The start moved to {eff.lead_s} s before the music so the fades fit.")
    elif eff.lead_clamped:
        out.append(f"The lead was shortened from {settings.lead_s} s to {eff.lead_s} s: "
                   + (room_sound(lim.lead_room, True) if lim.lead_room else "the cameras do not reach further back."))
    if eff.tail_clamped and eff.tail_s > settings.tail_s:
        out.append(f"The end moved to {eff.tail_s} s after the music so the fades fit.")
    elif eff.tail_clamped:
        out.append(f"The tail was shortened from {settings.tail_s} s to {eff.tail_s} s: "
                   + (room_sound(lim.tail_room, False) if lim.tail_room else "the cameras do not reach further on."))
    return out


# ------------------------------------------------------------------ view


def _settings_json(s: ExportSettings) -> dict:
    return s.model_dump(mode="json", exclude={"last_export", "last_video", "last_editor"})


# settings added after exports were first fingerprinted: in the fingerprint only when not at their default,
# so an export made before they existed still reads as done
_LATER = {k: f.default for k, f in ExportSettings.model_fields.items()
          if k in ("crowd_remove_pa", "crowd_pa_method", "crowd_ride", "loudness", "loudness_custom_lufs",
                   "song_sequences", "multicam_sequence", "posters", "fps")}


def _fingerprint_settings(s: ExportSettings) -> dict:
    out = _settings_json(s)
    out.pop("graded_clips")  # `editor_fingerprint`: the video is the same
    # only the MP4's, the sound files' or beside the export: the editors' file is the same
    for k in ("video", "folder", "file_name", "poster_t", "description_note", "mp3_quality", "artist"):
        out.pop(k, None)
    return {k: v for k, v in out.items() if k not in _LATER or v != _LATER[k]}


# how this Mac's renders compare with `render_cost`: from the last full set made here, else as a whole set (many
# cuts) ran on an Apple Silicon Mac
USUAL_PACE = 1.4


def _pace_file() -> Path:
    return app_dir() / "render-pace.json"


def render_pace() -> float:
    try:
        got = float(json.loads(_pace_file().read_text("utf-8"))["times"])
        return got if 0.05 < got < 50 else USUAL_PACE
    except (OSError, ValueError, KeyError, TypeError):
        return USUAL_PACE


def learn_pace(times: float) -> None:
    try:
        saving.write_over(_pace_file(), json.dumps({"times": round(times, 4)}).encode())
    except OSError:
        log.warning("could not keep how fast this Mac saves", exc_info=True)


def render_cost(project: Project, w: int, h: int, hdr: bool = False) -> float:
    """Seconds of rendering per second of video (measured on one long cut from 5.3K, M5): reading the
    footage, then so much per megapixel, and more than that again where colour changes (a log or HDR camera,
    a match, a look), and again for each area on the whole set or a camera. The graphics chip does color almost for nothing, but not HDR."""
    colour = (project.colour_match.on or bool(saved_state(project))
              or any(rec_lut(r) for c in project.cameras for r in c.recordings if r.media))
    areas = len(project.grade.all.live.areas) + sum(len(g.live.areas) for g in project.grade.cameras.values()) / max(1, len(project.cameras))
    per = (0.0 if not colour else 0.01 if not areas and not hdr and color_chip.usable() else 0.08) + (0.08 if hdr else 0.0)
    return 0.18 + w * h / 1e6 * (0.032 + per + 0.075 * areas)


def mp4_view(project: Project, eff) -> dict:
    """What the full set's MP4 will be: {width, height, project_height, seconds, bytes, render_s}. Size and
    time are estimates: say "about"."""
    seconds = max(0.0, eff.end - eff.start)
    s = spec_of(project, "set", seconds)
    return {"width": s.w, "height": s.h, "project_height": min(project.settings.width, project.settings.height), "seconds": seconds,
            "bytes": s.bytes(seconds), "render_s": round(render_seconds(project, s.w, s.h, seconds, s.hdr))}


def render_seconds(project: Project, w: int, h: int, seconds: float, hdr: bool = False) -> float:
    """How long this Mac is expected to take."""
    return render_pace() * render_cost(project, w, h, hdr) * seconds


YOUTUBE_MAX = 5000  # characters YouTube takes in a description


def note_of(project: Project) -> str:
    """The user's own end of the description: this project's, else what was last written in any."""
    own = project.export_settings.description_note
    return load_defaults().description_note if own is None else own


def artist_of(project: Project) -> str:
    own = project.export_settings.artist
    return load_defaults().artist if own is None else own


def describe_set(project: Project, chapters: str) -> dict:
    """The YouTube description: the set's name, the tracklist with its times, the user's own lines. YouTube
    refuses < and >, so they become ( and )."""
    note = note_of(project)
    text = "\n\n".join(x for x in (project.name.strip(), chapters.strip(), note.strip()) if x)
    text = text.replace("<", "(").replace(">", ")") + "\n"
    return {"text": text, "note": note, "length": len(text.strip()), "max": YOUTUBE_MAX}


def _view(es: EditService, pid: str) -> dict:
    reason: str | None = None
    try:
        edit, c = es.current(pid)
    except ApiError as exc:
        reason, c = exc.body["error"], es.context(pid)
    project, settings = c.project, c.project.export_settings
    view: dict[str, Any] = {
        "status": "blocked", "blocked_reason": reason, "settings": _settings_json(settings),
        "effective": None, "limits": None, "music": None, "cameras": [], "room_camera_id": None,
        "chapters": None, "crowd": None, "room_mics": [], "issues": [],
        "colour": {"on": project.colour_match.on, "reference_id": None, "cameras": [], "strength": project.colour_match.strength},
        "last_export": settings.last_export.model_dump(mode="json") if settings.last_export else None,
        "mp4": None, "graded": None, "saves": saving.saves_view(project, c.project_dir), "rate": rate_view(project), "description": None,
        "last_video": settings.last_video.model_dump(mode="json") if settings.last_video else None,
        "last_editor": settings.last_editor.model_dump(mode="json") if settings.last_editor else None,
        "artist": artist_of(project), "done": False, "video_done": False, "editor_done": False, "not_carried": not_carried(edit.shots) if reason is None else [],
    }
    if c.a is None:
        return view
    span = c.a.music_span
    view["music"] = list(span)
    view["cameras"] = [rc.model_dump(mode="json") for rc in room_cameras(project, span)]
    view["room_camera_id"] = room_camera_for(project, settings, span)
    view["room_mics"] = room_mic_view(project, span)
    at, drop_name = crowd_moment(c.a)
    view["crowd"] = {"at": at, "drop_name": drop_name}
    view["colour"] = _colour_view(project, edit.shots if reason is None else [], span, lambda: es.svc.jobs.publish_project_changed(pid))
    view["issues"] = es.issues(edit, c) if reason is None else []
    try:
        lim = limits(project, settings, span)
        view["limits"] = lim.model_dump(mode="json")
        eff = effective(settings, lim, span)
        view["effective"] = eff.model_dump(mode="json")
        view["mp4"] = mp4_view(project, eff)
    except ValueError:
        view["blocked_reason"] = reason or "music_too_short"
        return view
    if reason is None:
        try:
            _master_path(project)
        except ApiError as exc:
            view["blocked_reason"] = exc.body["error"]
            return view
        view["status"] = "ready"
        if settings.graded_clips or any(is_360(cam) for cam in project.cameras):
            built = _sequence(es, pid)
            view["graded"] = graded_view(built) if needs_clips(built) else None
        try:
            chapters = chapter_list(project, c.a, settings)
            view["chapters"] = chapters.model_dump(mode="json")
            view["description"] = describe_set(project, chapters.text)
        except ValueError:
            pass
        drawn = as_drawn(project, c.project_dir)
        if settings.last_export is not None:
            view["done"] = settings.last_export.fingerprint == editor_fingerprint(project, export_fingerprint(drawn, edit.shots, c.a))
        if settings.last_editor is not None:
            view["editor_done"] = settings.last_editor.fingerprint == editor_fingerprint(project, export_fingerprint(drawn, edit.shots, c.a))
        if settings.last_video is not None:
            view["video_done"] = settings.last_video.fingerprint == video_fingerprint(project, export_fingerprint(at_video_rate(drawn, "set"), edit.shots, c.a))
    return view


def room_mic_view(project: Project, span: tuple[float, float]) -> list[dict]:
    """Each camera (and room sound) scored as the room mic (export/room_mic.py), best first, with `auto` on the
    one "Auto" picks. Only measured when two or more cameras have sound (one has no choice to explain)."""
    from boothsync.export.room_mic import mic_scores

    cams = [c.camera_id for c in room_cameras(project, span) if c.has_sound]
    if len(cams) < 2:
        return []
    scores = mic_scores(project, span, cams)
    best = default_room_camera(project, span)
    out = [s.model_dump(mode="json") | {"auto": s.camera_id == best} for s in scores]
    return sorted(out, key=lambda x: -x["score"])


VISIBLE = (15.0, 10.0, 0.33)  # Temperature, Tint, Exposure: a difference anyone sees between two cuts


def _measurable(project: Project) -> bool:
    """Every camera's proxy is there to measure (a real picture file, not a stand-in)."""
    recs = [r for cam in project.cameras for r in cam.recordings]
    try:
        return bool(recs) and all(r.proxy_path and Path(r.proxy_path).stat().st_size > 64 * 1024 for r in recs)
    except OSError:
        return False


def _differ(matches: list[CameraMatch]) -> bool:
    return any(abs(m.lumetri.temperature) >= VISIBLE[0] or abs(m.lumetri.tint) >= VISIBLE[1] or abs(m.lumetri.exposure) >= VISIBLE[2]
               for m in matches if m.lumetri is not None)


def colour_suggest(project: Project, shots, span: tuple[float, float], changed: Callable[[], None]) -> bool | None:
    """Match colour is off and the cameras clearly differ (the measurements of boothsync.colour_match). Never waited
    for: None until they are measured, in the background, and `changed` is called once they turn out to differ."""
    if project.colour_match.on or len(project.cameras) < 2 or not _measurable(project):
        return False
    ref = colour_reference(project, shots)
    if ref is None:
        return False
    key = _match_key(project, ref, span)
    known = _known_matches(project, key)
    if known is not None:
        return _differ(known)

    def measure() -> None:
        try:
            differ = _differ(colour_matches(project, ref, span))
        except Exception:
            log.warning("could not compare the cameras' color", exc_info=True)  # tried again the next time it is asked for
            return
        finally:
            with _COLOUR_LOCK:
                _SUGGESTING.discard(key)
        if differ:
            changed()

    with _COLOUR_LOCK:
        if key in _SUGGESTING:
            return None
        _SUGGESTING.add(key)
    threading.Thread(target=measure, name="colour-suggest", daemon=True).start()
    return None


def _colour_view(project: Project, shots, span: tuple[float, float], changed: Callable[[], None]) -> dict:
    """The switch, the reference and (only when on: it decodes frames) each camera's line; `suggest` when
    it is off and the cameras clearly differ (null while they are being compared)."""
    ref = colour_reference(project, shots)
    out: dict[str, Any] = {"on": project.colour_match.on, "reference_id": ref, "cameras": [],
                           "reference_auto": project.colour_match.reference_id is None or project.colour_match.reference_id != ref,
                           "strength": project.colour_match.strength,
                           "suggest": colour_suggest(project, shots, span, changed)}
    if project.colour_match.on:
        for m in colour_matches(project, ref, span):
            out["cameras"].append({"camera_id": m.camera_id, "status": m.status, "line": describe(m),
                                   "lumetri": m.lumetri.model_dump(mode="json") if m.lumetri else None})
    return out


@router.get("/progress")
def get_progress(project_id: str, request: Request) -> dict:
    """What a full-set export of the project under way is doing: {running, step, progress (0..1)};
    `running` false (step "", progress 0) when none is. The panel asks while its Export waits."""
    from boothsync.api.export_watch import ACTIVE

    live = getattr(request.app.state, "exports", ACTIVE).active(project_id)
    e = next((x for x in live if x.what == "premiere"), None)
    if e is None:
        return {"running": False, "step": "", "progress": 0.0}
    return {"running": True, "step": e.step, "progress": round(e.progress, 3)}


@router.get("")
def get_export(project_id: str, es: EditService = Depends(get_edit_service)) -> dict:
    return _view(es, project_id)


@router.patch("/settings")
def patch_settings(project_id: str, body: Any = Body(None), es: EditService = Depends(get_edit_service),
                   svc: Services = Depends(get_services)) -> dict:
    """Body: a partial ExportSettings (not `last_export`). 400 invalid_body; 400 no_sound for a
    `room_camera_id` whose camera has no sound."""
    project_dir = svc.store.project_dir(project_id)  # 404 for unknown projects
    if not isinstance(body, dict) or set(body) - set(SETTINGS_KEYS):
        raise ApiError(400, {"error": "invalid_body",
                             "detail": f"Send an object with any of: {', '.join(SETTINGS_KEYS)}."})

    if isinstance(body.get("folder"), str):
        folder = saving.picked_folder(body["folder"])
        # the project's own folder is no choice of its own, unless Settings says another: a project that moves keeps it
        own = Path(folder).resolve() == saving.own_exports(project_dir).resolve() and not load_defaults().export_folder
        body = body | {"folder": None if own else folder}

    def apply(p: Project) -> None:
        if isinstance(body.get("file_name"), str):
            name = saving.clean_stem(body["file_name"]) if body["file_name"].strip() else None
            body["file_name"] = None if name == saving.default_stem(p) else name
        merged = p.export_settings.model_dump(mode="json") | body
        try:
            new = ExportSettings.model_validate(merged)
        except ValidationError as exc:
            err = exc.errors()[0]
            where = ".".join(str(x) for x in err.get("loc", ()))
            raise ApiError(400, {"error": "invalid_body", "detail": f"{where}: {err.get('msg')}"}) from None
        if new.room_camera_id is not None:
            cam = next((c for c in room_cameras(p, (0.0, 0.0)) if c.camera_id == new.room_camera_id), None)
            if cam is None:
                raise ApiError(400, {"error": "invalid_body", "detail": "room_camera_id: unknown camera"})
            if not cam.has_sound:
                raise ApiError(400, {"error": "no_sound",
                                     "detail": f"{cam.label} has no sound, so it cannot be the room sound."})
        p.export_settings = new

    svc.mutate(project_id, apply)
    if "video" in body:
        video = svc.load(project_id).export_settings.video
        watermarks.remember(video and video.watermark)
    # what the next project starts with, too: the same links and name go under every set
    last = {k: body[k] for k in ("description_note", "artist") if isinstance(body.get(k), str)}
    if last:
        change_defaults(lambda _: last)
    return _view(es, project_id)


# ------------------------------------------------------------------ write


def _create(exports: Path, name: str, stamp: datetime, xml: str, what: str = "full set") -> Path:
    """Write `xml` to `<name> <what> <stamp>.xml`, never over an existing file: the first free " (n)"
    name is used. `what` is already safe for a file name. Name and `what` are cut to NAME_BYTES each.
    409 cannot_write when the file cannot be written (a full or read-only drive)."""
    base = f"{_fit(_safe_name(name))} {_fit(what)} {stamp:%Y-%m-%d %H%M}"
    n = 1
    path = exports
    try:
        while True:
            path = exports / (f"{base}.xml" if n == 1 else f"{base} ({n}).xml")
            try:
                with open(path, "x", encoding="utf-8") as fh:
                    fh.write(xml)
                return path
            except FileExistsError:
                n += 1
            except OSError:
                if path.is_file():  # created but not written in full: never left half written
                    path.unlink()
                raise
    except OSError as exc:
        log.warning("could not write %s: %s", path, exc)
        raise ApiError(409, {"error": "cannot_write",
                             "detail": f"Couldn't save the export in {exports}: {exc.strerror or exc}."}) from None


def chapters_name(xml_path: Path) -> Path:
    """The YouTube chapters file beside an XML: its name with `.xml` replaced by ` YouTube chapters.txt`."""
    return xml_path.with_name(f"{xml_path.stem} YouTube chapters.txt")


@router.post("/premiere")
def write_premiere(project_id: str, request: Request, body: Any = Body(None), es: EditService = Depends(get_edit_service),
                   svc: Services = Depends(get_services)) -> dict:
    """Write the full-set XML as `<its name>.xml` in the folder exports are saved in (export_saving). Body, or
    none: {exists: "ask" | "replace" | "both"}, what to do when that name is taken ("ask": 409 file_exists before
    anything is made; "both", the default: " (2)"). 409 folder_missing / no_edit / edit_stale / no_analysis /
    no_synced_camera / master_offline / music_too_short / cannot_write. Answers `{path, warnings, chapters_path}`;
    the YouTube chapters are written beside the XML as a .txt (`chapters_path` is null if that failed).
    With the crowd on, the room camera's sound is rendered to `exports/crowd/` first (about 15 s for a
    34 min set; a stem already there for the same cameras and handles is used as it is).
    Also `sequence` {width, height, fps, duration_s} and `markers` {songs, drops}: what the file holds,
    for the panel's facts; `sequences`: the names of every sequence in the file (the full set first, then
    one per song with `song_sequences`, then "all cameras" with `multicam_sequence`); `files`: the text
    files beside it {tracklist, srt, vtt, markers} and `posters` (a JPEG per chapter, with `posters`);
    `loudness`: the loudness landing (land_loudness) or null."""
    exists = saving.exists_of(body)
    pdir, project = svc.store.project_dir(project_id), svc.load(project_id)
    saving.check_name(project, saving.save_folder(project, pdir), f"{saving.stem_of(project)}.xml", exists)
    if project.export_settings.graded_clips or any(is_360(cam) for cam in project.cameras):
        graded_ready(_sequence(es, project_id))  # before the crowd sound is made
    plan = export_steps(project.export_settings)
    steps = Steps(project_id, plan, getattr(request.app.state, "exports", None))
    steps(plan[0], 0.0)
    built = _sequence(es, project_id, render=True, steps=steps, to_file=True)
    steps("Writing files", 0.0)
    seq, c, eff, loud = built.seq, built.ctx, built.eff, built.loud
    unread, capped, notes, fingerprint = built.unread, built.capped, built.notes, built.fingerprint
    settings = c.project.export_settings
    start, _ = sequence_window(c.project, settings, c.a.music_span)
    fps = export_fps(c.project)
    cut = graded_ready(built)
    baked = cut if cut and cut.graded else None  # the clips have their colour already
    seqs = [cut.seq if cut else seq]
    if settings.song_sequences:
        seqs += song_sequences(seqs[0], c.a, start, fps)
    shots = built.edit.shots  # what was built, whatever changed in the project since
    stacked = cut.stacked if cut else stacked_of(built)
    if stacked is not None:
        seqs.append(stacked)
    coloured = files_of(baked, c, seqs, shots)
    xml = write_xmeml(picture_lengths(seqs))
    stamp = now()
    folder = saving.save_folder(c.project, c.project_dir)
    path = saving.write_main(c.project, folder, f"{saving.stem_of(c.project)}.xml", xml, exists)
    over = exists == "replace"
    saving.remember(project_id, path)
    if folder != saving.own_exports(c.project_dir):
        saving.note_stems(c.project_dir, path, seqs)
    last = LastExport(path=str(path), at=stamp, fingerprint=editor_fingerprint(c.project, fingerprint))

    def store(p: Project) -> None:
        p.export_settings = p.export_settings.model_copy(update={"last_export": last})

    svc.mutate(project_id, store)
    warnings = _warnings(c, seq, eff, c.project.export_settings, unread, capped, notes)
    lost = lights_lost([seq])
    warnings += not_carried_notes(lost)
    colour_files, said = colour_beside(c.project, c.project_dir, path, coloured, over=over, shots=shots, graded=baked, flat=cut)
    warnings += said + (cut_short(seq, pieces(seq)) if cut else [])
    found = es.issues(built.edit, c)
    if found:
        warnings.append(f"{len(found)} thing{'s' if len(found) != 1 else ''} to look at in the edit: see the list.")
    chapters_path: Path | None = None
    try:
        chapters = chapter_list(c.project, c.a, c.project.export_settings)
        if not chapters.ok:
            warnings += [n for n in chapters.notes if n == FEW_NOTE]
        chapters_path = saving.write_side(chapters_name(path), chapters.text.encode(), over, c.project_dir)
        warnings += saving.stayed(chapters_name(path), chapters_path) if over else []
        saving.remember(project_id, chapters_path)
    except (OSError, ValueError):
        warnings.append("Couldn't save the YouTube chapters file. Copy them from the panel.")
    files: dict[str, Any] = {"colour": colour_files}
    try:
        for suffix, text in text_outputs(seq, c.a, start).items():
            asked = path.with_name(f"{path.stem}{suffix}")
            made_at = saving.write_side(asked, text.encode(), over, c.project_dir)
            warnings += saving.stayed(asked, made_at) if over else []
            saving.remember(project_id, made_at)
            files[_FILE_KEYS[suffix]] = str(made_at)
    except OSError:
        warnings.append("Couldn't save the tracklist, captions and marker files.")
    files["posters"] = []
    if settings.posters:
        steps("Posters", 0.0)
        made = chapter_posters(c.project, c.project_dir, seq, c.a, start, saving.side_folder(path.with_name(f"{path.stem} posters"), over),
                               c.project_dir / "exports" / "looks", lambda f: steps("Posters", f))
        files["posters"] = [str(p) for p in made]
        for p in {m.parent for m in made}:
            saving.remember(project_id, p)
    try:
        saving.settle_posters(c.project_dir, path, [Path(p) for p in files["posters"]], over, settings.posters)
    except (OSError, ValueError) as exc:
        log.warning("could not settle the posters of %s: %s", path, exc)
    files["poster"] = None
    if settings.poster_t is not None:
        files["poster"], said = poster_beside(c.project, seq, settings.poster_t, start, path, c.project_dir, over)
        warnings += said
    return {"path": str(path), "warnings": warnings, "chapters_path": str(chapters_path) if chapters_path else None,
            "sequence": sequence_facts(seq), "markers": marker_counts(seq), "sequences": [s.name for s in seqs],
            "files": files, "loudness": loud, "not_carried": lost}


def files_of(cut: GradedSet | None, c: Ctx, seqs: list[ExportSequence], shots, every_camera: bool = False) -> ColourFiles:
    """The colour files the clips of `seqs` take. Graded clips (`cut`) take none: the sequence of all cameras still does."""
    return name_files(c.project, c.project_dir, seqs, colour_lumetri(c.project, shots, c.a.music_span), every_camera, spare=cut is None)


def _graded_notes(cut: GradedSet) -> list[str]:
    n, size = older_graded(cut.clips, cut.folder)
    what = "graded" if cut.graded else "360"
    out = [f"{'Your clips are graded. ' if cut.graded else ''}Keep the {what} clips folder with this file."] if cut.clips else []
    return out + ([f"{n} older {what} clip{'s are' if n > 1 else ' is'} still in that folder ({_size(size)})."] if n else [])


def colour_beside(project: Project, project_dir: Path, path: Path, files: ColourFiles,
                  over: bool = False, shots=(), graded: GradedSet | None = None, flat: GradedSet | None = None) -> tuple[list[str], list[str]]:
    """The colour files an editor needs, saved in a folder beside the export at `path`, and what to say
    about them: (paths, notes). `graded`: the clips that have their colour already; `flat`: any made for it."""
    try:
        first = path.with_name(f"{path.stem} color")
        folder = saving.side_folder(first, over)
        made = save_beside(files, folder)
        if folder != first and saving.same_files(folder, first):
            # the same colour for another editor (Premiere, then Resolve): one folder is enough
            shutil.rmtree(folder)
            made = [first / p.relative_to(folder) for p in made]
        saving.settle_posters(project_dir, path, made, over, wanted=False, book_name=saving.COLOURS)  # none may be right now
    except OSError as exc:
        log.warning("could not save the color files: %s", exc)
        return [], ["Couldn't save the color files for your editor."]
    made_for = graded or flat
    said = _graded_notes(made_for) if made_for is not None else []
    return [str(p) for p in made], said + editor_notes(project, project_dir, files, shots, drawn=graded is not None)


_FILE_KEYS = {" tracklist.txt": "tracklist", " songs.srt": "srt", " songs.vtt": "vtt", " markers.csv": "markers"}


POSTER_GONE = "The poster you picked isn't in the video any more. Pick another."


def poster_beside(project: Project, seq: ExportSequence, t: float, start: float, path: Path, project_dir: Path,
                  over: bool = False, book: Path | None = None) -> tuple[str | None, list[str]]:
    """The picked poster (master `t`) of `seq`, whose frame 0 is master `start`, full size as `<stem> poster.jpg`
    beside the export at `path`: (its path or None, what to say). `book`: the project's own folder, when `project_dir` is a copy."""
    from boothsync.export.posters import picked_frame

    try:
        img = picked_frame(seq, round((t - start) * seq_fps(seq.rate)), project_looks(project, project_dir), looks_folder(project_dir))
        if img is None:
            return None, [POSTER_GONE]
        asked = path.with_name(f"{path.stem} poster.jpg")
        made = saving.write_side(asked, img, over, book or project_dir)
    except OSError as exc:
        log.warning("could not save the poster: %s", exc)
        return None, ["Couldn't save the poster."]
    saving.remember(project.id, made)
    return str(made), saving.stayed(asked, made) if over else []


def looks_folder(project_dir: Path) -> Path:
    folder = saving.own_exports(project_dir) / "looks"
    folder.mkdir(parents=True, exist_ok=True)
    return folder


def chapter_posters(project: Project, project_dir: Path, seq: ExportSequence, a, start: float, folder: Path, looks_dir: Path,
                    progress: Callable[[float], None] | None = None) -> list[Path]:
    """A JPEG per chapter (song) in `folder`: the best frame just after its drop (export/posters.py).
    `progress`: told the fraction written as each one is."""
    from boothsync.export.posters import chapter_moments, write_posters

    fps = sequence_facts(seq)["fps"]
    looks_dir.mkdir(parents=True, exist_ok=True)
    jobs = [(seq, frame, folder / f"{n:02d} {_fit(_safe_name(title), 80)}.jpg")
            for n, (frame, title) in enumerate(chapter_moments(a, start, fps, seq.duration), start=1)]
    done = itertools.count(1)
    lock = threading.Lock()

    def one() -> None:
        if progress is not None:
            with lock:
                progress(next(done) / max(1, len(jobs)))

    made = write_posters(jobs, project_looks(project, project_dir), looks_dir, project_proxies(project), one)
    return [p for p in made if p is not None]


def project_proxies(project: Project):
    """posters.Proxies for a project: an item's file -> (its recording's proxy, where the file starts in
    it, whether it still needs the camera's colour), for recordings whose proxy is on disk (a proxy is the recording's files end to end)."""
    where: dict[str, tuple[str, float, bool]] = {}
    for cam in project.cameras:
        for rec in cam.recordings:
            if not rec.proxy_path or not Path(rec.proxy_path).is_file():
                continue
            at, as_filmed = 0.0, preview_lut(rec) is not None
            for m in rec.media:
                where[m.path] = (rec.proxy_path, at, as_filmed)
                at += m.duration_s or 0.0

    def find(_item, media) -> tuple[str, float, bool] | None:
        return where.get(media.path)

    return find


def sequence_facts(seq: ExportSequence) -> dict:
    """The sequence's frame size, its rate as Premiere shows it (29.97 for 30 NTSC) and its length in seconds."""
    fps = seq.rate.timebase * 1000 / 1001 if seq.rate.ntsc else float(seq.rate.timebase)
    return {"width": seq.width, "height": seq.height, "fps": round(fps, 3), "duration_s": round(seq.duration / fps, 3)}


def marker_counts(seq: ExportSequence) -> dict:
    """How many song and drop markers the XML carries, counted from the markers written."""
    kinds = [m.kind for m in seq.markers]
    return {"songs": kinds.count("song"), "drops": kinds.count("drop")}


# ------------------------------------------------------------------ clips

STALE = "Re-cut it first: the song map or sync changed"


def people_of(project: Project, project_dir: Path) -> Callable[[str], PeopleAnalysis | None]:
    """A recording's people data by id (None without), each read once."""
    recs = {r.id: r for cam in project.cameras for r in cam.recordings}
    cache: dict[str, PeopleAnalysis | None] = {}

    def get(rec_id: str) -> PeopleAnalysis | None:
        if rec_id not in cache:
            rec = recs.get(rec_id)
            cache[rec_id] = cached_people(project_dir, rec_id, Path(rec.proxy_path)) if rec and rec.proxy_path else None
        return cache[rec_id]

    return get


def framed_for(project: Project, project_dir: Path) -> Framed | None:
    """How the set's video is framed when its shape cuts the cameras' pictures; None: as it is cut."""
    size = cut_frame(project, "set")
    return None if size is None else Framed(size, people_of(project, project_dir))


def clip_fingerprints(es: EditService, pid: str, project: Project, ids: list[str] | None = None) -> dict[str, str]:
    """{clip id: export fingerprint} for each clip exported before whose edit is current (the list
    calls this: the others are "never" or "changed" without building a sequence), or for the clips `ids`, as
    their videos have it."""
    out: dict[str, str] = {}
    people = people_of(project, es.svc.store.project_dir(pid))  # one read per recording for the whole list
    set_shots: list | None = None
    for cl in project.clips:
        if cl.last_export is None if ids is None else cl.id not in ids:
            continue
        try:
            edit, c = es.current(pid, cl.id)
        except ApiError:
            continue
        drawn = as_drawn(c.project, c.project_dir)
        clip = next(x for x in drawn.clips if x.id == cl.id)
        if set_shots is None:  # as write_clips reads them (the automatic colour reference)
            try:
                set_shots = es.current(pid)[0].shots
            except ApiError:
                set_shots = []
        # channels are not in it; the crowd and colour are, by their settings
        out[cl.id] = clip_fingerprint(drawn, clip, edit, c.a, people, set_shots=set_shots) + settings_fingerprint(drawn, set_shots)
        if ids is not None or not cl.last_export.path.endswith(".xml"):  # a file for Premiere has none of the video's settings
            out[cl.id] += clip_mark(c.project)
    return out


def _clip_ids(body: Any) -> list[str] | str:
    ids = body.get("ids") if isinstance(body, dict) and set(body) == {"ids"} else None
    if ids == "all" or (isinstance(ids, list) and all(isinstance(i, str) for i in ids)):
        return ids
    raise ApiError(400, {"error": "invalid_body", "detail": 'Send {ids: [clip id, ...]} or {ids: "all"}.'})


def _length_reason(seconds: float) -> str | None:
    if seconds < CLIP_MIN_S - 1e-6:
        return f"Too short: {mmss(seconds)}"
    if seconds > CLIP_MAX_S + 1e-6:
        return f"Too long for a Reel: {mmss(seconds)}"
    return None


@router.post("/clips")
def write_clips(project_id: str, body: Any = Body(None), es: EditService = Depends(get_edit_service),
                svc: Services = Depends(get_services)) -> dict:
    """Body {ids: [clip id] | "all"}: one vertical (1080 x 1920) sequence per clip, all in one file in
    `<project folder>/exports/`. A clip outside 15 to 60 s or whose edit is stale is skipped with a
    reason; one without an edit gets one copied from the set first. Answers {path, exported, skipped:
    [{id, name, reason}], warnings} and sets each exported clip's `last_export`. 400 invalid_body;
    404 unknown_clip; 409 no_analysis / no_synced_camera / master_offline / nothing_to_export / cannot_write."""
    pdir = svc.store.project_dir(project_id)  # 404 for unknown projects
    wanted = _clip_ids(body)
    saving.save_folder(svc.load(project_id), pdir)  # 409 folder_missing before anything is made
    c = es.context(project_id)
    es.require_ready(c)
    _master_path(c.project)
    names = {v.id: v.name for v in clip_views(c.project.clips, c.shown)}  # in the bank's order
    if wanted != "all":
        missing = next((i for i in wanted if i not in names), None)
        if missing is not None:
            raise ApiError(404, {"error": "unknown_clip", "id": missing,
                                 "detail": "That clip is no longer in the bank."})
    order = [i for i in names if wanted == "all" or i in wanted]
    exported: list[str] = []
    skipped: list[dict] = []
    seqs: list[ExportSequence] = []
    unframed: list[str] = []
    remade: list[str] = []  # clips whose saved edit would not read: made again, the old file kept aside
    settings = c.project.export_settings
    project = with_room_audio(c.project, c.project_dir, c.project.clip_crowd.camera_id
                              or room_camera_for(c.project, settings, c.a.music_span))
    people = people_of(project, c.project_dir)  # one read per recording for the whole export
    try:
        set_shots = es.current(project_id)[0].shots
    except ApiError:
        set_shots = []
    extras = clip_extras(project, set_shots, c.a.music_span, _master_path(project), c.a)
    clean = pa_clean(project.clip_crowd.remove_pa, project.export_settings.crowd_pa_method)
    extras = dataclasses.replace(extras, room_file=True)
    as_recorded = clean is None and find_room(project, extras.crowd_camera_id) is not None
    louds: list[dict] = []
    fingerprints: dict[str, str] = {}
    notes: list[str] = []
    crowd_unread = False
    for cid in order:
        cl = next(x for x in project.clips if x.id == cid)
        reason = _length_reason(cl.end - cl.start)
        if reason is None:
            try:
                edit, cc = es.current(project_id, cid)
            except ApiError as exc:
                if exc.body["error"] == "edit_stale":
                    reason = STALE
                elif exc.body["error"] == "no_edit":
                    if read_edit(c.project_dir, cid)[1]:
                        remade.append(names[cid])
                    es.generate(project_id, GenerateBody.model_validate({"copy": True}), cid)
                    edit, cc = es.current(project_id, cid)
                else:
                    raise
        if reason is not None:
            skipped.append({"id": cid, "name": names[cid], "reason": reason})
            continue
        project = with_room_audio(as_drawn(cc.project, c.project_dir), c.project_dir, extras.crowd_camera_id)
        clip = next(x for x in project.clips if x.id == cid)
        mine = extras
        # as the recorder has it, unless an editor's Level doesn't reach what it needs (a 32-bit float file)
        whole = as_recorded and not _at_most(clip_sequence(project, clip, edit, cc.a, people, channels=audio_channels,
                                                           extras=extras).audio[1:])
        if extras.crowd_db is not None and extras.crowd_camera_id and not whole:
            # the clip's own bed, on the master's clock from the clip's first frame
            start, seconds = clip_window(project, clip)
            if any(st.b > start and st.a < start + seconds for st in bed_stretches(project, extras.crowd_camera_id)):
                stem = ensure_stem(project, extras.crowd_camera_id, start, seconds, _crowd_folder(c.project_dir),
                                   f"{_fit(_safe_name(project.name), 60)} {_fit(_safe_name(names[cid]), 60)}",
                                   clean=clean, master=_master_path(project))
                crowd_unread = crowd_unread or stem is None
                notes += bed_stops(project, extras.crowd_camera_id, start, seconds) if stem else []
                mine = dataclasses.replace(extras, crowd_stem=stem, crowd_db=extras.crowd_db if stem else None)
        cseq = clip_sequence(project, clip, edit, cc.a, people, channels=audio_channels, extras=mine,
                             stills=c.project_dir / "exports" / "stills", problems=notes, set_shots=set_shots)
        loud, said = land_loudness(cseq, project.clip_crowd.loudness, project.clip_crowd.loudness_custom_lufs)
        if loud is not None:
            louds.append({"id": cid, **loud})
        notes += said
        seqs.append(cseq)
        fingerprints[cid] = clip_fingerprint(project, clip, edit, cc.a, people, set_shots=set_shots) + settings_fingerprint(project, set_shots)
        exported.append(cid)
        unframed += [label for label in unfollowed_cameras(project, edit, clip, people) if label not in unframed]
    if not seqs:
        raise ApiError(409, {"error": "nothing_to_export", "skipped": skipped,
                             "detail": "None of these clips can be exported yet."})
    exports = saving.save_folder(project, c.project_dir)
    stamp = now()
    what = f"· {_safe_name(seqs[0].name)}" if len(seqs) == 1 else "clips"
    seqs, said = make_flat(project, c.project_dir, seqs)
    notes += said
    coloured = name_files(project, c.project_dir, seqs, extras.colour)
    path = _create(exports, project.name, stamp, write_xmeml(picture_lengths(seqs)), what)
    saving.remember(project_id, path)
    if exports != saving.own_exports(c.project_dir):
        saving.note_stems(c.project_dir, path, seqs)
    lasts = {cid: LastExport(path=str(path), at=stamp, fingerprint=fingerprints[cid]) for cid in exported}

    def store(p: Project) -> None:
        p.clips = [x.model_copy(update={"last_export": lasts[x.id]}) if x.id in lasts else x for x in p.clips]

    svc.mutate(project_id, store)
    warnings = _media_warnings(project, seqs)
    if crowd_unread:
        warnings.append(f"{_label(project, extras.crowd_camera_id)}'s sound could not be read, so the crowd was left out.")
    warnings += list(dict.fromkeys(notes))
    lost = lights_lost(seqs)
    warnings += not_carried_notes(lost)
    colour_files, said = colour_beside(project, c.project_dir, path, coloured, shots=set_shots)
    warnings += said
    warnings += [f"No people found for {label} yet: framed fixed." for label in unframed]
    warnings += [f"{name}'s saved cuts couldn't be read, so they were made again." for name in remade]
    posters: list[str] = []
    if project.export_settings.posters:
        posters = clip_posters(project, c.project_dir, seqs, [next(x for x in project.clips if x.id == i) for i in exported],
                               fps_of(project), path.with_name(f"{path.stem} posters"),
                               c.project_dir / "exports" / "looks")
    return {"path": str(path), "exported": exported, "skipped": skipped, "warnings": warnings,
            "posters": posters, "loudness": louds, "not_carried": lost, "colour_files": colour_files}


def fps_of(project: Project) -> float:
    return export_fps(project).value


def clip_posters(project: Project, project_dir: Path, seqs: list[ExportSequence], clips, fps: float, folder: Path,
                 looks_dir: Path) -> list[str]:
    """A JPEG per clip: the frame picked for it, else the best just after its drop (its middle when it has none)."""
    from boothsync.export.posters import write_posters

    looks_dir.mkdir(parents=True, exist_ok=True)
    jobs, exact = [], []
    taken: set[str] = set()
    for seq, clip in zip(seqs, clips):
        start, _ = clip_window(project, clip)
        n = 1
        while (dest := saving.numbered(folder / f"{_fit(_safe_name(seq.name), 120)}.jpg", n)).name.casefold() in taken:
            n += 1
        taken.add(dest.name.casefold())
        if clip.poster_t is not None and clip.start <= clip.poster_t < clip.end:
            exact.append(len(jobs))
            jobs.append((seq, round((clip.poster_t - start) * fps), dest))
            continue
        t = clip.drop_t if clip.drop_t is not None and clip.start <= clip.drop_t < clip.end else (clip.start + clip.end) / 2
        jobs.append((seq, round((t - start) * fps), dest))
    made = write_posters(jobs, project_looks(project, project_dir), looks_dir, project_proxies(project), exact=set(exact))
    if any(p is not None for p in made):
        saving.remember(project.id, folder)
    return [str(p) for p in made if p is not None]


# ------------------------------------------------------------------ preview


CROWD_PREVIEW_S = 12.0


def _room_samples(project: Project, cam: str | None, w0: float, w1: float, clean: str | None = None,
                  master: Path | None = None) -> tuple[np.ndarray, list[Stretch]]:
    """The camera's sound over master [w0, w1] at CLIP_SR, stereo (n, 2), read as the exported stem is (on
    the master's clock, faded at its own edges, the PA taken out as the stem has it, silence where it
    has none), and where the camera has sound."""
    n = int(round((w1 - w0) * CLIP_SR))
    with Bed(project, cam, CLIP_SR, clean=clean, master=master) as bed:
        return bed.stereo(w0, n), bed.stretches


def _master_samples(master: Path, w0: float, w1: float) -> np.ndarray:
    """The master over [w0, w1] as (n, 2)."""
    x = clip_samples(master, w0, w1, CLIP_SR, channels=2)
    return x if x.ndim == 2 else np.repeat(x[:, None], 2, axis=1)


def _wav(mix: np.ndarray, w0: float) -> Response:
    # louder than full scale (the master with a hot crowd on top) is bent under it, never flattened
    return Response(to_wav(soft_limit(mix), CLIP_SR), media_type="audio/wav", headers={"X-Window-Start": f"{w0:.6f}"})


def crowd_moment(a) -> tuple[float, str | None]:
    """Where "Hear it" plays the crowd: the first drop the app shows (and the number it shows for it),
    else the middle of the music."""
    a = within_set(a)
    named = drop_names(sorted(a.songs, key=lambda x: x.start), a.drops)
    if named:
        drop, name = named[0]
        return drop.t, f"Drop {name.rsplit('Drop ', 1)[-1]}"
    m0, m1 = a.music_span
    return (m0 + m1) / 2, None


@router.get("/preview")
def preview(project_id: str, which: str = Query(pattern="^(intro|outro|crowd|clip)$"),
            clip_id: str | None = Query(None), es: EditService = Depends(get_edit_service)) -> Response:
    """The sound as it will play, 48 kHz stereo WAV of at most 30 s; `X-Window-Start` is its first sample
    in master seconds. intro / outro: the room sound (faded, level matched, the crowd under the music
    when on) plus the master (crossfaded). crowd: 12 s at the first drop shown, master plus the crowd
    at the chosen level. clip (with `clip_id`): the clip's first 30 s, master plus the clips' crowd.
    The room sound is read as the exported crowd stem is (the PA taken out when that is on), the crowd
    rides the music as its Level keys do; a mix over full scale is soft-limited."""
    c = es.context(project_id)
    if c.a is None:
        raise es.svc.no_analysis(c.project)
    project, settings = c.project, c.project.export_settings
    master = _master_path(project)
    span = c.a.music_span
    m0, m1 = span
    heard_from = project.clip_crowd.camera_id if which == "clip" else None
    project = with_room_audio(project, c.project_dir, heard_from or room_camera_for(project, settings, span))
    try:
        if which == "clip":
            clip = next((x for x in project.clips if x.id == clip_id), None)
            if clip is None:
                raise ApiError(404, {"error": "unknown_clip", "detail": "That clip is no longer in the bank."})
            cc = project.clip_crowd
            cam = cc.camera_id or room_camera_for(project, settings, span)
            db = crowd_db(project, master, cam, cc.level, span, custom_db=cc.custom_db)
            w0, w1 = clip.start, min(clip.end, clip.start + MAX_CLIP_S)
            mix = _master_samples(master, w0, w1)
            if db is not None:
                room, heard = _room_samples(project, cam, w0, w1, pa_clean(cc.remove_pa, settings.crowd_pa_method), master)
                t = w0 + np.arange(len(mix)) / CLIP_SR
                c0, c1 = clip_window(project, clip)
                own = edge_gain(heard, t, settings.room_fade_s, c0, c0 + c1)  # as the clip's crowd item is keyed
                ride = ride_for(c.a, cc.ride)
                g = own * 10 ** (db / 20) * (ride.gain(t) if ride is not None else 1.0)
                mix = mix + room * np.minimum(g, LEVEL_MAX).astype(np.float32)[:, None]
            return _wav(mix, w0)
        try:
            eff = effective(settings, limits(project, settings, span), span)
        except ValueError as exc:
            raise _too_short(exc) from None
        plan = fade_plan(settings, span, eff.lead_s, eff.tail_s)
        cam = room_camera_for(project, settings, span)
        cdb = crowd_db(project, master, cam, settings.crowd_level, span, custom_db=settings.crowd_custom_db)
        crowd = 10 ** (cdb / 20) if cdb is not None else 0.0
        clean = pa_clean(settings.crowd_remove_pa, settings.crowd_pa_method) if crowd > 0 else None
        ride = ride_for(c.a, settings.crowd_ride) if crowd > 0 else None
        x = settings.crossfade_s
        if which == "crowd":
            at, _ = crowd_moment(c.a)
            w0 = max(m0, at - CROWD_PREVIEW_S / 2)
            w1 = min(m1, w0 + CROWD_PREVIEW_S)
            mix = _master_samples(master, w0, w1)
            if crowd > 0:
                room, heard = _room_samples(project, cam, w0, w1, clean, master)
                t = w0 + np.arange(len(mix)) / CLIP_SR
                own = edge_gain(heard, t, plan.room, plan.start, plan.end)  # as the stem's item is keyed
                g = own * crowd * (ride.gain(t) if ride is not None else 1.0)
                mix = mix + room * np.minimum(g, LEVEL_MAX).astype(np.float32)[:, None]
            return _wav(mix, w0)
        if which == "intro":
            w0, w1 = plan.start, m0 + x + 2
            w0 = max(w0, w1 - MAX_CLIP_S)
            db = _matched_gain(project, master, cam, m0, m0 + WINDOW_S)
        else:
            w0, w1 = m1 - x - 2, plan.end
            w1 = min(w1, w0 + MAX_CLIP_S)
            db = _matched_gain(project, master, cam, m1 - WINDOW_S, m1)
        n = int(round((w1 - w0) * CLIP_SR))
        t = w0 + np.arange(n) / CLIP_SR
        mix = _master_samples(master, w0, w1) * master_gain(t, plan).astype(np.float32)[:, None]
        room, heard = _room_samples(project, cam, w0, w1, clean, master)
        # sound that starts after S or ends before E rises from (sinks to) its own edge, as on A3/A4
        edges = edge_gain(heard, t, plan.room, plan.start, plan.end)
        g = 10 ** (db / 20)
        under = crowd * (ride.gain(t) if ride is not None else 1.0)
        level = np.minimum(room_level(t, plan, g, g, under) * edges, LEVEL_MAX)
        mix = mix + room * level.astype(np.float32)[:, None]
    except FFmpegError as exc:
        raise ApiError(422, {"error": "audio_failed", "detail": exc.stderr_tail}) from None
    return _wav(mix, w0)


# ------------------------------------------------------------------ colour


@router.patch("/colour")
def patch_colour(project_id: str, body: Any = Body(None), es: EditService = Depends(get_edit_service),
                 svc: Services = Depends(get_services)) -> dict:
    """Body: a partial {on, reference_id, strength}. 400 invalid_body (unknown camera too). Answers the export view."""
    svc.store.project_dir(project_id)
    if not isinstance(body, dict) or set(body) - {"on", "reference_id", "strength"}:
        raise ApiError(400, {"error": "invalid_body", "detail": "Send an object with any of: on, reference_id, strength."})

    def apply(p: Project) -> None:
        try:
            new = ColourMatch.model_validate(p.colour_match.model_dump(mode="json") | body)
        except ValidationError as exc:
            raise ApiError(400, {"error": "invalid_body", "detail": str(exc.errors()[0].get("msg"))}) from None
        if new.reference_id is not None and new.reference_id not in {c.id for c in p.cameras}:
            raise ApiError(400, {"error": "invalid_body", "detail": "reference_id: unknown camera"})
        p.colour_match = new.turned_on() if new.on and not p.colour_match.on else new

    svc.mutate(project_id, apply)
    return _view(es, project_id)


@router.get("/colour/frame")
def colour_frame(project_id: str, camera_id: str, moment: int = Query(ge=0, lt=16), matched: bool = False,
                 es: EditService = Depends(get_edit_service)) -> Response:
    """A camera's proxy frame (JPEG, 480 px wide) at one of the measured moments, as filmed or with
    its matched Lumetri. 404 no_picture when the camera has no picture then."""
    c = es.context(project_id)
    if c.a is None:
        raise es.svc.no_analysis(c.project)
    project = c.project
    cam = next((x for x in project.cameras if x.id == camera_id), None)
    if cam is None:
        raise ApiError(404, {"error": "unknown_camera", "detail": "That camera is no longer in the project."})
    t = moments(c.a.music_span)[moment]
    spans = recording_spans(project)
    rec = next((r for r in cam.recordings if r.id in project.sync
                and spans.get(r.id, (1.0, 0.0))[0] <= t <= spans.get(r.id, (1.0, 0.0))[1] - 0.5), None)
    at = picture_at(rec, to_recording(project.sync[rec.id], t)) if rec else None
    frame = decode_frame(at[0], at[1], 480, view_of(rec)) if at else None
    if frame is None:
        raise ApiError(404, {"error": "no_picture", "detail": "No picture from this camera at this moment."})
    frame = as_normal(rec, frame, at[2])
    if matched:
        try:
            edit, _ = es.current(project_id)
            shots = edit.shots
        except ApiError:
            shots = []
        lum = colour_lumetri(project, shots, c.a.music_span).get(camera_id)
        if lum is not None:
            frame = apply_lumetri(frame, lum)
    return jpeg(frame)


def jpeg(frame: np.ndarray) -> Response:
    """(h, w, 3) picture values as a JPEG answer."""
    img = (np.clip(frame, 0, 1) * 255).astype(np.uint8)
    h, w, _ = img.shape
    out = one_shot(["ffmpeg", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-i", "-",
                          "-frames:v", "1", "-q:v", "3", "-f", "mjpeg", "-"], input=img.tobytes())
    return Response(out.stdout, media_type="image/jpeg", headers={"Cache-Control": "no-store"})


# ------------------------------------------------------------------ reveal


def _exported(svc: Services, project_id: str, body: Any) -> Path:
    """The `{path}` of a body, resolved: 400 unless it is inside the project's `exports/` folder or was saved for
    it somewhere else, 404 if it is gone."""
    exports = (svc.store.project_dir(project_id) / "exports").resolve()
    raw = body.get("path") if isinstance(body, dict) else None
    if not isinstance(raw, str) or not raw:
        raise ApiError(400, {"error": "invalid_body", "detail": "Send {path} of an exported file."})
    if "\0" in raw:
        raise ApiError(400, {"error": "outside_exports", "detail": "That file is not in this project's exports folder."})
    path = Path(raw).resolve()
    if (not path.is_relative_to(exports) or path == exports) and not any(
            path == p or path.is_relative_to(p) for p in saving.written(svc.load(project_id), project_id)):
        raise ApiError(400, {"error": "outside_exports", "detail": "That file is not in this project's exports folder."})
    if not path.exists():
        raise ApiError(404, {"error": "not_found", "detail": "That file is gone."})
    return path


@router.post("/reveal")
def reveal(project_id: str, body: Any = Body(None), svc: Services = Depends(get_services)) -> Response:
    """Body `{path}`: show a file of the project's `exports/` folder in Finder. 400 for any other path."""
    run_reveal(_exported(svc, project_id, body))
    return Response(status_code=204)


@router.post("/open-premiere")
def open_premiere(project_id: str, body: Any = Body(None), svc: Services = Depends(get_services)) -> Response:
    """Body `{path}`: open an exported .xml in the newest Premiere Pro. 400 for a path outside `exports/`
    or a file that isn't an .xml; 404 if it is gone; 409 premiere_not_found with no Premiere installed."""
    path = _exported(svc, project_id, body)
    if not path.is_file() or path.suffix.lower() != ".xml":
        raise ApiError(400, {"error": "not_xml", "detail": "Only an exported .xml opens in Premiere."})
    app = system_api.find_premiere()
    if app is None:
        raise ApiError(409, {"error": "premiere_not_found", "detail": "Premiere Pro isn't installed on this Mac."})
    run_open(app, path)
    return Response(status_code=204)
