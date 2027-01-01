"""The tools that only look: projects, how far along one is, drops, cuts, color, clips, saves, and pictures."""
from __future__ import annotations

import math
import time
from dataclasses import replace
from pathlib import Path

from boothsync import grade_presets
from boothsync.ai.toolbox import CLIP, PROJECT, Ctx, Pictures, Refused, analysis, at, clock, find_clip, labels, many, moment, num, text, thing, tool
from boothsync.api import clips as clips_api, colour, export as ex, export_saving as saving, export_video, projects
from boothsync.api.jobs import TITLES, _targets
from boothsync.api.steps import steps_view
from boothsync.camera_colour import camera_state
from boothsync.colour_match import decode_frame
from boothsync.edit.looks import all_looks
from boothsync.edit.motion_presets import all_presets
from boothsync.export.full_set import effective, limits
from boothsync.grade import camera_look, cut_colour, draw, shown_look
from boothsync.jobs.queue import Job
from boothsync.looks import LOOKS
from boothsync.media.ffmpeg import one_shot
from boothsync.media.sphere import view_of
from boothsync.project.grading import WHEELS, Grade
from boothsync.room import row_name, sound_rows
from boothsync.sync.service import to_recording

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
      "One project: its music, cameras and room sounds (id, role, sync, how filmed, their recordings), which steps are done, and any work still running. "
      "Read this first, and after wait.", {"project_id": PROJECT}, ("project_id",), reads=True)
def project_status(ctx: Ctx, project_id: str) -> dict:
    p = ctx.svc.load(project_id)
    steps = steps_view(ctx.es, project_id)
    cams = []
    for row in sound_rows(p):
        filmed = any(row.id == c.id for c in p.cameras)
        syncs = [p.sync[r.id].status if r.id in p.sync else "pending" for r in row.recordings]
        cam = {"id": row.id, "name": row.label, "recordings": [{"id": r.id, "files": [Path(f).name for f in r.files]} for r in row.recordings], "minutes": round(sum(r.duration_s for r in row.recordings) / 60, 1),
               "sync": "needs a look" if any(s in NEEDS_YOU for s in syncs) else "waiting" if "pending" in syncs or not syncs else "ok"}
        for r in row.recordings[:1]:  # a recorder's files side by side: which are heard
            if r.tracks:
                cam["tracks"] = [{"name": x.name, "what": x.label, "heard": x.on} for x in r.tracks]
        if choices := getattr(row, "channels", None):
            cam["channels"] = [{"first": x.first, "what": x.label} for x in choices]
        if row.mic_distance_m:
            cam["meters_from_speakers"] = row.mic_distance_m
        if any(r.offline for r in row.recordings):
            cam["drive_away"] = True
        if filmed:
            c = next(c for c in p.cameras if c.id == row.id)
            col = camera_state(c)
            cam |= {"kind": "camera", "role": c.role, "mount": c.motion, "motion_percent": c.motion_pct, "in_full_set": c.full_set,
                    "how_filmed": col["name"] or col["profile"]}
            if (v := view_of(c.recordings[0]) if c.recordings else None) is not None:  # one angle of a camera that films all the way round
                cam["looks"] = {"right": v.yaw, "up": v.pitch, "wide": v.fov, "of_360_camera": row_name(c)} | ({"follows_the_dj": True} if c.follow else {})
            if col["ask"]:
                cam["how_filmed_unsure"] = f"Its files don't say. The likely answer is {col['ask']}: ask the user, then use set_how_filmed."
        else:
            cam["kind"] = "room sound"
        cams.append(cam)
    busy = _working(ctx, project_id)
    return {
        "id": p.id, "name": p.name, "cut_as": {"width": p.settings.width, "height": p.settings.height, "fps": round(p.settings.fps.value, 3) if p.settings.fps else "as filmed"},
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
      "The user checks drops by ear in the app; you can't. hear_spot says what the sound does around one.", {"project_id": PROJECT}, ("project_id",), reads=True)
