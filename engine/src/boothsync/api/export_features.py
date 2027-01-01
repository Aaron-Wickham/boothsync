"""Export extras beyond the Premiere XML: each camera's mic distance (and its
measured estimate), the clips' sound settings, an FCPXML for DaVinci Resolve / Final Cut, the full set's
loudness, and the direct MP4 render as a job.

Routes under /api/projects/{project_id}/export:
- PATCH /cameras/{camera_id}            {mic_distance_m} -> the camera
- GET  /cameras/{camera_id}/mic-delay   -> {camera_id, delay_ms, distance_m, windows, reason}
- PATCH /clip-audio                     {remove_pa, ride, loudness, loudness_custom_lufs} -> the clips' sound
- GET  /loudness                        -> the full set's mix: {measured_lufs, measured_true_peak_db, target,
                                             trim_db, lufs, true_peak_db, peak_limited}
- POST /fcpxml                          {} (full set) or {ids: [clip id] | "all"} -> {path, warnings}
- POST /render                          {clip_id}, {full_set: true} or {audio: "wav" | "m4a" | "mp3"} -> the job (kind "render"); a clip's
                                           finished video becomes its last_export, as a Premiere export does
- GET  /render/{job_id}                 -> {path, seconds, encoder, frames, notes} once done (404 before)
- GET  /renders/{name}                  -> a finished MP4 in the project's exports/ folder (Range requests), to play
"""
from __future__ import annotations

import dataclasses
import logging
import os
import threading
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Body, Depends
from fastapi.responses import FileResponse
from pydantic import ValidationError

from boothsync import angles, export_presets
from boothsync.colour_files import files_gone
from boothsync.angles import is_360
from boothsync.api import export as ex, export_saving as saving
from boothsync.api.colour import set_shots
from boothsync.api.edit_service import EditService, GenerateBody
from boothsync.api.export_queue import LANE, ExportQueue, Item, copy_edits, get_queue
from boothsync.api.services import ApiError, Services, find_camera, get_services
from boothsync.clips import clip_views
from boothsync.export.clip import clip_sequence, clip_window
from boothsync.export.crowd_stem import StemCancelled, bed_stretches, ensure_stem
from boothsync.export.common import picture_lengths
from boothsync.export.fcpxml import write_fcpxml
from boothsync.export.lufs import plan_trim, target_lufs
from boothsync.export.mic_delay import estimate_delay
from boothsync.export.mixdown import MixCancelled, seq_fps
from boothsync.export.graded_clips import make as make_graded
from boothsync.export.render import RenderCancelled, Tags, project_looks, render_mp4, room_bytes, save_sound, sound_bytes
from boothsync.export.video import CLIP_FRAME, at_video_rate, cut_frame, made_of, preset_name, rate_of, shape_word, spec_of, why_off
from boothsync.jobs.failure import JobError
from boothsync.jobs.queue import Job, JobCancelled, cancel_check
from boothsync.media.probe import audio_channels
from boothsync.media.start_time import file_start
from boothsync.project.models import Camera, ClipCrowd, LastExport, Project

log = logging.getLogger(__name__)

router = APIRouter(prefix="/api/projects/{project_id}/export")


def get_edit(es: EditService = Depends(ex.get_edit_service)) -> EditService:
    return es


# ------------------------------------------------------------------ mic distance


@router.patch("/cameras/{camera_id}")
def patch_camera_mic(project_id: str, camera_id: str, body: Any = Body(None),
                     svc: Services = Depends(get_services)) -> Camera:
    """Body {mic_distance_m}: metres from the speakers (0-200). 400 invalid_body."""
    if not isinstance(body, dict) or set(body) != {"mic_distance_m"}:
        raise ApiError(400, {"error": "invalid_body", "detail": "Send {mic_distance_m}."})

    def apply(p: Project) -> Camera:
        cam = angles.family(p, find_camera(p, camera_id))[0]
        try:
            new = Camera.model_validate(cam.model_dump(mode="json") | body)
        except ValidationError as exc:
            raise ApiError(400, {"error": "invalid_body", "detail": str(exc.errors()[0].get("msg"))}) from None
        cam.mic_distance_m = new.mic_distance_m
        return cam.model_copy(deep=True)

    return svc.mutate(project_id, apply)


