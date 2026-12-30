"""The tools that only look: projects, how far along one is, drops, cuts, color, clips, saves, and pictures."""
from __future__ import annotations

import time
from dataclasses import replace
from pathlib import Path


from boothsync.ai.toolbox import CLIP, PROJECT, Ctx, Pictures, Refused, analysis, at, clock, find_clip, labels, many, num, text, tool
from boothsync.api import clips as clips_api, colour, export as ex, export_video, projects
from boothsync.api.jobs import TITLES, _targets
from boothsync.api.steps import steps_view
from boothsync.camera_colour import camera_state
from boothsync.edit.looks import all_looks
from boothsync.edit.motion_presets import all_presets
from boothsync.export.full_set import effective, limits
from boothsync.grade import camera_look, cut_colour, draw, shown_look
from boothsync.jobs.queue import Job
from boothsync.looks import LOOKS
from boothsync.room import sound_rows

WAIT_MOST = 40  # seconds: some AI apps give a tool a minute
NEEDS_YOU = ("needs_review", "manual_required")


@tool("list_projects", "List projects", "Every project in BoothSync, newest first, with its id and how far along it is.", reads=True)
def list_projects(ctx: Ctx) -> dict:
    got = projects.list_projects(ctx, ctx.svc)  # it only asks for the app
    return {"projects": [{"id": p.id, "name": p.name, "created": p.created_at.date().isoformat(), "cameras": p.camera_count,
                          "stage": ((p.home or {}).get("stage") or {}).get("label"), "steps_done": ["color" if x == "colour" else x for x in (p.home or {}).get("steps", [])],
                          **({"drive_away": p.offline_folder} if p.offline else {})} for p in got]}


def jobs_said(ctx: Ctx, pid: str, jobs: list[Job]) -> list[dict]:
    where = _targets(ctx.svc, pid)
    out = []
    for j in jobs:
        what = TITLES.get(j.kind, "Working") + (f": {where[j.target]}" if j.target in where else "")
        out.append({"id": j.id, "what": what, "status": j.status, "percent": round(j.progress * 100)}
                   | ({"why": j.error} if j.status == "failed" and j.error else {}))
    return out


def _working(ctx: Ctx, pid: str) -> list[Job]:
    return [j for j in ctx.svc.jobs.list(pid) if j.status in ("queued", "running")]


def failed_now(ctx: Ctx, pid: str) -> list[Job]:
    """The jobs that failed and weren't made good by a later one."""
    last = {(j.kind, j.target): j for j in ctx.svc.jobs.list(pid)}
    return [j for j in last.values() if j.status == "failed"]


@tool("project_status", "See how a project is doing",
      "One project: its music, cameras (id, role, sync, how filmed), which steps are done, and any work still running. "
      "Read this first, and after wait.", {"project_id": PROJECT}, ("project_id",), reads=True)
def project_status(ctx: Ctx, project_id: str) -> dict:
    p = ctx.svc.load(project_id)
    steps = steps_view(ctx.es, project_id)
    cams = []
    for row in sound_rows(p):
        filmed = any(row.id == c.id for c in p.cameras)
        syncs = [p.sync[r.id].status if r.id in p.sync else "pending" for r in row.recordings]
        cam = {"id": row.id, "name": row.label, "recordings": len(row.recordings), "minutes": round(sum(r.duration_s for r in row.recordings) / 60, 1),
               "sync": "needs a look" if any(s in NEEDS_YOU for s in syncs) else "waiting" if "pending" in syncs or not syncs else "ok"}
        if any(r.offline for r in row.recordings):
            cam["drive_away"] = True
        if filmed:
            c = next(c for c in p.cameras if c.id == row.id)
            col = camera_state(c)
            cam |= {"kind": "camera", "role": c.role, "mount": c.motion, "motion_percent": c.motion_pct, "in_full_set": c.full_set,
                    "how_filmed": col["name"] or col["profile"]}
            if col["ask"]:
                cam["how_filmed_unsure"] = f"Its files don't say. The likely answer is {col['ask']}: ask the user, then use set_how_filmed."
        else:
            cam["kind"] = "room sound"
        cams.append(cam)
    busy = _working(ctx, project_id)
    return {
        "id": p.id, "name": p.name,
        "music": {"file": p.master_audio.path.rsplit("/", 1)[-1], "length": clock(p.master_audio.duration_s)} if p.master_audio else None,
        "cameras": cams, "steps_done": ["color" if x == "colour" else x for x in steps["done"]], "drops_to_check": steps["drops_todo"], "clips": len(p.clips),
        "working": jobs_said(ctx, project_id, busy), "failed": jobs_said(ctx, project_id, failed_now(ctx, project_id)),
        "changes_you_made": ctx.steps.list(project_id)[-10:],
    }


