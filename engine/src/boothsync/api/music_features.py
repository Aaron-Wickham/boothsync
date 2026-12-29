"""Music features beyond the analysis itself: drop intensity (with the crowd), learning from the user's
drop answers, songs' keys, track match confidence, DJ history import, the music library, online lookup.

App-wide (no project):
  GET    /api/music/settings               MusicSettings (the AcoustID key only as `acoustid_key_set`),
                                           with `learning`, `library` and `lookup` status
  PATCH  /api/music/settings               {learn_from_answers?, library_folder?, acoustid_key?} ("" clears the key)
  GET    /api/music/learning               how many drop answers there are (every project's) and whether the
                                           model learned from them is in use (boothsync.analysis.learning)
  POST   /api/music/learning/train         learn again from every project's answers now (it also does on its
                                           own, in the background, a few seconds after an answer changes)
  DELETE /api/music/learning               forget what was learned and the answers so far (the analysis' own
                                           scores stand; each project keeps its answers)
Per project:
  GET    .../music/drops                   every drop with intensity (crowd included when a room camera
                                           heard it), rank among the shown drops, shape and build
  GET    .../music/tracks                  each tracklist entry: where it was found, how sure (`margin`,
                                           `sure`), where it is heard (`heard_spans`)
  POST   .../music/history                 {path, playlist?, place_files?} -> job "history"
  POST   .../music/library                 {folder?} -> job "library" (index the folder, find its tracks in the set,
                                           hand them to the track-file matcher)
  GET    .../music/library                 the folder, how many files are indexed, the last find's tracks
  POST   .../music/lookup                  -> job "lookup" (AcoustID; 409 lookup_unavailable without a key or fpcalc)
  GET    .../music/lookup                  whether a lookup can run, and the last lookup's names per song
Jobs run on the queue's "music" lane (boothsync.api.services.submit_music); the UI follows them like any job.
"""
from __future__ import annotations

import json
import logging
from pathlib import Path

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from boothsync import acoustid, history_import, library, music_settings, rekordbox
from boothsync.analysis import learning
from boothsync.analysis.store import is_current
from boothsync.api.services import ApiError, Services, get_services, no_analysis, require_path
from boothsync.jobs.queue import Job, ProgressFn
from boothsync.tracklist import keep_waveforms

log = logging.getLogger(__name__)

router = APIRouter()

# how sure a track's place is, by how it was found: (high, medium) margins over its best fit elsewhere
SURE = {"file": (0.35, 0.15), "waveform": (0.15, 0.05)}


# ------------------------------------------------------------------ settings and learning

class SettingsPatch(BaseModel):
    model_config = {"extra": "forbid"}
    learn_from_answers: bool | None = None
    library_folder: str | None = None
    acoustid_key: str | None = None
    rekordbox_phrases: bool | None = None


def _learning_view(svc: Services) -> dict:
    """The answers counted now (every registered project's, not forgotten), and the kept model: in use
    once learning is on and it stands on learning.MIN_DECISIONS answers. A read that finds the answers
    changed since the last learning starts one in the background (never waited for)."""
    s = music_settings.load_settings()
    m = learning.load_model()
    counted = learning.summary(svc.store)
    if s.learn_from_answers:
        svc.learner.nudge()
    return {
        "enabled": s.learn_from_answers,
        **counted,
        "trained_at": m.trained_at.isoformat() if m else None,
        "trained_on": m.n if m else 0,
        "needed": learning.MIN_DECISIONS,
        "in_use": bool(s.learn_from_answers and m is not None and m.n >= learning.MIN_DECISIONS),
        "updating": svc.learner.busy(),
        "share": round(learning.share(m.n), 3) if m else 0.0,
    }


def _settings_view(svc: Services) -> dict:
    s = music_settings.load_settings()
    return {**music_settings.public(s), "learning": _learning_view(svc), "library": library.status(s.library_folder),
            "lookup": acoustid.available(s.acoustid_key), "rekordbox_found": rekordbox.available()}


