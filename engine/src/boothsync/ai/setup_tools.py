"""The tools that make a set: a project, its files, sync, the pause for the drops, cuts and Motion."""
from __future__ import annotations

from typing import Any

from boothsync.ai.read_tools import NEEDS_YOU, aim_said, cuts_said, drops_said, jobs_said, project_status
from boothsync.ai.toolbox import CLIP, PROJECT, Ctx, Refused, analysis, find_clip, labels, many, moment, num, text, thing, tool, yes
from boothsync.ai.steps import Own, gone
from boothsync.angles import camera_view, is_360
from boothsync.api import clips as clips_api, colour, export_features, jobs as jobs_api, projects, rooms, sync
from boothsync.api.edit_service import GenerateBody, LockOp, MergeNextOp, SetAimOp, SetCameraOp, SetLengthOp, SetMotionOp, SplitOp, UnlockOp
from boothsync.api.import_set import import_set
from boothsync.api.services import find_camera
from boothsync.edit import motion_presets
from boothsync.edit.effects import zoom_table
from boothsync.edit.looks import all_looks
from boothsync.media.log_curves import LOG_PROFILES
from boothsync.media.sphere import view_of
from boothsync.project.models import PART_KINDS, Aim, EffectSetting, View
from boothsync.room import find_room


@tool("create_project", "Make a project", "Makes a new, empty project. Next: look_in_folder, then import_media.",
      {"name": text("The project's name, as the user would write it."),
       "folder": text("The folder to put it in, a full path: the project gets a folder of its own name inside it. Leave out for BoothSync's own place.")}, ("name",))
def create_project(ctx: Ctx, name: str, folder: str | None = None) -> dict:
    p = projects.create_project(projects.NewProject(name=name, folder=folder), ctx.svc)
    return {"project_id": p.id, "name": p.name, "folder": str(ctx.svc.store.project_dir(p.id))}


@tool("open_project", "Open a project folder", "Puts a project folder that isn't in BoothSync's list back on it.",
      {"folder": text("The project folder's full path.")}, ("folder",))
def open_project(ctx: Ctx, folder: str) -> dict:
    p = projects.open_project(projects.OpenBody(folder=folder), ctx.svc, ctx.es)
    return {"project_id": p.id, "name": p.name}


@tool("look_in_folder", "See what a folder holds",
      "Sorts a folder of footage without adding anything: which file is the music, which files belong to which camera, room sound and track files. "
      "Tell the user what it found, then call import_media.", {"project_id": PROJECT, "folder": text("The folder's full path.")}, ("project_id", "folder"), reads=True)
def look_in_folder(ctx: Ctx, project_id: str, folder: str) -> dict:
    return projects.sort_set_folder(project_id, projects.FolderBody(path=folder), ctx.svc)


FILES = many("Full paths.", text("A file's full path."))


@tool("import_media", "Import files",
      "Adds files to a project. Give `folder` to add everything look_in_folder found (leave cameras out with `skip_cameras`), or name the files "
      "yourself: `music`, `cameras`, `room_sound`, `tracks`. The files stay where they are and are never changed. Syncing and the music "
      "analysis start by themselves: call wait next.",
      {"project_id": PROJECT, "folder": text("Add what this folder holds."), "skip_cameras": many("Cameras in the folder to leave out, by name.", text("A name.")),
       "music": text("The set's music: the recording from the mixer. A full path."),
       "cameras": many("One for each camera.", thing("A camera and its files.", {"name": text("The camera's name."), "camera_id": text("Or a camera that is there already."), "files": FILES}, ("files",))),
       "room_sound": FILES | {"description": "Sound recorded in the room. Full paths."}, "tracks": FILES | {"description": "The songs that were played, to name them. Full paths."}}, ("project_id",))
def import_media(ctx: Ctx, project_id: str, folder: str | None = None, skip_cameras: list[str] | None = None, music: str | None = None,
                 cameras: list[dict] | None = None, room_sound: list[str] | None = None, tracks: list[str] | None = None) -> dict:
    p = ctx.svc.load(project_id)
    if not any((folder, music, cameras, room_sound, tracks)):
        raise Refused("Give a folder, or the files to add.")
    cams, parts = [], None
    for c in cameras or []:
        if not c.get("name") and not c.get("camera_id"):
            raise Refused("Each camera needs a name, or the camera_id of one that is there.")
        cams.append({"label": c.get("name"), "camera_id": c.get("camera_id"), "files": c["files"]})
    if folder:
        plan = look_in_folder(ctx, project_id, folder)
        skip = {s.casefold() for s in skip_cameras or ()}
        cams += [{"label": c["label"], "files": c["files"]} for c in plan["cameras"] if c["include"] and c["label"].casefold() not in skip]
        if music is None and plan["master"] and p.master_audio is None:
            music, parts = plan["master"]["path"], plan["master"].get("parts")
        room_sound = room_sound or [f for r in plan["rooms"] for f in r["files"]]
        tracks = tracks or plan["tracks"]
    got = import_set(ctx.svc, project_id, music=music, music_parts=parts, cameras=cams, sounds=room_sound, tracks=tracks)
    return got | {"next": "Call wait until done, then project_status. undo_last_change doesn't take an import back: take_out does."}


