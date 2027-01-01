"""The tools for the rest of Color: Detail, the finer tools, room light, matching, color files and saved color."""
from __future__ import annotations

import hashlib
import math

from boothsync import grade_presets
from boothsync.ai.finish_tools import LEVEL, level_of
from boothsync.ai.read_tools import LIGHT, color_said, conversion_said
from boothsync.ai.steps import Own, gone
from boothsync.ai.toolbox import PROJECT, Ctx, Refused, find_camera_of, many, moment, num, text, thing, tool, yes
from boothsync.api import auto_colour, colour, export as ex
from boothsync.camera_colour import camera_state
from boothsync.media.color import own_cube_path
from boothsync.media.log_curves import LOG_PROFILES
from boothsync.project.grading import AREAS_MOST, CURVES, WHEELS

# round Oklab, where the Color screen's own buttons are (ui/src/lib/grading.ts)
HUES = {"red": 27.7, "skin": 53.9, "yellow": 102.3, "green": 151.2, "blue": 267.8, "purple": 313.9}


def _change(ctx: Ctx, pid: str, level: dict, label: str, tools: set[str], change) -> dict:
    """`change(grade)` on one level's grade, as JSON. `tools`: those it is about, switched on again when they were off."""
    def run() -> dict:
        grade, _ = colour._own(ctx.es, ctx.svc, pid, colour.At.model_validate(level))
        new = grade.model_dump(mode="json")
        change(new)
        new["off"] = [t for t in new["off"] if t not in tools]
        return colour.put_grade(pid, level | {"grade": new}, ctx.es, ctx.svc)

    return color_said(ctx, pid, ctx.steps.change(pid, label, run))


@tool("set_detail", "Set the detail",
      "The Detail settings of the whole set, or of one camera, section or cut: less `noise`, `sharpen` (below 0 softens), film `grain`, `vignette` (darker corners) and `fade` (washed-out blacks). "
      "Only what you give changes. A camera's own adds to the whole set's. See it with see_finished_frame, `width` 1920 and an `area`: see_cameras doesn't draw Detail.",
      {"project_id": PROJECT, "noise": num("How much noise is taken out. 0 is none.", 0, 100), "sharpen": num("0 is as filmed.", -100, 100), "grain": num("0 is none.", 0, 100),
       "vignette": num("0 is none.", 0, 100), "fade": num("0 is none.", 0, 100), "reset": yes("Put all five back first."), **LEVEL}, ("project_id",))
def set_detail(ctx: Ctx, project_id: str, camera_id: str | None = None, section_at: float | None = None, cut_at: float | None = None, reset: bool = False, **detail: float) -> dict:
    if not detail and not reset:
        raise Refused("Say what to change.")
    return _change(ctx, project_id, level_of(camera_id, section_at, cut_at), "AI: detail", {"detail"},
                   lambda g: g.update(detail=({} if reset else g["detail"]) | detail))


_POINT = thing("A point.", {"from": num("The brightness it is about, 0 black to 1 white.", 0, 1), "to": num("What it becomes.", 0, 1)}, ("from", "to"))
_HUE_POINT = thing("A point.", {"hue": num("The color, in degrees: about 28 red, 54 skin, 102 yellow, 151 green, 268 blue, 314 purple.", 0, 360), "to": num("0.5 leaves it. Up to 1 is more, down to 0 less.", 0, 1)}, ("hue", "to"))
_AREA = {
    "shape": text("Its shape. A gradient is all there above its middle and gone further down.", "oval", "rectangle", "gradient"),
    "x": num("Its middle across the picture, 0 to 1.", -0.5, 1.5), "y": num("Its middle down the picture.", -0.5, 1.5), "w": num("Its width, a share of the picture's.", 0.02, 3), "h": num("Its height.", 0.02, 3),
    "angle": num("Turned, in degrees.", -180, 180), "soft": num("How soft its edge is.", 0, 100), "outside": yes("Everything but the shape."),
    "exposure": num("In stops.", -3, 3), "saturation": num("100 leaves it.", 0, 200), **{k: num("0 leaves it.", -100, 100) for k in LIGHT if k not in ("exposure", "saturation")}}


