"""A project's saved videos: which recipe the set and its clips use, and what that comes to."""
from __future__ import annotations

import dataclasses
import hashlib
import json
import threading
import time
from collections.abc import Callable
from pathlib import Path

from boothsync import watermarks
from boothsync.camera_colour import full_range, profile_of
from boothsync.export import recipe as rc
from boothsync.export.can_encode import can_encode
from boothsync.export.rate import CHOICES, camera_rates, fps_choice, plain, source_fps
from boothsync.export.recipe import Spec
from boothsync.export.watermark import drawn, first_place_said, shape_of
from boothsync.media.probe import aspect_label
from boothsync.media.working import white_of
from boothsync.project.models import Fps, Project, Recipe

CLIP_FRAME = (1080, 1920)
CUTS = {"9:16": (1080, 1920), "4:5": (1080, 1350), "1:1": (1080, 1080)}  # what the cuts are laid in; the saved size is the recipe's
WHICH = ("set", "clip")
ASK_AGAIN_S = 600.0  # a format this Mac refused isn't tried again for this long
_refused: dict[tuple, float] = {}


_asking = threading.Lock()  # screens ask side by side: one trial answers them all
SMALL = (1280, 720, 30.0)


def able(codec: str, w: int, h: int, fps: float) -> bool:
    """Whether this Mac's encoder makes such a video. One that can't make even a small one isn't tried at every size:
    a trial of an encoder that hangs takes 20 s."""
    if (w, h, fps) != SMALL and not able(codec, *SMALL):
        return False
    key = (codec, w, h, round(fps, 3))
    with _asking:
        if time.monotonic() - _refused.get(key, -1e9) < ASK_AGAIN_S:
            return False
        if can_encode(codec, w, h, fps):
            return True
        _refused[key] = time.monotonic()
        return False


def _media(project: Project):
    return [(c, m) for c in project.cameras for r in c.recordings for m in r.media if m.width and m.height]


def recipe_of(project: Project, which: str) -> Recipe:
    own = project.export_settings.video if which == "set" else project.clip_video
    if own is not None:
        return said_once(project, which, own)
    return rc.default_recipe(which, max((min(m.width, m.height) for _, m in _media(project)), default=None))


def own_frame(project: Project, which: str) -> tuple[int, int]:
    return (project.settings.width, project.settings.height) if which == "set" else CLIP_FRAME


def said_once(project: Project, which: str, r: Recipe) -> Recipe:
    """The recipe with its shape as "own" when that is the one it names, and no Fit where there is nothing to fit."""
    if r.shape != "own":
        w, h = own_frame(project, which)
        if abs(w / h - rc.SHAPES[r.shape]) < 0.01:
            r = r.model_copy(update={"shape": "own"})
    return r.model_copy(update={"fit": False}) if r.fit and r.shape == "own" and which == "set" else r


def frame_of(project: Project, which: str) -> tuple[float, float]:
    """The video's shape, at its full size."""
    return rc.frame_for(recipe_of(project, which).shape, own_frame(project, which))


def cut_frame(project: Project, which: str) -> tuple[int, int] | None:
    """The size the cuts are laid in with each camera framed for it; None: the project's own, nothing to frame."""
    r = recipe_of(project, which)
    if r.fit:
        return None if which == "set" else (project.settings.width, project.settings.height)
    if r.shape == "own":
        return None if which == "set" else CLIP_FRAME
    return CUTS[r.shape]


def crops(project: Project, which: str) -> bool:
    """Whether the framing decides what the video shows."""
    return not recipe_of(project, which).fit and cut_frame(project, which) is not None


def shape_name(w: float, h: float) -> str:
    return next((n for n, v in rc.SHAPES.items() if abs(v - w / h) < 0.01), None) or aspect_label(round(w), round(h))


def shape_word(project: Project) -> str:
    """What a set in another shape has after its name, so it lies beside the wide one."""
    shape = recipe_of(project, "set").shape
    return "" if shape == "own" else f" {shape.replace(':', 'x')}"


def own_say(r: Recipe) -> Recipe:
    """What a built-in preset has a say in: not the shape or the watermark."""
    return r.model_copy(update={"watermark": None, "shape": "own", "fit": False})


def rate_of(project: Project, which: str) -> Fps:
    return rc.fps_of_recipe(recipe_of(project, which), source_fps(project))