@tool("sync_camera", "Sync a camera",
      "Lines a camera or a room sound up with the music. `again` works it out again, `accept` keeps a result BoothSync wasn't sure of (only after the user has watched it), `unaccept` takes that back, "
      "`move` shifts the picture by `seconds`.",
      {"project_id": PROJECT, "camera_id": text("The camera's or room sound's id."), "do": text("What to do.", "again", "accept", "unaccept", "move"),
       "seconds": num("For move: later is more than 0.", -600, 600)}, ("project_id", "camera_id", "do"))
def sync_camera(ctx: Ctx, project_id: str, camera_id: str, do: str, seconds: float | None = None) -> dict:
    p = ctx.svc.load(project_id)
    recs = (find_room(p, camera_id) or find_camera(p, camera_id)).recordings
    if do == "move" and not seconds:
        raise Refused("Say how many seconds to move it.")
    done = 0
    for r in recs:
        if do == "again":
            sync.resync_one(project_id, r.id, ctx.svc)
        elif do == "accept":
            if r.id not in p.sync or p.sync[r.id].status not in NEEDS_YOU:
                continue
            sync.accept(project_id, r.id, ctx.svc)
        elif do == "unaccept":
            sync.unaccept(project_id, r.id, ctx.svc)
        else:
            sync.nudge(project_id, r.id, sync.Nudge(delta_s=seconds), ctx.svc)
        done += 1
    return {"recordings_changed": done, "undo": "Not with undo_last_change. " + {"again": "", "accept": "Use unaccept.", "unaccept": "Use accept.", "move": "Move it back by as much."}[do]}


@tool("change_work", "Stop or repeat background work",
      "`stop` ends a piece of work that is running or waiting, `retry` does one that failed or was stopped again (ids from wait and project_status), "
      "and `analyze_again` listens to the music again: drops, songs and sections changed by hand stay. Videos being saved: stop_save and change_save_line.",
      {"project_id": PROJECT, "do": text("What.", "stop", "retry", "analyze_again"), "id": text("The work's id, for stop and retry.")}, ("project_id", "do"))
def change_work(ctx: Ctx, project_id: str, do: str, id: str | None = None) -> dict:
    ctx.svc.load(project_id)
    if do == "analyze_again":
        job = ctx.svc.reanalyze(project_id)
    else:
        if id not in {j.id for j in ctx.svc.jobs.list(project_id)}:
            raise Refused("There is no such work in this project. wait and project_status have the ids.")
        job = (jobs_api.cancel_job if do == "stop" else jobs_api.retry_job)(id, ctx.svc)
    return {"work": jobs_said(ctx, project_id, [job])[0], "undo": "Not with undo_last_change.", **({} if do == "stop" else {"next": "Call wait."})}


@tool("ask_user_to_check_drops", "Pause for the drops",
      "Call this once the music is analyzed, before any cuts. Then STOP and ask the user to check the drops in BoothSync and to tell you when they are done. "
      "Cuts, motion and clips are all built on the drops.", {"project_id": PROJECT}, ("project_id",), reads=True)
def ask_user_to_check_drops(ctx: Ctx, project_id: str) -> dict:
    drops = drops_said(analysis(ctx, project_id).a)
    ctx.app.state.ai_drops[project_id] = [d["t"] for d in drops]
    return {"stop": True, "drops": len(drops), "to_check": sum(not d["checked"] for d in drops),
            "say_to_the_user": "Open the project in BoothSync, go to Drops, and check each one: keep it, move it, remove it or add what is missing. Tell me when you are done.",
            "then": "Wait for the user's answer. After it, call drops_check_result."}


@tool("drops_check_result", "See what the user did with the drops",
      "After the user says they checked the drops: which they added, moved or removed since ask_user_to_check_drops, and how many are still unchecked. "
      "If some are unchecked, ask the user whether to go on.", {"project_id": PROJECT}, ("project_id",), reads=True)
def drops_check_result(ctx: Ctx, project_id: str) -> dict:
    drops = drops_said(analysis(ctx, project_id).a)
    now, was = [d["t"] for d in drops], ctx.app.state.ai_drops.get(project_id)
    out = {"drops": drops, "unchecked": sum(not d["checked"] for d in drops)}
    if was is None:
        return out | {"changed": None, "note": "ask_user_to_check_drops wasn't called since BoothSync opened, so what changed isn't known."}
    new, gone = [t for t in now if t not in was], [t for t in was if t not in now]
    return out | {"changed": bool(new or gone), "new_or_moved_to": new, "removed_or_moved_from": gone}


# -- cuts ----------------------------------------------------------------------------


def _where(ctx: Ctx, pid: str, clip_id: str | None) -> str:
    if clip_id is None:
        return "the full set"
    find_clip(ctx.svc.load(pid), clip_id)
    return next(f"“{v['name']}”" for v in clips_api.get_clips(pid, ctx.svc, ctx.es)["clips"] if v["id"] == clip_id)