@router.get("/cameras/{camera_id}/mic-delay")
def mic_delay(project_id: str, camera_id: str, es: EditService = Depends(get_edit)) -> dict:
    """The measured estimate (export/mic_delay.py); `delay_ms` null with a `reason` when it can't be told."""
    c = es.context(project_id)
    if c.a is None:
        raise es.svc.no_analysis(c.project)
    find_camera(c.project, camera_id)
    return estimate_delay(c.project, camera_id, c.a.music_span).model_dump(mode="json")


# ------------------------------------------------------------------ clips' sound

CLIP_AUDIO_KEYS = {"remove_pa", "ride", "loudness", "loudness_custom_lufs"}


@router.patch("/clip-audio")
def patch_clip_audio(project_id: str, body: Any = Body(None), svc: Services = Depends(get_services)) -> dict:
    if not isinstance(body, dict) or not body or set(body) - CLIP_AUDIO_KEYS:
        raise ApiError(400, {"error": "invalid_body", "detail": f"Send any of: {', '.join(sorted(CLIP_AUDIO_KEYS))}."})

    def apply(p: Project) -> dict:
        try:
            p.clip_crowd = ClipCrowd.model_validate(p.clip_crowd.model_dump(mode="json") | body)
        except ValidationError as exc:
            err = exc.errors()[0]
            raise ApiError(400, {"error": "invalid_body",
                                 "detail": f"{'.'.join(str(x) for x in err.get('loc', ()))}: {err.get('msg')}"}) from None
        return p.clip_crowd.model_dump(mode="json")

    return svc.mutate(project_id, apply)


# ------------------------------------------------------------------ loudness


@router.get("/loudness")
def loudness(project_id: str, es: EditService = Depends(get_edit)) -> dict:
    """The full set's mix as it would export now (the crowd stem is made if it isn't yet), measured, and
    the trim its loudness setting would write (YouTube's -14 when the setting is off)."""
    built = ex._sequence(es, project_id, render=True)
    seq = built.seq
    s = built.ctx.project.export_settings
    target = target_lufs(s.loudness, s.loudness_custom_lufs) or -14.0
    info = built.loud
    if info is not None:  # already trimmed: the measure before the trim is in it
        return info
    m = ex.loudness_of(seq)
    t = plan_trim(m, target)
    return {"target": target, "measured_lufs": m.lufs, "measured_true_peak_db": m.true_peak_db, "trim_db": t.db,
            "lufs": t.lufs, "true_peak_db": t.true_peak_db, "peak_limited": t.peak_limited}


# ------------------------------------------------------------------ FCPXML


def _clip_seqs(es: EditService, project_id: str, ids, to_file: bool = False, video: bool = False,
               cancel: Callable[[], bool] | None = None) -> tuple[list, list[str], Any]:
    """The vertical sequences of the clips `ids` ("all") as the XML export makes them (crowd stem, colour,
    PA, ride, loudness), skipping what it skips. (sequences, warnings, context)."""
    c = es.context(project_id)
    es.require_ready(c)
    master = ex._master_path(c.project)
    names = {v.id: v.name for v in clip_views(c.project.clips, c.shown)}
    order = [i for i in names if ids == "all" or i in ids]
    try:
        set_shots = es.current(project_id)[0].shots
    except ApiError:
        set_shots = []
    chosen = c.project.clip_crowd.camera_id or ex.room_camera_for(c.project, c.project.export_settings, c.a.music_span)
    extras = ex.clip_extras(ex.with_room_audio(c.project, c.project_dir, chosen), set_shots, c.a.music_span, master, c.a)
    clean = ex.pa_clean(c.project.clip_crowd.remove_pa, c.project.export_settings.crowd_pa_method)
    extras = dataclasses.replace(extras, room_file=to_file)
    as_recorded = to_file and clean is None and ex.find_room(c.project, extras.crowd_camera_id) is not None
    people = ex.people_of(c.project, c.project_dir)
    seqs, notes = [], []

    def skip(cid: str, why: str) -> None:
        notes.append(f"“{names[cid]}” was left out. {why}.")

    for cid in order:
        cl = next(x for x in c.project.clips if x.id == cid)
        if (why := ex._length_reason(cl.end - cl.start)) is not None:
            skip(cid, why)
            continue
        try:
            edit, cc = es.current(project_id, cid)
        except ApiError as exc:
            if exc.body["error"] != "no_edit":
                skip(cid, ex.STALE if exc.body["error"] == "edit_stale" else str(exc.body.get("detail") or "It can't be exported yet").rstrip("."))
                continue
            es.generate(project_id, GenerateBody.model_validate({"copy": True}), cid)
            edit, cc = es.current(project_id, cid)
        project = ex.with_room_audio(at_video_rate(cc.project, "clip") if video else cc.project, c.project_dir, extras.crowd_camera_id)
        clip = next(x for x in project.clips if x.id == cid)
        mine = extras
        if extras.crowd_db is not None and extras.crowd_camera_id and not as_recorded:
            start, seconds = clip_window(project, clip)
            if any(st.b > start and st.a < start + seconds for st in bed_stretches(project, extras.crowd_camera_id)):
                stem = ensure_stem(project, extras.crowd_camera_id, start, seconds, ex._crowd_folder(c.project_dir),
                                   f"{ex._fit(ex._safe_name(project.name), 60)} {ex._fit(ex._safe_name(names[cid]), 60)}",
                                   clean=clean, master=master, cancel=cancel)
                mine = dataclasses.replace(extras, crowd_stem=stem, crowd_db=extras.crowd_db if stem else None)
                notes += ex.bed_stops(project, extras.crowd_camera_id, start, seconds) if stem else [
                    f"{ex._label(project, extras.crowd_camera_id)}'s sound could not be read, so the crowd was left out."]
        seq = clip_sequence(project, clip, edit, cc.a, people, channels=audio_channels, extras=mine,
                            stills=c.project_dir / "exports" / "stills", problems=notes, set_shots=set_shots,
                            frame=cut_frame(project, "clip") if video else CLIP_FRAME)
        _, said = ex.land_loudness(seq, project.clip_crowd.loudness, project.clip_crowd.loudness_custom_lufs, cancel)
        notes += said
        few, _ = ex.little_picture(project, seq)
        notes += [few] if few and not video else []  # (a video says so itself: _save_video)
        seqs.append(seq)
    return seqs, list(dict.fromkeys(notes)), c


