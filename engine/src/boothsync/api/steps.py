"""Which of a project's eight steps (an event's three) are done, by the rules every screen shows: the app bar before the
Timeline has loaded (Import and Sync never load it) and the Projects home's card.

The Timeline works the same facts out from what it has on screen (ui `lib/steps.ts`, `lib/readiness.ts`);
these are the engine's own, so the marks are the same wherever they show. Reads only: an out-of-date edit
is not made again here, it only means the export no longer matches.
"""
from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, Depends, Request

from boothsync.api.edit_service import EditService
from boothsync.api.export import clip_fingerprints, editor_fingerprint, export_fingerprint, get_edit_service, video_fingerprint
from boothsync.api.services import ApiError
from boothsync.clips import export_state_of
from boothsync.edit.store import read_edit
from boothsync.grade import as_drawn
from boothsync.export.video import at_video_rate
from boothsync.jobs.queue import Job
from boothsync.project.models import Project, Recording
from boothsync.media.sphere import is_sphere
from boothsync.room import own_rows

router = APIRouter(prefix="/api/projects/{project_id}/steps")

STEPS = ("import", "sync", "drops", "cuts", "motion", "colour", "clips", "export")
EVENT_STEPS = ("import", "sync", "sets")


def _failed(jobs: list[Job]) -> tuple[set[str], set[str]]:
    """The recordings whose newest preview or sync job failed, and those whose newest sync job did."""
    last: dict[tuple[str, str], str] = {}
    for j in jobs:
        if j.kind in ("proxy", "sync") and j.target:
            last[(j.kind, j.target)] = j.status
    bad = {k for k, status in last.items() if status == "failed"}
    return {t for _, t in bad}, {t for kind, t in bad if kind == "sync"}


def plays_original(rec: Recording) -> bool:
    """The app can play the recording's own files until it has a preview (ui/src/lib/originalPlayer.ts playsOriginal)."""
    return (not rec.offline and not is_sphere(rec) and len(rec.files) == len(rec.media) > 0
            and all(m.duration_s > 0 and m.video_codec in ("h264", "hevc") and not m.interlaced for m in rec.media)
            and not any(f.lower().endswith(".mxf") for f in rec.files))


def footage_steps(project: Project, jobs: list[Job]) -> dict[str, bool]:
    """Import (every usable recording has a sync result and can be watched: its preview, or its own files) and Sync (all placed, none needs a look)."""
    failed, failed_sync = _failed(jobs)
    recs = [r for row in own_rows(project) for r in row.recordings]
    filmed = {r.id for c in project.cameras for r in c.recordings}
    status = {r.id: project.sync[r.id].status if r.id in project.sync else "pending" for r in recs}
    usable = [r for r in recs if not r.offline and r.id not in failed]
    return {
        "import": (project.master_audio is not None and any(r.id in filmed for r in usable)
                   and all((r.proxy_path or (r.id in filmed and plays_original(r))) and status[r.id] != "pending" for r in usable)),
        "sync": (bool(usable) and all(status[r.id] in ("ok", "manual") for r in usable)
                 and not any(r.id in failed_sync or status[r.id] in ("needs_review", "manual_required") for r in recs)),
    }


def _edit_steps(es: EditService, pid: str) -> dict:
    c = es.context(pid)
    project = c.project
    todo = None if c.a is None else sum(1 for d in c.shown.drops if d.visible and not d.confirmed)
    has_edit = read_edit(c.project_dir)[0] is not None
    edit, _ = es._read(c)
    fresh = (edit is not None and c.a is not None and not c.blocked and edit.inputs_hash == c.hash
             and not es._picture_stale(edit, c) and not es._effects_stale(edit, c))
    files = [x for x in (project.export_settings.last_export, project.export_settings.last_editor) if x is not None]
    video = project.export_settings.last_video
    export = False
    if fresh and (files or video is not None):  # the finished video, or a file for an editor
        drawn = as_drawn(project, c.project_dir)
        now = export_fingerprint(drawn, edit.shots, c.a) if files else None
        export = (any(x.fingerprint == editor_fingerprint(project, now) for x in files)
                  or (video is not None and video.fingerprint == video_fingerprint(project, export_fingerprint(at_video_rate(drawn, "set"), edit.shots, c.a))))
    clips = False
    if fresh and project.clips and all(cl.last_export is not None for cl in project.clips):
        prints = clip_fingerprints(es, pid, project)
        clips = all(export_state_of(cl, prints.get(cl.id)) == "current" for cl in project.clips)
    return {"drops_todo": todo, "drops": todo == 0, "cuts": has_edit, "motion": has_edit, "colour": has_edit, "export": export, "clips": clips}


def _stamp(pdir: Path) -> tuple:
    """Changes when anything the later steps are worked out from does."""
    out = []
    for d in (pdir, pdir / "analysis", pdir / "analysis" / "video", pdir / "analysis" / "people", pdir / "edit", pdir / "edit" / "clips"):
        try:
            files = [f for f in d.iterdir() if f.suffix == ".json"]
        except OSError:
            continue
        for f in files:
            try:
                st = f.stat()
            except OSError:
                continue
            out.append((f.name, st.st_mtime_ns, st.st_size))
    return tuple(sorted(out))


def steps_view(es: EditService, pid: str) -> dict:
    """{done: [step, ...], drops_todo: n or None (no song map yet)}. The later steps are kept until a file
    they come from changes, so the Projects home stays fast."""
    svc = es.svc
    project = svc.load(pid)
    footage = footage_steps(project, svc.jobs.list(pid))
    if project.event is not None:  # no edit of its own: its sets have theirs
        facts = {**footage, "sets": bool(project.event.sets) and all(s.project_id for s in project.event.sets)}
        return {"done": [s for s in EVENT_STEPS if facts[s]], "drops_todo": None}
    pdir = svc.store.project_dir(pid)
    kept: dict[str, tuple] = es.__dict__.setdefault("_steps_kept", {})
    stamp = _stamp(pdir)
    hit = kept.get(pid)
    if hit is None or hit[0] != stamp:
        hit = kept[pid] = (stamp, _edit_steps(es, pid))
    facts = {**footage, **hit[1]}
    return {"done": [s for s in STEPS if facts[s]], "drops_todo": facts["drops_todo"]}


def home_steps(request: Request, pid: str) -> list[str] | None:
    """The done steps for the Projects home; None when the project can't be read."""
    try:
        return steps_view(request.app.state.edit, pid)["done"]
    except (OSError, ValueError, ApiError):
        return None


@router.get("")
def get_steps(project_id: str, es: EditService = Depends(get_edit_service)) -> dict:
    return steps_view(es, project_id)
