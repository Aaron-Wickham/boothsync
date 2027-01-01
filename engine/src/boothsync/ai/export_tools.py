"""The tools for how videos are saved: the recipe, the watermark, where the video starts and ends, sound, framing, and other files."""
from __future__ import annotations

import math
from typing import Any

from boothsync.ai.read_tools import export_said, export_settings, save_progress
from boothsync.ai.toolbox import CLIP, PROJECT, Ctx, Refused, find_camera_of, find_clip, many, moment, num, text, thing, tool, yes
from boothsync.angles import is_360
from boothsync.api import clips as clips_api, export as ex, export_features, export_publish, export_video, framing
from boothsync.api.clip_edit_ops import SetFramingOp
from boothsync.export.watermark import MarkDraw, drawn, shape_of
from boothsync.project.models import ExportSettings, Framing, Recipe, Watermark

WHAT = text("Which videos.", "full_set", "clips")
_NO_RATE = {"mbps": None, "max_mbps": None, "fit_gb": None, "old_times": None}
_RAW = ("pcm16", "pcm24")


def _of(field: str) -> list[str]:
    """The choices a recipe's field has."""
    s = Recipe.model_json_schema()["properties"][field]
    return [str(x) for x in s["enum"]]


_SETTINGS = {
    "shape": text("The picture's shape. own: as the set was filmed, or 9:16 for clips.", *_of("shape")), "whole_picture": yes("In another shape: all of the picture with black around it, not a part that fills the frame."),
    "format": text("How the picture is packed. prores is for editing: very big files.", *_of("codec")), "prores_kind": text("For prores.", *_of("prores")), "file_type": text("The kind of file.", *_of("container")),
    "size": text("The short side in pixels. project: as cut. custom takes width and height.", *_of("size")), "width": num("For size custom.", 64, 8192, whole=True), "height": num("For size custom.", 64, 8192, whole=True),
    "fps": text("Frames a second. source: as filmed.", *_of("fps")), "quality": text("automatic picks the rate for the size. To set it yourself give mbps or gigabytes instead.", "automatic"),
    "mbps": num("Megabits a second.", 0.2, 2000), "most_mbps": num("The most it may reach, h264 only.", 0.2, 2000), "gigabytes": num("How big the whole file may be.", 0.01, 2000),
    "profile": text("h264 only.", *_of("profile")), "level": text("h264 only.", *_of("level")), "keyframe_seconds": num("A whole picture every so often.", 0.1, 10), "b_frames": yes("Smaller files. Off for a few old players."),
    "hdr": yes("hevc and prores only."), "sound": text("none is a silent video.", *_of("sound")), "sound_kbps": text("For aac.", *_of("aac_kbps")), "sound_hz": text("Samples a second.", *_of("hz")), "mono": yes("One channel."),
}
_PLAIN = {"whole_picture": "fit", "prores_kind": "prores", "fps": "fps", "profile": "profile", "level": "level", "keyframe_seconds": "keyframe_s", "b_frames": "b_frames", "hdr": "hdr", "mono": "mono"}


def _picked(found: dict, now: dict) -> dict:
    """A preset's recipe as the Export screen uses it (ui/src/lib/videoRecipe.ts asPicked): a built-in one keeps the watermark, and the shape when it suits it."""
    if found["mine"]:
        return found["recipe"]
    shape = now["shape"] if now["shape"] in found["shapes"] else (found["shapes"] or [now["shape"]])[0]
    return found["recipe"] | {"watermark": now["watermark"], "shape": shape, "fit": shape == now["shape"] and now["fit"]}


def _with_shape(r: dict, shape: str, v: dict) -> dict:
    """As its withShape: the settings that go with the old shape go with it, to the first preset made for the new one."""
    if r["shape"] == shape:
        return r
    new = r | {"shape": shape, "fit": r["fit"] and (v["for"] == "clip" or shape != "own")}
    was = next((p for p in v["presets"] if p["id"] == r["preset"]), None)
    if was is not None and (was["mine"] or shape in was["shapes"]):
        return new
    fits = [p for p in v["presets"] if not p["mine"] and shape in p["shapes"]]
    to = next((p for p in fits if len(p["shapes"]) < len(v["shapes"])), fits[0] if fits else None)
    return _picked(to, new) if to else new


