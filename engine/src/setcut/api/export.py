"""Export routes: the Premiere (FCP7 XML) full-set export, its settings, a preview of the intro and
outro sound, the vertical clips export and revealing the written file.

Mutating routes (POST / PATCH) pass the app's Host and Origin guards (setcut.local_guard).
`GET ""` answers `{status: ready|blocked, blocked_reason, settings, effective, limits, music,
cameras, room_camera_id, last_export, done}`; PATCH /settings answers the same view.
"""
from __future__ import annotations

import hashlib
import re
import subprocess
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from typing import Any

import numpy as np
from fastapi import APIRouter, Body, Depends, Query, Request
from fastapi.responses import Response
from pydantic import ValidationError

from setcut.api.edit_service import Ctx, EditService, GenerateBody
from setcut.api.services import ApiError, Services, get_services
from setcut.clips import CLIP_MAX_S, CLIP_MIN_S, clip_views, mmss
from setcut.edit.people import PeopleAnalysis, load_people
from setcut.edit.store import read_edit
from setcut.export.chapters import FEW_NOTE, chapter_list
from setcut.export.clip import clip_fingerprint, clip_sequence, sequence_fingerprint, unfollowed_cameras
from setcut.export.fades import edge_ramp, fade_plan, master_gain, room_gain
from setcut.export.full_set import effective, full_set_sequence, limits, room_camera_for, room_cameras
from setcut.export.loudness import MAX_DB, recording_window, room_gain_db
from setcut.export.xmeml import write_xmeml
from setcut.media.audio_clip import CLIP_SR, MAX_CLIP_S, clip_samples, to_wav
from setcut.media.ffmpeg import FFmpegError
from setcut.media.probe import audio_channels
from setcut.edit.footage import recording_spans
from setcut.export.timeline import ExportSequence
from setcut.project.models import ExportSettings, LastExport, Project, Recording
from setcut.sync.service import to_recording

router = APIRouter(prefix="/api/projects/{project_id}/export")

WINDOW_S = 5.0  # the stretch of intro / outro the room sound is matched over
SETTINGS_KEYS = [k for k in ExportSettings.model_fields if k != "last_export"]


def get_edit_service(request: Request) -> EditService:
    return request.app.state.edit


def now() -> datetime:
    """The clock for export file names and `last_export.at` (tests replace it)."""
    return datetime.now()


def run_reveal(path: Path) -> None:
    """Show `path` selected in Finder (tests replace it: they must never open Finder)."""
    subprocess.run(["open", "-R", str(path)], check=False)


# ------------------------------------------------------------------ the sequence


def _master_path(project: Project) -> Path:
    info = project.master_audio
    if info is None or project.master_offline or not Path(info.path).is_file():
        raise ApiError(409, {"error": "master_offline",
                             "detail": "The master audio file is offline. Reconnect it, then export."})
    return Path(info.path)


def _room_recording(project: Project, cam_id: str | None, t0: float, t1: float) -> Recording | None:
    """The room camera's recording with sound that overlaps master [t0, t1] most."""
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


_GAINS: dict[str, float] = {}


def _matched_gain(project: Project, master: Path, cam_id: str | None, t0: float, t1: float,
                  unread: list[str] | None = None) -> float:
    """The room sound's matched gain (dB). A decode failure is not cached: 0 dB, and the camera's
    label is added to `unread` so the caller can say so."""
    rec = _room_recording(project, cam_id, t0, t1)
    if rec is None:
        return 0.0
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
            _GAINS[key] = room_gain_db(master, rec, project.sync[rec.id], t0, t1)
        except (FFmpegError, ValueError):
            cam = next((c for c in project.cameras if c.id == cam_id), None)
            if unread is not None and cam is not None and cam.label not in unread:
                unread.append(cam.label)
            return 0.0
    return _GAINS[key]