@router.post("/fcpxml")
def write_fcp(project_id: str, body: Any = Body(None), es: EditService = Depends(get_edit),
              svc: Services = Depends(get_services)) -> dict:
    """The full set (body {} or none), or clips ({ids}), as FCPXML 1.10 beside the XMLs:
    `<name>.fcpxml` ({exists} as the Premiere export takes it), or clips with a stamped name. Same sequences as the Premiere export (with song and all-camera
    sequences when those are on). 409 as the Premiere export; nothing_to_export for clips."""
    exists = saving.exists_of(body)
    pdir, project = svc.store.project_dir(project_id), svc.load(project_id)
    folder = saving.save_folder(project, pdir)
    ids = body.get("ids") if isinstance(body, dict) else None
    if ids is None:
        saving.check_name(project, folder, f"{saving.stem_of(project)}.fcpxml", exists)
    stamp = ex.now()
    cut = baked = None
    if ids is None:
        if project.export_settings.graded_clips or any(is_360(cam) for cam in project.cameras):
            ex.graded_ready(ex._sequence(es, project_id))
        built = ex._sequence(es, project_id, render=True, to_file=True)
        seq, c, eff = built.seq, built.ctx, built.eff
        unread, capped, notes = built.unread, built.capped, built.notes
        settings = c.project.export_settings
        cut = ex.graded_ready(built)
        baked = cut if cut and cut.graded else None
        seqs = [cut.seq if cut else seq]
        start, _ = ex.sequence_window(c.project, settings, c.a.music_span)
        fps = ex.export_fps(c.project)
        if settings.song_sequences:
            seqs += ex.song_sequences(seqs[0], c.a, start, fps)
        stacked = cut.stacked if cut else ex.stacked_of(built)
        if stacked is not None:
            seqs.append(stacked)
        warnings = ex._warnings(c, seq, eff, settings, unread, capped, notes)
        name = f"{saving.stem_of(c.project)}.fcpxml"
    else:
        if not (ids == "all" or (isinstance(ids, list) and all(isinstance(i, str) for i in ids))):
            raise ApiError(400, {"error": "invalid_body", "detail": 'Send {} for the full set, or {ids: [...] | "all"}.'})
        seqs, warnings, c = _clip_seqs(es, project_id, ids, to_file=True)
        if not seqs:
            raise ApiError(409, {"error": "nothing_to_export", "detail": "None of these clips can be exported yet."})
        seqs, said = ex.make_flat(c.project, c.project_dir, seqs)
        warnings = [*warnings, *said]
        what = "clips" if len(seqs) > 1 else f"· {ex._safe_name(seqs[0].name)}"
        name = f"{ex._fit(ex._safe_name(c.project.name))} {ex._fit(what)} {stamp:%Y-%m-%d %H%M}.fcpxml"
        exists = "both"
    starts = {p: file_start(p) for p in {m.path for q in seqs for m in q.media}}
    try:
        set_shots = built.edit.shots if ids is None else es.current(project_id)[0].shots
    except ApiError:
        set_shots = []
    # FCPXML has no place for the match: it goes in the cameras' colour files too
    coloured = ex.files_of(baked, c, seqs, set_shots, True)
    path = saving.write_main(c.project, saving.save_folder(c.project, c.project_dir), name,
                             write_fcpxml(picture_lengths(seqs), event=c.project.name, starts=starts), exists)
    saving.remember(project_id, path)
    saving.note_stems(c.project_dir, path, seqs)
    if ids is None:
        last = LastExport(path=str(path), at=stamp, fingerprint=ex.editor_fingerprint(c.project, built.fingerprint))

        def store(p: Project) -> None:
            p.export_settings = p.export_settings.model_copy(update={"last_editor": last})

        svc.mutate(project_id, store)
    lost = ex.lights_lost(seqs[:1] if ids is None else seqs)  # a song's own sequence repeats the full set's
    colour_files, said = ex.colour_beside(c.project, c.project_dir, path, coloured, shots=set_shots, graded=baked, flat=cut, over=exists == "replace")
    said += ex.cut_short(seq, ex.pieces(seq)) if cut else []
    return {"path": str(path), "sequences": [s.name for s in seqs],
            "warnings": warnings + ex.not_carried_notes(lost) + said, "not_carried": lost, "colour_files": colour_files}


