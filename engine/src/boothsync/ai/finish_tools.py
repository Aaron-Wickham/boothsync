"""The tools that finish a set: color, clips, and saving the videos."""
from __future__ import annotations

from boothsync.ai.read_tools import LIGHT, clips_said, color_said, export_said, save_progress
from boothsync.ai.toolbox import PROJECT, Ctx, Refused, find_clip, many, num, text, thing, tool, yes
from boothsync.api import auto_colour, clips as clips_api, colour, export_features, export_video
from boothsync.api.services import ApiError
from boothsync.clips import CLIP_MAX_S, CLIP_MIN_S
from boothsync.looks import LOOKS

LEVEL = {
    "camera_id": text("Only this camera."), "section_at": num("Only the section of the music at this time (seconds on the set).", 0),
    "cut_at": num("Only the cut at this time.", 0),
}


def _level(camera_id: str | None, section_at: float | None, cut_at: float | None) -> dict:
    """A level as the color routes take it."""
    level = {k: v for k, v in {"camera_id": camera_id, "section_t": section_at, "cut_t": cut_at}.items() if v is not None}
    if len(level) > 1:
        raise Refused("Give one of camera_id, section_at and cut_at, or none for the whole set.")
    return level or {"camera_id": None}


@tool("auto_grade", "Run Auto grade",
      "Makes one camera look good and brings the others to it, by measuring them all through the set. The best first step in color: run it, look with see_cameras, then "
      "adjust with set_light. What the user set by hand is kept unless `replace`. Takes up to a minute or so.",
      {"project_id": PROJECT, "match_to": text("The camera to bring the others to, by id. Left out: BoothSync picks."), "replace": yes("Also replace what was set by hand. Ask the user first.")}, ("project_id",))
def auto_grade(ctx: Ctx, project_id: str, match_to: str | None = None, replace: bool = False) -> dict:
    ask = auto_colour.Ask(reference_id=match_to, replace=replace)
    return color_said(ctx, project_id, ctx.steps.change(project_id, "AI: Auto grade", lambda: auto_colour.grade(project_id, ask, ctx.es, ctx.svc)))


@tool("set_look", "Set the color look",
      "A look over the whole set, or over one camera, section or cut. Ids from list_choices. For a camera, section or cut, `same_as_set` takes its own look off again.",
      {"project_id": PROJECT, "look": text("A look's id."), "strength": num("0 to 100.", 0, 100, whole=True), "same_as_set": yes("Go back to the set's look."), **LEVEL}, ("project_id",))
def set_look(ctx: Ctx, project_id: str, look: str | None = None, strength: int | None = None, same_as_set: bool = False,
             camera_id: str | None = None, section_at: float | None = None, cut_at: float | None = None) -> dict:
    level = _level(camera_id, section_at, cut_at)
    change: dict = {}
    if same_as_set:
        if level == {"camera_id": None}:
            raise Refused("same_as_set needs a camera, a section or a cut.")
        change = {"name": None}
    elif look is not None and look.startswith("file:"):
        change = {"name": "file", "file": look[5:]}
    elif look is not None:
        if look not in LOOKS:
            raise Refused(f"No such look. The looks: {', '.join(LOOKS)}.")
        change = {"name": look}
    if strength is not None and not same_as_set:
        change["strength"] = int(strength)
    if not change:
        raise Refused("Say which look, or how strong.")
    return color_said(ctx, project_id, ctx.steps.change(project_id, "AI: color look", lambda: colour.patch_look(project_id, level | change, ctx.es, ctx.svc)))


@tool("set_light", "Set the light",
      "The Light settings of the whole set, or of one camera, section or cut. Only what you give changes; each is the setting itself, not added to what is there (color_state shows it). "
      "exposure is in stops, -3 to 3. saturation is 0 to 200, 100 as filmed. The rest are -100 to 100, 0 as filmed: contrast, highlights, shadows, whites, blacks, "
      "temperature (more is warmer), tint (more is pinker), vibrance. Small steps: 5 to 15 shows. `reset` puts them all back first. A camera's own adds to the whole set's.",
      {"project_id": PROJECT, "exposure": num("In stops.", -3, 3), "saturation": num("100 is as filmed.", 0, 200),
       **{k: num("0 is as filmed.", -100, 100) for k in LIGHT if k not in ("exposure", "saturation")}, "reset": yes("Put every Light setting back first."), **LEVEL}, ("project_id",))