@tool("wait", "Wait for work to finish",
      "Waits until BoothSync has finished what it is doing in the project (importing, syncing, analyzing, saving), or the seconds are up. "
      "Call it again while it says done: false. Long sets take minutes.",
      {"project_id": PROJECT, "seconds": num("How long to wait, 30 if left out.", 1, WAIT_MOST)}, ("project_id",), reads=True)
def wait(ctx: Ctx, project_id: str, seconds: float = 30) -> dict:
    ctx.svc.load(project_id)
    until = time.monotonic() + seconds
    closing = ctx.app.state.ai_closing
    while not (done := ctx.svc.jobs.settled(project_id)) and time.monotonic() < until and not closing.wait(0.25):
        pass
    return {"done": done, "working": jobs_said(ctx, project_id, _working(ctx, project_id)),
            "failed": jobs_said(ctx, project_id, failed_now(ctx, project_id))}


def drops_said(a) -> list[dict]:
    songs = {s.id: s for s in a.songs}

    def song(t: float) -> str | None:
        s = next((s for s in songs.values() if s.start <= t < s.end), None)
        return (s.name or f"Song {list(songs).index(s.id) + 1}") if s else None

    return [at(d.t) | {"song": song(d.t), "checked": d.confirmed, "sure": d.confidence} for d in sorted(a.drops, key=lambda d: d.t) if d.visible]


@tool("list_drops_and_songs", "List drops and songs",
      "The songs, drops and sections BoothSync heard in the set, with times. `checked` is true once the user confirmed a drop. "
      "The user checks drops by ear in the app; you can't.", {"project_id": PROJECT}, ("project_id",), reads=True)
def list_drops_and_songs(ctx: Ctx, project_id: str) -> dict:
    a = analysis(ctx, project_id).a
    return {
        "music": {"start": at(a.music_span[0]), "end": at(a.music_span[1])},
        "songs": [{"n": i + 1, "name": s.name, "start": at(s.start), "end": at(s.end), "bpm": round(s.bpm, 1), "key": s.key} for i, s in enumerate(a.songs)],
        "drops": drops_said(a),
        "possible_drops": [at(d.t) for d in a.drops if not d.visible and not d.dismissed],
        "sections": [{"kind": x.kind, "start": round(x.start, 2), "end": round(x.end, 2), "energy": x.energy} for x in a.parts],
    }


@tool("list_choices", "List looks and presets",
      "The choices BoothSync has: cut looks (make_cuts), motion presets (set_motion), color looks (set_look) and export presets (set_export). "
      "Use their ids. The user's own are in there too.", {"project_id": PROJECT}, ("project_id",), reads=True)
def list_choices(ctx: Ctx, project_id: str) -> dict:
    p = ctx.svc.load(project_id)
    return {
        "cut_looks": [{"id": x.id, "name": x.name, "settings": x.settings.model_dump(mode="json")} for x in all_looks()],
        "motion_presets": [{"id": x.id, "name": x.name} for x in all_presets()],
        "color_looks": [{"id": k, "name": v.name} for k, v in LOOKS.items()] + [{"id": f"file:{f.id}", "name": f.name} for f in p.colour_files],
        "export_presets": {what: presets_said(ctx, project_id, which) for what, which in (("full_set", "set"), ("clips", "clip"))},
    }