def _gains(project: Project, settings: ExportSettings, master: Path, span: tuple[float, float],
           unread: list[str], capped: list[str]) -> tuple[float, float]:
    """The intro and outro room gains (dB); the camera's label goes in `capped` when either hit
    Premiere's Level ceiling (the room then stays quieter than the master there)."""
    cam = room_camera_for(project, settings, span)
    m0, m1 = span
    gains = (_matched_gain(project, master, cam, m0, m0 + WINDOW_S, unread),
             _matched_gain(project, master, cam, m1 - WINDOW_S, m1, unread))
    if max(gains) >= MAX_DB - 1e-9:
        label = next((c.label for c in project.cameras if c.id == cam), None)
        if label is not None:
            capped.append(label)
    return gains


def _too_short(exc: ValueError) -> ApiError:
    return ApiError(409, {"error": "music_too_short", "detail": str(exc)})


def _sequence(es: EditService, pid: str):
    """(sequence, XML, context, effective, labels of cameras whose sound could not be read, labels of
    cameras whose sound sits at Premiere's Level ceiling)."""
    edit, c = es.current(pid)
    master = _master_path(c.project)
    settings = c.project.export_settings
    assert c.a is not None
    try:
        eff = effective(settings, limits(c.project, settings, c.a.music_span), c.a.music_span)
    except ValueError as exc:
        raise _too_short(exc) from None
    unread: list[str] = []
    capped: list[str] = []
    seq = full_set_sequence(c.project, edit.shots, c.a, settings,
                            _gains(c.project, settings, master, c.a.music_span, unread, capped),
                            channels=audio_channels)
    return seq, write_xmeml([seq]), c, eff, unread, capped


def _media_warnings(project: Project, seqs: list[ExportSequence]) -> list[str]:
    """A camera whose files are offline, and one smaller than a sequence (scaled up), once each."""
    out: list[str] = []
    owner: dict[str, str] = {}
    for cam in project.cameras:
        for rec in cam.recordings:
            for m in rec.media:
                owner[m.path] = cam.label
    seen: set[str] = set()
    for seq in seqs:
        for m in seq.media:
            label = owner.get(m.path)
            if label is not None and label not in seen and not Path(m.path).is_file():
                seen.add(label)
                out.append(f"{label}'s files are offline: Premiere will ask you to find them.")
    up: set[str] = set()
    for seq in seqs:
        for m in seq.media:
            label = owner.get(m.path)
            if label and label not in up and m.width and m.height and (m.width < seq.width or m.height < seq.height):
                up.add(label)
                out.append(f"{label} is smaller than the sequence ({m.width}x{m.height} in {seq.width}x{seq.height}): "
                           "Premiere will scale it up.")
    return out


def _warnings(c: Ctx, seq, eff, settings: ExportSettings, unread: list[str], capped: list[str]) -> list[str]:
    out = _media_warnings(c.project, [seq])
    out += [f"{label}'s sound could not be read, so its level was not matched." for label in unread]
    out += [f"{label}'s sound is much quieter than the master, so it stays a little quieter in Premiere."
            for label in capped]
    # a handle raised to the fades' minimum, or shortened to where the cameras reach
    if eff.lead_clamped and eff.lead_s > settings.lead_s:
        out.append(f"The start moved to {eff.lead_s} s before the music so the fades fit.")
    elif eff.lead_clamped:
        out.append(f"The lead was shortened from {settings.lead_s} s to {eff.lead_s} s: "
                   "the cameras do not reach further back.")
    if eff.tail_clamped and eff.tail_s > settings.tail_s:
        out.append(f"The end moved to {eff.tail_s} s after the music so the fades fit.")
    elif eff.tail_clamped:
        out.append(f"The tail was shortened from {settings.tail_s} s to {eff.tail_s} s: "
                   "the cameras do not reach further on.")
    return out


# ------------------------------------------------------------------ view