def set_light(ctx: Ctx, project_id: str, camera_id: str | None = None, section_at: float | None = None, cut_at: float | None = None, reset: bool = False, **light: float) -> dict:
    if not light and not reset:
        raise Refused("Say what to change.")
    level = _level(camera_id, section_at, cut_at)

    def change() -> dict:
        grade, _ = colour._own(ctx.es, ctx.svc, project_id, colour.At.model_validate(level))
        new = grade.model_dump(mode="json")
        if reset:
            new |= {k: 100.0 if k == "saturation" else 0.0 for k in LIGHT}
        new["off"] = [t for t in new["off"] if t != "light"]  # switched off to compare: what is set now is to be seen
        return colour.put_grade(project_id, level | {"grade": new | light}, ctx.es, ctx.svc)

    return color_said(ctx, project_id, ctx.steps.change(project_id, "AI: light", change))


# -- clips ---------------------------------------------------------------------------

SECONDS = num("How long each is, 15 to 60. BoothSync uses whole bars, so it comes out at or just under this: 15 itself can be refused, 17 can't.", CLIP_MIN_S, CLIP_MAX_S)


@tool("add_clips", "Add clips",
      "Adds clips to the project: one for every drop, for the drops you name, or for stretches of the set. Clips take the set's cuts and color until you give one its own. "
      "For clips close to a minute use seconds 60.",
      {"project_id": PROJECT, "every_drop": yes("A clip for each drop that has none."), "drops": many("Times of the drops, from list_drops_and_songs.", num("Seconds on the set.", 0)),
       "stretches": many("Parts of the set.", thing("From when to when.", {"start": num("Seconds on the set.", 0), "end": num("Seconds on the set.", 0), "name": text("The clip's name.")}, ("start", "end"))),
       "seconds": SECONDS}, ("project_id",))
def add_clips(ctx: Ctx, project_id: str, every_drop: bool = False, drops: list[float] | None = None, stretches: list[dict] | None = None, seconds: float | None = None) -> dict:
    long = {} if seconds is None else {"seconds": seconds}
    ops = ([{"op": "add_every_drop"} | long] if every_drop else []) + [{"op": "add_drop", "t": t} | long for t in drops or []] + [{"op": "add_span"} | s for s in stretches or []]
    if not ops:
        raise Refused("Say which clips: every_drop, drops or stretches.")
    before = {c.id for c in ctx.svc.load(project_id).clips}
    got = ctx.steps.change(project_id, "AI: add clips", lambda: clips_api.patch_clips(project_id, {"ops": ops}, ctx.svc, ctx.es))
    return {"added": sum(c["id"] not in before for c in got["clips"]), "clips": clips_said(got["clips"])}


@tool("set_clip_length", "Set clips' length", "Makes clips as long as you say, in whole bars. Each keeps its start.",
      {"project_id": PROJECT, "clip_ids": many("Which clips. Left out: all.", text("A clip's id.")), "seconds": SECONDS}, ("project_id", "seconds"))
def set_clip_length(ctx: Ctx, project_id: str, seconds: float, clip_ids: list[str] | None = None) -> dict:
    ids = clip_ids or [c.id for c in ctx.svc.load(project_id).clips]
    if not ids:
        raise Refused("There are no clips yet.")
    got = ctx.steps.change(project_id, "AI: clip length", lambda: clips_api.set_length(project_id, {"ids": ids, "seconds": seconds}, ctx.svc, ctx.es))
    return {"changed": len(got["changed"]), "refused": got["refused"], "clips": clips_said(got["clips"])}


@tool("change_clip", "Rename or remove a clip", "Renames a clip, or takes it off the list. A saved video stays where it is.",
      {"project_id": PROJECT, "clip_id": text("The clip's id."), "name": text("Its new name."), "remove": yes("Take it off the list.")}, ("project_id", "clip_id"))
