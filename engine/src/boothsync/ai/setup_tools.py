"""The tools that make a set: a project, its files, sync, the pause for the drops, cuts and Motion."""
from __future__ import annotations

from boothsync.ai.read_tools import NEEDS_YOU, cuts_said, drops_said, project_status
from boothsync.ai.toolbox import CLIP, PROJECT, Ctx, Refused, analysis, find_clip, labels, many, num, text, thing, tool, yes
from boothsync.api import clips as clips_api, colour, projects, sync
from boothsync.api.edit_service import GenerateBody, LockOp, MergeNextOp, SetCameraOp, SetLengthOp, SplitOp, UnlockOp
from boothsync.api.import_set import import_set
from boothsync.api.services import find_camera
from boothsync.edit.looks import all_looks
from boothsync.media.log_curves import LOG_PROFILES


@tool("create_project", "Make a project", "Makes a new, empty project. Next: look_in_folder, then import_media.",
      {"name": text("The project's name, as the user would write it."),
       "folder": text("Where to keep it: a new folder's full path. Leave out for BoothSync's own place.")}, ("name",))
def create_project(ctx: Ctx, name: str, folder: str | None = None) -> dict:
    p = projects.create_project(projects.NewProject(name=name, folder=folder), ctx.svc)
    return {"project_id": p.id, "name": p.name, "folder": str(ctx.svc.store.project_dir(p.id))}


@tool("open_project", "Open a project folder", "Puts a project folder that isn't in BoothSync's list back on it.",
      {"folder": text("The project folder's full path.")}, ("folder",))
def open_project(ctx: Ctx, folder: str) -> dict:
    p = projects.open_project(projects.OpenBody(folder=folder), ctx.svc)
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
    cams = []
    for c in cameras or []:
        if not c.get("name") and not c.get("camera_id"):
            raise Refused("Each camera needs a name, or the camera_id of one that is there.")
        cams.append({"label": c.get("name"), "camera_id": c.get("camera_id"), "files": c["files"]})
    if folder:
        plan = look_in_folder(ctx, project_id, folder)
        skip = {s.casefold() for s in skip_cameras or ()}
        cams += [{"label": c["label"], "files": c["files"]} for c in plan["cameras"] if c["include"] and c["label"].casefold() not in skip]
        music = music or (plan["master"]["path"] if plan["master"] and p.master_audio is None else None)
        room_sound = room_sound or [f for r in plan["rooms"] for f in r["files"]]
        tracks = tracks or plan["tracks"]
    got = import_set(ctx.svc, project_id, music=music, cameras=cams, sounds=room_sound, tracks=tracks)
    return got | {"next": "Call wait until done, then project_status. undo_last_change doesn't take an import back: the user removes it on the Import screen."}


@tool("sync_camera", "Sync a camera",
      "Lines a camera up with the music. `again` works it out again, `accept` keeps a result BoothSync wasn't sure of (only after the user has watched it), "
      "`move` shifts the picture by `seconds`.",
      {"project_id": PROJECT, "camera_id": text("The camera's id."), "do": text("What to do.", "again", "accept", "move"),
       "seconds": num("For move: later is more than 0.", -600, 600)}, ("project_id", "camera_id", "do"))
def sync_camera(ctx: Ctx, project_id: str, camera_id: str, do: str, seconds: float | None = None) -> dict:
    p = ctx.svc.load(project_id)
    recs = find_camera(p, camera_id).recordings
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
        else:
            sync.nudge(project_id, r.id, sync.Nudge(delta_s=seconds), ctx.svc)
        done += 1
    return {"recordings_changed": done, "undo": "Not with undo_last_change. " + {"again": "", "accept": "The user can on the Sync screen.", "move": "Move it back by as much."}[do]}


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
      {"project_id": PROJECT, "clip_id": CLIP, "again": yes("Different cuts."), "start": num("Only from this time (seconds on the set).", 0),
       "end": num("Only to this time.", 0), "from_set": yes("For a clip: copy the set's cuts.")}, ("project_id",))