@router.get("/api/music/settings")
def get_settings(svc: Services = Depends(get_services)) -> dict:
    return _settings_view(svc)


@router.patch("/api/music/settings")
def patch_settings(body: SettingsPatch, svc: Services = Depends(get_services)) -> dict:
    # null is an answer only where there can be nothing: no folder, no key
    changes = {k: v for k, v in body.model_dump(exclude_unset=True).items() if v is not None or k in ("library_folder", "acoustid_key")}
    if not changes:
        raise ApiError(400, {"error": "invalid_body", "detail": "Send a setting to change."})
    if changes.get("library_folder"):
        folder = Path(changes["library_folder"]).expanduser()
        if not folder.is_dir():
            raise ApiError(400, {"error": "not_found", "detail": "That music folder isn't there."})
        changes["library_folder"] = str(folder)
    if "acoustid_key" in changes:
        changes["acoustid_key"] = (changes["acoustid_key"] or "").strip()
    music_settings.update_settings(**changes)  # the effective analyses refresh on their own (learning.model_stamp)
    if changes.get("rekordbox_phrases"):
        svc.rekordbox_again()
    if changes.get("learn_from_answers"):
        svc.learner.schedule(0)  # switched on: catch up with answers given while it was off
    return _settings_view(svc)


@router.get("/api/music/learning")
def get_learning(svc: Services = Depends(get_services)) -> dict:
    return _learning_view(svc)


@router.post("/api/music/learning/train")
def train_learning(svc: Services = Depends(get_services)) -> dict:
    learning.retrain(svc.store)
    return _learning_view(svc)


@router.delete("/api/music/learning")
def forget_learning(svc: Services = Depends(get_services)) -> dict:
    learning.forget(svc.store)
    return _learning_view(svc)


# ------------------------------------------------------------------ drops, tracks

def _effective(svc: Services, project_id: str):
    project = svc.load(project_id)
    stored = svc.stored_analysis(project_id)
    if stored is None or project.master_audio is None or not is_current(stored, project.master_audio):
        raise no_analysis(project, "")
    return project, stored, svc.effective(project_id, stored, project.analysis_overrides, project.tracklist)


@router.get("/api/projects/{project_id}/music/drops")
def drops(project_id: str, crowd: bool = True, svc: Services = Depends(get_services)) -> dict:
    """Every drop (shown and possible) with its intensity: the music's (EffectiveDrop.intensity) and,
    when a room camera heard it, the crowd's answer blended in (boothsync.analysis.builds.intensity_at).
    `rank` orders the shown drops, the most intense 1."""
    from boothsync.analysis.builds import SetLevels, bar_index, intensity_at
    from boothsync.analysis.crowd import crowd_answers

    project, stored, eff = _effective(svc, project_id)
    answers = crowd_answers(project, [d.t for d in eff.drops], eff.music_span) if crowd else {}
    feats = stored.features
    levels = SetLevels(feats) if feats else None
    out = []
    for d in eff.drops:
        c = answers.get(d.t)
        value = d.intensity
        parts = None
        if feats and d.build is not None:
            it = intensity_at(feats, bar_index(feats, d.t), d.build, d.absence_bars, levels, crowd=c)
            value, parts = it.value, it.model_dump(exclude={"value"})
        out.append({"id": d.id, "t": d.t, "visible": d.visible, "kind": d.kind, "shape": d.shape,
                    "confidence": d.confidence, "score": d.score, "intensity": value, "parts": parts, "crowd": c,
                    "build": d.build.model_dump() if d.build else None, "build_bars": d.build_bars})
    shown = sorted((x for x in out if x["visible"] and x["intensity"] is not None), key=lambda x: -x["intensity"])
    for k, x in enumerate(shown):
        x["rank"] = k + 1
    return {"drops": out, "crowd_heard": any(v is not None for v in answers.values())}