# ------------------------------------------------------------------ the MP4 render

MAX_RENDERS = 500
_RENDERS: dict[str, dict] = {}


def sound_tags(project: Project, a) -> Tags:
    """The set's name, the artist and its tracklist as chapters, for a sound file."""
    try:
        s = project.export_settings
        lines = ex.chapter_list(project, a, s).lines
        fps, seconds = ex.fps_of(project), ex.sequence_window(project, s, a.music_span)[1]
    except ValueError:
        lines = []
    at = [ln.frame / fps for ln in lines] + [seconds] if lines else []
    return Tags(title=project.name, artist=ex.artist_of(project),
                chapters=tuple((x, y, ln.title) for x, y, ln in zip(at, at[1:], lines)))


@router.post("/render")
def start_render(project_id: str, body: Any = Body(None), es: EditService = Depends(get_edit),
                 svc: Services = Depends(get_services), queue: ExportQueue = Depends(get_queue)) -> dict:
    """Body {clip_id} (a vertical clip: `<name> · <clip> <stamp>.mp4`) or {full_set: true} (`<its name>.mp4`, a .mov for ProRes): a
    video rendered from the original files, saved where exports are (export_saving), with the picked poster beside
    it; {audio: "wav" | "m4a" | "mp3"}: the full set's sound on its own (target "audio"), tagged; it needs no camera. The full set's
    two take {exists} as the Premiere export does (409 file_exists before anything is queued). A video is saved from a copy
    of the project made now (export_queue): next in line, or last with {later: true}. Answers the job (kind "render":
    progress, cancel through /api/jobs), or {"id"} of the export when the line is paused and it has none yet.
    Checks what the XML export checks before it starts."""
    pdir = svc.store.project_dir(project_id)
    exists = saving.exists_of(body)
    asked = {k: v for k, v in body.items() if k not in ("exists", "later")} if isinstance(body, dict) else {}
    later = isinstance(body, dict) and body.get("later", False)
    if not (set(asked) == {"clip_id"} and isinstance(asked["clip_id"], str) or asked in ({"full_set": True}, {"graded": True})
            or (set(asked) == {"audio"} and asked["audio"] in ("wav", "m4a", "mp3"))) or not isinstance(later, bool):
        raise ApiError(400, {"error": "invalid_body",
                             "detail": 'Send {clip_id}, {full_set: true}, {graded: true} or {audio: "wav" | "m4a" | "mp3"}.'})
    audio, clip_id = asked.get("audio"), asked.get("clip_id")
    c = es.context(project_id)
    if audio is None or c.blocked != "no_synced_camera":  # a set with only its music can save its sound
        es.require_ready(c)
    ex._master_path(c.project)
    if clip_id is not None and not any(x.id == clip_id for x in c.project.clips):
        raise ApiError(404, {"error": "unknown_clip", "detail": "That clip is no longer in the bank."})
    if audio is not None:
        es.for_sound(project_id)
    elif clip_id is None:
        es.current(project_id)  # 409 no_edit / edit_stale before a job is queued
    folder = saving.save_folder(c.project, pdir)
    if asked == {"graded": True}:
        return _make_graded(project_id, svc, es, folder, queue)
    if audio is not None:
        saving.check_name(c.project, folder, f"{saving.stem_of(c.project)}.{audio}", exists)
        try:
            ex.room_for(sound_bytes(ex.sequence_window(c.project, c.project.export_settings, c.a.music_span)[1]) + queue.owed(folder), folder)
        except ValueError as exc:
            raise ex._too_short(exc) from None
        return submit_render(svc, project_id, "audio", _sound(project_id, es, audio, exists)).model_dump(mode="json")
    item, seconds, spec = _item(project_id, clip_id, exists, es, queue, c, folder)
    ex.room_for(room_bytes(spec, seconds) + queue.owed(folder), folder)
    item.now = not later
    with es.project_lock(project_id):
        item, job = queue.add(item, pdir)
    return job.model_dump(mode="json") if job is not None else {"id": item.id}