@tool("set_color_tools", "Use the finer color tools",
      "The Color screen's other tools, on the whole set, one camera, section or cut: `wheels` push shadows, midtones, highlights or everything toward a color; `curves` bend the light or one channel; "
      "`hue_curves` and `one_color` change single colors; `areas` light a part of the picture. Only what you give changes. "
      "A wheel, a curve or a color you give replaces the one that is there; `areas` replaces all of that level's areas. Start with set_light: these are for what it can't do.",
      {"project_id": PROJECT,
       "wheels": many("Wheels.", thing("One wheel.", {"tone": text("Which.", *WHEELS), "hue": num("The color it pushes toward, in degrees: 0 red, 60 yellow, 120 green, 180 cyan, 240 blue, 300 magenta.", 0, 360),
                                                      "amount": num("How far, 0 to 100. 5 to 15 shows.", 0, 100), "level": num("Brighter or darker there.", -100, 100)}, ("tone",))),
       "curves": many("Curves.", thing("One curve.", {"curve": text("Which.", *CURVES), "points": many("2 to 16 points, left to right. (0,0) and (1,1) alone is a straight line: none.", _POINT)}, ("curve", "points"))),
       "hue_curves": many("Curves over the colors.", thing("One curve.", {"moves": text("What it changes.", "shade", "saturation", "brightness"), "points": many("2 to 16 points, by hue.", _HUE_POINT)}, ("moves", "points"))),
       "one_color": many("Single colors.", thing("One color.", {"color": text("Which.", *HUES, "picked"), "hue": num("For picked: which color, in degrees as in hue_curves.", 0, 359.9), "shade": num("Toward the next color.", -100, 100),
                                                                "saturation": num("0 leaves it.", -100, 100), "brightness": num("0 leaves it.", -100, 100), "range": num("How much around it goes along. 40 if left out.", 0, 100)}, ("color",))),
       "areas": many(f"At most {AREAS_MOST}. An empty list takes them off.", thing("One area, with light of its own.", _AREA, ("shape",))),
       "reset": many("Put these tools back first.", text("Which.", "wheels", "curves", "one_color", "areas")), **LEVEL}, ("project_id",))
def set_color_tools(ctx: Ctx, project_id: str, wheels: list[dict] | None = None, curves: list[dict] | None = None, hue_curves: list[dict] | None = None, one_color: list[dict] | None = None,
                    areas: list[dict] | None = None, reset: list[str] | None = None, camera_id: str | None = None, section_at: float | None = None, cut_at: float | None = None) -> dict:
    if areas is None and not any((wheels, curves, hue_curves, one_color, reset)):
        raise Refused("Say what to change.")
    if picked := [x for x in one_color or () if x["color"] == "picked" and x.get("hue") is None]:
        raise Refused(f"one_color: picked needs hue ({len(picked)} without).")
    used = {k for k, v in (("wheels", wheels), ("curves", curves or hue_curves), ("colours", one_color), ("areas", areas is not None)) if v} | {"colours" if t == "one_color" else t for t in reset or ()}

    def change(g: dict) -> None:
        for t in reset or ():
            for key in {"curves": ("curves", "hues"), "one_color": ("colours",)}.get(t, (t,)):
                g[key] = [] if key == "areas" else {}
        for x in wheels or ():
            far, turn = x.get("amount", 0) / 100, math.radians(x.get("hue", 0))
            g["wheels"][x["tone"]] = {"x": round(far * math.cos(turn), 4), "y": round(far * math.sin(turn), 4), "level": x.get("level", 0)}
        for x in curves or ():
            g["curves"][x["curve"]] = [(q["from"], q["to"]) for q in x["points"]]
        for x in hue_curves or ():
            g["hues"][x["moves"]] = sorted((q["hue"] % 360 / 360, q["to"]) for q in x["points"])
        for x in one_color or ():
            g["colours"][x["color"]] = {"hue": HUES.get(x["color"], x.get("hue"))} | {k: x[k] for k in ("shade", "saturation", "brightness", "range") if x.get(k) is not None}
        if areas is not None:
            g["areas"] = [{k: v for k, v in x.items() if v is not None} for x in areas]

    return _change(ctx, project_id, level_of(camera_id, section_at, cut_at), "AI: color tools", used, change)


