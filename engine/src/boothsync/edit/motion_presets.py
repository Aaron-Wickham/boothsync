"""Motion's presets: eight built in, and the user's own (app-wide, `paths.app_dir()/motion_presets.json`).

A preset is one whole EffectSetting: on or off and every number of MotionParams, so applying it leaves nothing
of what was there before, and it fits any level (the whole set, a song, a section type, one cut).
`preset_of` says which preset a whole set's settings are, by what they come to: settings saved before there
were presets (a strength and the switches) match "subtle" when they are the old defaults. A missing or
unreadable file is no presets of the user's own, never an error.
"""
from __future__ import annotations

import json
import logging
import threading
import uuid

from pydantic import BaseModel, Field, ValidationError, field_validator

from boothsync.edit.effects import NUMBERS, switch_values, zoom_table
from boothsync.kept_entries import unread_entries
from boothsync.paths import app_dir
from boothsync.project.models import PART_KINDS, ZOOM_KINDS, EffectSetting, EffectSettings, MotionParams

log = logging.getLogger(__name__)
_lock = threading.Lock()
NAME_MAX = 40
USER_MAX = 50


class MotionPreset(BaseModel):
    id: str
    name: str = Field(min_length=1, max_length=NAME_MAX)
    detail: str = ""  # one line on what it looks like
    builtin: bool = False
    setting: EffectSetting

    @field_validator("name", mode="before")
    @classmethod
    def _tidy(cls, v):
        return " ".join(v.split()) if isinstance(v, str) else v


def _zoom(drop, build, hook, verse, groove, mix, breakdown, intro, outro) -> dict:
    return dict(drop=drop, build=build, hook=hook, verse=verse, groove=groove, mix=mix, breakdown=breakdown,
                intro=intro, outro=outro, other=mix)


_NONE = dict(direction="music", ease="linear", punch_pct=0, punch_beats=0.5, pulse_pct=0, pulse_every=1,
             pulse_kinds=["drop"], shake=0, shake_speed=0.8, pan_pct=1.2, aim="dj", drop_in="cut", drop_in_s=0.25,
             light="off", light_pct=60, light_beats=4, split_pct=0)


def _built(pid: str, name: str, detail: str, zoom: dict, **numbers) -> MotionPreset:
    return MotionPreset(id=pid, name=name, detail=detail, builtin=True,
                        setting=EffectSetting(on=True, params=MotionParams(zoom=zoom, **(_NONE | numbers))))


BUILTIN: tuple[MotionPreset, ...] = (
    MotionPreset(id="still", name="Still", detail="No motion. Every cut holds.", builtin=True, setting=EffectSetting(on=False)),
    _built("subtle", "Subtle", "Slow, small zooms you feel more than see.", zoom_table(50)),
    _built("cinematic", "Cinematic", "Long, smooth push-ins and slow pans.",
           _zoom(10, 9, 8, 7, 7, 6, 8, 7, 7), direction="in", ease="ease_in_out", pan_pct=2),
    _built("club", "Club", "Quick zooms that settle, and a hit on every drop.",
           _zoom(10, 8, 7, 5, 6, 4, 4, 4, 4), ease="ease_out", punch_pct=12, punch_beats=1),
    _built("bounce", "Bounce", "The picture bumps on every beat of a drop.",
           _zoom(3, 3, 2, 2, 2, 1.5, 1.5, 1.5, 1.5), pulse_pct=5, pulse_kinds=["drop", "hook"], punch_pct=8, punch_beats=1),
    _built("hype", "Hype", "Big snap zooms, a white flash into the drop, a bump on the beat.",
           _zoom(16, 14, 10, 7, 8, 6, 5, 5, 5), ease="snap", punch_pct=18, punch_beats=2, pulse_pct=3,
           drop_in="flash", drop_in_s=0.3),
    _built("handheld", "Handheld", "Like someone is holding the camera.",
           _zoom(4, 4, 3, 3, 3, 2, 2, 2, 2), ease="ease_in_out", shake=50, shake_speed=0.6, pan_pct=0),
    _built("strobe", "Strobe", "A whip into the drop, then white flashes on the beat.",
           _zoom(8, 10, 6, 4, 5, 3, 3, 3, 3), ease="ease_in", punch_pct=14, punch_beats=1, drop_in="whip", drop_in_s=0.2,
           light="strobe", light_pct=65, light_beats=4, split_pct=70),
)