def _sure(t) -> str | None:
    if t.found_by is None or t.found_margin is None:
        return None
    hi, mid = SURE.get(t.found_by, SURE["file"])
    return "high" if t.found_margin >= hi else "medium" if t.found_margin >= mid else "low"


@router.get("/api/projects/{project_id}/music/tracks")
def tracks(project_id: str, svc: Services = Depends(get_services)) -> dict:
    """Each tracklist entry's match: where it was found and by what, `score`, `margin` (its score less
    its best fit elsewhere in the set), `sure` (high / medium / low; None: not found, or found before
    margins were kept) and `heard_spans` (every stretch it is heard, master s)."""
    project = svc.load(project_id)
    tl = project.tracklist
    if tl is None:
        return {"tracks": [], "alignment": None}
    out = []
    for i, t in enumerate(tl.tracks):
        spans = [list(s) for s in t.heard_spans] or ([list(t.heard)] if t.heard else
                                                     [[t.found_t, t.found_end]] if t.found_t is not None and t.found_end is not None else [])
        out.append({"index": i, "name": tl.name(i), "t": t.t, "found_t": t.found_t, "found_end": t.found_end,
                    "found_by": t.found_by, "score": t.found_score, "margin": t.found_margin, "sure": _sure(t),
                    "heard_spans": spans, "file": t.file, "file_hint": t.file_hint})
    return {"tracks": out, "alignment": tl.alignment.model_dump() if tl.alignment else None}


# ------------------------------------------------------------------ DJ history

class HistoryBody(BaseModel):
    path: str
    playlist: str | None = None
    place_files: bool = True  # the history's own files go to the track-file matcher afterwards


@router.post("/api/projects/{project_id}/music/history")
def import_history(project_id: str, body: HistoryBody, svc: Services = Depends(get_services)) -> Job:
    """Read a DJ history (rekordbox XML / text, Serato CSV, Traktor NML, CUE; boothsync.history_import) and
    make it the tracklist, its times put on the set's clock (a job: anchors from where tracks already
    play and from the history's own files found by sound). 400 invalid_history says what's wrong."""
    path = require_path(body.path)
    try:
        h = history_import.read_history(path, body.playlist)
    except history_import.HistoryError as exc:
        raise ApiError(400, {"error": "invalid_history", "detail": str(exc)}) from None
    project = svc.load(project_id)
    if project.master_audio is None:
        raise ApiError(409, {"error": "no_master", "detail": "Add the music first."})

    def run(progress: ProgressFn) -> None:
        p = svc.load(project_id)
        stored = svc.stored_analysis(project_id)
        current = stored is not None and p.master_audio is not None and is_current(stored, p.master_audio)
        progress(0.05, "Reading the history")
        anchors = history_import.tracklist_anchors(h, p.tracklist)
        if h.timed and current and stored.grid.beats:
            anchors += history_import.audio_anchors(h, Path(p.master_audio.path), [b.t for b in stored.grid.beats],
                                                    lambda f, m: progress(0.1 + 0.8 * f, m))
        al = history_import.align(h, anchors, stored.music_span[0] if current else 0.0)
        tl = history_import.to_tracklist(h, al, stored.duration_s if current else None)
        before = p.tracklist

        def put(q) -> None:
            q.tracklist = keep_waveforms(tl, q.tracklist if q.tracklist is not None else before)

        svc.mutate(project_id, put)
        files = [t.file_hint for t in tl.tracks if t.file_hint]
        if body.place_files and files:
            try:
                svc.submit_track_files(project_id, files)
            except ApiError as exc:  # no analysis yet: the list stands, its files can be added later
                log.info("history files not placed for %s: %s", project_id, exc.body)
        progress(1.0, "History imported")

    return svc.submit_music(project_id, "history", run)


# ------------------------------------------------------------------ music library

class LibraryBody(BaseModel):
    folder: str | None = None
    place: bool = True  # hand the tracks found to the track-file matcher