def presets_said(ctx: Ctx, pid: str, which: str) -> list[dict]:
    return [{"id": x["id"], "name": x["name"], "what": x["what"], "shapes": x["shapes"]} for x in export_video.get_video(pid, which, ctx.es)["presets"]]


def cuts_said(ctx: Ctx, pid: str, clip_id: str | None) -> dict:
    v = ctx.es.view(pid, clip_id)
    edit = v["edit"]
    out = {"status": v["status"], "settings": {k: v["settings"][k] for k in ("energy", "plan", "ratios", "hero_drops", "strobe", "pace_from_energy", "role_rules")},
           "motion": {"on": v["effects"]["motion"]["on"], "intensity": v["effects"]["motion"]["intensity"]}}
    if v["blocked_reason"]:
        out["blocked"] = v["blocked_reason"]
    if edit is None:
        return out | {"cuts": 0}
    p = ctx.svc.load(pid)
    names, shots = labels(p), [s for s in edit["shots"] if s["cut"] != "continue"]
    share: dict[str, float] = {}
    for s in edit["shots"]:
        share[s["camera_id"]] = share.get(s["camera_id"], 0.0) + s["end"] - s["start"]
    whole = sum(share.values()) or 1.0
    return out | {"cuts": len(shots), "average_seconds": round(whole / max(1, len(shots)), 2),
                  "screen_time": {names.get(k, "no picture"): f"{round(100 * v / whole)}%" for k, v in sorted(share.items(), key=lambda x: -x[1])},
                  "notes": [n.get("text") for n in edit.get("notes", []) if n.get("text")]}


@tool("list_cuts", "List cuts",
      "Every cut between two times: when, which camera, whether it is locked. For the full set or one clip. At most 200 at a time.",
      {"project_id": PROJECT, "clip_id": CLIP, "start": num("From this time (seconds on the set).", 0), "end": num("To this time.", 0)}, ("project_id",), reads=True)
def list_cuts(ctx: Ctx, project_id: str, clip_id: str | None = None, start: float = 0.0, end: float = 1e9) -> dict:
    if clip_id:
        find_clip(ctx.svc.load(project_id), clip_id)
    said = cuts_said(ctx, project_id, clip_id)
    edit = ctx.es.view(project_id, clip_id)["edit"]
    names = labels(ctx.svc.load(project_id))
    here = [s for s in (edit or {}).get("shots", []) if s["end"] > start and s["start"] < end]
    return said | {"list": [at(s["start"]) | {"seconds": round(s["end"] - s["start"], 2), "camera": names.get(s["camera_id"]), "camera_id": s["camera_id"],
                                              "locked": s["locked"]} for s in here[:200]], "more": len(here) > 200}


LIGHT = ("exposure", "contrast", "highlights", "shadows", "whites", "blacks", "temperature", "tint", "saturation", "vibrance")


def _light(grade: dict | None) -> dict:
    """Only the controls that are moved."""
    return {k: round(v, 2) for k in LIGHT if grade and (v := grade[k]) != (100.0 if k == "saturation" else 0.0)}


@tool("color_state", "See the color settings",
      "The color of the set: the look, each camera's Light settings, how each was filmed, what Auto grade did, and any section or cut with color of its own. "
      "Look at see_cameras too: numbers don't show how it looks.", {"project_id": PROJECT}, ("project_id",), reads=True)
def color_state(ctx: Ctx, project_id: str) -> dict:
    return color_said(ctx, project_id, colour.get_colour(project_id, ctx.es, ctx.svc))