def list_drops_and_songs(ctx: Ctx, project_id: str) -> dict:
    a = analysis(ctx, project_id).a
    return {
        "music": {"start": at(a.music_span[0]), "end": at(a.music_span[1])},
        "songs": [{"n": i + 1, "name": s.name, "start": at(s.start), "end": at(s.end), "bpm": round(s.bpm, 1), "key": s.key} for i, s in enumerate(a.songs)],
        "drops": drops_said(a),
        "possible_drops": [at(d.t) for d in a.drops if not d.visible and not d.dismissed],
        "sections": [{"kind": x.kind, "start": round(x.start, 2), "end": round(x.end, 2), "energy": x.energy, **({"name": x.name} if x.name else {})} for x in a.parts],
    }


@tool("list_choices", "List looks and presets",
      "The choices BoothSync has: cut looks (set_cut_settings), motion presets (set_motion), color looks (set_look), saved color settings (use_color_preset) and export presets (set_export). "
      "Use their ids. The user's own are in there too.", {"project_id": PROJECT}, ("project_id",), reads=True)
def list_choices(ctx: Ctx, project_id: str) -> dict:
    p = ctx.svc.load(project_id)
    return {
        "cut_looks": [{"id": x.id, "name": x.name, "settings": x.settings.model_dump(mode="json")} for x in all_looks()],
        "motion_presets": [{"id": x.id, "name": x.name} for x in all_presets()],
        "color_looks": [{"id": k, "name": v.name} for k, v in LOOKS.items()] + [{"id": f"file:{f.id}", "name": f.name} for f in p.colour_files],
        "color_presets": [{"id": x.id, "name": x.name} for x in grade_presets.all_presets()],
        "export_presets": {what: presets_said(ctx, project_id, which) for what, which in (("full_set", "set"), ("clips", "clip"))},
    }


def presets_said(ctx: Ctx, pid: str, which: str) -> list[dict]:
    return [{"id": x["id"], "name": x["name"], "what": x["what"], "shapes": x["shapes"]} for x in export_video.get_video(pid, which, ctx.es)["presets"]]


def motion_said(v: dict, names: dict[str, str]) -> dict:
    m, fx = v["motion"], v["effects"]
    still = []
    for cam in m["cameras"]:
        if cam["motion_pct"] == 0:
            still.append({"camera": names.get(cam["id"]), "why": "Its own motion is set to 0 (set_camera motion_percent)."})
        elif fx["keep_sharp"] and cam["sharp_zoom_pct"] is not None and cam["sharp_zoom_pct"] <= 0:
            still.append({"camera": names.get(cam["id"]), "why": "It has no spare pixels at this size, and Keep sharp is on. keep_sharp false lets it zoom, softer."})
    return {"on": fx["motion"]["on"], "preset": m["preset"]["id"], "intensity": fx["motion"]["intensity"], "keep_sharp": fx["keep_sharp"],
            **({"zoom_percent": zoom} if (zoom := (fx["motion"].get("params") or {}).get("zoom")) else {}),
            **({"held_still": still} if still else {}), **({"set_on_its_own": own} if (own := {k: n for k, n in m["overrides"].items() if n}) else {})}


def cuts_said(ctx: Ctx, pid: str, clip_id: str | None) -> dict:
    v = ctx.es.view(pid, clip_id)
    edit, settings = v["edit"], v["settings"]
    names = labels(ctx.svc.load(pid))
    out = {"status": v["status"], "settings": {k: settings[k] for k in ("energy", "plan", "ratios", "hero_drops", "strobe", "pace_from_energy", "role_rules")},
           "motion": motion_said(v, names)}
    for said, key in (("by_section_type", "kind_overrides"), ("by_song", "song_overrides"), ("by_section", "part_overrides")):
        if settings[key]:
            out["settings"][said] = settings[key]
    if v["blocked_reason"]:
        out["blocked"] = v["blocked_reason"]
    if edit is None:
        return out | {"cuts": 0}
    shots = [s for s in edit["shots"] if s["cut"] != "continue"]
    share: dict[str, float] = {}
    for s in edit["shots"]:
        share[s["camera_id"]] = share.get(s["camera_id"], 0.0) + s["end"] - s["start"]
    whole = sum(share.values()) or 1.0
    return out | {"cuts": len(shots), "average_seconds": round(whole / max(1, len(shots)), 2),
                  "screen_time": {names.get(k, "no picture"): f"{round(100 * v / whole)}%" for k, v in sorted(share.items(), key=lambda x: -x[1])},
                  "notes": [n.get("text") for n in edit.get("notes", []) if n.get("text")]}


