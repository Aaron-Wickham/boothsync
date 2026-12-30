"""The tools for the project itself: its name and size, what is in it, files that moved, and what is kept for later projects."""
from __future__ import annotations

from boothsync import grade_presets
from boothsync.ai.finish_tools import LEVEL, level_of
from boothsync.ai.read_tools import project_status
from boothsync.ai.steps import Own, gone
from boothsync.ai.toolbox import CLIP, PROJECT, Ctx, Refused, find_clip, many, num, text, tool
from boothsync.api import colour, export_video, locate, looks as looks_api, motion as motion_api, projects, rooms
from boothsync.edit import looks, motion_presets
from boothsync.project.models import STANDARD_FPS, Fps
from boothsync.room import find_room, sound_rows

RATES = {f"{round(n / d, 3):g}": (n, d) for n, d in STANDARD_FPS}


@tool("set_project", "Change the project's name or size",
      "The project's name in BoothSync (its folder keeps its own), and the size and frame rate the set is cut and saved at. "
      "Cuts may have to be made again after a new frame rate: project_status and list_cuts say so.",
      {"project_id": PROJECT, "name": text("Its new name."), "width": num("In pixels.", 16, 16384, whole=True), "height": num("In pixels.", 16, 16384, whole=True), "fps": text("Frames a second.", *RATES)}, ("project_id",))
def set_project(ctx: Ctx, project_id: str, name: str | None = None, width: int | None = None, height: int | None = None, fps: str | None = None) -> dict:
    size = {k: v for k, v in {"width": width and int(width), "height": height and int(height), "fps": fps and Fps(num=RATES[fps][0], den=RATES[fps][1])}.items() if v is not None}
    if name is None and not size:
        raise Refused("Say what to change.")
    body = projects.SettingsPatch(**size)  # refused before anything is changed

    def change() -> None:
        if name is not None:
            projects.rename_project(project_id, projects.ProjectPatch(name=name), ctx.svc)
        if size:
            projects.patch_settings(project_id, body, ctx.svc)

    ctx.steps.change(project_id, "AI: the project", change, more=("name", "settings"))
    return {k: v for k, v in project_status(ctx, project_id).items() if k in ("id", "name", "cut_as")}


@tool("take_project_off_list", "Take a project off the list",
      "Takes a project off BoothSync's list, and nothing else: its folder, recordings and saved videos all stay on the disk. Work still running in it stops. Ask the user first. "
      "undo_last_change can't take this back: open_project with the folder it answers puts it on the list again.", {"project_id": PROJECT}, ("project_id",))
def take_project_off_list(ctx: Ctx, project_id: str) -> dict:
    waiting = [i for i in ctx.app.state.export_queue.view()["items"] if i["project_id"] == project_id and i["status"] in ("waiting", "running")]
    if waiting:
        raise Refused("Videos of this project are still being saved. Wait for them, or take them out of line with stop_save.")
    got = projects.remove_project(project_id, ctx.svc)
    return {"off_the_list": True, "folder": got["folder"], "files": "All still there.", "put_it_back": "open_project with this folder."}


@tool("take_out", "Take a camera or recording out of the project",
      "Takes a camera, a room sound or one recording out of the project. The files stay on the disk and are never changed. Cuts that used it have to be made again. "
      "undo_last_change puts it back as it was.",
      {"project_id": PROJECT, "id": text("A camera's, room sound's or recording's id, from project_status.")}, ("project_id", "id"))
def take_out(ctx: Ctx, project_id: str, id: str) -> dict:
    p = ctx.svc.load(project_id)
    row = next((r for r in sound_rows(p) if r.id == id), None)
    holder = row or next((r for r in sound_rows(p) if any(x.id == id for x in r.recordings)), None)
    if holder is None:
        raise Refused("There is no camera, room sound or recording with that id. project_status has them.")

    def out():
        if row is None:
            return projects.delete_recording(project_id, id, ctx.svc)["removed"]
        return (rooms.delete_room if find_room(p, id) else projects.delete_camera)(project_id, id, ctx.svc)["removed"]

    with ctx.steps.lock(project_id):
        held = {"removed": out()}

        def back() -> None:
            if not ctx.svc.put_back(project_id, [held["removed"]]) and held["removed"].recs:
                raise gone("It is in the project again already.")

        def again() -> None:
            held["removed"] = out()

        ctx.steps.add(project_id, f"AI: {holder.label} taken out" if row else f"AI: a recording of {holder.label} taken out", Own(back, again))
    return {"taken_out": holder.label if row else id, "recordings": len(held["removed"].recs), "files": "All still on the disk.",
            "cameras": project_status(ctx, project_id)["cameras"], "next": "If there are cuts already, call make_cuts."}