def _number(key, label, default, lo, hi, step, unit, **more) -> dict:
    return {"key": key, "label": label, "type": "number", "default": default, "min": lo, "max": hi, "step": step,
            "unit": unit, "mp4_only": False, **more}


def _choice(key, label, default, options, **more) -> dict:
    return {"key": key, "label": label, "type": "choice", "default": default,
            "options": [{"value": v, "label": t} for v, t in options], "mp4_only": False, **more}


_KINDS = [(k, {"mix": "Mix"}.get(k, k.capitalize())) for k in PART_KINDS]

# every number of MotionParams, for the screens: `needs`: the number that must be more than its off value for this one
# to do anything
FIELDS: list[dict] = [
    _number("zoom_pct", "Zoom", 6, 0, 30, 0.5, "%", per_kind="zoom", kinds=list(ZOOM_KINDS)),
    _choice("direction", "Direction", "music", [("music", "With the music"), ("in", "In"), ("out", "Out"), ("alternate", "Take turns")]),
    _choice("ease", "Ease", "linear", [("linear", "Even"), ("ease_in", "Speed up"), ("ease_out", "Slow down"),
                                       ("ease_in_out", "Smooth"), ("snap", "Snap")]),
    _number("punch_pct", "Punch on the drop", 0, 0, 30, 0.5, "%"),
    _number("punch_beats", "Punch length", 0.5, 0.25, 4, 0.25, "beats", needs="punch_pct"),
    _number("pulse_pct", "Beat pulse", 0, 0, 10, 0.5, "%"),
    _choice("pulse_every", "Pulse on", 1, [(1, "Every beat"), (2, "Every 2"), (4, "Every bar")], needs="pulse_pct"),
    {**_choice("pulse_kinds", "Pulse in", ["drop"], _KINDS, needs="pulse_pct"), "type": "choices"},
    _number("shake", "Handheld", 0, 0, 100, 1, "%"),
    _number("shake_speed", "Handheld speed", 0.8, 0.2, 4, 0.1, "Hz", needs="shake"),
    _number("pan_pct", "Slow pan on wide shots", 1.2, 0, 5, 0.1, "% a second"),
    _choice("aim", "Aim", "dj", [("dj", "At the DJ"), ("centre", "Center")]),
    _choice("drop_in", "Into the drop", "cut", [("cut", "Cut"), ("flash", "Flash"), ("whip", "Whip")]),
    _number("drop_in_s", "Length", 0.25, 0.05, 1, 0.05, "s", needs="drop_in"),
    _choice("light", "Lights on the drop", "off", [("off", "Off"), ("flash", "Flash"), ("strobe", "Strobe")]),
    _number("light_pct", "Brightness", 60, 0, 100, 1, "%", needs="light"),
    _number("light_beats", "Length", 4, 0.5, 8, 0.5, "beats", needs="light"),
    {**_number("split_pct", "Color split on the drop", 0, 0, 100, 1, "%"), "mp4_only": True},
]


# -- the user's own ---------------------------------------------------------------


def presets_path():
    return app_dir() / "motion_presets.json"


def user_presets() -> list[MotionPreset]:
    try:
        raw = json.loads(presets_path().read_text(encoding="utf-8"))
    except FileNotFoundError:
        return []
    except (OSError, ValueError) as exc:
        log.warning("ignoring unreadable %s: %s", presets_path(), exc)
        return []
    out = []
    for x in raw if isinstance(raw, list) else []:
        try:
            out.append(MotionPreset.model_validate(x).model_copy(update={"builtin": False}))
        except ValidationError as exc:
            log.warning("ignoring a motion preset in %s: %s", presets_path(), exc)
    return out