def view_said(v: dict) -> dict:
    return {"right": v["yaw"], "up": v["pitch"], "wide": v["fov"]}


def aim_said(aim: dict) -> dict:
    """A 360 cut's own aim, as aim_cut takes it."""
    return {"camera": aim["mode"]} | view_said(aim["view"]) | ({"to": view_said(aim["end"])} if aim.get("end") else {})


@tool("list_cuts", "List cuts",
      "Every cut between two times: when, which camera, whether it is locked. For the full set or one clip. At most 200 at a time.",
      {"project_id": PROJECT, "clip_id": CLIP, "start": moment("From this time (seconds on the set)."), "end": moment("To this time.")}, ("project_id",), reads=True)
def list_cuts(ctx: Ctx, project_id: str, clip_id: str | None = None, start: float = 0.0, end: float = 1e9) -> dict:
    if clip_id:
        find_clip(ctx.svc.load(project_id), clip_id)
    said = cuts_said(ctx, project_id, clip_id)
    edit = ctx.es.view(project_id, clip_id)["edit"]
    names = labels(ctx.svc.load(project_id))
    here = [s for s in (edit or {}).get("shots", []) if s["end"] > start and s["start"] < end]
    return said | {"list": [at(s["start"]) | {"seconds": round(s["end"] - s["start"], 2), "camera": names.get(s["camera_id"]), "camera_id": s["camera_id"],
                                              "locked": s["locked"]} | ({"aim": aim_said(s["aim"])} if s.get("aim") else {}) for s in here[:200]], "more": len(here) > 200}


LIGHT = ("exposure", "contrast", "highlights", "shadows", "whites", "blacks", "temperature", "tint", "saturation", "vibrance")


def _light(grade: dict | None) -> dict:
    """Only the controls that are moved."""
    return {k: round(v, 2) for k in LIGHT if grade and (v := grade[k]) != (100.0 if k == "saturation" else 0.0)}


def tools_said(grade: dict | None) -> dict:
    """What the color tools besides Light do in a grade, by the names set_color_tools and set_detail take."""
    if not grade:
        return {}
    g, out = Grade.model_validate(grade), {}
    if detail := {k: v for k, v in g.detail.model_dump().items() if v}:
        out["detail"] = detail
    if g.wheels:
        out["wheels"] = [{"tone": k, **wheel_said(g.wheels[k])} for k in WHEELS if k in g.wheels]
    if g.curves:
        out["curves"] = [{"curve": k, "points": [{"from": a, "to": b} for a, b in v]} for k, v in g.curves.items()]
    if g.hues:
        out["hue_curves"] = [{"moves": k, "points": [{"hue": round(a * 360, 1), "to": b} for a, b in v]} for k, v in g.hues.items()]
    if g.colours:
        out["one_color"] = [{"color": k, **v.model_dump()} for k, v in g.colours.items()]
    if g.areas:
        out["areas"] = [{k: getattr(a, k) for k in ("shape", "x", "y", "w", "h", "angle", "soft", "outside")} | _light(a.model_dump()) for a in g.areas]
    if g.off:
        out["switched_off"] = ["colors" if t == "colours" else t for t in g.off]
    return out


def wheel_said(w) -> dict:
    return {"hue": round(math.degrees(math.atan2(w.y, w.x)) % 360, 1), "amount": round(100 * min(1.0, math.hypot(w.x, w.y)), 1), "level": w.level}