MAX_BATCH = 500


@router.post("/render/batch")
def start_batch(project_id: str, body: Any = Body(None), es: EditService = Depends(get_edit),
                svc: Services = Depends(get_services), queue: ExportQueue = Depends(get_queue)) -> dict:
    """Body {full_set, clip_ids, exists}: several videos in one go, the clips first and the full set last. All of them are
    looked at before any is put in line (names, lengths, and room for the lot), and one that can't be added takes the
    others out again. Answers {batch, ids}; how they get on is the export queue's to say."""
    pdir = svc.store.project_dir(project_id)
    exists = saving.exists_of(body)
    asked = {k: v for k, v in body.items() if k != "exists"} if isinstance(body, dict) else {}
    full, ids = asked.get("full_set", False), asked.get("clip_ids", [])
    if (not set(asked) <= {"full_set", "clip_ids"} or not isinstance(full, bool) or not isinstance(ids, list)
            or not all(isinstance(i, str) for i in ids) or not (full or ids) or len(ids) > MAX_BATCH):
        raise ApiError(400, {"error": "invalid_body", "detail": "Send {full_set: true, clip_ids: [...]}, with at least one of them."})
    ids = list(dict.fromkeys(ids))
    c = es.context(project_id)
    es.require_ready(c)
    ex._master_path(c.project)
    if set(ids) - {x.id for x in c.project.clips}:
        raise ApiError(404, {"error": "unknown_clip", "detail": "One of those clips is no longer there."})
    if full:
        es.current(project_id)
    folder = saving.save_folder(c.project, pdir)
    batch = uuid.uuid4().hex[:12]
    made = []
    # the full set is looked at first: a name that is taken is asked about before any clip gets its first cuts
    for clip_id in [*([None] if full else []), *ids]:
        item, seconds, spec = _item(project_id, clip_id, exists, es, queue, c, folder)
        item.now, item.batch = True, batch
        made.append((item, room_bytes(spec, seconds)))
    # each is whole on the disk when it is done; only the one being saved takes its working room on top
    ex.room_for(sum(i.bytes for i, _ in made) + max(most - i.bytes for i, most in made) + queue.owed(folder), folder)
    if full:
        made.append(made.pop(0))
    added = []
    try:
        with es.project_lock(project_id):
            for item, _ in made:
                added.append(queue.add(item, pdir)[0].id)
    except ApiError:
        for item_id in reversed(added):  # the last first, so none of them starts in between
            try:
                queue.remove(item_id)
            except ApiError:  # it ended meanwhile
                pass
        raise
    return {"batch": batch, "ids": added}