def _with_settings(r: dict, s: dict, v: dict) -> dict:
    """The recipe with those settings, each taking along what the Export screen changes with it."""
    if s.get("shape"):
        if s["shape"] not in {x["id"] for x in v["shapes"]}:
            raise Refused(f"shape: this can be {', '.join(x['id'] for x in v['shapes'])}.")
        r = _with_shape(r, s["shape"], v)
    r = dict(r)
    if (codec := s.get("format")) and codec != r["codec"]:
        was = r["codec"]
        r |= {"codec": codec, "level": "auto"}
        if codec == "prores":
            r |= _NO_RATE | {"container": "mov", "sound": "pcm24" if r["sound"] == "aac" else r["sound"]}
        elif was == "prores":
            r |= {"container": "mp4", "sound": "aac" if r["sound"] in _RAW else r["sound"], "hdr": r["hdr"] and codec == "hevc"}
        else:
            r |= {"max_mbps": None} if codec == "hevc" else {"hdr": False}
    if s.get("width") or s.get("height"):
        s = {"size": "custom"} | s
    if s.get("size"):
        own = s["size"] == "custom"
        r |= {"size": s["size"], "width": int(s.get("width") or r["width"] or v["made"]["w"]) if own else None, "height": int(s.get("height") or r["height"] or v["made"]["h"]) if own else None, "level": "auto"}
    if sum(s.get(k) is not None for k in ("quality", "mbps", "gigabytes")) > 1:
        raise Refused("Give one of quality, mbps and gigabytes.")
    if any(s.get(k) is not None for k in ("mbps", "most_mbps", "gigabytes")) and r["codec"] == "prores":
        raise Refused("ProRes has no rate to set: prores_kind says how big it is.")
    if s.get("quality") or s.get("gigabytes") is not None:
        r |= _NO_RATE | {"fit_gb": s.get("gigabytes")}
    if s.get("mbps") is not None:
        r |= _NO_RATE | {"mbps": s["mbps"]}
    if s.get("most_mbps") is not None:
        if r["codec"] != "h264" or r["mbps"] is None:
            raise Refused("most_mbps is for h264 with mbps.")
        r["max_mbps"] = max(s["most_mbps"], r["mbps"])
    if sound := s.get("sound"):
        back = r["sound"] in _RAW and r["codec"] != "prores"  # the MOV came with the uncompressed sound
        r |= {"sound": sound, "container": "mov" if sound in _RAW else "mp4" if back else r["container"]}
    if s.get("sound_kbps"):
        r["aac_kbps"] = int(s["sound_kbps"])
    if s.get("sound_hz"):
        r["hz"] = int(s["sound_hz"])
    r |= {field: s[k] for k, field in _PLAIN.items() if s.get(k) is not None}
    if r["hdr"] and r["codec"] == "h264":
        raise Refused("HDR needs format hevc or prores.")
    if s.get("file_type"):
        if s["file_type"] == "mp4" and (r["codec"] == "prores" or r["sound"] in _RAW):
            raise Refused("ProRes and uncompressed sound need file_type mov.")
        r["container"] = s["file_type"]
    return r


@tool("set_export", "Set how videos are saved",
      "How the full set or all the clips are saved: a preset from list_choices (YouTube, Shorts, Instagram and so on), and single `settings` on top of it or of what is there. Only what you give changes. "
      "For one platform after another: set_export, save_videos, then set_export for the next. Videos in line keep the settings they were added with.",
      {"project_id": PROJECT, "what": WHAT, "preset": text("An export preset's id."), "settings": thing("Every setting of All settings but the watermark (set_watermark).", _SETTINGS)}, ("project_id", "what"))
def set_export(ctx: Ctx, project_id: str, what: str, preset: str | None = None, settings: dict | None = None) -> dict:
    which = "set" if what == "full_set" else "clip"
    v = export_video.get_video(project_id, which, ctx.es)
    if preset is None and not settings:
        raise Refused("Give a preset, settings or both.")
    recipe, label = v["recipe"], "AI: how videos are saved"
    if preset is not None:
        found = next((x for x in v["presets"] if x["id"] == preset), None)
        if found is None:
            raise Refused(f"No such preset. For {what.replace('_', ' ')}: {', '.join(x['id'] for x in v['presets'])}.")
        recipe, label = _picked(found, recipe), f"AI: save as {found['name']}"
    if settings:
        recipe = _with_settings(recipe, settings, v)
    _put(ctx, project_id, which, recipe, label)
    return export_said(ctx, project_id, which)