def all_presets() -> list[MotionPreset]:
    return [*BUILTIN, *user_presets()]


def find(preset_id: str) -> MotionPreset | None:
    return next((p for p in all_presets() if p.id == preset_id), None)


def _write(presets: list[MotionPreset]) -> None:
    from boothsync.project.store import _atomic_write  # lazy: project.store imports the models

    presets_path().parent.mkdir(parents=True, exist_ok=True)
    kept = unread_entries(presets_path(), MotionPreset)
    _atomic_write(presets_path(), json.dumps([*(p.model_dump(mode="json") for p in presets), *kept], indent=2))


def save_preset(name: str, setting: EffectSetting) -> MotionPreset:
    """Saved under `name`; one of the user's own by that name (whatever its case) is replaced. ValueError for a
    built-in's name, or past USER_MAX. Every number is written down, so it never leans on a project's switches."""
    params = MotionParams.model_validate(numbers_of(EffectSettings(motion=setting)))
    new = MotionPreset(id=f"user-{uuid.uuid4().hex[:8]}", name=name, setting=EffectSetting(on=setting.on, intensity=setting.intensity, params=params))
    key = new.name.casefold()
    if any(p.name.casefold() == key for p in BUILTIN):
        raise ValueError(f"{new.name} is one of the app's own presets. Pick another name.")
    with _lock:
        have = user_presets()
        old = next((p for p in have if p.name.casefold() == key), None)
        if old is not None:
            new = new.model_copy(update={"id": old.id})
            have = [new if p is old else p for p in have]
        elif len(have) >= USER_MAX:
            raise ValueError(f"You can keep {USER_MAX} presets. Delete one first.")
        else:
            have.append(new)
        _write(have)
    return new


def rename_preset(preset_id: str, name: str) -> MotionPreset | None:
    """The user's own preset under a new name; None when it is gone. ValueError for a name another preset has."""
    with _lock:
        have = user_presets()
        old = next((p for p in have if p.id == preset_id), None)
        if old is None:
            return None
        new = MotionPreset(id=old.id, name=name, setting=old.setting)
        key = new.name.casefold()
        if any(p.name.casefold() == key for p in BUILTIN):
            raise ValueError(f"{new.name} is one of the app's own presets. Pick another name.")
        if any(p is not old and p.name.casefold() == key for p in have):
            raise ValueError(f"You already have a preset named {new.name}.")
        _write([new if p is old else p for p in have])
    return new


def delete_preset(preset_id: str) -> bool:
    with _lock:
        have = user_presets()
        kept = [p for p in have if p.id != preset_id]
        if len(kept) == len(have):
            return False
        _write(kept)
    return True


# -- what settings come to ----------------------------------------------------------


def numbers_of(fx: EffectSettings) -> dict:
    """Every number of the whole set's Motion, whatever they come from (its own params, its strength, the
    switches): MotionParams with nothing left out. `zoom` has every section type; `zoom_pct` is not used."""
    m = fx.motion
    p = m.params or MotionParams()
    if p.sets_zoom():
        given = p.zoom or {}
        zoom = {k: given.get(k, p.zoom_pct) for k in ZOOM_KINDS}
        strength = zoom_table(m.intensity)
        zoom = {k: strength[k] if v is None else v for k, v in zoom.items()}
    else:
        zoom = zoom_table(m.intensity)
    out = switch_values(fx)
    out.update({k: v for k in NUMBERS if (v := getattr(p, k)) is not None})
    if p.drop_in is not None and p.drop_in_s is None:
        out["drop_in_s"] = 0.15 if p.drop_in == "whip" else 0.25
    return {"zoom": {k: float(v) for k, v in zoom.items()}, **out}