@tool("make_cuts", "Make the cuts",
      "Cuts the full set or one clip to the music. Without cuts yet it makes them; `again` makes different ones (locked cuts stay); with `start` and `end` only that part. "
      "For a clip, `from_set` starts from the set's cuts, and leaving it out gives the clip new cuts of its own. Not before the user checked the drops.",
      {"project_id": PROJECT, "clip_id": CLIP, "again": yes("Different cuts."), "start": moment("Only from this time (seconds on the set)."),
       "end": moment("Only to this time."), "from_set": yes("For a clip: copy the set's cuts.")}, ("project_id",))
def make_cuts(ctx: Ctx, project_id: str, clip_id: str | None = None, again: bool = False, start: float | None = None, end: float | None = None, from_set: bool = False) -> dict:
    where = _where(ctx, project_id, clip_id)
    if (start is None) != (end is None):
        raise Refused("Give both start and end, or neither.")
    reroll = {"start": start, "end": end} if start is not None else "all" if again else None
    body = GenerateBody.model_validate({"reroll": reroll, "copy": from_set, "keep_seed": not again})
    ctx.steps.change(project_id, f"AI: cuts of {where}", lambda: ctx.es.generate(project_id, body, clip_id))
    return cuts_said(ctx, project_id, clip_id)


def _here(items: list, t: float):
    return next((x for x in items if x.start <= t < x.end), None)


def _cut_every(ctx: Ctx, pid: str, clip_id: str | None, asked: list[dict]) -> dict:
    """The settings of section types, songs and sections with those rates in, whole: saving replaces each list."""
    now = ctx.es.view(pid, clip_id)["settings"]
    kinds = {k: dict(v) for k, v in now["kind_overrides"].items()}
    lists = {"song_at": ("song_overrides", [dict(x) for x in now["song_overrides"]]), "section_at": ("part_overrides", [dict(x) for x in now["part_overrides"]])}
    for x in asked:
        where = [k for k in ("section_type", "song_at", "section_at") if x.get(k) is not None]
        if len(where) != 1:
            raise Refused("cut_every: give one of section_type, song_at and section_at.")
        rate = None if x["beats"] == "automatic" else int(x["beats"])
        to = x.get("speed_up_to")
        if to is not None and (x.get("section_type") != "build" or rate is None):
            raise Refused("speed_up_to is only for section_type build, with beats.")
        if where[0] == "section_type":
            kinds[x["section_type"]] = kinds.get(x["section_type"], {}) | ({"rate": None, "ramp": [rate, int(to)]} if to else {"rate": rate, "ramp": None})
            continue
        a, t = analysis(ctx, pid).a, x[where[0]]
        spans = a.songs if where[0] == "song_at" else a.parts
        span = _here(spans, t)
        if span is None:
            raise Refused(f"There is no {'song' if where[0] == 'song_at' else 'section'} at {ctx.sec(t, 3):g}.")
        have = lists[where[0]][1]
        had = next((o for o in have if _here(spans, o["t"]) is span), None)
        if had is None:
            have.append({"t": round((span.start + span.end) / 2, 3), "rate": rate})
        else:
            had["rate"] = rate
    return {"kind_overrides": kinds} | {key: [o for o in have if o.get("rate") is not None or o.get("ratios")] for key, have in lists.values()}


@tool("set_cut_settings", "Change how it cuts",
      "How the full set or a clip is cut: a look from list_choices, or single settings on top of it. Existing cuts are made again, locked ones stay. "
      "A clip keeps settings of its own from then on.",
      {"project_id": PROJECT, "clip_id": CLIP, "look": text("A cut look's id."), "pace": text("How fast it cuts.", "calmer", "normal", "faster"),
       "favor": text("Which cameras it favors.", "club", "crowd", "dj", "even"), "drops_open_on_dj": yes("Each drop starts on the DJ."),
       "strobe": yes("The bar before a drop flips between two cameras."), "follow_energy": yes("Busier music gets shorter cuts."),
       "camera_rules": yes("Crowd only while it moves, crowd cuts kept short, and a wide one every few close ones."),
       "cut_every": many("Cut about every so many beats, for one type of section, one song or one section. It wins over the look; pace still speeds a type's or a song's up or down.", thing("Give one of section_type, song_at and section_at.", {
           "section_type": text("Every section of this type.", *PART_KINDS), "song_at": moment("The song at this time (seconds on the set)."), "section_at": moment("The section at this time."),
           "beats": text("How many beats. automatic goes back to what the look does.", "2", "4", "8", "16", "32", "automatic"),
           "speed_up_to": text("Builds only: start at `beats` and get faster to this many by the end.", "2", "4", "8", "16", "32")}, ("beats",))),
       "camera_shares": many("How much each camera is on screen.", thing("A camera's share.", {"camera_id": text("Its id."), "percent": num("0 to 100.", 0, 100, whole=True)}, ("camera_id", "percent")))}, ("project_id",))