@tool("move_recording", "Move a recording to another camera",
      "When one camera's files came in as two cameras, or two as one: puts a recording under another camera, or, without `camera_id`, under a new one. "
      "Not with undo_last_change: move it back.", {"project_id": PROJECT, "recording_id": text("From project_status."), "camera_id": text("The camera it belongs to. Left out: a new one.")}, ("project_id", "recording_id"))
def move_recording(ctx: Ctx, project_id: str, recording_id: str, camera_id: str | None = None) -> dict:
    with ctx.steps.lock(project_id):
        got = projects.move_recording(project_id, recording_id, projects.MoveBody(camera_id=camera_id), ctx.svc)
    return {"now_under": {"id": got.id, "name": got.label}, "cameras": project_status(ctx, project_id)["cameras"]}


@tool("find_moved_files", "Find files that moved",
      "When recordings, or the music, aren't where they were (a drive with another name, a renamed folder): looks for them in the folders you give and points the project at them. "
      "The files are only read. Not with undo_last_change.", {"project_id": PROJECT, "look_in": many("Folders or files, full paths.", text("A path."))}, ("project_id", "look_in"))
def find_moved_files(ctx: Ctx, project_id: str, look_in: list[str]) -> dict:
    with ctx.steps.lock(project_id):
        got = locate.locate_files(project_id, locate.LocateBody(paths=look_in), ctx.svc, ctx.es)
    return {"found": got["found"], "still_missing": got["left"]}


@tool("set_music", "Change which recording is the music",
      "Makes another file the set's music (`file`), or one of the project's room sounds (`room_sound_id`; the music then becomes a room sound). Everything is synced and analyzed again, "
      "and drops, songs and cuts are built on the music: ask the user first. Not with undo_last_change.",
      {"project_id": PROJECT, "file": text("The file's full path."), "room_sound_id": text("From project_status.")}, ("project_id",))
def set_music(ctx: Ctx, project_id: str, file: str | None = None, room_sound_id: str | None = None) -> dict:
    if (file is None) == (room_sound_id is None):
        raise Refused("Give file or room_sound_id: one of the two.")
    with ctx.steps.lock(project_id):
        if file is not None:
            projects.set_master(project_id, projects.MasterBody(path=file), ctx.svc)
        else:
            rooms.set_kind(project_id, rooms.KindBody(id=room_sound_id, kind="music"), ctx.svc)
    return {"music": project_status(ctx, project_id)["music"], "next": "Call wait until done, then check sync and the drops again."}


@tool("save_preset", "Save settings for other projects",
      "Keeps what is set now under a name, for any project: the cut look (`cuts`), the `motion`, the `color` of the whole set or one camera, section or cut, or how videos are saved (`full_set_export`, `clips_export`). "
      "list_choices then has it. Not with undo_last_change: the user can delete it in the app.",
      {"project_id": PROJECT, "what": text("What to keep.", "cuts", "motion", "color", "full_set_export", "clips_export"), "name": text("Its name."), "clip_id": CLIP | {"description": "For cuts and motion: this clip's, not the full set's."}, **LEVEL},
      ("project_id", "what", "name"))
def save_preset(ctx: Ctx, project_id: str, what: str, name: str, clip_id: str | None = None, camera_id: str | None = None, section_at: float | None = None, cut_at: float | None = None) -> dict:
    p = ctx.svc.load(project_id)
    level = level_of(camera_id, section_at, cut_at)
    if level != {"camera_id": None} and what != "color":
        raise Refused("camera_id, section_at and cut_at are only for color.")
    if clip_id is not None:
        if what not in ("cuts", "motion"):
            raise Refused("clip_id is only for cuts and motion.")
        find_clip(p, clip_id)
    have = {"cuts": looks.all_looks, "motion": motion_presets.all_presets, "color": grade_presets.all_presets}.get(what)
    which = "clip" if what == "clips_export" else "set"
    names = [x.name for x in have()] if have else [x["name"] for x in export_video.get_video(project_id, which, ctx.es)["presets"]]
    if " ".join(name.split()).casefold() in {n.casefold() for n in names}:
        raise Refused("There is one of that name already, and saving would replace it. Use another name.")
    if what == "color":
        got = colour.save_preset(project_id, level | {"name": name}, ctx.es, ctx.svc)
    elif have is None:
        got = export_video.add_preset({"name": name, "recipe": export_video.get_video(project_id, which, ctx.es)["recipe"]})
    else:
        v = ctx.es.view(project_id, clip_id)
        if what == "cuts":
            got = looks_api.post_look(looks_api.SaveBody(name=name, settings=looks.LookSettings.model_validate({k: v["settings"][k] for k in looks.LookSettings.model_fields})))
        else:
            got = motion_api.post_preset(motion_api.PresetBody.model_validate({"name": name, "setting": v["effects"]["motion"]}))
    got = got if isinstance(got, dict) else got.model_dump(mode="json")
    return {"id": got["id"], "name": got["name"]}