def _look_id(look: dict) -> str:
    """As list_choices and set_look have it."""
    return f"file:{look['file']}" if look.get("file") else look["name"]


def _level_said(grade: dict | None, look: dict | None = None) -> dict:
    return {"light": _light(grade)} | tools_said(grade) | ({"look": _look_id(look), "look_strength": look["strength"]} if look else {})


def conversion_said(c: dict, profiles: dict[str, dict]) -> str:
    """How a camera's picture is made normal color, in words. `c`: its camera_state."""
    of = profiles.get(c["profile"])
    if of is None:
        return "none needed: normal color" if c["profile"] in ("standard", "graded") else "BoothSync's own"
    if of["own_file"]:
        return f"the color file {of['own_file']}" + (". It cuts off strong colored light that BoothSync's own conversion keeps" if c.get("file_clips") else "")
    return "BoothSync's own" + (", an estimate: the maker hasn't published this log" if of["approximate"] and not of.get("tested") else "")


@tool("color_state", "See the color settings",
      "The color of the set: the look, each camera's settings, how each was filmed and which conversion turns that into normal color, what Auto grade did, each stretch of room light "
      "with what it adds to each camera, and any section or cut with color of its own. "
      "Look at see_cameras too: numbers don't show how it looks.", {"project_id": PROJECT}, ("project_id",), reads=True)
def color_state(ctx: Ctx, project_id: str) -> dict:
    names = labels(ctx.svc.load(project_id))
    flat = [{"camera": names.get(x["camera_id"]), "color": x["color"]} | at(x["t"]) for x in colour.get_flat(project_id, ctx.es, ctx.svc)]
    return color_said(ctx, project_id, colour.get_colour(project_id, ctx.es, ctx.svc)) | ({"strong_light_comes_out_flat": flat} if flat else {})


def color_said(ctx: Ctx, pid: str, v: dict) -> dict:
    p = ctx.svc.load(pid)
    auto = v["auto"]["done"]
    names = labels(p)
    profiles = {x["id"]: x for x in v["profiles"]}
    state = {x["camera_id"]: x for x in v["cameras"]}
    by_auto = {c["camera_id"]: c["state"] for c in auto["cameras"]} if auto else {}
    return {
        "look": {"id": _look_id(v["look"]), "strength": v["look"]["strength"]}, "whole_set": _light(v["grade"]["all"]) | tools_said(v["grade"]["all"]),
        "auto_grade": {"leads": names.get(auto["reference_id"]), "chosen_by_user": auto["chosen"]} if auto else None,
        "match_color": {"on": p.colour_match.on, "to": names.get(p.colour_match.reference_id or ""), "strength": p.colour_match.strength},
        "cameras": [{"id": c.id, "name": c.label, "how_filmed": state[c.id]["name"] or state[c.id]["profile"], "conversion": conversion_said(state[c.id], profiles),
                     "log": state[c.id]["profile"] if state[c.id]["profile"] in profiles else None, "auto_grade": by_auto.get(c.id),
                     **_level_said(v["grade"]["cameras"].get(c.id), v["grade"]["looks"].get(c.id))} for c in p.cameras],
        "room_light": [{"start": x["start"], "end": x["end"], "adds": {names.get(cam, cam): _light(g) for cam, g in x["cameras"].items() if cam not in p.grade.unlit}} for x in v["grade"]["lights"]],
        "sections": [{"start": s["start"], "end": s["end"], **_level_said(s["grade"], s["look"])} for s in v["grade"]["sections"]],
        "cuts": [{"start": s["start"], "end": s["end"], **_level_said(s["grade"], s["look"]), **({"becomes": _light(s["grade_to"])} if s.get("grade_to") else {})} for s in v["grade"]["cuts"]],
        "color_files": [{"id": f["id"], "name": f["name"], "made_for": f["made_for"] or "normal color"} for f in v["files"]],
    }