def _item(project_id: str, clip_id: str | None, exists: str, es: EditService, queue: ExportQueue, c, folder: Path) -> tuple[Item, float, Any]:
    """What is put in line to save the full set (`clip_id` None) or a clip: (the item, its length, what it is made as).
    Refuses what can't be saved, and asks about a name that is taken."""
    which = "set" if clip_id is None else "clip"
    can_make(c.project, which)
    if clip_id is None:
        s, label = c.project.export_settings, None
        try:
            eff = ex.effective(s, ex.limits(c.project, s, c.a.music_span), c.a.music_span)
        except ValueError as exc:
            raise ex._too_short(exc) from None
        seconds = max(0.0, eff.end - eff.start)
        spec = spec_of(c.project, which, seconds)
        name = f"{saving.stem_of(c.project)}{shape_word(c.project)}{spec.suffix}"
        dest = folder / name
        saving.check_name(c.project, folder, name, exists)
        if (other := queue.claimed(dest)) is not None and exists != "both":
            if exists == "ask":
                raise ApiError(409, {"error": "file_exists", "name": name, "path": str(dest), "original": True, "queued": True,
                                     "detail": "An export in line has this name."})
            raise ApiError(409, {"error": "name_queued", "name": name,
                                 "detail": f"{other.project_name} is in line with this name. Change the name, or keep both."})
        asked_name = dest
        if exists != "replace" or saving.target(c.project, folder, name, exists) != dest:
            dest = queue.free(dest)
    else:
        # brought up to date now, as the copy is: the full set's cuts too, which its colour goes by
        for each in (None, clip_id):
            try:
                es.current(project_id, each)
            except ApiError as exc:
                if each is not None and exc.body["error"] == "no_edit":  # its first cuts: the project's, not only the copy's
                    es.generate(project_id, GenerateBody.model_validate({"copy": True}), clip_id)
        label = next((v.name for v in clip_views(c.project.clips, c.shown) if v.id == clip_id), "Clip")
        seconds = clip_window(c.project, next(x for x in c.project.clips if x.id == clip_id))[1]
        if ex._length_reason(seconds) is not None:
            raise ApiError(409, {"error": "nothing_to_export", "detail": "This clip can't be saved yet: it is too short or too long."})
        spec = spec_of(c.project, which, seconds)
        what = ex._fit(f"· {ex._safe_name(label)}")
        asked_name = folder / f"{ex._fit(ex._safe_name(c.project.name))} {what} {ex.now():%Y-%m-%d %H%M}{spec.suffix}"
        dest = queue.free(asked_name)
    return Item(project_id=project_id, project_name=c.project.name, clip_id=clip_id, label=label, preset=preset_name(c.project, which, export_presets.mine()),
                made=made_of(spec, rate_of(c.project, which)), dest=str(dest), asked=str(asked_name), exists="replace" if clip_id is None and exists == "replace" else "both",
                bytes=round(spec.bytes(seconds))), seconds, spec


def _sound(project_id: str, es: EditService, audio: str, exists: str) -> Callable[[Any], dict]:
    def run(progress) -> dict:
        progress(0.0, "Getting ready")
        built = ex._sequence(es, project_id, render=True, video=True, steps=getting(progress), cancel=stopped(progress), sound=True)
        seq, ctx = built.seq, built.ctx
        try:
            into = saving.save_folder(ctx.project, ctx.project_dir)
        except ApiError as exc:  # its drive went away while this waited its turn
            raise JobError("said", exc.body["detail"]) from None
        dest = saving.target(ctx.project, into, f"{saving.stem_of(ctx.project)}.{audio}", exists)
        try:
            notes = ex.for_video(built.notes) + unread_notes(built.unread)
            save_sound(seq, dest, stopped(progress), progress, sound_tags(ctx.project, ctx.a), ctx.project.export_settings.mp3_quality, notes)
        except (RenderCancelled, MixCancelled):
            raise JobCancelled() from None
        saving.remember(project_id, dest)
        return {"path": str(dest), "seconds": seq.duration / seq_fps(seq.rate), "encoder": audio, "frames": seq.duration, "notes": list(dict.fromkeys(notes))}

    return stoppable(run)


def unread_notes(unread: list[str]) -> list[str]:
    return [f"{label}'s sound could not be read, so its level was not matched." for label in unread]


def save_queued(svc: Services) -> Callable[[Item, Path, Any], dict]:
    """How the queue saves one of its items: from its own copy, then noted in the project it came from."""
    def run(item: Item, copy: Path, progress) -> dict:
        try:
            return _save_video(svc, item, copy, progress)
        except (RenderCancelled, MixCancelled, StemCancelled):
            raise JobCancelled() from None
        except ApiError as exc:  # refusals are written for the user
            raise JobError("said", str(exc.body.get("detail") or exc)) from None

    return run


GETTING = {"Crowd sound": "Making the crowd sound", "Loudness": "Measuring the loudness"}


def getting(progress) -> Callable[..., None]:
    """What `_sequence` is busy with, said on the job."""
    return lambda step, _f=0.0: progress(0.0, GETTING.get(step, "Getting ready"))