@tool("change_room_light", "Change the stretches of room light",
      "Auto grade splits the set where the light in the room changes, and adds something to each camera in each stretch (color_state `room_light`). `move` puts the change at `start` at `to`; "
      "`join` joins the stretch that starts at `start` to the one before it. To change what a camera gets in a stretch, use set_light with `light_at`.",
      {"project_id": PROJECT, "do": text("What.", "move", "join"), "start": moment("The start of the stretch, from color_state."), "to": moment("For move: its new start, seconds on the set.")}, ("project_id", "do", "start"))
def change_room_light(ctx: Ctx, project_id: str, do: str, start: float, to: float | None = None) -> dict:
    if (do == "move") != (to is not None):
        raise Refused("move needs `to`; join doesn't take it.")
    lights = ctx.svc.load(project_id).grade.lights
    if not lights:
        raise Refused("The light is one stretch all through: Auto grade found no change, or hasn't been run.")
    near = min(lights, key=lambda x: abs(x.start - start))
    if near is lights[0] or abs(near.start - start) > 1:
        raise Refused(f"No stretch starts there. They start at {', '.join(str(ctx.sec(x.start, 2)) for x in lights[1:])}.")
    ctx.steps.change(project_id, "AI: room light", lambda: auto_colour.move_light(project_id, auto_colour.MoveLight(start=near.start, to=to), ctx.es, ctx.svc))
    return color_said(ctx, project_id, colour.get_colour(project_id, ctx.es, ctx.svc))


@tool("match_color", "Match the cameras to one",
      "Match color brings every camera to one camera's white balance, brightness and contrast. Auto grade does this better and switches it off: use one or the other.",
      {"project_id": PROJECT, "on": yes("On or off."), "to_camera": text("The camera to match to, by id. Left out: the one most on screen."), "strength": num("0 to 100.", 0, 100, whole=True)}, ("project_id", "on"))
def match_color(ctx: Ctx, project_id: str, on: bool, to_camera: str | None = None, strength: int | None = None) -> dict:
    body = {k: v for k, v in {"on": on, "reference_id": to_camera, "strength": None if strength is None else int(strength)}.items() if v is not None}
    ctx.steps.change(project_id, "AI: Match color", lambda: ex.patch_colour(project_id, body, ctx.es, ctx.svc))
    return color_said(ctx, project_id, colour.get_colour(project_id, ctx.es, ctx.svc))


def _in_use(profile: str) -> str | None:
    path = own_cube_path(profile)
    return hashlib.sha1(path.read_bytes()).hexdigest() if path.is_file() else None


@tool("set_color_file", "Choose or remove a camera's color file",
      "Which conversion turns a camera's log picture into normal color: BoothSync's own, or a .cube file from the camera's maker. "
      "It belongs to the log curve, not the camera: it changes every camera that filmed in that log, in every project, so ask the user first. "
      "Compare with see_cameras `color: \"before\"` before and after: a maker's file can cut off strong stage light.",
      {"project_id": PROJECT, "camera_id": text("A camera that filmed in the log."), "file": text("The .cube file's full path."), "remove": yes("Go back to BoothSync's own conversion. The user's file stays where it is.")},
      ("project_id", "camera_id"))