def set_cut_settings(ctx: Ctx, project_id: str, clip_id: str | None = None, look: str | None = None, pace: str | None = None, favor: str | None = None,
                     drops_open_on_dj: bool | None = None, strobe: bool | None = None, follow_energy: bool | None = None, camera_shares: list[dict] | None = None,
                     camera_rules: bool | None = None, cut_every: list[dict] | None = None) -> dict:
    where, change = _where(ctx, project_id, clip_id), {}
    if look is not None:
        found = next((x for x in all_looks() if x.id == look), None)
        if found is None:
            raise Refused("No such look. list_choices has the ids.")
        change |= found.settings.model_dump(mode="json")
    if pace is not None:
        change["energy"] = {"calmer": 0.5, "normal": 1, "faster": 2}[pace]
    change |= {k: v for k, v in {"plan": favor, "hero_drops": drops_open_on_dj, "strobe": strobe, "pace_from_energy": follow_energy, "role_rules": camera_rules}.items() if v is not None}
    if camera_shares is not None:
        have = labels(ctx.svc.load(project_id))
        if unknown := [x["camera_id"] for x in camera_shares if x["camera_id"] not in have]:
            raise Refused(f"No such camera: {', '.join(unknown)}.")
        change["ratios"] = {x["camera_id"]: int(x["percent"]) for x in camera_shares}
    if cut_every:
        change |= _cut_every(ctx, project_id, clip_id, cut_every)
    if not change:
        raise Refused("Say what to change.")
    ctx.steps.change(project_id, f"AI: cut settings of {where}", lambda: ctx.es.patch_settings(project_id, change, clip_id))
    return cuts_said(ctx, project_id, clip_id)


@tool("change_cuts", "Change single cuts",
      "Changes cuts by hand, in order: `camera` puts another camera on the cut at `t`, `split` cuts at `t`, `join` joins the cut at `t` with the next, "
      "`length` makes it `beats` beats long, `lock` and `unlock` keep the cuts from `start` to `end` as they are when cuts are made again. "
      "Two cuts in a row on the same camera become one, and a cut changed by hand is locked: `now` in the answer says which.",
      {"project_id": PROJECT, "clip_id": CLIP, "changes": many("The changes.", thing("One change.", {
          "do": text("What.", "camera", "split", "join", "length", "lock", "unlock"), "t": moment("A time in the cut, seconds on the set."), "camera_id": text("For camera."),
          "beats": num("For length.", 1, 512, whole=True), "start": moment("For lock and unlock."), "end": moment("For lock and unlock.")}, ("do",)))}, ("project_id", "changes"))
def change_cuts(ctx: Ctx, project_id: str, changes: list[dict], clip_id: str | None = None) -> dict:
    where = _where(ctx, project_id, clip_id)
    kinds = {"camera": (SetCameraOp, "set_camera", ("t", "camera_id")), "split": (SplitOp, "split", ("t",)), "join": (MergeNextOp, "merge_next", ("t",)),
             "length": (SetLengthOp, "set_length", ("t", "beats")), "lock": (LockOp, "lock", ("start", "end")), "unlock": (UnlockOp, "unlock", ("start", "end"))}
    ops = []
    for i, x in enumerate(changes):
        op, name, needs = kinds[x["do"]]
        if missing := [n for n in needs if x.get(n) is None]:
            raise Refused(f"changes[{i}]: {x['do']} needs {', '.join(missing)}.")
        ops.append(op.model_validate({"op": name, **{n: x[n] for n in needs}}))
    if not ops:
        raise Refused("Say what to change.")
    before = _whole(ctx, project_id, clip_id)
    ctx.steps.change(project_id, f"AI: {len(ops)} cut{'' if len(ops) == 1 else 's'} in {where}", lambda: ctx.es.patch_shots(project_id, ops, clip_id))
    return cuts_said(ctx, project_id, clip_id) | {"now": _what_became(ctx, project_id, changes, before, _whole(ctx, project_id, clip_id))}


def _whole(ctx: Ctx, pid: str, clip_id: str | None) -> list[dict]:
    """The cuts as they are seen: one that goes on in another file of the camera is one."""
    out: list[dict] = []
    for s in (ctx.es.view(pid, clip_id)["edit"] or {}).get("shots", []):
        if s["cut"] == "continue" and out:
            out[-1] |= {"end": s["end"], "locked": out[-1]["locked"] or s["locked"]}
        else:
            out.append({k: s[k] for k in ("start", "end", "camera_id", "locked")})
    return out