def stoppable(run: Callable[[Any], dict]) -> Callable[[Any], dict]:
    """A job stopped while its sound was being made is canceled, not failed."""
    def go(progress) -> dict:
        try:
            return run(progress)
        except (RenderCancelled, MixCancelled, StemCancelled):
            raise JobCancelled() from None

    return go


def keep_crowd(svc: Services, pid: str, copy: Path) -> None:
    """The crowd sound made for one save goes to the project too, so the next one doesn't make it again."""
    try:
        into = saving.own_exports(svc.store.project_dir(pid)) / "crowd"
        for stem in (saving.own_exports(copy) / "crowd").glob("*.wav"):
            if not (into / stem.name).exists():
                into.mkdir(parents=True, exist_ok=True)
                os.link(stem, into / stem.name)
    except (OSError, ApiError, KeyError):  # another disk, or the project is away: made again next time
        log.info("the crowd sound of %s wasn't kept", pid, exc_info=True)


def _save_video(svc: Services, item: Item, copy: Path, progress) -> dict:
    cancelled = stopped(progress)
    progress(0.0, "Getting ready")
    pid, clip_id, dest = item.project_id, item.clip_id, Path(item.dest)
    if not dest.parent.is_dir():
        if not (dest.parent.parent / "project.json").is_file():  # a picked folder that isn't there is a drive that is away
            raise JobError("said", "The folder isn't there. Connect its drive, then try again.")
        dest.parent.mkdir(exist_ok=True)
    ex.room_for(2 * item.bytes, dest.parent)
    es = copy_edits(copy)
    if clip_id is None:
        built = ex._sequence(es, pid, render=True, video=True, steps=getting(progress), cancel=cancelled)
        seq, ctx = built.seq, built.ctx
        told = built.notes + unread_notes(built.unread)
        made_from = ex.video_fingerprint(ctx.project, built.fingerprint)
    else:
        seqs, told, ctx = _clip_seqs(es, pid, [clip_id], video=True, cancel=cancelled)
        if not seqs:
            raise JobError("said", "This clip can't be saved yet: it is too short or too long, or its cuts are out of date.")
        seq = seqs[0]
        made_from = ex.clip_fingerprints(es, pid, es.context(pid).project, [clip_id]).get(clip_id)
    few, refuse = ex.little_picture(ctx.project, seq)
    if refuse:
        raise JobError("said", few)
    keep_crowd(svc, pid, copy)
    over = item.exists == "replace" and not saving.is_original(ctx.project, dest)
    if not over and os.path.lexists(dest):  # something else may have taken the name while it waited
        dest = saving.free(Path(item.asked or item.dest))
    spec = spec_of(ctx.project, "set" if clip_id is None else "clip", seq.duration / seq_fps(seq.rate))
    ex.room_for(room_bytes(spec, seq.duration / seq_fps(seq.rate)), dest.parent)
    looks = ex.looks_folder(copy)
    res = render_mp4(seq, dest, project_looks(ctx.project, copy), spec, cancel=cancelled, progress=progress, lut_folder=looks,
                     picture_s=ex.render_seconds(ctx.project, spec.w, spec.h, 1.0, spec.hdr), tag=f"{item.id}-", over=over)
    dest = res.path
    length = res.frames / seq_fps(seq.rate)
    if clip_id is None and length > 60:  # the next estimate goes by this Mac's own pace
        ex.learn_pace(res.seconds / length / ex.render_cost(ctx.project, spec.w, spec.h, spec.hdr))
    saving.remember(pid, dest)
    poster, said = None, files_gone(ctx.project, copy, set_shots(es, pid))
    if clip_id is None:
        s = ctx.project.export_settings
        t, start = s.poster_t, ex.sequence_window(ctx.project, s, ctx.a.music_span)[0]
    else:
        clip = next(x for x in ctx.project.clips if x.id == clip_id)
        t, start = clip.poster_t, clip_window(ctx.project, clip)[0]
    if t is not None:
        poster, more = ex.poster_beside(ctx.project, seq, t, start, dest, copy, over, book_of(svc, pid))
        said += more
    if made_from is not None:
        last = LastExport(path=str(res.path), at=ex.now(), fingerprint=made_from)

        def store(p: Project) -> None:
            if clip_id is None:
                p.export_settings = p.export_settings.model_copy(update={"last_video": last})
                return
            p.clips = [x.model_copy(update={"last_export": last}) if x.id == clip_id else x for x in p.clips]

        try:
            svc.mutate(pid, store)
        except (ApiError, KeyError):  # the project was taken off the list, or its drive is away: the video is saved
            log.info("saved a video of %s, which can't be noted in it now", pid)
    return {"path": str(res.path), "seconds": res.seconds, "encoder": res.encoder, "frames": res.frames,
            "notes": list(dict.fromkeys([*([few] if few else []), *ex.for_video(told), *res.notes, *said])), "poster": poster}