def change_clip(ctx: Ctx, project_id: str, clip_id: str, name: str | None = None, remove: bool = False) -> dict:
    find_clip(ctx.svc.load(project_id), clip_id)
    if remove == (name is not None):
        raise Refused("Give a name, or remove: one of the two.")
    op = {"op": "remove", "id": clip_id} if remove else {"op": "rename", "id": clip_id, "name": name}
    got = ctx.steps.change(project_id, "AI: remove a clip" if remove else "AI: rename a clip", lambda: clips_api.patch_clips(project_id, {"ops": [op]}, ctx.svc, ctx.es))
    return {"clips": clips_said(got["clips"])}


# -- saving --------------------------------------------------------------------------


@tool("set_export", "Set how videos are saved",
      "How the full set or all the clips are saved: a preset from list_choices (YouTube, Shorts, Instagram and so on). For one platform after another: set_export, save_videos, "
      "then set_export for the next. Videos in line keep the settings they were added with.",
      {"project_id": PROJECT, "what": text("Which videos.", "full_set", "clips"), "preset": text("An export preset's id.")}, ("project_id", "what", "preset"))
def set_export(ctx: Ctx, project_id: str, what: str, preset: str) -> dict:
    which = "set" if what == "full_set" else "clip"
    v = export_video.get_video(project_id, which, ctx.es)
    found = next((x for x in v["presets"] if x["id"] == preset), None)
    if found is None:
        raise Refused(f"No such preset. For {what.replace('_', ' ')}: {', '.join(x['id'] for x in v['presets'])}.")
    now = v["recipe"]
    # as the Export screen does (ui/src/lib/videoRecipe.ts): a built-in one keeps the watermark, and the shape when it suits it
    shape = now["shape"] if now["shape"] in found["shapes"] else (found["shapes"] or ["own"])[0]
    recipe = found["recipe"] if found["mine"] else found["recipe"] | {"watermark": now["watermark"], "shape": shape, "fit": shape == now["shape"] and now["fit"]}
    ctx.steps.change(project_id, f"AI: save as {found['name']}", lambda: export_video.put_video(project_id, {"for": which, "recipe": recipe}, ctx.es, ctx.svc))
    return export_said(ctx, project_id, which)


@tool("save_videos", "Save videos",
      "Puts videos in line to be saved as files, with the export settings as they are now. This writes files that can be many gigabytes: tell the user what will be saved and ask first. "
      "Never writes over a file.",
      {"project_id": PROJECT, "full_set": yes("The full set."), "all_clips": yes("Every clip."), "clip_ids": many("Only these clips.", text("A clip's id."))}, ("project_id",))
def save_videos(ctx: Ctx, project_id: str, full_set: bool = False, all_clips: bool = False, clip_ids: list[str] | None = None) -> dict:
    p = ctx.svc.load(project_id)
    ids = [c.id for c in p.clips] if all_clips else [find_clip(p, i).id for i in dict.fromkeys(clip_ids or [])]
    asked = ([{"full_set": True}] if full_set else []) + [{"clip_id": i} for i in ids]
    if not asked:
        raise Refused("Say what to save: full_set, all_clips or clip_ids.")
    queue, refused = ctx.app.state.export_queue, []

    def add() -> None:
        for body in asked:
            try:
                export_features.start_render(project_id, body | {"exists": "both", "later": True}, ctx.es, ctx.svc, queue)
            except ApiError as exc:
                refused.append({"what": body.get("clip_id") or "full set", "why": exc.body.get("detail") or exc.body.get("error")})

    with ctx.steps.lock(project_id):
        add()
    return save_progress(ctx, project_id) | {"refused": refused, "next": "save_progress shows how far it is. BoothSync must stay open."}


@tool("stop_save", "Take a video out of line", "Stops a video that is being saved, or takes a waiting one out of line. A finished file stays.",
      {"project_id": PROJECT, "id": text("The video's id, from save_progress.")}, ("project_id", "id"))
def stop_save(ctx: Ctx, project_id: str, id: str) -> dict:
    if id not in {v["id"] for v in save_progress(ctx, project_id)["videos"]}:
        raise Refused("That video isn't in this project's line.")
    ctx.app.state.export_queue.remove(id)
    return save_progress(ctx, project_id)