def make_cuts(ctx: Ctx, project_id: str, clip_id: str | None = None, again: bool = False, start: float | None = None, end: float | None = None, from_set: bool = False) -> dict:
    where = _where(ctx, project_id, clip_id)
    if (start is None) != (end is None):
        raise Refused("Give both start and end, or neither.")
    reroll = {"start": start, "end": end} if start is not None else "all" if again else None
    body = GenerateBody.model_validate({"reroll": reroll, "copy": from_set, "keep_seed": not again})
    ctx.steps.change(project_id, f"AI: cuts of {where}", lambda: ctx.es.generate(project_id, body, clip_id))
    return cuts_said(ctx, project_id, clip_id)


@tool("set_cut_settings", "Change how it cuts",
      "How the full set or a clip is cut: a look from list_choices, or single settings on top of it. Existing cuts are made again, locked ones stay. "
      "A clip keeps settings of its own from then on.",
      {"project_id": PROJECT, "clip_id": CLIP, "look": text("A cut look's id."), "pace": text("How fast it cuts.", "calmer", "normal", "faster"),
       "favor": text("Which cameras it favors.", "club", "crowd", "dj", "even"), "drops_open_on_dj": yes("Each drop starts on the DJ."),
       "strobe": yes("The bar before a drop flips between two cameras."), "follow_energy": yes("Busier music gets shorter cuts."),
       "camera_shares": many("How much each camera is on screen.", thing("A camera's share.", {"camera_id": text("Its id."), "percent": num("0 to 100.", 0, 100, whole=True)}, ("camera_id", "percent")))}, ("project_id",))
def set_cut_settings(ctx: Ctx, project_id: str, clip_id: str | None = None, look: str | None = None, pace: str | None = None, favor: str | None = None,
                     drops_open_on_dj: bool | None = None, strobe: bool | None = None, follow_energy: bool | None = None, camera_shares: list[dict] | None = None) -> dict:
    where, change = _where(ctx, project_id, clip_id), {}
    if look is not None:
        found = next((x for x in all_looks() if x.id == look), None)
        if found is None:
            raise Refused("No such look. list_choices has the ids.")
        change |= found.settings.model_dump(mode="json")
    if pace is not None:
        change["energy"] = {"calmer": 0.5, "normal": 1, "faster": 2}[pace]
    change |= {k: v for k, v in {"plan": favor, "hero_drops": drops_open_on_dj, "strobe": strobe, "pace_from_energy": follow_energy}.items() if v is not None}
    if camera_shares is not None:
        have = labels(ctx.svc.load(project_id))
        if unknown := [x["camera_id"] for x in camera_shares if x["camera_id"] not in have]:
            raise Refused(f"No such camera: {', '.join(unknown)}.")
        change["ratios"] = {x["camera_id"]: int(x["percent"]) for x in camera_shares}
    if not change:
        raise Refused("Say what to change.")
    ctx.steps.change(project_id, f"AI: cut settings of {where}", lambda: ctx.es.patch_settings(project_id, change, clip_id))
    return cuts_said(ctx, project_id, clip_id)


@tool("change_cuts", "Change single cuts",
      "Changes cuts by hand, in order: `camera` puts another camera on the cut at `t`, `split` cuts at `t`, `join` joins the cut at `t` with the next, "
      "`length` makes it `beats` beats long, `lock` and `unlock` keep the cuts from `start` to `end` as they are when cuts are made again.",
      {"project_id": PROJECT, "clip_id": CLIP, "changes": many("The changes.", thing("One change.", {
          "do": text("What.", "camera", "split", "join", "length", "lock", "unlock"), "t": num("A time in the cut, seconds on the set.", 0), "camera_id": text("For camera."),
          "beats": num("For length.", 1, 512, whole=True), "start": num("For lock and unlock.", 0), "end": num("For lock and unlock.", 0)}, ("do",)))}, ("project_id", "changes"))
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
    ctx.steps.change(project_id, f"AI: {len(ops)} cut{'' if len(ops) == 1 else 's'} in {where}", lambda: ctx.es.patch_shots(project_id, ops, clip_id))
    return cuts_said(ctx, project_id, clip_id)