def _found_path(svc: Services, project_id: str) -> Path:
    return svc.store.project_dir(project_id) / "analysis" / "library_found.json"


@router.get("/api/projects/{project_id}/music/library")
def library_state(project_id: str, svc: Services = Depends(get_services)) -> dict:
    s = music_settings.load_settings()
    try:
        found = json.loads(_found_path(svc, project_id).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        found = None
    return {**library.status(s.library_folder), "found": found}


@router.post("/api/projects/{project_id}/music/library")
def find_from_library(project_id: str, body: LibraryBody, svc: Services = Depends(get_services)) -> Job:
    """Index the music folder (new and changed files only) and find which of its tracks play in this set;
    those files then go to the track-file matcher (the "tracks" job) like files picked by hand."""
    s = music_settings.load_settings()
    folder = body.folder or s.library_folder
    if not folder:
        raise ApiError(400, {"error": "no_library", "detail": "Pick your music folder first."})
    folder_p = require_path(folder)
    if not folder_p.is_dir():
        raise ApiError(400, {"error": "not_found", "detail": "That music folder isn't there."})
    if body.folder and str(folder_p) != s.library_folder:
        music_settings.update_settings(library_folder=str(folder_p))
    project = svc.load(project_id)
    if project.master_audio is None:
        raise ApiError(409, {"error": "no_master", "detail": "Add the music first."})
    out_path = _found_path(svc, project_id)

    def run(progress: ProgressFn) -> None:
        counts = library.index_folder(folder_p, lambda f, m: progress(0.7 * f, m))
        p = svc.load(project_id)
        found = library.find_in_set(Path(p.master_audio.path), str(folder_p), lambda f, m: progress(0.7 + 0.28 * f, m))
        out_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = out_path.with_suffix(".tmp")
        tmp.write_text(json.dumps({"folder": str(folder_p), "index": counts, "tracks": found}), encoding="utf-8")
        tmp.replace(out_path)
        if body.place and found:
            try:
                svc.submit_track_files(project_id, [x["path"] for x in found])
            except ApiError as exc:
                log.info("library tracks not placed for %s: %s", project_id, exc.body)
        progress(1.0, f"Found {len(found)} of your tracks in the set" if found else "None of your tracks found in the set")

    return svc.submit_music(project_id, "library", run)


# ------------------------------------------------------------------ online lookup (AcoustID)

def _lookup_path(svc: Services, project_id: str) -> Path:
    return svc.store.project_dir(project_id) / "analysis" / "lookup.json"


@router.get("/api/projects/{project_id}/music/lookup")
def lookup_state(project_id: str, svc: Services = Depends(get_services)) -> dict:
    try:
        results = json.loads(_lookup_path(svc, project_id).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        results = None
    return {"available": acoustid.available(music_settings.load_settings().acoustid_key), "results": results}


@router.post("/api/projects/{project_id}/music/lookup")
def start_lookup(project_id: str, svc: Services = Depends(get_services)) -> Job:
    """Look the set's unnamed songs up on AcoustID (only fingerprints are sent). The names found are
    suggestions (GET .../music/lookup); naming a song stays the user's (PATCH analysis rename_song)."""
    key = music_settings.load_settings().acoustid_key
    avail = acoustid.available(key)
    if not avail["ready"]:
        raise ApiError(409, {"error": "lookup_unavailable", "detail": avail["detail"]})
    project, _, eff = _effective(svc, project_id)
    songs = [(s.id, s.start, s.end) for s in eff.songs if not s.name]
    master = Path(project.master_audio.path)
    out_path = _lookup_path(svc, project_id)

    def run(progress: ProgressFn) -> None:
        results = acoustid.identify_songs(master, songs, key, progress)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = out_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(results), encoding="utf-8")
        tmp.replace(out_path)

    return svc.submit_music(project_id, "lookup", run)