def _settings_json(s: ExportSettings) -> dict:
    return s.model_dump(mode="json", exclude={"last_export"})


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
        "chapters": None,
        "last_export": settings.last_export.model_dump(mode="json") if settings.last_export else None,
        "done": False,
    }
    if c.a is None:
        return view
    span = c.a.music_span
    view["music"] = list(span)
    view["cameras"] = [rc.model_dump(mode="json") for rc in room_cameras(project, span)]
    view["room_camera_id"] = room_camera_for(project, settings, span)
    try:
        lim = limits(project, settings, span)
        view["limits"] = lim.model_dump(mode="json")
        view["effective"] = effective(settings, lim, span).model_dump(mode="json")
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
        try:
            view["chapters"] = chapter_list(project, c.a, settings).model_dump(mode="json")
        except ValueError:
            pass
        if settings.last_export is not None:
            _, xml, *_ = _sequence(es, pid)
            view["done"] = settings.last_export.fingerprint == hashlib.sha256(xml.encode()).hexdigest()
    return view


@router.get("")
def get_export(project_id: str, es: EditService = Depends(get_edit_service)) -> dict:
    return _view(es, project_id)


@router.patch("/settings")
def patch_settings(project_id: str, body: Any = Body(None), es: EditService = Depends(get_edit_service),
                   svc: Services = Depends(get_services)) -> dict:
    """Body: a partial ExportSettings (not `last_export`). 400 invalid_body; 400 no_sound for a
    `room_camera_id` whose camera has no sound."""
    svc.store.project_dir(project_id)  # 404 for unknown projects
    if not isinstance(body, dict) or set(body) - set(SETTINGS_KEYS):
        raise ApiError(400, {"error": "invalid_body",
                             "detail": f"Send an object with any of: {', '.join(SETTINGS_KEYS)}."})

    def apply(p: Project) -> None:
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
    return _view(es, project_id)


# ------------------------------------------------------------------ write


def _safe_name(name: str) -> str:
    return re.sub(r'[\\/:*?"<>|\x00-\x1f]', "-", name).strip() or "MultiCut"


def _create(exports: Path, name: str, stamp: datetime, xml: str, what: str = "full set") -> Path:
    """Write `xml` to `<name> <what> <stamp>.xml`, never over an existing file: the first free " (n)"
    name is used. `what` is already safe for a file name."""
    base = f"{_safe_name(name)} {what} {stamp:%Y-%m-%d %H%M}"
    n = 1
    while True:
        path = exports / (f"{base}.xml" if n == 1 else f"{base} ({n}).xml")
        try:
            with open(path, "x", encoding="utf-8") as fh:
                fh.write(xml)
            return path
        except FileExistsError:
            n += 1


def chapters_name(xml_path: Path) -> Path:
    """The YouTube chapters file beside an XML: its name with `.xml` replaced by ` YouTube chapters.txt`."""
    return xml_path.with_name(f"{xml_path.stem} YouTube chapters.txt")


def write_chapters(path: Path, text: str) -> None:
    """Create `path` (never over an existing file) holding `text`."""
    with open(path, "x", encoding="utf-8") as fh:
        fh.write(text)


@router.post("/premiere")
def write_premiere(project_id: str, es: EditService = Depends(get_edit_service),
                   svc: Services = Depends(get_services)) -> dict:
    """Write the full-set XML to `<project folder>/exports/`; 409 no_edit / edit_stale / no_analysis /
    no_synced_camera / master_offline / music_too_short. Answers `{path, warnings, chapters_path}`;
    the YouTube chapters are written beside the XML as a .txt (`chapters_path` is null if that failed)."""
    svc.store.project_dir(project_id)
    seq, xml, c, eff, unread, capped = _sequence(es, project_id)
    exports = c.project_dir / "exports"
    exports.mkdir(parents=True, exist_ok=True)
    stamp = now()
    path = _create(exports, c.project.name, stamp, xml)
    last = LastExport(path=str(path), at=stamp, fingerprint=hashlib.sha256(xml.encode()).hexdigest())

    def store(p: Project) -> None:
        p.export_settings = p.export_settings.model_copy(update={"last_export": last})

    svc.mutate(project_id, store)
    warnings = _warnings(c, seq, eff, c.project.export_settings, unread, capped)
    chapters_path: Path | None = None
    try:
        chapters = chapter_list(c.project, c.a, c.project.export_settings)
        if not chapters.ok:
            warnings += [n for n in chapters.notes if n == FEW_NOTE]
        target = chapters_name(path)
        write_chapters(target, chapters.text)
        chapters_path = target
    except (OSError, ValueError):
        warnings.append("Couldn't save the YouTube chapters file. Copy them from the panel.")
    return {"path": str(path), "warnings": warnings, "chapters_path": str(chapters_path) if chapters_path else None}