WIDTH_MOST = 3840
WIDTH = num("How wide each picture is, in pixels. Up to 1920 or more shows detail and noise; leave it out for a small one.", 160, WIDTH_MOST, whole=True)
_SHARE = {k: num(f"{says}, 0 to 1.", lo, 1) for k, says, lo in (("x", "Left edge", 0), ("y", "Top edge", 0), ("w", "Width", 0.02), ("h", "Height", 0.02))}
AREA = thing("Only this part of the picture, as shares of its width and height: a close look at a face or a dark corner.", _SHARE, ("x", "y", "w", "h"))


def _box(area: dict | None) -> tuple[float, float, float, float]:
    if area is None:
        return 0.0, 0.0, 1.0, 1.0
    x, y = min(area["x"], 0.98), min(area["y"], 0.98)
    return x, y, min(area["w"], 1 - x), min(area["h"], 1 - y)


def _close(rec, t: float, width: int, area: dict | None):
    """(the recording's picture at its time `t`, whether it is from its preview): from its own file, which has all its detail, when it is here."""
    x, y, w, h = _box(area)
    into, source = t, None
    for path, m in zip(rec.files, rec.media):
        if into < m.duration_s:
            source = (Path(path), into, False, m.width) if m.lenses is None and Path(path).is_file() else None  # a 360 camera's own file has no picture of the room
            break
        into -= m.duration_s
    if source is None:
        if not (rec.proxy_path and Path(rec.proxy_path).is_file()):
            return None, False
        source = Path(rec.proxy_path), t, True, None
    path, into, preview, own = source
    # never made bigger than it was filmed (a phone's upright picture has its sides the other way round: it can be)
    full = min(round(width / w), own or 1920, 8192)
    img = decode_frame(path, into, full - full % 2, view_of(rec))
    if img is None:
        return None, preview
    high, wide = img.shape[:2]
    return img[int(y * high):max(int(y * high) + 2, round((y + h) * high)), int(x * wide):max(int(x * wide) + 2, round((x + w) * wide))], preview


@tool("see_cameras", "See every camera at one moment",
      "A picture from every camera at the same moment of the set, with all its color on, so you can compare them side by side. "
      "Look at a few moments (a drop, a quiet part, bright and dark light) before and after changing color. "
      "`color: \"before\"` shows them as filmed, with only the camera's own conversion. `width` and `area` give a closer look, for detail and noise; "
      "the Detail settings themselves show only in see_finished_frame.",
      {"project_id": PROJECT, "t": moment("The moment, in seconds on the set."), "camera_ids": many("Only these cameras.", text("A camera's id.")), "width": WIDTH, "area": AREA,
       "color": text("now (left out) or before.", "now", "before")}, ("project_id", "t"), reads=True)
def see_cameras(ctx: Ctx, project_id: str, t: float, camera_ids: list[str] | None = None, color: str = "now", width: int | None = None, area: dict | None = None) -> Pictures:
    c, whole = analysis(ctx, project_id), ctx.es.context(project_id).a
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
        preview = bool(rec.proxy_path and Path(rec.proxy_path).is_file())
        if width is not None or area is not None:
            near, preview = _close(rec, to_recording(p.sync[rec.id], t), int(width or 960), area)
            if near is None:
                none.append(cam.label)
                continue
            img = near
        if color == "before":
            look = replace(now[rec.id], lumetri=None, mood=None, file=None, grades=())
        else:
            of_cut = on if on is not None and on.camera_id == cam.id else None
            a, b = (on.start, on.end) if of_cut is not None else (t, t)
            more = cut_colour(p, whole.parts, a, b, of_cut and of_cut.grade, of_cut and of_cut.look, cam.id)
            look = camera_look(p, folder, cam.id, rec, now[rec.id].lumetri, more)
        # a preview may have its normal color already; the camera's own files never do
        shown = shown_look(rec, look) if preview else None if look.plain else look
        if shown is not None:
            img = draw(shown, img, colour.DRAFT_POINTS)
        images.append((f"{cam.label} (camera_id {cam.id}){', on screen now' if of_now(on, cam.id) else ''}", ex.jpeg(img).body))
    if not images:
        raise Refused(f"No camera has a picture at {clock(t, ctx.zero)}.")
    return Pictures(at(t) | {"color": color, "no_picture": none}, images)