def set_color_file(ctx: Ctx, project_id: str, camera_id: str, file: str | None = None, remove: bool = False) -> dict:
    if remove == (file is not None):
        raise Refused("Give a file, or remove: one of the two.")
    p = ctx.svc.load(project_id)
    profile = camera_state(find_camera_of(p, camera_id))["profile"]
    if profile not in LOG_PROFILES:
        raise Refused("That camera didn't film in a log curve, so it needs no conversion. If it did, say so with set_how_filmed first.")
    with ctx.steps.lock(project_id):
        was = _in_use(profile)
        if remove and was is None:
            raise Refused("It uses BoothSync's own conversion already.")
        got = colour.set_file(project_id, {"profile": profile, "path": file}, ctx.es, ctx.svc)
        other = {"id": got["replaced"], "now": _in_use(profile)}

        def swap() -> None:  # the one it took the place of comes back, and this one waits in its turn
            if _in_use(profile) != other["now"]:
                raise gone("The color file was changed again since, so it stays.")
            body = {"profile": profile, "path": None} if other["id"] is None else {"profile": profile, "replaced": other["id"]}
            back = colour.set_file(project_id, body, ctx.es, ctx.svc)
            other.update(id=back["replaced"], now=_in_use(profile))

        if other["now"] != was:
            ctx.steps.add(project_id, f"AI: color file for {LOG_PROFILES[profile].name}", Own(swap, swap))
    profiles = {x["id"]: x for x in got["profiles"]}
    return {"log": LOG_PROFILES[profile].name, "cameras": [{"id": c["camera_id"], "name": find_camera_of(p, c["camera_id"]).label, "conversion": conversion_said(c, profiles)} for c in got["cameras"]],
            "applies_to": "Every camera in this log, in every project.", "next": "Call wait: previews may be made again. Then look with see_cameras."}


@tool("change_color_files", "Add or remove looks from files",
      "The user's own .cube files as looks: `add` files or folders to the project (then set_look with the new id), `remove` one from the list, or say what a file is `made_for`. "
      "The files themselves stay. For a maker's file that turns log into normal color use set_color_file.",
      {"project_id": PROJECT, "add": many("Full paths of files or folders.", text("A path.")), "remove": text("A file's id, from color_state."),
       "file": text("The file's id, for made_for."), "made_for": text("What it expects to be given.", "normal", *sorted(LOG_PROFILES))}, ("project_id",))
def change_color_files(ctx: Ctx, project_id: str, add: list[str] | None = None, remove: str | None = None, file: str | None = None, made_for: str | None = None) -> dict:
    if sum((bool(add), remove is not None, file is not None)) != 1 or (file is None) != (made_for is None):
        raise Refused("Give one of: add; remove; or file with made_for.")
    clean = lambda i: i.removeprefix("file:")  # noqa: E731  (as list_choices gives it)
    if remove is not None and clean(remove) not in {f.id for f in ctx.svc.load(project_id).colour_files}:
        raise Refused("That color file isn't in the project. color_state has the ids.")
    if add:
        run = lambda: colour.add_files(project_id, {"paths": add}, ctx.es, ctx.svc)  # noqa: E731
    elif remove is not None:
        run = lambda: colour.remove_file(project_id, clean(remove), ctx.es, ctx.svc)  # noqa: E731
    else:
        run = lambda: colour.patch_file(project_id, clean(file), {"made_for": None if made_for == "normal" else made_for}, ctx.es, ctx.svc)  # noqa: E731
    v = ctx.steps.change(project_id, "AI: color files", run)
    return {"color_files": color_said(ctx, project_id, v)["color_files"]} | ({"added": [f"file:{i}" for i in v["added"]], "failed": v["failed"]} if add else {})


@tool("use_color_preset", "Use saved color settings",
      "Puts color settings the user saved (list_choices `color_presets`) on the whole set, or on one camera, section or cut. They replace what is there, and the look too when the preset has one.",
      {"project_id": PROJECT, "preset": text("Its id."), **LEVEL}, ("project_id", "preset"))
def use_color_preset(ctx: Ctx, project_id: str, preset: str, camera_id: str | None = None, section_at: float | None = None, cut_at: float | None = None) -> dict:
    if grade_presets.find(preset) is None:
        raise Refused("No such color preset. list_choices has the ids.")
    level = level_of(camera_id, section_at, cut_at)
    return color_said(ctx, project_id, ctx.steps.change(project_id, "AI: saved color", lambda: colour.use_preset(project_id, preset, level, ctx.es, ctx.svc)))