# ------------------------------------------------------------------ clips

STALE = "Re-cut it first: something in it changed"


def people_of(project: Project, project_dir: Path) -> Callable[[str], PeopleAnalysis | None]:
    """A recording's people data by id (None without), each read once."""
    recs = {r.id: r for cam in project.cameras for r in cam.recordings}
    cache: dict[str, PeopleAnalysis | None] = {}

    def get(rec_id: str) -> PeopleAnalysis | None:
        if rec_id not in cache:
            rec = recs.get(rec_id)
            cache[rec_id] = load_people(project_dir, rec_id, Path(rec.proxy_path)) if rec and rec.proxy_path else None
        return cache[rec_id]

    return get


def clip_fingerprints(es: EditService, pid: str, project: Project) -> dict[str, str]:
    """{clip id: export fingerprint} for each clip exported before whose edit is current (the list
    calls this: the others are "never" or "changed" without building a sequence)."""
    out: dict[str, str] = {}
    people = people_of(project, es.svc.store.project_dir(pid))  # one read per recording for the whole list
    for cl in project.clips:
        if cl.last_export is None:
            continue
        try:
            edit, c = es.current(pid, cl.id)
        except ApiError:
            continue
        clip = next(x for x in c.project.clips if x.id == cl.id)
        out[cl.id] = clip_fingerprint(c.project, clip, edit, c.a, people)  # channels are not in it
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
    404 unknown_clip; 409 no_analysis / no_synced_camera / master_offline / nothing_to_export."""
    svc.store.project_dir(project_id)  # 404 for unknown projects
    wanted = _clip_ids(body)
    c = es.context(project_id)
    es.require_ready(c)
    _master_path(c.project)
    names = {v.id: v.name for v in clip_views(c.project.clips, c.a)}  # in the bank's order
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
    project = c.project
    people = people_of(project, c.project_dir)  # one read per recording for the whole export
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
        project = cc.project
        clip = next(x for x in project.clips if x.id == cid)
        seqs.append(clip_sequence(project, clip, edit, cc.a, people, channels=audio_channels))
        exported.append(cid)
        unframed += [label for label in unfollowed_cameras(project, edit, clip, people) if label not in unframed]
    if not seqs:
        raise ApiError(409, {"error": "nothing_to_export", "skipped": skipped,
                             "detail": "None of these clips can be exported yet."})
    exports = c.project_dir / "exports"
    exports.mkdir(parents=True, exist_ok=True)
    stamp = now()
    what = f"· {_safe_name(seqs[0].name)}" if len(seqs) == 1 else "clips"
    path = _create(exports, project.name, stamp, write_xmeml(seqs), what)
    lasts = {cid: LastExport(path=str(path), at=stamp, fingerprint=sequence_fingerprint(seq))
             for cid, seq in zip(exported, seqs)}

    def store(p: Project) -> None:
        p.clips = [x.model_copy(update={"last_export": lasts[x.id]}) if x.id in lasts else x for x in p.clips]

    svc.mutate(project_id, store)
    warnings = _media_warnings(project, seqs)
    warnings += [f"No people found for {label} yet: framed fixed." for label in unframed]
    warnings += [f"{name}'s saved cuts couldn't be read, so they were made again." for name in remade]
    return {"path": str(path), "exported": exported, "skipped": skipped, "warnings": warnings}


# ------------------------------------------------------------------ preview


@router.get("/preview")
def preview(project_id: str, which: str = Query(pattern="^(intro|outro)$"),
            es: EditService = Depends(get_edit_service)) -> Response:
    """The intro or outro sound as it will play: the room sound (faded, level matched) plus the master
    (crossfaded), 48 kHz mono WAV of at most 30 s. `X-Window-Start` is the clip's first sample in
    master seconds."""
    c = es.context(project_id)
    if c.a is None:
        raise ApiError(409, {"error": "no_analysis", "detail": "Wait for the music analysis to finish, then try again."})
    project, settings = c.project, c.project.export_settings
    master = _master_path(project)
    m0, m1 = c.a.music_span
    try:
        eff = effective(settings, limits(project, settings, c.a.music_span), c.a.music_span)
    except ValueError as exc:
        raise _too_short(exc) from None
    plan = fade_plan(settings, c.a.music_span, eff.lead_s, eff.tail_s)
    cam = room_camera_for(project, settings, c.a.music_span)
    x = settings.crossfade_s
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
    try:
        mix = clip_samples(master, w0, w1, CLIP_SR) * master_gain(t, plan).astype(np.float32)
        room = np.zeros(n, dtype=np.float32)
        cam_obj = next((cm for cm in project.cameras if cm.id == cam), None)
        spans = recording_spans(project)
        heard = [spans[r.id] for r in (cam_obj.recordings if cam_obj else [])
                 if r.id in spans and any(m.has_audio for m in r.media)]
        for rec in (cam_obj.recordings if cam_obj else []):
            if rec.id not in spans or not any(m.has_audio for m in rec.media):
                continue
            a, b = max(w0, spans[rec.id][0]), min(w1, spans[rec.id][1])
            if b <= a:
                continue
            i0, i1 = int(round((a - w0) * CLIP_SR)), int(round((b - w0) * CLIP_SR))
            part = recording_window(rec, to_recording(project.sync[rec.id], a), (i1 - i0) / CLIP_SR)
            room[i0:i1] += part[: i1 - i0]
        # sound that starts after S or ends before E rises from (sinks to) its own edge, as on A3/A4
        lo = min((a for a, _ in heard), default=plan.start)
        hi = max((b for _, b in heard), default=plan.end)
        edges = edge_ramp(t, lo if lo > plan.start else None, hi if hi < plan.end else None, plan)
        mix = mix + room * (room_gain(t, plan) * edges * 10 ** (db / 20)).astype(np.float32)
    except FFmpegError as exc:
        raise ApiError(422, {"error": "audio_failed", "detail": exc.stderr_tail}) from None
    return Response(to_wav(mix, CLIP_SR), media_type="audio/wav", headers={"X-Window-Start": f"{w0:.6f}"})


# ------------------------------------------------------------------ reveal


@router.post("/reveal")
def reveal(project_id: str, body: Any = Body(None), svc: Services = Depends(get_services)) -> Response:
    """Body `{path}`: show a file of the project's `exports/` folder in Finder. 400 for any other path."""
    exports = (svc.store.project_dir(project_id) / "exports").resolve()
    raw = body.get("path") if isinstance(body, dict) else None
    if not isinstance(raw, str) or not raw:
        raise ApiError(400, {"error": "invalid_body", "detail": "Send {path} of an exported file."})
    path = Path(raw).resolve()
    if not path.is_relative_to(exports) or path == exports:
        raise ApiError(400, {"error": "outside_exports", "detail": "That file is not in this project's exports folder."})
    if not path.exists():
        raise ApiError(404, {"error": "not_found", "detail": "That file is gone."})
    run_reveal(path)
    return Response(status_code=204)