def _look(fx: EffectSettings) -> dict | None:
    """The numbers that show, for telling two settings apart: a length with nothing to last is left out."""
    if not fx.motion.on:
        return None
    n = numbers_of(fx)
    n["pulse_kinds"] = sorted(set(n["pulse_kinds"]))
    if not n["pulse_kinds"]:
        n["pulse_pct"] = 0
    if n["light_pct"] == 0:
        n["light"] = "off"
    for key, off, rest in (("punch_pct", 0, ["punch_beats"]), ("pulse_pct", 0, ["pulse_every", "pulse_kinds"]),
                           ("shake", 0, ["shake_speed"]), ("drop_in", "cut", ["drop_in_s"]),
                           ("light", "off", ["light_pct", "light_beats"])):
        if n[key] == off:
            for r in rest:
                n.pop(r)
    return n


def preset_of(fx: EffectSettings) -> str:
    """The id of the preset the whole set's Motion is, or "custom". Settings of their own on a song, a section or a
    cut don't change the answer (the edit view counts them apart)."""
    look = _look(fx)
    return next((p.id for p in all_presets() if _look(EffectSettings(motion=p.setting)) == look), "custom")


def nearest_builtin(fx: EffectSettings) -> MotionPreset:
    """The app's own preset the whole set's Motion is most like: for settings saved as a strength (Off, Low, Medium,
    High) and switches, before there were presets. The look is compared: the zooms where they show most, then what happens on a drop."""
    if not fx.motion.on or fx.motion.intensity <= 0:
        return BUILTIN[0]
    n = numbers_of(fx)

    def far(p: MotionPreset) -> float:
        m = numbers_of(EffectSettings(motion=p.setting))
        busy = ("drop", "build", "hook", "verse", "groove")
        zooms = sum(abs(n["zoom"][k] - m["zoom"][k]) for k in busy) / len(busy)
        return (zooms + 0.25 * abs(n["punch_pct"] - m["punch_pct"]) + abs(n["pulse_pct"] - m["pulse_pct"])
                + 0.1 * abs(n["shake"] - m["shake"]) + 3 * (n["drop_in"] != m["drop_in"]) + 3 * (n["light"] != m["light"]))

    return min(BUILTIN[1:], key=far)


def with_motion(fx: EffectSettings, motion: EffectSetting) -> EffectSettings:
    """`fx` with `motion` for the whole set, the older switches moved to say the same as its numbers."""
    p = motion.params
    upd: dict = {"motion": motion}
    if p is not None:
        for key, switch, on in (("aim", "aim_at_dj", lambda v: v == "dj"), ("pan_pct", "pan_wides", lambda v: v > 0),
                                ("punch_pct", "snap_on_drop", lambda v: v > 0), ("pulse_pct", "beat_pulse", lambda v: v > 0),
                                ("drop_in", "drop_in", lambda v: "off" if v == "cut" else v)):
            v = getattr(p, key)
            if v is not None:
                upd[switch] = on(v)
    return fx.model_copy(update=upd)


SWITCH_NUMBERS = {"aim_at_dj": ("aim",), "pan_wides": ("pan_pct",), "snap_on_drop": ("punch_pct", "punch_beats"),
                  "beat_pulse": ("pulse_pct", "pulse_every", "pulse_kinds"), "drop_in": ("drop_in", "drop_in_s")}


def switched(fx: EffectSettings, keys) -> EffectSettings:
    """`fx` after the older switches in `keys` were set by hand: the whole set's numbers for them give way."""
    drop = {n for k in keys for n in SWITCH_NUMBERS.get(k, ())}
    p = fx.motion.params
    if p is None or not drop:
        return fx
    left = MotionParams.model_validate({k: v for k, v in p.model_dump().items() if k not in drop})
    return fx.model_copy(update={"motion": EffectSetting.model_validate(fx.motion.model_dump() | {"params": left.model_dump()})})