def of_now(shot, camera_id: str) -> bool:
    return shot is not None and shot.camera_id == camera_id


@tool("see_finished_frame", "See the finished picture",
      "One frame of the finished video as it will be saved: the cut, motion, color, Detail, crop and watermark. For the full set, or a clip in its own shape. "
      "`width` and `area` give a closer look, for detail and noise.",
      {"project_id": PROJECT, "clip_id": CLIP, "t": moment("The moment, in seconds on the set (for a clip too)."), "width": WIDTH, "area": AREA}, ("project_id", "t"), reads=True)
def see_finished_frame(ctx: Ctx, project_id: str, t: float, clip_id: str | None = None, width: int | None = None, area: dict | None = None) -> Pictures:
    c = analysis(ctx, project_id)
    if clip_id:
        clip = find_clip(c.project, clip_id)
        start, end = clip.start, clip.end
    else:
        s = c.project.export_settings
        eff = effective(s, limits(c.project, s, c.a.music_span), c.a.music_span)
        start, end = eff.start, eff.end
    if not start - 0.01 <= t < end:
        raise Refused(f"That moment isn't in the video: it runs from {ctx.sec(start)} to {ctx.sec(end)}.")
    which = "clip" if clip_id else "set"
    v = export_video.get_video(project_id, which, ctx.es)
    off, made = v["off"], v["made"]["w"]  # off: a watermark whose image is gone, shown without it
    x, y, w, h = _box(area)
    wide = min(max(64, round((width or (720 if clip_id else 1024)) / w)), made)
    img = export_video.frame(project_id, max(0.0, t - start), which, clip_id, wide - wide % 2, off is None, False, ctx.es).body
    if area is not None:
        got = one_shot(["ffmpeg", "-v", "error", "-f", "mjpeg", "-i", "-", "-vf", f"crop=iw*{w:.5f}:ih*{h:.5f}:iw*{x:.5f}:ih*{y:.5f}", "-frames:v", "1", "-q:v", "2", "-f", "mjpeg", "-"], input=img)
        if got.returncode != 0 or not got.stdout:
            raise Refused("That part of the picture couldn't be cut out. Try without area.")
        img = got.stdout
    return Pictures(at(t) | ({"cant_be_saved_yet": off} if off else {}), [("The finished picture", img)])


def clips_said(views: list[dict]) -> list[dict]:
    return [{"id": v["id"], "name": v["name"], "start": round(v["start"], 2), "end": round(v["end"], 2), "seconds": round(v["seconds"], 1), "song": v["song_label"],
             "drop_t": v["drop_t"], "rank": v["rank"], "own_cuts": v["has_edit"], "saved": v["export_state"], "can_be_saved": v["in_range"],
             "fade_out": v["fade_out_s"], "poster_at": v.get("poster_t")} for v in views]


@tool("list_clips", "List clips",
      "The project's clips: when, how long, which song, how good BoothSync thinks each is (rank 1 is best), and whether each is saved.",
      {"project_id": PROJECT}, ("project_id",), reads=True)
def list_clips(ctx: Ctx, project_id: str) -> dict:
    return {"clips": clips_said(clips_api.get_clips(project_id, ctx.svc, ctx.es)["clips"])}