def at_video_rate(project: Project, which: str) -> Project:
    """The project as its video is cut: at the recipe's frame rate instead of the editors' files' (export/rate.py)."""
    fps, source = recipe_of(project, which).fps, source_fps(project)
    if fps != "source":  # by an editor's name for that rate where there is one: videos saved before recipes carry it in their fingerprint
        want = rate_of(project, which)
        fps = next((c for c in CHOICES if fps_choice(c, source) == want), f"={fps}")
    s = project.export_settings.model_copy(update={"fps": fps})
    return project.model_copy(update={"export_settings": s})


def spec_of(project: Project, which: str, seconds: float) -> Spec:
    r = recipe_of(project, which)
    s = rc.resolve(r, frame_of(project, which), rate_of(project, which), seconds)
    return dataclasses.replace(s, fit=r.fit, mark=drawn(r.watermark, s.w, s.h))


def mark(project: Project) -> str:
    """What only the set's video follows, for its fingerprint. An older project's recipe reads as it did then, so a
    video saved before there were recipes still reads as saved."""
    r = recipe_of(project, "set")
    if r.watermark is None or not r.watermark.on:  # (switched off: the video is the one without)
        r = r.model_copy(update={"watermark": None})
    for quality, times in (("small", 0.5), ("standard", 1.0), ("best", 1.8)):
        if r.old_times == times and r.size in ("project", "1080", "2160"):
            was = Recipe(codec=r.codec, size=r.size, fps=r.fps, old_times=times)
            if r == (was if r.codec != "prores" else was.model_copy(update={"container": "mov", "sound": "pcm24"})):
                return f"{r.size}:{quality}:{r.codec}"
    said = r.model_dump_json(exclude={"preset"} | ({"watermark"} if r.watermark is None else set()) | ({"shape"} if r.shape == "own" else set()) | (set() if r.fit else {"fit"}) | (set() if r.hdr else {"hdr"}))
    return said + (framing_said(project) if crops(project, "set") else "") + _placed(project, "set", r)


def _placed(project: Project, which: str, r: Recipe) -> str:
    if r.watermark is None:
        return ""
    s = rc.resolve(r, frame_of(project, which), rate_of(project, which), 1.0)
    return first_place_said(r.watermark, s.w, s.h)


def framing_said(project: Project) -> str:
    return json.dumps({k: v.model_dump(mode="json") for k, v in sorted(project.vertical_framing.items())})


def clip_mark(project: Project) -> str:
    """The same for a clip's video. One saved before clips had settings of their own still reads as saved."""
    r = recipe_of(project, "clip")
    if r.watermark is None or not r.watermark.on:
        r = r.model_copy(update={"watermark": None})
    if r.old_times is not None and r == Recipe(codec=r.codec, fps=r.fps, old_times=r.old_times):
        return ""
    return ":" + r.model_dump_json(exclude={"preset"} | (set() if r.hdr else {"hdr"})) + _placed(project, "clip", r)


def _enlarged(project: Project, spec: Spec, which: str) -> str | None:
    """One line on the cameras whose picture is smaller than the export."""
    w, h = spec.w, spec.h
    if spec.fit:  # the part of it the picture has
        k = min(w / project.settings.width, h / project.settings.height)
        w, h = project.settings.width * k, project.settings.height * k
    small: dict[str, int] = {}
    seen = set()
    for cam, m in _media(project):
        seen.add(cam.id)
        if max(w / m.width, h / m.height) > 1.01:
            small[cam.label] = min(small.get(cam.label, 10**6), min(m.width, m.height))
    if not small:
        return None
    if len(small) == len(seen):
        return f"Enlarged from {_tall(max(small.values()))}: not sharper."
    if len(small) == 1:
        name, side = next(iter(small.items()))
        return f"{name} films in {_tall(side)}, so its shots are enlarged."
    return f"{len(small)} cameras film smaller than this, so their shots are enlarged."


def _tall(side: int) -> str:
    return "4K" if side == 2160 else "5.3K" if side in (2988, 2990) else f"{side}p"


def why_off(project: Project, which: str) -> str | None:
    """Why this Mac can't make the video its recipe asks for, in words; None when it can."""
    r, fps = recipe_of(project, which), rate_of(project, which)
    s = spec_of(project, which, 60)
    if s.mark is not None and not Path(s.mark.path).is_file():
        return "Your watermark's image is gone. Add it again."
    if able(r.codec, s.w, s.h, fps.value) or not able(r.codec, 1280, 720, 30.0):  # (or it has no encoder at all: software)
        return None
    size = rc.SIZES.get(r.size) or f"{s.w} × {s.h}"
    return f"{size} needs HEVC or ProRes on this Mac" if r.codec == "h264" else f"This Mac can't make {size} in {rc.FORMATS[r.codec]}"