def color_said(ctx: Ctx, pid: str, v: dict) -> dict:
    p = ctx.svc.load(pid)
    auto = v["auto"]["done"]
    names = labels(p)
    by_auto = {c["camera_id"]: c["state"] for c in auto["cameras"]} if auto else {}
    return {
        "look": {"id": v["look"]["name"], "strength": v["look"]["strength"]}, "whole_set": _light(v["grade"]["all"]),
        "auto_grade": {"leads": names.get(auto["reference_id"]), "chosen_by_user": auto["chosen"]} if auto else None,
        "match_color": v["match"]["on"],
        "cameras": [{"id": c.id, "name": c.label, "how_filmed": next((x["name"] or x["profile"] for x in v["cameras"] if x["camera_id"] == c.id), None),
                     "light": _light(v["grade"]["cameras"].get(c.id)), "auto_grade": by_auto.get(c.id),
                     **({"look": v["grade"]["looks"][c.id]["name"]} if c.id in v["grade"]["looks"] else {})} for c in p.cameras],
        "sections": [{"start": s["start"], "end": s["end"], "light": _light(s["grade"]), "look": s["look"] and s["look"]["name"]} for s in v["grade"]["sections"]],
        "cuts": [{"start": s["start"], "end": s["end"], "light": _light(s["grade"]), "look": s["look"] and s["look"]["name"]} for s in v["grade"]["cuts"]],
    }


@tool("see_cameras", "See every camera at one moment",
      "A picture from every camera at the same moment of the set, with all its color on, so you can compare them side by side. "
      "Look at a few moments (a drop, a quiet part, bright and dark light) before and after changing color. "
      "`color: \"before\"` shows them as filmed, with only the camera's own conversion.",
      {"project_id": PROJECT, "t": num("The moment, in seconds on the set.", 0), "camera_ids": many("Only these cameras.", text("A camera's id.")),
       "color": text("now (left out) or before.", "now", "before")}, ("project_id", "t"), reads=True)
def see_cameras(ctx: Ctx, project_id: str, t: float, camera_ids: list[str] | None = None, color: str = "now") -> Pictures:
    c = analysis(ctx, project_id)
    p, folder = c.project, ctx.svc.store.project_dir(project_id)
    if unknown := set(camera_ids or ()) - {x.id for x in p.cameras}:
        raise Refused(f"No such camera: {', '.join(unknown)}.")
    shots = colour.set_shots(ctx.es, project_id)
    now = colour.looks_now(ctx.es, project_id, p, shots=shots)
    on = next((s for s in shots if s.start <= t < s.end), None)
    images, none = [], []
    for cam in p.cameras:
        if camera_ids and cam.id not in camera_ids:
            continue
        got = colour._moment(p, shots, c.a, cam.id, t)
        if got is None:
            none.append(cam.label)
            continue
        _, rec, img, _ = got
        if color == "before":
            look = replace(now[rec.id], lumetri=None, mood=None, file=None, grades=())
        else:
            of_cut = on if on is not None and on.camera_id == cam.id else None
            a, b = (on.start, on.end) if of_cut is not None else (t, t)
            more = cut_colour(p, c.a.parts, a, b, of_cut and of_cut.grade, of_cut and of_cut.look, cam.id)
            look = camera_look(p, folder, cam.id, rec, now[rec.id].lumetri, more)
        # a preview may have its normal color already; the camera's own files never do
        shown = shown_look(rec, look) if rec.proxy_path and Path(rec.proxy_path).is_file() else None if look.plain else look
        if shown is not None:
            img = draw(shown, img, colour.DRAFT_POINTS)
        images.append((f"{cam.label} (camera_id {cam.id}){', on screen now' if of_now(on, cam.id) else ''}", ex.jpeg(img).body))
    if not images:
        raise Refused(f"No camera has a picture at {clock(t)}.")
    return Pictures(at(t) | {"color": color, "no_picture": none}, images)