def export_said(ctx: Ctx, pid: str, which: str) -> dict:
    v = export_video.get_video(pid, which, ctx.es)
    p = ctx.svc.load(pid)
    recipe, s, c = dict(v["recipe"]), p.export_settings, p.clip_crowd
    mark, on_it = recipe.pop("watermark"), v["watermark"]
    frame, sound = v["made"], (s.room_camera_id, s.crowd_level, s.crowd_custom_db, s.crowd_remove_pa, s.crowd_ride, s.loudness, s.loudness_custom_lufs)
    if which == "clip":
        sound = (c.camera_id, c.level, c.custom_db, c.remove_pa, c.ride, c.loudness, c.loudness_custom_lufs)
    room, level, db, clean, ride, loud, lufs = sound
    rows = {x.id: x.label for x in sound_rows(p)}
    out = {
        "settings": {k: x for k, x in recipe.items() if k != "preset" and x is not None},
        "watermark": None if mark is None else {"image": mark["name"], "on": mark["on"], "opacity": mark["opacity"], "image_pixels": [mark["width"], mark["height"]]} | (
            {"percent": on_it["percent"], "width": on_it["w"], "height": on_it["h"], "across": on_it["x"], "down": on_it["y"], "frame": [frame["w"], frame["h"]]} if on_it else {}),
        "sound": {"room_sound": rows.get(room) if room else "picked by BoothSync" if which == "set" else "the full set's", "room_level": level, **({"room_db": db} if level == "custom" else {}),
                  "take_music_out": clean, "follow_the_music": ride, "loudness": loud, **({"lufs": lufs} if loud == "custom" else {})},
    }
    return out | {"preset": v["preset"] and v["preset"]["id"], "changed_since": v["changed"], "made": v["made"], "shape": v["shape"], "minutes": round(v["seconds"] / 60, 1),
            "gigabytes": round((v["bytes"] or 0) / 1e9, 2), "minutes_to_save": round(v["render_s"] / 60, 1), "notes": v["notes"], "warnings": v["warnings"], "cant_be_saved_yet": v["off"]}


@tool("export_settings", "See the export settings",
      "How the full set and the clips will be saved: preset and every setting, size, shape, file size, watermark, sound, where the video starts and ends, fades, "
      "file name, folder, posters, chapters and the YouTube text.", {"project_id": PROJECT}, ("project_id",), reads=True)
def export_settings(ctx: Ctx, project_id: str) -> dict:
    v = ex.get_export(project_id, ctx.es)
    s, eff = v["settings"], v["effective"]
    p = ctx.svc.load(project_id)
    return {
        "full_set": export_said(ctx, project_id, "set") | {
            "start_and_end": {"seconds_before_music": s["lead_s"], "seconds_after_music": s["tail_s"], "limits": v["limits"],
                              **({"video_starts": at(eff["start"]), "video_ends": at(eff["end"])} if eff else {})},
            "fades": {"picture": s["picture_fade_s"], "room": s["room_fade_s"], "room_to_music": s["crossfade_s"]}},
        "clips": export_said(ctx, project_id, "clip") | {"fade_out": {c.id: c.fade_out_s for c in p.clips}},
        "files": {"name": s["file_name"] or saving.default_stem(p), "folder": str(saving.folder_of(p, ctx.svc.store.project_dir(project_id))[0]), "artist": v["artist"],
                  "posters": s["posters"], "poster_at": s["poster_t"], "mp3_quality": s["mp3_quality"]},
        "editors": {k: s[k] for k in ("fps", "song_sequences", "multicam_sequence", "graded_clips")},
        "chapters": (v["chapters"] or {}).get("text"), "youtube_text": (v["description"] or {}).get("text"), "youtube_note": (v["description"] or {}).get("note", s["description_note"]),
        "cant_be_saved_yet": v["blocked_reason"],
    }


@tool("save_progress", "See the videos being saved", "Every video in line, being saved or saved lately, with its file.",
      {"project_id": PROJECT}, ("project_id",), reads=True)
def save_progress(ctx: Ctx, project_id: str) -> dict:
    v = ctx.app.state.export_queue.view()
    return {"paused": v["paused"], "videos": [
        {"id": i["id"], "what": i["label"] or "Full set", "preset": i["preset"], "status": i["status"], "percent": round(i["job"]["progress"] * 100) if i["job"] else None,
         "file": i["path"] or i["dest"], **({"why": i["error"]} if i["error"] else {})} for i in v["items"] if i["project_id"] == project_id]}