def made_of(s: Spec, fps: Fps) -> dict:
    """What a video is made as, for the screens."""
    return {k: v for k, v in dataclasses.asdict(s).items() if k not in ("old_times", "mark")} | {"suffix": s.suffix, "fps": plain(fps)}


def no_hdr(project: Project, r: Recipe) -> str | None:
    """Why HDR can't be picked, in words; None when it can."""
    if r.codec == "h264":
        return "HDR needs HEVC or ProRes"
    if not any(white_of(profile_of(x), full_range(x)) > 1 for c in project.cameras for x in c.recordings if x.media):
        return "No camera filmed in log or HDR"
    return None


def preset_name(project: Project, which: str, mine: list[rc.Preset]) -> str | None:
    """The preset it is made as, when nothing was changed since it was picked."""
    r = recipe_of(project, which)
    named = next((p for p in [*rc.PRESETS, *mine] if p.id == r.preset), None)
    if named is None or (r if named in mine else own_say(r)) != (said_once(project, which, named.recipe) if named in mine else named.recipe):
        return None
    return named.name


def video_view(project: Project, which: str, seconds: list[float], pace: Callable[[Spec], float], mine: list[rc.Preset]) -> dict:
    """What the Export screen shows of a recipe. `seconds`: how long each video it makes is (one for the set);
    `pace(spec)`: how many seconds a second of such a picture is expected to take."""
    r, source, fps = recipe_of(project, which), source_fps(project), rate_of(project, which)
    s = spec_of(project, which, max(seconds, default=0.0))
    mine = [dataclasses.replace(p, recipe=said_once(project, which, p.recipe)) for p in mine]
    own = own_frame(project, which)
    shapes = [{"id": "own", "label": shape_name(*own)}, *({"id": n, "label": n} for n, v in rc.SHAPES.items() if abs(own[0] / own[1] - v) >= 0.01)]
    suits = {x["id"]: {p.id for p in rc.presets_for(*rc.frame_for(x["id"], own))} for x in shapes}
    kinds = [p for p in rc.PRESETS if any(p.id in s for s in suits.values())]
    named = next((p for p in [*rc.PRESETS, *mine] if p.id == r.preset), None)
    opts = rc.options(r, frame_of(project, which), source, camera_rates(project), able)
    small = _enlarged(project, s, which)
    uneven = any(abs(c.value / fps.value - round(c.value / fps.value)) > 0.01 for c in camera_rates(project))
    return {
        "for": which, "recipe": r.model_dump(mode="json"), "preset": {"id": named.id, "name": named.name, "mine": named in mine} if named else None,
        # a built-in one has no say in the shape or the watermark
        "changed": named is not None and (r if named in mine else own_say(r)) != named.recipe,
        "made": made_of(s, fps),
        "shapes": shapes, "crops": crops(project, which),
        "framed": hashlib.sha1(framing_said(project).encode()).hexdigest()[:12] if crops(project, which) else None,
        "shape": shape_of(s.w, s.h), "watermark": {"x": s.mark.x, "y": s.mark.y, "w": s.mark.w, "h": s.mark.h, "percent": s.mark.percent, "enlarged": s.mark.enlarged} if s.mark else None,
        "last_watermark": was.model_dump(mode="json") if r.watermark is None and (was := watermarks.last()) is not None else None,
        "seconds": sum(seconds), "bytes": s.bytes(sum(seconds)), "render_s": round(pace(s) * sum(seconds)),
        "options": opts, "no_hdr": no_hdr(project, r), "off": why_off(project, which), "notes": [x for x in (small, f"Motion can stutter at {plain(fps)}." if uneven else None) if x],
        "warnings": list(dict.fromkeys(w for x in (min(seconds), max(seconds)) for w in rc.limits(named, s, fps, x))) if seconds else [],
        "presets": [{"id": p.id, "name": p.name, "what": p.what, "mine": p in mine, "recipe": p.recipe.model_dump(mode="json"),
                     "shapes": [i for i, ids in suits.items() if p.id in ids]} for p in [*kinds, *mine]],
    }
