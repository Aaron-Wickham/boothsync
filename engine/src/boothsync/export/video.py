"""A project's saved videos: which recipe the set and its clips use, and what that comes to."""
from __future__ import annotations

import dataclasses
import threading
import time
from collections.abc import Callable
from pathlib import Path

from boothsync import watermarks
from boothsync.export import recipe as rc
from boothsync.export.can_encode import can_encode
from boothsync.export.rate import CHOICES, camera_rates, fps_choice, plain, source_fps
from boothsync.export.recipe import Spec
from boothsync.export.watermark import drawn, shape_of
from boothsync.project.models import Fps, Project, Recipe

CLIP_FRAME = (1080, 1920)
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
    return own or rc.default_recipe(which, max((min(m.width, m.height) for _, m in _media(project)), default=None))


def frame_of(project: Project, which: str) -> tuple[int, int]:
    return (project.settings.width, project.settings.height) if which == "set" else CLIP_FRAME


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
    return dataclasses.replace(s, mark=drawn(r.watermark, s.w, s.h))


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
    return r.model_dump_json(exclude={"preset"} | ({"watermark"} if r.watermark is None else set()))


def clip_mark(project: Project) -> str:
    """The same for a clip: the watermark on it. A clip saved without one reads as it always did."""
    m = recipe_of(project, "clip").watermark
    return f":{m.model_dump_json()}" if m is not None and m.on else ""


def _enlarged(project: Project, spec: Spec) -> str | None:
    """One line on the cameras whose picture is smaller than the export."""
    small: dict[str, int] = {}
    seen = set()
    for cam, m in _media(project):
        seen.add(cam.id)
        if max(spec.w / m.width, spec.h / m.height) > 1.01:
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


def made_of(s: Spec, fps: Rate) -> dict:
    """What a video is made as, for the screens."""
    return {k: v for k, v in dataclasses.asdict(s).items() if k not in ("old_times", "mark")} | {"suffix": s.suffix, "fps": plain(fps)}


def preset_name(project: Project, which: str, mine: list[rc.Preset]) -> str | None:
    """The preset it is made as, when nothing was changed since it was picked."""
    r = recipe_of(project, which)
    named = next((p for p in [*rc.PRESETS, *mine] if p.id == r.preset), None)
    if named is None or (r if named in mine else r.model_copy(update={"watermark": None})) != named.recipe:
        return None
    return named.name


def video_view(project: Project, which: str, seconds: list[float], pace: Callable[[int, int], float], mine: list[rc.Preset]) -> dict:
    """What the Export screen shows of a recipe. `seconds`: how long each video it makes is (one for the set);
    `pace(w, h)`: how many seconds a second of picture that big is expected to take."""
    r, source, fps = recipe_of(project, which), source_fps(project), rate_of(project, which)
    s = spec_of(project, which, max(seconds, default=0.0))
    kinds = [*rc.presets_for(which == "clip"), *mine]
    named = next((p for p in [*rc.PRESETS, *mine] if p.id == r.preset), None)
    opts = rc.options(r, frame_of(project, which), source, camera_rates(project), able)
    small = _enlarged(project, s)
    uneven = any(abs(c.value / fps.value - round(c.value / fps.value)) > 0.01 for c in camera_rates(project))
    return {
        "for": which, "recipe": r.model_dump(mode="json"), "preset": {"id": named.id, "name": named.name, "mine": named in mine} if named else None,
        # a built-in one has no say in the watermark
        "changed": named is not None and (r if named in mine else r.model_copy(update={"watermark": None})) != named.recipe,
        "made": made_of(s, fps),
        "shape": shape_of(s.w, s.h), "watermark": {"x": s.mark.x, "y": s.mark.y, "w": s.mark.w, "h": s.mark.h, "percent": s.mark.percent, "enlarged": s.mark.enlarged} if s.mark else None,
        "last_watermark": was.model_dump(mode="json") if r.watermark is None and (was := watermarks.last()) is not None else None,
        "seconds": sum(seconds), "bytes": s.bytes(sum(seconds)), "render_s": round(pace(s.w, s.h) * sum(seconds)),
        "options": opts, "off": why_off(project, which), "notes": [x for x in (small, f"Motion can stutter at {plain(fps)}." if uneven else None) if x],
        "warnings": list(dict.fromkeys(w for x in (min(seconds), max(seconds)) for w in rc.limits(named, s, fps, x))) if seconds else [],
        "presets": [{"id": p.id, "name": p.name, "what": p.what, "mine": p in mine, "recipe": p.recipe.model_dump(mode="json")} for p in kinds],
    }