def _put(ctx: Ctx, pid: str, which: str, recipe: dict, label: str) -> None:
    ctx.steps.change(pid, label, lambda: export_video.put_video(pid, {"for": which, "recipe": recipe}, ctx.es, ctx.svc))


# -- the watermark: placed as the Export screen places it (ui/src/lib/watermark.ts), in the export's own pixels --------

SPOTS = {"top_left": (0, 0), "top": (0.5, 0), "top_right": (1, 0), "left": (0, 0.5), "center": (0.5, 0.5), "right": (1, 0.5), "bottom_left": (0, 1), "bottom": (0.5, 1), "bottom_right": (1, 1)}
Box = tuple[int, int, int, int]


def _px(v: float) -> int:
    return math.floor(v + 0.5)


def _tall(mark: dict, w: int) -> int:
    return max(1, _px(w * mark["height"] / mark["width"]))


def _sized(box: Box, w: int, mark: dict) -> Box:
    h = _tall(mark, w)
    return _px(box[0] + (box[2] - w) / 2), _px(box[1] + (box[3] - h) / 2), w, h


def _filled(mark: dict, fw: int, fh: int) -> Box:
    own = mark["width"] / mark["height"]
    w = max(fw, math.ceil(fh * own)) if abs(own / (fw / fh) - 1) < 0.01 else min(fw, _px(fh * own))
    h = _px(w / own)
    return _px((fw - w) / 2), _px((fh - h) / 2), w, h


def _at_spot(box: Box, fw: int, fh: int, spot: str) -> Box:
    edge = _px(min(fw, fh) * 0.04)

    def along(share: float, size: int, side: int) -> int:
        return _px((side - size) / 2) if share == 0.5 else edge if share == 0 else side - size - edge

    return along(SPOTS[spot][0], box[2], fw), along(SPOTS[spot][1], box[3], fh), box[2], box[3]