def of_now(shot, camera_id: str) -> bool:
    return shot is not None and shot.camera_id == camera_id


@tool("see_finished_frame", "See the finished picture",
      "One frame of the finished video as it will be saved: the cut, motion, color, crop and watermark. For the full set, or a clip in its own shape.",
      {"project_id": PROJECT, "clip_id": CLIP, "t": num("The moment, in seconds on the set (for a clip too).", 0)}, ("project_id", "t"), reads=True)
def see_finished_frame(ctx: Ctx, project_id: str, t: float, clip_id: str | None = None) -> Pictures:
    c = analysis(ctx, project_id)
    if clip_id:
        clip = find_clip(c.project, clip_id)
        start, end = clip.start, clip.end
    else:
        s = c.project.export_settings
        eff = effective(s, limits(c.project, s, c.a.music_span), c.a.music_span)
        start, end = eff.start, eff.end
    if not start - 0.01 <= t < end:
        raise Refused(f"That moment isn't in the video: it runs from {round(start, 1)} to {round(end, 1)}.")
    which = "clip" if clip_id else "set"
    off = export_video.get_video(project_id, which, ctx.es)["off"]  # a watermark whose image is gone: shown without it
    got = export_video.frame(project_id, max(0.0, t - start), which, clip_id, 720 if clip_id else 1024, off is None, False, ctx.es)
    return Pictures(at(t) | ({"cant_be_saved_yet": off} if off else {}), [("The finished picture", got.body)])


def clips_said(views: list[dict]) -> list[dict]:
    return [{"id": v["id"], "name": v["name"], "start": round(v["start"], 2), "end": round(v["end"], 2), "seconds": round(v["seconds"], 1), "song": v["song_label"],
             "drop_t": v["drop_t"], "rank": v["rank"], "own_cuts": v["has_edit"], "saved": v["export_state"], "can_be_saved": v["in_range"]} for v in views]


@tool("list_clips", "List clips",
      "The project's clips: when, how long, which song, how good BoothSync thinks each is (rank 1 is best), and whether each is saved.",
      {"project_id": PROJECT}, ("project_id",), reads=True)
def list_clips(ctx: Ctx, project_id: str) -> dict:
    return {"clips": clips_said(clips_api.get_clips(project_id, ctx.svc, ctx.es)["clips"])}


def export_said(ctx: Ctx, pid: str, which: str) -> dict:
    v = export_video.get_video(pid, which, ctx.es)
    return {"preset": v["preset"] and v["preset"]["id"], "changed_since": v["changed"], "made": v["made"], "shape": v["shape"], "minutes": round(v["seconds"] / 60, 1),
            "gigabytes": round((v["bytes"] or 0) / 1e9, 2), "minutes_to_save": round(v["render_s"] / 60, 1), "notes": v["notes"], "warnings": v["warnings"], "cant_be_saved_yet": v["off"]}


@tool("export_settings", "See the export settings",
      "How the full set and the clips will be saved: preset, size, format, shape, file size and anything to know.", {"project_id": PROJECT}, ("project_id",), reads=True)
def export_settings(ctx: Ctx, project_id: str) -> dict:
    return {"full_set": export_said(ctx, project_id, "set"), "clips": export_said(ctx, project_id, "clip")}


@tool("save_progress", "See the videos being saved", "Every video in line, being saved or saved lately, with its file.",
      {"project_id": PROJECT}, ("project_id",), reads=True)
def save_progress(ctx: Ctx, project_id: str) -> dict:
    v = ctx.app.state.export_queue.view()
    return {"paused": v["paused"], "videos": [
        {"id": i["id"], "what": i["label"] or "Full set", "preset": i["preset"], "status": i["status"], "percent": round(i["job"]["progress"] * 100) if i["job"] else None,
         "file": i["path"] or i["dest"], **({"why": i["error"]} if i["error"] else {})} for i in v["items"] if i["project_id"] == project_id]}