def _what_became(ctx: Ctx, pid: str, changes: list[dict], before: list[dict], after: list[dict]) -> list[dict]:
    """For each cut that was changed: what it is now, whether it was joined to its neighbor, and whether it was locked by it."""
    names, out = labels(ctx.svc.load(pid)), []

    def at_time(cuts: list[dict], t: float) -> int | None:
        return next((i for i, c in enumerate(cuts) if c["start"] - 1e-6 <= t < c["end"] - 1e-6), None)

    for x in changes:
        if x["do"] in ("lock", "unlock"):
            continue
        i, was = at_time(after, x["t"]), at_time(before, x["t"])
        if i is None:
            continue
        cut = after[i]
        said = {"t": x["t"], "start": round(cut["start"], 3), "end": round(cut["end"], 3), "camera": names.get(cut["camera_id"]), "locked": cut["locked"]}
        if x["do"] == "camera" and was is not None:
            beside = [before[n] for n in (was - 1, was + 1) if 0 <= n < len(before)]
            if any(n["camera_id"] == cut["camera_id"] and cut["start"] - 1e-6 <= n["start"] and n["end"] <= cut["end"] + 1e-6 for n in beside):
                said["joined"] = "It was joined to the cut beside it, which has the same camera."
        if cut["locked"] and was is not None and not before[was]["locked"]:
            said["locked_by_this"] = "It is locked now: make_cuts leaves it as it is until you unlock it."
        out.append(said)
    return out


def _numbers() -> dict[str, dict]:
    """Every number of Motion, as the Motion panel has it."""
    out: dict[str, dict] = {"zoom_percent": num("How far every cut zooms, the same in every section.", 0, 30)}
    for f in motion_presets.FIELDS:
        key = f["key"]
        if key == "zoom_pct":
            continue
        if f["type"] == "number":
            out[key] = num(f"{f['label']}, {f['unit']}.", f["min"], f["max"], whole=f["step"] == 1)
        elif f["type"] == "choices":
            out[key] = many(f"{f['label']} these section types.", text("A type.", *(str(o["value"]) for o in f["options"])))
        else:
            out[key] = text(f"{f['label']}.", *("center" if o["value"] == "centre" else str(o["value"]) for o in f["options"]))
    return out


def _with_numbers(setting: dict, numbers: dict) -> dict:
    params = dict(setting.get("params") or {})
    for k, v in numbers.items():
        if v is None:
            continue
        if k == "zoom_percent":
            params.pop("zoom", None)
            params["zoom_pct"] = v
        else:
            params[k] = int(v) if k == "pulse_every" else "centre" if v == "center" else v
    return setting | {"params": params}


def _with_intensity(setting: dict, intensity: int) -> dict:
    """The setting's own zooms made bigger or smaller, saved as the panel's Zoom sliders save them. 50 is a preset as it is made."""
    params, was = dict(setting.get("params") or {}), setting["intensity"]

    def to(v: float) -> float:
        return min(30.0, round(v * intensity / was * 2) / 2)

    if params.get("zoom") is not None:
        params["zoom"] = {k: to(v) for k, v in params["zoom"].items()} if was else zoom_table(intensity)
    elif params.get("zoom_pct") is not None and was:
        params["zoom_pct"] = to(params["zoom_pct"])
    return setting | {"intensity": intensity, "params": params or None}


@tool("set_motion", "Set the motion",
      "The zooms and moves on the picture of the full set or one clip: a preset from list_choices, on or off, how much, and single `numbers` on top. It never changes the cuts. "
      "Without a level it is for all of it; or give one of section_type, song_at, section_at and cut_at, and `same_as_rest` to take that level's own motion off again. "
      "The app's panel says Custom once the zooms or numbers aren't a preset's own. `held_still` in the answer lists cameras that get no motion, and why. A clip keeps Motion of its own from then on.",
      {"project_id": PROJECT, "clip_id": CLIP, "preset": text("A motion preset's id."), "on": yes("Motion on or off."),
       "intensity": num("How far it zooms: 50 is the preset as it is made, 100 twice as far, 25 half.", 0, 100, whole=True),
       "keep_sharp": yes("Never zoom a camera past its own pixels. Off, a camera without spare pixels zooms too, and gets softer. For the whole set or clip."),
       "numbers": thing("Single numbers. Only what you give changes.", _numbers()),
       "section_type": text("Only sections of this type.", *PART_KINDS), "song_at": moment("Only the song at this time (seconds on the set)."),
       "section_at": moment("Only the section at this time."), "cut_at": moment("Only the cut at this time. It is locked."),
       "same_as_rest": yes("Take the level's own motion off.")}, ("project_id",))