@tool("set_motion", "Set the motion",
      "The zooms and moves on the picture of the full set or one clip: a preset from list_choices, on or off, and how much. It never changes the cuts. "
      "A clip keeps Motion of its own from then on.",
      {"project_id": PROJECT, "clip_id": CLIP, "preset": text("A motion preset's id."), "on": yes("Motion on or off."),
       "intensity": num("How much, 0 to 100: 25 is low, 50 medium, 75 high.", 0, 100, whole=True)}, ("project_id",))
def set_motion(ctx: Ctx, project_id: str, clip_id: str | None = None, preset: str | None = None, on: bool | None = None, intensity: int | None = None) -> dict:
    where = _where(ctx, project_id, clip_id)
    if preset is None and on is None and intensity is None:
        raise Refused("Say what to change.")

    def change() -> None:
        if preset is not None:
            ctx.es.apply_preset(project_id, {"preset_id": preset}, clip_id)
        if on is not None or intensity is not None:
            now = ctx.es.view(project_id, clip_id)["effects"]["motion"]
            new = now | ({} if on is None else {"on": on})
            if intensity is not None:  # the preset's own zooms would win over it; the rest of the preset stays
                kept = {k: v for k, v in (new.get("params") or {}).items() if k not in ("zoom", "zoom_pct")}
                new = {"on": new["on"], "intensity": int(intensity), "params": kept or None}
            ctx.es.patch_effects(project_id, {"motion": new}, clip_id)

    ctx.steps.change(project_id, f"AI: motion of {where}", change)
    return cuts_said(ctx, project_id, clip_id)


@tool("set_camera", "Change a camera",
      "A camera's name, what it films (`role`: wide, decks, dj_face, crowd, booth, behind_dj, other, or a word of the user's), its mount, how much Motion it takes, and whether the full set uses it. "
      "Roles decide which camera the cuts pick: look with see_cameras and set them before make_cuts.",
      {"project_id": PROJECT, "camera_id": text("The camera's id."), "name": text("Its name."), "role": text("What it films."),
       "mount": text("How it is held.", "fixed", "mobile", "gimbal"), "motion_percent": num("0 (none) to 100 (all).", 0, 100, whole=True), "in_full_set": yes("Used in the full set.")},
      ("project_id", "camera_id"))
def set_camera(ctx: Ctx, project_id: str, camera_id: str, name: str | None = None, role: str | None = None, mount: str | None = None,
               motion_percent: int | None = None, in_full_set: bool | None = None) -> dict:
    was = find_camera(ctx.svc.load(project_id), camera_id).label
    given = {"label": name, "role": role, "motion": mount, "motion_pct": motion_percent, "full_set": in_full_set}
    body = projects.CameraPatch.model_validate({k: v for k, v in given.items() if v is not None})
    if not body.model_fields_set:
        raise Refused("Say what to change.")
    ctx.steps.change(project_id, f"AI: {was}", lambda: projects.patch_camera(project_id, camera_id, body, ctx.svc))
    return next(c for c in project_status(ctx, project_id)["cameras"] if c["id"] == camera_id)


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
      "Takes back the last thing you changed in the project (cuts, motion, color, clips, export settings, a camera's settings). Call it again for the one before. "
      "Not for imports, sync, how a camera was filmed, or saved videos.", {"project_id": PROJECT}, ("project_id",))
def undo_last_change(ctx: Ctx, project_id: str) -> dict:
    ctx.svc.load(project_id)
    step = ctx.steps.last(project_id)
    if step is None:
        raise Refused("There is nothing of yours to undo.")
    return {"undone": ctx.steps.move(project_id, step.n, undo=True)["label"]}