def _with_box(mark: dict, box: Box, fw: int, fh: int) -> dict:
    def along(at: int, size: int, side: int) -> int:  # at least a tenth of it stays in the picture
        keep = min(size, max(8, size // 10))
        return max(keep - size, min(side - keep, at))

    x, y, w, h = box
    shape = shape_of(fw, fh)
    place = {"x": (along(x, w, fw) + w / 2) / fw, "y": (along(y, h, fh) + h / 2) / fh, "size": w / min(fw, fh)}
    return mark | {"places": {k: v for k, v in mark["places"].items() if k != shape} | {shape: place}}


@tool("set_watermark", "Set the watermark",
      "An image over the saved videos, for the full set or for the clips: each has its own. Give `image` the first time; without one the watermark used last comes back. "
      "Place it with `spot`, or with `across` and `down`: the pixels from the left and the top edge of the video to the image's. Size it with `percent` (100: the image's own pixels), `width`, or `fill`. "
      "Only what you give changes. The answer has all of it in the video's pixels. Look with see_finished_frame.",
      {"project_id": PROJECT, "what": WHAT, "image": text("A PNG or JPEG's full path. BoothSync keeps its own copy."), "on": yes("Shown or not. Off keeps it for later."), "opacity": num("1 to 100.", 1, 100, whole=True),
       "percent": num("Its size, of its own pixels. More than 100 makes it softer.", 0.1, 10000), "width": num("Its width in the video's pixels.", 1, 65536, whole=True), "fill": yes("As big as the picture takes."),
       "spot": text("Where, a little in from the edges.", *SPOTS), "across": num("Pixels from the left.", -65536, 65536, whole=True), "down": num("Pixels from the top.", -65536, 65536, whole=True),
       "remove": yes("No watermark.")}, ("project_id", "what"))
def set_watermark(ctx: Ctx, project_id: str, what: str, image: str | None = None, on: bool | None = None, opacity: int | None = None, percent: float | None = None, width: int | None = None,
                  fill: bool = False, spot: str | None = None, across: int | None = None, down: int | None = None, remove: bool = False) -> dict:
    which = "set" if what == "full_set" else "clip"
    size, place = sum((percent is not None, width is not None, fill)), across is not None or down is not None
    if size > 1 or (spot is not None and place):
        raise Refused("Give one size (percent, width or fill), and spot or across and down.")
    asked = image is not None or on is not None or opacity is not None or size or spot is not None or place
    if remove == bool(asked):
        raise Refused("Remove it, or say what to change: one of the two.")
    v = export_video.get_video(project_id, which, ctx.es)
    recipe, fw, fh = v["recipe"], v["made"]["w"], v["made"]["h"]
    mark = recipe["watermark"]
    if remove:
        _put(ctx, project_id, which, recipe | {"watermark": None}, "AI: no watermark")
        return export_said(ctx, project_id, which)
    if image is not None:
        got = export_video.add_image({"path": image})
        own = {"image": got["id"], "name": got["name"], "width": got["width"], "height": got["height"], "on": True}
        if mark is None:
            mark = own | {"opacity": 100, "places": {}}
            # on an upright video it is placed as on a wide one, and place_for says where that is upright
            w0, h0 = (1920, 1080) if fw < fh and got["width"] >= got["height"] else (fw, fh)
            whole = abs(got["width"] / got["height"] / (w0 / h0) - 1) < 0.01 and got["width"] >= 1280
            w = max(1, _px(min(got["width"], w0 * 0.3, h0 * 0.2 * got["width"] / got["height"])))
            mark = _with_box(mark, _filled(mark, w0, h0) if whole else _at_spot(_sized((0, 0, 0, 0), w, mark), w0, h0, "bottom_right"), w0, h0)
        else:  # as wide, around the same middle, in every shape
            mark = mark | own
    elif mark is None:
        if v["last_watermark"] is None:
            raise Refused("There is no watermark yet: give an image.")
        mark = v["last_watermark"] | {"on": True}
    if on is not None:
        mark = mark | {"on": on}
    if opacity is not None:
        mark = mark | {"opacity": int(opacity)}
    if size or spot is not None or place:
        d: MarkDraw = drawn(Watermark.model_validate(mark | {"on": True}), fw, fh)
        box: Box = (d.x, d.y, d.w, d.h)
        if fill:
            box = _filled(mark, fw, fh)
        elif size:
            box = _sized(box, max(1, _px(mark["width"] * percent / 100) if percent is not None else int(width)), mark)
        if spot is not None:
            box = _at_spot(box, fw, fh, spot)
        if place:
            box = (box[0] if across is None else int(across), box[1] if down is None else int(down), box[2], box[3])
        mark = _with_box(mark, box, fw, fh)
    _put(ctx, project_id, which, recipe | {"watermark": mark}, "AI: watermark")
    return export_said(ctx, project_id, which)


# -- the video's ends, its files and its sound -----------------------------------------


@tool("set_video_details", "Set the full set's start, end, fades and files",
      "Where the full set's video starts and ends around the music, its fades, and what its files are called. Only what you give changes. "
      "It can't start before the cameras or the room sound do: `limits` in the answer has the most there is. A clip's start, end, fade and poster: change_clip. Chapters come from the songs: change_songs. "
      "The YouTube note and the artist are also what the user's next project starts with; undo changes only this project.",
      {"project_id": PROJECT, "seconds_before_music": num("How long before the music it starts.", 0, 600, whole=True), "seconds_after_music": num("How long after the music it ends.", 0, 600, whole=True),
       "picture_fade": num("Seconds the picture fades in and out, 0.5 to 10 in steps of 0.5.", 0.5, 10), "room_fade": num("Seconds the room sound fades in and out.", 0.5, 10), "room_to_music_fade": num("Seconds from the room sound to the music and back.", 0.5, 10),
       "file_name": text("Without its ending. Empty: the project's name."), "folder": text("Where files are saved, a full path that is there already."), "usual_folder": yes("Back to the usual folder."),
       "posters": yes("Also save a picture for each chapter and clip."), "poster_at": moment("The moment the full set's poster shows, seconds on the set."), "automatic_poster": yes("BoothSync picks the poster again."),
       "youtube_note": text("The end of the YouTube text: links, credits."), "artist": text("The name in the sound files."), "mp3_quality": text("Of an MP3 of the sound.", "standard", "high"),
       "editor_fps": text("Frames a second of the Premiere, Resolve and Final Cut files.", *ExportSettings.model_json_schema()["properties"]["fps"]["enum"]),
       "editor_song_sequences": yes("In those files, also one sequence for each song."), "editor_all_cameras": yes("Also one with every camera on its own track."), "editor_graded_clips": yes("Point them at ProRes files that have their color already. Big: save_files graded_clips makes them.")}, ("project_id",))
def set_video_details(ctx: Ctx, project_id: str, usual_folder: bool = False, automatic_poster: bool = False, **given: Any) -> dict:
    names = {"seconds_before_music": "lead_s", "seconds_after_music": "tail_s", "picture_fade": "picture_fade_s", "room_fade": "room_fade_s", "room_to_music_fade": "crossfade_s", "poster_at": "poster_t",
             "youtube_note": "description_note", "editor_fps": "fps", "editor_song_sequences": "song_sequences", "editor_all_cameras": "multicam_sequence", "editor_graded_clips": "graded_clips"}
    if (usual_folder and "folder" in given) or (automatic_poster and "poster_at" in given):
        raise Refused("Give the folder or usual_folder, and poster_at or automatic_poster: one of each.")
    body = {names.get(k, k): int(v) if k.startswith("seconds_") else v for k, v in given.items()} | ({"folder": None} if usual_folder else {}) | ({"poster_t": None} if automatic_poster else {})
    if not body:
        raise Refused("Say what to change.")
    ctx.steps.change(project_id, "AI: the video's start, end and files", lambda: ex.patch_settings(project_id, body, ctx.es, ctx.svc))
    return export_settings(ctx, project_id)


@tool("set_sound", "Set the sound of saved videos",
      "The room or crowd sound under the music, and how loud the video is, for the full set or for all clips (one setting for every clip). Only what you give changes.",
      {"project_id": PROJECT, "what": WHAT, "room_sound": text("Where the room sound comes from: a room sound's or a camera's id, or automatic."), "room_level": text("How loud the room is under the music. custom takes room_db.", "off", "low", "medium", "high", "custom"),
       "room_db": num("For custom: against the music.", -30, 0, whole=True), "take_music_out": yes("Take the speakers' music out of the room sound."),
       "how_taken_out": text("Full set only. subtract takes the music itself out, high_pass only cuts the lows.", "subtract", "high_pass"), "follow_the_music": yes("The room gets louder in breakdowns and into drops."),
       "loudness": text("Bring the whole mix to a loudness: YouTube's (-14 LUFS), or custom with lufs.", "off", "youtube", "custom"), "lufs": num("For custom.", -30, -6)}, ("project_id", "what"))
def set_sound(ctx: Ctx, project_id: str, what: str, room_sound: str | None = None, room_db: int | None = None, lufs: float | None = None, **given: Any) -> dict:
    clips = what == "clips"
    if clips and "how_taken_out" in given:
        raise Refused("how_taken_out is for the full set.")
    names = {"room_level": "level", "take_music_out": "remove_pa", "how_taken_out": "pa_method", "follow_the_music": "ride"}
    body = {names[k] if clips else f"crowd_{names[k]}": v for k, v in given.items() if k in names} | ({"loudness": given["loudness"]} if "loudness" in given else {})
    if room_sound is not None:
        body["camera_id" if clips else "room_camera_id"] = None if room_sound == "automatic" else room_sound
    if room_db is not None:
        body |= {"custom_db": int(room_db), "level": "custom"} if clips else {"crowd_custom_db": int(room_db), "crowd_level": "custom"}
    if lufs is not None:
        body |= {"loudness": "custom", "loudness_custom_lufs": lufs}
    if not body:
        raise Refused("Say what to change.")
    ctx.steps.change(project_id, f"AI: sound of the {'clips' if clips else 'full set'}",
                     lambda: clips_api.patch_crowd(project_id, body, ctx.svc) if clips else ex.patch_settings(project_id, body, ctx.es, ctx.svc))
    return export_said(ctx, project_id, "clip" if clips else "set")["sound"]


def _not_360(p, camera_id: str | None) -> None:
    if any(c.id == camera_id and is_360(c) for c in p.cameras):
        raise Refused("That is a 360 camera: use aim_angle, or aim_cut for one cut.")


@tool("set_framing", "Set what an upright video shows",
      "Which part of a camera's wide picture is in a clip or another upright or square video: `fixed` at `across`, or `follow` the DJ (BoothSync first looks for people, which takes a while). "
      "Not for a 360 camera: aim_angle and aim_cut turn those. For all videos of a camera, or with `clip_id` and `cut_at` only that cut (it is locked). Look with see_finished_frame.",
      {"project_id": PROJECT, "camera_id": text("The camera's id."), "clip_id": CLIP | {"description": "With cut_at: the clip the cut is in."}, "cut_at": moment("Only the clip's cut at this time (seconds on the set)."),
       "mode": text("How.", "fixed", "follow"), "across": num("For fixed: the middle of what is shown, 0 left to 1 right.", 0, 1), "same_as_camera": yes("Take the cut's own framing off again.")}, ("project_id",))
def set_framing(ctx: Ctx, project_id: str, camera_id: str | None = None, clip_id: str | None = None, cut_at: float | None = None, mode: str | None = None, across: float | None = None, same_as_camera: bool = False) -> dict:
    p = ctx.svc.load(project_id)
    if (clip_id is None) != (cut_at is None) or (camera_id is None) == (clip_id is None):
        raise Refused("Give camera_id, or clip_id with cut_at.")
    if same_as_camera and (cut_at is None or mode or across is not None):
        raise Refused("same_as_camera is for a cut, and goes alone.")
    if not same_as_camera and mode is None and across is None:
        raise Refused("Say what to change.")
    if mode == "follow" and across is not None:
        raise Refused("across is for fixed.")
    new = {"mode": mode or "fixed"} | ({"x": across} if across is not None else {})
    if clip_id is not None:
        find_clip(p, clip_id)
        shot = next((s for s in (ctx.es.view(project_id, clip_id)["edit"] or {}).get("shots", []) if s["start"] - 1e-6 <= cut_at < s["end"] - 1e-6), None)
        if shot is None:
            raise Refused("There's no cut there in the clip's own cuts. A clip that shares the set's cuts needs make_cuts first.")
        camera_id = shot["camera_id"]
        _not_360(p, camera_id)
        own = None if same_as_camera else Framing.model_validate((shot.get("framing") or {}) | new)
        ctx.steps.change(project_id, "AI: framing of a cut", lambda: ctx.es.patch_shots(project_id, [SetFramingOp(op="set_framing", t=cut_at, framing=own)], clip_id))
    else:
        find_camera_of(p, camera_id)
        _not_360(p, camera_id)
        ctx.steps.change(project_id, "AI: framing", lambda: framing.patch_framing(project_id, {camera_id: new}, ctx.svc))
    out: dict = {"framing": framing.get_framing(project_id, ctx.svc)["framing"].get(camera_id)} if clip_id is None else {"cut_framing": own and own.model_dump(mode="json")}
    if mode == "follow" and camera_id is not None:
        looking = framing.find_people(project_id, camera_id, ctx.svc)
        out |= {"looking_for_the_dj": bool(looking["jobs"]), **({"next": "Call wait."} if looking["jobs"] else {}),
                **({"holds_still": "Some of its recordings have no preview yet, so it can't follow in them."} if looking["no_proxy"] else {})}
    return out


# -- other files ------------------------------------------------------------------------

_FILES = ("sound_wav", "sound_m4a", "sound_mp3", "premiere", "final_cut", "clips_premiere", "clips_final_cut", "graded_clips", "poster", "clip_poster", "youtube_text", "test")


@tool("save_files", "Save sound, editor files and text",
      "Saves files other than the finished videos: the full set's sound on its own, a file for Premiere (`premiere`) or for Final Cut and Resolve (`final_cut`) of the full set or the clips, the picked poster, the YouTube text with chapters, "
      "`graded_clips` (ProRes with the color in, very big), or a `test`: 10 seconds of the video from `t`. This writes files: tell the user which and where, and ask first. Never writes over a file. "
      "An editor file can take a minute.",
      {"project_id": PROJECT, "what": text("Which.", *_FILES), "clip_ids": many("For clips: only these. Left out: all.", text("A clip's id.")), "t": moment("For test: from this time, seconds on the set.")}, ("project_id", "what"))
def save_files(ctx: Ctx, project_id: str, what: str, clip_ids: list[str] | None = None, t: float | None = None) -> dict:
    p, es, svc = ctx.svc.load(project_id), ctx.es, ctx.svc
    ids = [find_clip(p, i).id for i in dict.fromkeys(clip_ids or ())]
    queue, both = ctx.app.state.export_queue, {"exists": "both"}
    if ids and what not in ("clips_premiere", "clips_final_cut", "clip_poster", "test"):
        raise Refused("clip_ids is for the clips' files.")
    if what == "test":
        if len(ids) > 1:
            raise Refused("A test is of one clip, or of the full set.")
        start = next((c.start for c in p.clips if ids and c.id == ids[0]), None)
        if start is None:
            start = (ex.get_export(project_id, es)["effective"] or {}).get("start", 0.0)
        body = export_video.Test.model_validate({"for": "clip" if ids else "set", "clip_id": ids[0] if ids else None, "t": max(0.0, (start if t is None else t) - start)})
        export_video.test(project_id, body, es, svc)
        return {"next": "Call wait. It is saved with “test” in its name, in the folder export_settings says."}
    with ctx.steps.lock(project_id):
        if what.startswith("sound_") or what == "graded_clips":
            export_features.start_render(project_id, ({"graded": True} if what == "graded_clips" else {"audio": what.removeprefix("sound_")}) | both, es, svc, queue)
            return {"next": "Call wait, or save_progress for how far it is.", **save_progress(ctx, project_id)}
        if what == "premiere":
            got: dict = ex.write_premiere(project_id, ctx, both, es, svc)  # it only asks for the app
        elif what == "final_cut":
            got = export_features.write_fcp(project_id, both, es, svc)
        elif what == "clips_premiere":
            got = ex.write_clips(project_id, {"ids": ids or "all"}, es, svc)
        elif what == "clips_final_cut":
            got = export_features.write_fcp(project_id, {"ids": ids or "all"}, es, svc)
        elif what == "youtube_text":
            got = export_publish.save_description(project_id, both, es, svc)
        elif what == "clip_poster":
            if not ids:
                raise Refused("Say which clips: clip_ids.")
            got = {"paths": [export_publish.save_poster(project_id, both | {"clip_id": i}, es, svc)["path"] for i in ids]}
        else:
            got = export_publish.save_poster(project_id, both, es, svc)
    return {k: got[k] for k in ("path", "paths", "chapters_path", "exported", "skipped", "warnings") if got.get(k)}


@tool("change_save_line", "Change the line of videos being saved",
      "`continue` goes on with a line that stopped when BoothSync was closed, `retry` tries one that failed again, and `first` puts a waiting one at the front. stop_save takes one out. "
      "continue and retry write files that can be big: ask first.",
      {"project_id": PROJECT, "do": text("What.", "continue", "retry", "first"), "id": text("For retry and first: the video's id, from save_progress.")}, ("project_id", "do"))
def change_save_line(ctx: Ctx, project_id: str, do: str, id: str | None = None) -> dict:
    ctx.svc.load(project_id)
    queue = ctx.app.state.export_queue
    if do == "continue":
        queue.go_on()  # one line for every project, as in the app
        return save_progress(ctx, project_id)
    mine = {i["id"]: i for i in queue.view()["items"] if i["project_id"] == project_id}
    if id not in mine:
        raise Refused("That video isn't in this project's line.")
    if do == "retry":
        if mine[id]["status"] != "failed":
            raise Refused("That one didn't fail.")
        queue.retry(id)
    else:
        waiting = [i["id"] for i in queue.view()["items"] if i["status"] == "waiting"]
        if id not in waiting:
            raise Refused("That one isn't waiting.")
        queue.order([id, *(i for i in waiting if i != id)])
    return save_progress(ctx, project_id)