def set_motion(ctx: Ctx, project_id: str, clip_id: str | None = None, preset: str | None = None, on: bool | None = None, intensity: int | None = None,
               keep_sharp: bool | None = None, numbers: dict | None = None, section_type: str | None = None, song_at: float | None = None,
               section_at: float | None = None, cut_at: float | None = None, same_as_rest: bool = False) -> dict:
    where = _where(ctx, project_id, clip_id)
    level = {k: v for k, v in {"section_type": section_type, "song_at": song_at, "section_at": section_at, "cut_at": cut_at}.items() if v is not None}
    moves = preset is not None or on is not None or intensity is not None or bool(numbers)
    if len(level) > 1:
        raise Refused("Give one of section_type, song_at, section_at and cut_at, or none.")
    if same_as_rest and (not level or moves):
        raise Refused("same_as_rest needs a level, and nothing else to change.")
    if not moves and keep_sharp is None and not same_as_rest:
        raise Refused("Say what to change.")
    found = motion_presets.find(preset) if preset is not None else None
    if preset is not None and found is None:
        raise Refused("No such preset. list_choices has the ids.")

    def made(had: dict) -> dict:
        new = found.setting.model_dump(mode="json") if found is not None else dict(had)
        if on is not None:
            new["on"] = on
        if intensity is not None:
            new = _with_intensity(new, int(intensity))
        return _with_numbers(new, numbers) if numbers else new

    def change() -> None:
        if keep_sharp is not None:
            ctx.es.patch_effects(project_id, {"keep_sharp": keep_sharp}, clip_id)
        if not moves and not same_as_rest:
            return
        now = ctx.es.view(project_id, clip_id)["effects"]
        if level:
            _motion_on(ctx, project_id, clip_id, level, now, None if same_as_rest else made)
            return
        if preset is not None:
            ctx.es.apply_preset(project_id, {"preset_id": preset}, clip_id)
        if on is not None or intensity is not None or numbers:
            ctx.es.patch_effects(project_id, {"motion": made(now["motion"])}, clip_id)

    ctx.steps.change(project_id, f"AI: motion of {where}", change)
    return cuts_said(ctx, project_id, clip_id)


def _motion_on(ctx: Ctx, pid: str, clip_id: str | None, level: dict, fx: dict, made) -> None:
    """Motion of its own for one level; `made` None takes it off."""
    if (kind := level.get("section_type")) is not None:
        kinds = {k: v for k, v in fx["kinds"].items() if k != kind}
        ctx.es.patch_effects(pid, {"kinds": kinds if made is None else kinds | {kind: made(fx["kinds"].get(kind) or fx["motion"])}}, clip_id)
        return
    if (t := level.get("cut_at")) is not None:
        shots = (ctx.es.view(pid, clip_id)["edit"] or {}).get("shots", [])
        shot = next((s for s in shots if s["start"] - 1e-6 <= t < s["end"] - 1e-6), None)
        if shot is None:
            raise Refused("There's no cut there.")
        new = None if made is None else EffectSetting.model_validate(made(shot.get("motion") or fx["motion"]))
        ctx.es.patch_shots(pid, [SetMotionOp(op="set_motion", t=t, motion=new)], clip_id)
        return
    song = "song_at" in level
    t, a = next(iter(level.values())), analysis(ctx, pid).a
    spans, key = (a.songs, "songs") if song else (a.parts, "parts")
    span = _here(spans, t)
    if span is None:
        raise Refused(f"There is no {'song' if song else 'section'} at {ctx.sec(t, 3):g}.")
    had = next((x for x in fx[key] if _here(spans, x["t"]) is span), None)
    rest = [x for x in fx[key] if x is not had]
    if made is not None:
        own = had and (had["motion"] if song else had["effects"].get("motion"))
        new: Any = made(own or fx["motion"])
        rest.append({"t": had["t"] if had else round((span.start + span.end) / 2, 3)} | ({"motion": new} if song else {"effects": {"motion": new}}))
    ctx.es.patch_effects(pid, {key: rest}, clip_id)


@tool("set_camera", "Change a camera or a room sound",
      "A camera's name, what it films (`role`: wide, decks, dj_face, crowd, booth, behind_dj, other, or a word of the user's), its mount, how much Motion it takes, and whether the full set uses it. "
      "Roles decide which camera the cuts pick: look with see_cameras and set them before make_cuts. "
      "A room sound's id works too, for its name, its distance and which of its tracks or channels are heard (it is synced again then, and undo doesn't take that back).",
      {"project_id": PROJECT, "camera_id": text("The camera's id, or a room sound's."), "name": text("Its name."), "role": text("What it films."),
       "mount": text("How it is held.", "fixed", "mobile", "gimbal"), "motion_percent": num("0 (none) to 100 (all).", 0, 100, whole=True), "in_full_set": yes("Used in the full set."),
       "meters_from_speakers": num("How far its microphone was from the speakers: its sound is moved to match. A room sound: up to 80.", 0, 200),
       "heard_tracks": many("A room sound with several tracks: the names of those that are heard.", text("From project_status.")), "heard_channels": num("A room sound with several channels: the `first` of the pair that is heard.", 0, 63, whole=True)},
      ("project_id", "camera_id"))