def book_of(svc: Services, pid: str) -> Path | None:
    """The project's own folder, to note a poster in; None when it is away."""
    try:
        return svc.store.project_dir(pid)
    except (OSError, KeyError, ApiError):
        return None


def can_make(project: Project, which: str) -> None:
    if (why := why_off(project, which)) is not None:
        raise ApiError(409, {"error": "cannot_make", "detail": why})


def stopped(progress) -> Callable[[], bool]:
    """Whether the job behind `progress` was cancelled, as the renderer asks it."""
    check = cancel_check(progress)

    def cancelled() -> bool:
        try:
            check()
            return False
        except JobCancelled:
            return True

    return cancelled


def submit_render(svc: Services, pid: str, target: str, run: Callable[[Any], dict], **how) -> Job:
    """A job of kind "render" whose answer /render/{job_id} gives once it is done."""
    job_id: list[str] = [""]
    ready = threading.Event()

    def kept(progress) -> None:
        got = run(progress)
        ready.wait(5)
        _RENDERS[job_id[0]] = got
        while len(_RENDERS) > MAX_RENDERS:
            _RENDERS.pop(next(iter(_RENDERS)), None)

    job = svc.jobs.submit("render", pid, target, kept, **how)
    job_id[0] = job.id
    ready.set()
    return job


def _make_graded(project_id: str, svc: Services, es: EditService, folder: Path, queue: ExportQueue) -> dict:
    """A job (kind "render", target "graded") that makes the graded clips an editors' file will point at."""
    def cut_now() -> ex.GradedSet:
        built = ex._sequence(es, project_id)
        return ex.graded_set(built)

    running = next((j for j in svc.jobs.active() if j.project_id == project_id and j.kind == "render" and j.target == "graded"), None)
    if running is not None:  # another window asked already
        return running.model_dump(mode="json")
    first = cut_now()
    first.check()
    ex.room_for(round(1.05 * ex.graded_size(first.missing(), seq_fps(first.seq.rate))), folder)

    def run(progress) -> None:
        cancelled = stopped(progress)
        progress(0.0, "Getting ready")
        built = ex._sequence(es, project_id, render=True)  # a held frame's still is written here
        ctx = built.ctx
        cut = ex.graded_set(built)
        try:
            make_graded(cut.clips, cut.seq, ctx.project_dir / "exports" / "looks", cancelled, progress)
        except RenderCancelled:
            raise JobCancelled() from None

    job = svc.jobs.submit("render", project_id, "graded", run, lane=LANE, held=True, label=None if first.graded else "360 clips")
    queue.loose(job)
    return job.model_dump(mode="json")


@router.get("/render/{job_id}")
def render_result(project_id: str, job_id: str) -> dict:
    if job_id not in _RENDERS:
        raise ApiError(404, {"error": "not_ready", "detail": "That video isn't finished."})
    return _RENDERS[job_id]


@router.get("/renders/{name}")
def play_render(project_id: str, name: str, svc: Services = Depends(get_services)) -> FileResponse:
    """A rendered MP4 (`name`: its file name, as /render/{job_id} gave its path), streamed for playing:
    only an .mp4 or .mov this project saved, or one directly in its exports/ folder (nothing a link leads out of it to). FileResponse
    answers Range requests (206) itself, so the player can seek. 404 when it isn't there."""
    exports = (svc.store.project_dir(project_id) / "exports").resolve()
    if name != Path(name).name or name.startswith(".") or Path(name).suffix.lower() not in (".mp4", ".mov"):
        raise ApiError(404, {"error": "not_found", "detail": "That video isn't there."})
    path = next((p for p in saving.written(svc.load(project_id), project_id) if p.name == name and p.is_file()),
                (exports / name).resolve())
    if path.name != name or (path.parent != exports and path not in saving.written(svc.load(project_id), project_id)):
        raise ApiError(403, {"error": "forbidden", "detail": "outside the project's exports folder"})
    if not path.is_file():
        raise ApiError(404, {"error": "not_found", "detail": "That video isn't there. It may have been moved or deleted."})
    return FileResponse(path, media_type="video/quicktime" if path.suffix.lower() == ".mov" else "video/mp4")