def set_camera(ctx: Ctx, project_id: str, camera_id: str, name: str | None = None, role: str | None = None, mount: str | None = None,
               motion_percent: int | None = None, in_full_set: bool | None = None, meters_from_speakers: float | None = None,
               heard_tracks: list[str] | None = None, heard_channels: int | None = None) -> dict:
    p = ctx.svc.load(project_id)

    def now() -> dict:
        return next(c for c in project_status(ctx, project_id)["cameras"] if c["id"] == camera_id)

    room = find_room(p, camera_id)
    if room is not None:
        if any(x is not None for x in (role, mount, motion_percent, in_full_set)):
            raise Refused("That is a room sound: it has a name and meters_from_speakers, and no picture.")
        given = {k: v for k, v in {"label": name, "mic_distance_m": meters_from_speakers, "audio_pair": None if heard_channels is None else int(heard_channels)}.items() if v is not None}
        if heard_tracks is not None:
            if unknown := set(heard_tracks) - {x.name for r in room.recordings for x in r.tracks}:
                raise Refused(f"It has no such track: {', '.join(sorted(unknown))}. project_status has their names.")
            given["tracks"] = [{"rec": r.id, "on": on, "chosen": True} for r in room.recordings if (on := [x.name for x in r.tracks if x.name in heard_tracks])]
        if not given:
            raise Refused("Say what to change.")
        ctx.steps.change(project_id, f"AI: {room.label}", lambda: rooms.patch_room(project_id, camera_id, rooms.RoomPatch.model_validate(given), ctx.svc))
        return now()
    if heard_tracks is not None or heard_channels is not None:
        raise Refused("heard_tracks and heard_channels are for a room sound.")
    was = find_camera(p, camera_id).label
    given = {"label": name, "role": role, "motion": mount, "motion_pct": motion_percent, "full_set": in_full_set}
    body = projects.CameraPatch.model_validate({k: v for k, v in given.items() if v is not None})
    if not body.model_fields_set and meters_from_speakers is None:
        raise Refused("Say what to change.")

    def change() -> None:
        if body.model_fields_set:
            projects.patch_camera(project_id, camera_id, body, ctx.svc)
        if meters_from_speakers is not None:
            export_features.patch_camera_mic(project_id, camera_id, {"mic_distance_m": meters_from_speakers}, ctx.svc)

    ctx.steps.change(project_id, f"AI: {was}", change)
    return now()


@tool("aim_angle", "Aim an angle of a 360 camera",
      "A 360 camera films all the way round; each of its angles is a camera of its own that shows one direction (`looks` in project_status). This turns an angle, or with `new` adds another one (up to 8 for a camera). "
      "With `follow` it turns with the DJ (BoothSync first looks for them, which takes a while). Look with see_cameras before and after. Leave out what stays as it is.",
      {"project_id": PROJECT, "camera_id": text("The angle's id; with `new`, any angle of the 360 camera."), "right": num("Degrees to the right of where the camera's front is; less than 0 is left, 180 is behind.", -180, 180),
       "up": num("Degrees up; less than 0 is down.", -90, 90), "wide": num("How much it takes in, in degrees: 45 close, 70 medium, 95 wide, 120 extra wide.", 30, 130),
       "follow": yes("true: turn with the DJ. false: hold still."), "new": yes("Add an angle in place of turning this one."), "name": text("The new angle's name.")}, ("project_id", "camera_id"))
def aim_angle(ctx: Ctx, project_id: str, camera_id: str, right: float | None = None, up: float | None = None, wide: float | None = None, follow: bool | None = None, new: bool = False, name: str | None = None) -> dict:
    cam = find_camera(ctx.svc.load(project_id), camera_id)
    was = view_of(cam.recordings[0]) if cam.recordings else None
    if was is None:
        raise Refused("That is not a 360 camera: it can't be aimed.")
    given = {k: v for k, v in {"yaw": right, "pitch": up, "fov": wide}.items() if v is not None}
    if name is not None and not new:
        raise Refused("set_camera changes the name of an angle that is there.")
    if new:
        cam = projects.add_angle(project_id, camera_id, projects.AngleBody(label=name, view=View(**given) if given else None), ctx.svc)
        if follow:
            ctx.svc.aim(project_id, cam.id, camera_view(cam), True)
        out: list = []

        def undo() -> None:
            out[:] = [projects.delete_camera(project_id, cam.id, ctx.svc)["removed"]]

        ctx.steps.add(project_id, f"AI: add {cam.label}", Own(undo, lambda: ctx.svc.put_back(project_id, out) and None))
    else:
        if not given and follow is None:
            raise Refused("Say where to aim it.")
        to = was.model_copy(update=given)
        now_follows = cam.follow if follow is None else follow
        ctx.svc.aim(project_id, camera_id, to, now_follows)

        def turn(there: tuple[View, bool], back: tuple[View, bool]) -> None:
            c = find_camera(ctx.svc.load(project_id), camera_id)
            if (camera_view(c), c.follow) != there:
                raise gone(f"{cam.label} was aimed again since, so it stays.")
            ctx.svc.aim(project_id, camera_id, *back)

        ctx.steps.add(project_id, f"AI: aim {cam.label}", Own(lambda: turn((to, now_follows), (was, cam.follow)), lambda: turn((was, cam.follow), (to, now_follows))))
    return next(c for c in project_status(ctx, project_id)["cameras"] if c["id"] == cam.id)


_LOOK = {"right": num("Degrees to the right of the camera's front; less than 0 is left, 180 is behind.", -180, 180), "up": num("Degrees up; less than 0 is down.", -90, 90),
         "wide": num("How much it takes in, in degrees: 45 close, 70 medium, 95 wide, 120 extra wide.", 30, 130)}


@tool("aim_cut", "Aim one cut of a 360 camera",
      "Turns one cut away from how its angle is aimed (the cut is locked). `hold` keeps still, `follow` turns with the DJ, `move` goes from where it looks to `to` over the cut. "
      "What is left out stays as it is. `whole_clip`: every cut of that angle in the clip. Look with see_finished_frame.",
      {"project_id": PROJECT, "clip_id": CLIP | {"description": "The clip the cut is in; leave out for the full set."}, "cut_at": moment("A time inside the cut (seconds on the set)."),
       "camera": text("How.", "hold", "follow", "move"), **_LOOK, "to": thing("For move: where it ends.", _LOOK),
       "whole_clip": yes("Every cut of this angle in the clip."), "same_as_angle": yes("Take the cut's own aim off again.")}, ("project_id", "cut_at"))
def aim_cut(ctx: Ctx, project_id: str, cut_at: float, clip_id: str | None = None, camera: str | None = None, right: float | None = None, up: float | None = None, wide: float | None = None,
            to: dict | None = None, whole_clip: bool = False, same_as_angle: bool = False) -> dict:
    p = ctx.svc.load(project_id)
    if clip_id is not None:
        find_clip(p, clip_id)
    elif whole_clip:
        raise Refused("whole_clip needs clip_id.")

    def cut() -> dict | None:
        return next((s for s in (ctx.es.view(project_id, clip_id)["edit"] or {}).get("shots", []) if s["start"] - 1e-6 <= cut_at < s["end"] - 1e-6), None)

    shot = cut()
    if shot is None:
        raise Refused("There's no cut there." if clip_id is None else "There's no cut there in the clip's own cuts. A clip that shares the set's cuts needs make_cuts first.")
    cam = next((c for c in p.cameras if c.id == shot["camera_id"]), None)
    if cam is None or not is_360(cam):
        raise Refused("That cut is not a 360 camera's.")
    given = {k: v for k, v in {"yaw": right, "pitch": up, "fov": wide}.items() if v is not None}
    if same_as_angle and (camera or given or to):
        raise Refused("same_as_angle goes alone.")
    aim = None
    if not same_as_angle:
        was = Aim.model_validate(shot["aim"]) if shot.get("aim") else Aim(mode="follow" if cam.follow else "hold", view=camera_view(cam))
        mode = camera or ("move" if to else was.mode)
        if to and mode != "move":
            raise Refused("`to` is for move.")
        if not (camera or given or to):
            raise Refused("Say how to aim it.")
        view = was.view.model_copy(update=given)
        end = (was.end or view).model_copy(update={k: to[n] for n, k in (("right", "yaw"), ("up", "pitch"), ("wide", "fov")) if n in (to or {})}) if mode == "move" else None
        aim = Aim(mode=mode, view=view, end=end)
    ctx.steps.change(project_id, "AI: aim a cut", lambda: ctx.es.patch_shots(project_id, [SetAimOp(op="set_aim", t=cut_at, aim=aim, all=whole_clip)], clip_id))
    mine = (cut() or {}).get("aim")
    looking = any(j.kind == "follow" and j.status in ("queued", "running") for j in ctx.svc.jobs.list(project_id))
    return {"aim": aim_said(mine) if mine else "same as its angle", **({"looking_for_the_dj": True, "next": "Call wait."} if looking and aim is not None and aim.mode == "follow" else {})}


@tool("set_how_filmed", "Say how a camera was filmed",
      "The color a camera filmed in (a log curve, HDR or normal), when its files don't say. Ask the user: a wrong one spoils all its color. "
      "Its previews are made again. `auto` goes back to what the files say.",
      {"project_id": PROJECT, "camera_id": text("The camera's id."), "filmed": text("How.", "auto", "standard", "graded", "hdr_hlg", "hdr_pq", *sorted(LOG_PROFILES))}, ("project_id", "camera_id", "filmed"))
def set_how_filmed(ctx: Ctx, project_id: str, camera_id: str, filmed: str) -> dict:
    was = next((c for c in project_status(ctx, project_id)["cameras"] if c["id"] == camera_id), None)
    colour.set_camera(project_id, camera_id, {"profile": None if filmed == "auto" else filmed}, ctx.es, ctx.svc)
    return {"was": was and was.get("how_filmed"), "now": next(c for c in project_status(ctx, project_id)["cameras"] if c["id"] == camera_id)["how_filmed"],
            "undo": "Not with undo_last_change: set it back to what it was.", "next": "Call wait: its preview may be made again."}


@tool("undo_last_change", "Undo your last change",
      "Takes back the last thing you changed in the project (drops, songs, sections, cuts, motion, color, clips, export settings, a camera's settings, "
      "the project's name, something taken out). Call it again for the one before. Not for imports, sync, how a camera was filmed, or saved files.", {"project_id": PROJECT}, ("project_id",))
def undo_last_change(ctx: Ctx, project_id: str) -> dict:
    ctx.svc.load(project_id)
    step = ctx.steps.last(project_id)
    if step is None:
        raise Refused("There is nothing of yours to undo.")
    return {"undone": ctx.steps.move(project_id, step.n, undo=True)["label"]}
