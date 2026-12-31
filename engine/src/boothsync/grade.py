"""How a picture is coloured, as one table. The camera's conversion to normal colour, its match and the look over the
set are worked out together, once, and the app's preview, the held frames, the posters and the MP4 all draw with that
table: 65 points a side, read as tetrahedra everywhere (ffmpeg's lut3d, `media.color.apply_cube`, ui/src/lib/liveColour.ts)."""
from __future__ import annotations

import hashlib
import logging
import struct
import threading
import time
from collections import OrderedDict
from collections.abc import Callable, Sequence
from dataclasses import dataclass, replace
from functools import lru_cache
from pathlib import Path

import numpy as np

from boothsync import areas, grade_tools
from boothsync.camera_colour import full_range, is_log, preview_lut, profile_of, rec_lut
from boothsync.colour_match import apply as apply_match
from boothsync.detail import NONE, Detail, detail_of, faded, filters as detail_filters
from boothsync.export.timeline import CutColour, Lumetri
from boothsync.looks import apply_look, is_file, is_plain
from boothsync.look_files import missing, table_path
from boothsync.media.color import apply_cube, converter, own_cube_path, read_cube, write_cube
from boothsync.media.ffmpeg import lut_filter
from boothsync.media.log_write import written_in
from boothsync.media.working import Light, from_picture, into, white_of
from boothsync.follow import Way, way_of
from boothsync.project.grading import Area, Grade, OneColour
from boothsync.project.models import Camera, ColourLook, LightStretch, Project, Recording, SectionGrade

log = logging.getLogger(__name__)

POINTS = 65
_UNUSED_S = 14 * 86400  # a table file no export has used for this long is thrown away
_guard = threading.Lock()
VERSION = 8  # raised when the maths here changes: files made from it are kept between exports


@dataclass(frozen=True)
class LookFile:
    """One of the user's colour files: its table, and the log it expects to be given (None: normal colour)."""

    path: Path
    made_for: str | None = None


@dataclass(frozen=True)
class Look:
    """The camera's log / HDR conversion (`lut`, worked out exactly when `profile` says which), its colour match, the
    grades on it (the whole set's first), and the look over them: `mood`, drawn by `file` when it is a colour file."""

    lut: Path | None = None
    lumetri: Lumetri | None = None
    mood: ColourLook | None = None
    profile: str | None = None
    full_range: bool = False
    grades: tuple[Grade, ...] = ()
    file: LookFile | None = None
    end: Look | None = None  # what it has become when `over` (the timeline's frames) is over: mixed in evenly
    over: tuple[int, int] | None = None
    was: str | None = None  # how a picture that has its normal colour already was filmed: how bright its white was
    way: Way | None = None  # where the DJ is, for the areas that follow them
    round: bool = False  # it is for a view of a 360 picture (`framed`)
    only: OneColour | None = None  # everything but this colour in grey, while it is being picked

    @property
    def plain(self) -> bool:
        return self.table_plain and not any(self.detail.drawn) and not self.areas and self.end is None

    @property
    def areas(self) -> tuple[Area, ...]:
        """Every level's areas; none while one colour is being picked."""
        return () if self.only is not None else tuple(a for g in self.grades for a in g.areas)

    @property
    def around(self) -> Look:
        """The look outside every area."""
        return replace(self, grades=tuple(g.model_copy(update={"areas": []}) for g in self.grades)) if any(g.areas for g in self.grades) else self

    @property
    def follows(self) -> bool:
        """An area of it goes where the DJ does."""
        return self.way is not None and any(a.follow is not None for a in self.areas)

    def at(self, t: float) -> Look:
        """The look at one time of the recording: its areas where they are then."""
        if self.way is None:
            return self
        grades = tuple(g.model_copy(update={"areas": [areas.placed(a, self.way, t) for a in g.areas]}) if g.areas else g for g in self.grades)
        return replace(self, grades=grades, way=None, end=self.end and self.end.at(t))

    def framed(self, aspect: float) -> Look:
        """The look for a 360 view `aspect` times as wide as high. Areas are put on the 16:9 picture the screens draw, which
        such a view is the middle of (sphere.wide_of); the DJ's way is in the same view at 16:9."""
        wide = 16 / 9
        if abs(aspect - wide) < 0.01:
            return replace(self, round=False)
        kx, ky = max(1.0, wide / aspect), max(1.0, aspect / wide)
        # the way's 16:9 has the view's `fov` across, as it is; this one has it along its longer side
        wx, wy = 1 / min(1.0, aspect), max(1.0, aspect) / wide

        def put(p: tuple[float, float], x: float, y: float) -> tuple[float, float]:
            return round(0.5 + (p[0] - 0.5) * x, 5), round(0.5 + (p[1] - 0.5) * y, 5)

        def there(a: Area) -> Area:
            x, y = put((a.x, a.y), kx, ky)
            return a.model_copy(update={"x": x, "y": y, "w": a.w * kx, "h": a.h * ky, "follow": put(a.follow, kx, ky) if a.follow is not None else None})

        grades = tuple(g.model_copy(update={"areas": [there(a) for a in g.areas]}) if g.areas else g for g in self.grades)
        way = replace(self.way, points=tuple(put(p, wx, wy) for p in self.way.points)) if self.way is not None and self.follows else self.way
        return replace(self, round=False, grades=grades, way=way, end=self.end and self.end.framed(aspect))

    def inside(self, a: Area) -> Look:
        """The look where the area is."""
        around = self.around
        return replace(around, grades=(*around.grades, a.grade))

    @property
    def detail(self) -> Detail:
        return detail_of(self.grades)

    @property
    def table_plain(self) -> bool:
        """Nothing changes the whole picture's colour: only areas and Detail's filters, if anything, are left to draw."""
        return (self.lut is None and self.lumetri is None and not self.graded and not self.detail.fade
                and (self.file is None if is_file(self.mood) else is_plain(self.mood)))

    @property
    def graded(self) -> bool:
        return self.only is not None or any(g.moves_colour for g in self.grades)


def key(look: Look) -> str:
    """The same for two looks that draw the same, and new when a colour file changes."""
    lut = (str(look.lut), look.lut.stat().st_mtime_ns) if look.lut is not None else None
    lum = tuple(look.lumetri.model_dump().values()) if look.lumetri is not None else None
    mood = (look.mood.name, look.mood.strength) if not is_plain(look.mood) else None
    more: tuple = ()
    if look.graded or look.file is not None or look.detail != NONE or look.areas:
        file = (str(look.file.path), look.file.path.stat().st_mtime_ns, look.file.made_for) if look.file is not None else None
        more = (tuple(g.model_dump_json() for g in look.grades if not g.plain), file, look.was, look.profile, look.full_range,
                look.only.model_dump_json() if look.only is not None else None, *((look.way.name,) if look.follows else ()))
    return hashlib.sha256(repr((VERSION, lut, lum, mood, *more)).encode()).hexdigest()[:12]


_named: OrderedDict[str, Look] = OrderedDict()


def named(look: Look) -> str:
    """Its key, and the look kept for it: the app asks for a table or a still by that name (`by_name`)."""
    k = key(look)
    with _guard:
        _named[k] = look
        _named.move_to_end(k)
        while len(_named) > 8192:  # every section and graded cut has its own, on every recording it shows
            _named.popitem(last=False)
    return k


def by_name(k: str | None) -> Look | None:
    """The look a key was given for; None when it isn't known (the engine started again) or its colour file changed."""
    with _guard:
        look = _named.get(k) if k else None
    try:
        return look if look is not None and key(look) == k else None
    except OSError:
        return None


def _input(look: Look) -> Callable[[np.ndarray], np.ndarray] | None:
    if look.lut is None:
        return None
    exact = converter(look.profile, look.full_range) if look.profile is not None else None
    if exact is not None:
        return exact
    cube = read_cube(look.lut)
    return lambda v: apply_cube(cube, v)


@lru_cache(maxsize=8)
def _file_cube(path: str, _mtime_ns: int) -> np.ndarray:
    return read_cube(Path(path))


def _light(look: Look, v: np.ndarray, normal: np.ndarray) -> Light:
    """The light the tools work on. A picture already matched, or converted, is taken back to light from what it is now."""
    if look.lumetri is None and look.profile is not None and look.lut is not None:
        return into(v, look.profile, look.full_range, lambda _: normal, own_file=look.lut == own_cube_path(look.profile))
    return from_picture(normal, white_of(look.profile or look.was, look.full_range))


def _through_file(look: Look, v: np.ndarray, picture: np.ndarray, light: Light | None, before: Light | None) -> np.ndarray:
    """The picture as the user's colour file has it. One made for log is given log: the light, written as that log would."""
    assert look.file is not None and look.mood is not None
    log = look.file.made_for
    if log is None:
        given = picture
    else:
        # the curves are drawn on the picture, so the light is read back from it when there are any
        drawn = any(g.curves for g in look.grades)
        given = written_in(from_picture(picture, light.white) if drawn else light, log)
        if log == look.profile and look.lut is not None:  # filmed in it: the file's own values, moved by what was changed
            given = np.asarray(v, dtype=np.float64) + given - written_in(before, log)
    out = np.clip(apply_cube(_file_cube(str(look.file.path), look.file.path.stat().st_mtime_ns), np.clip(given, 0.0, 1.0)), 0.0, 1.0)
    return picture + (out - picture) * look.mood.strength / 100


def values(look: Look, rgb: np.ndarray) -> np.ndarray:
    """(..., 3) picture values as filmed -> as the look draws them."""
    v = out = np.asarray(rgb, dtype=np.float64)
    fn = _input(look)
    if fn is not None:
        out = np.clip(fn(out), 0.0, 1.0)
    normal = out
    if look.lumetri is not None:
        out = apply_match(out, look.lumetri)
    filed = look.file is not None and not is_plain(look.mood)
    light = before = None
    if look.graded or (filed and look.file.made_for is not None):
        before = _light(look, v, out)
        light, own = grade_tools.develop(before, look.grades, look.only)
        if look.graded:
            out = grade_tools.finish(light, own)
    if filed:
        if before is not None and look.lumetri is not None:  # the match is one of the changes the file is given
            before = _light(replace(look, lumetri=None), v, normal)
        out = _through_file(look, v, out, light, before)
    elif not is_file(look.mood):
        out = apply_look(out, look.mood)
    return faded(np.clip(out, 0.0, 1.0), look.detail.fade)


def grid(size: int) -> np.ndarray:
    """(size^3, 3) evenly spaced colours, red varying fastest, as a .cube lists them."""
    x = np.linspace(0.0, 1.0, size)
    b, g, r = np.meshgrid(x, x, x, indexing="ij")
    return np.stack([r.ravel(), g.ravel(), b.ravel()], axis=1)


_tables: OrderedDict[tuple[str, int], np.ndarray] = OrderedDict()
_KEPT = 24


def table(look: Look, size: int = POINTS, keep: bool = True) -> np.ndarray:
    """The look at `grid(size)`, without its areas. Shared: not to be written to. `keep`: False for one that is asked for once."""
    look = look.around
    k = (key(look), size)
    with _guard:
        if k in _tables:
            _tables.move_to_end(k)
            return _tables[k]
    made = values(look, grid(size)).astype(np.float32)
    if not keep:
        return made
    with _guard:
        _tables[k] = made
        while len(_tables) > _KEPT:
            _tables.popitem(last=False)
    return made


def cube_of(look: Look, size: int = POINTS) -> np.ndarray:
    """The table as `apply_cube` reads one."""
    return table(look, size).reshape(size, size, size, 3).transpose(2, 1, 0, 3)


def packed(look: Look, size: int = POINTS, keep: bool = True) -> bytes:
    """The table as the app's graphics chip takes it: its size and how many areas it has as 2 bytes each (little-endian), what is left for
    its Detail as four 32-bit floats (boothsync.detail: noise, sharpen, vignette, grain), then RGBA as 16-bit floats. Each
    area follows: where it is as ten 32-bit floats (the last two: where the DJ's head was then, for one that follows them, else
    not a number), and a table as the first. Then, when one does, where the DJ is: the points a second as a 32-bit float, how
    many there are as 4 bytes, and each as two 32-bit floats.
    `keep`: False for one that is asked for once, while a control is dragged."""
    def rgba(of: Look) -> bytes:
        out = np.ones((size ** 3, 4), dtype="<f2")
        out[:, :3] = table(of, size, keep)
        return out.tobytes()

    own = [np.array([areas.SHAPES.index(a.shape), a.x, a.y, a.w, a.h, a.angle, a.soft, a.outside, *(a.follow if a.follow and look.way else (np.nan, np.nan))], dtype="<f4").tobytes()
           + rgba(look.inside(a)) for a in look.areas]
    if look.follows:
        own.append(struct.pack("<fI", look.way.rate, len(look.way.points)) + np.array(look.way.points, dtype="<f4").tobytes())
    return b"".join([struct.pack("<HH", size, len(look.areas)), np.array(look.detail.drawn, dtype="<f4").tobytes(), rgba(look), *own])


def draw(look: Look, img: np.ndarray, size: int = POINTS) -> np.ndarray:
    """A whole picture of the camera's (h, w, 3) with the look's colour and areas, for one that is not worth ffmpeg."""
    base = apply_cube(cube_of(look, size), img)
    return areas.mixed(base, [(a, apply_cube(cube_of(look.inside(a), size), img)) for a in look.areas]) if look.areas else base


def look_filters(look: Look | None, folder: Path, w: int, h: int, rate: str = "30", tag: str = "d", grain: bool = True, ease: tuple[str, int] | None = None,
                 picture: tuple[int, int] | None = None, place: Callable[[str, bool], str] | None = None,
                 since: float = 0.0, frames: int = 1) -> list[str]:
    """All of a look as ffmpeg filters for a w x h frame. `tag`: the graph's name for its own parts. `grain`: False on a
    still. `picture`, `place`: where the camera's picture is not the whole frame (boothsync.areas.filters). `ease`: how far
    the picture is on its way to `look.end`, as an ffmpeg expression of the frame `N`, and how many frames there are;
    without it the look is as it starts. `since`, `frames`: the time of the recording the first frame is from and how many there
    are, for areas that follow the DJ."""
    if look is None or look.plain:
        return []

    def colour(of: Look, tag: str) -> list[str]:
        table = [] if of.table_plain else [lut_filter(cube_file(of.around, folder))]
        if not of.areas:
            return table
        own = [(a, lut_filter(cube_file(of.inside(a), folder))) for a in of.areas]
        return [areas.filters(table[0] if table else None, own, picture or (w, h), folder, f"{tag}a", place or (lambda *_: f"scale={w}:{h}:flags=bicubic,{areas.in_all()}"),
                              of.way, since, frames, rate)]

    table = colour(look, tag)
    if look.end is not None and ease is not None:
        table = [areas.eased(table, colour(look.end, f"{tag}z"), *ease, w, h, rate, f"{tag}e")]
    return table + detail_filters(look.detail, w, h, rate, folder, tag, grain)


def cube_file(look: Look, folder: Path) -> Path:
    """The table as a .cube in `folder`, written once per look. Ones long unused go (7 MB each)."""
    path = folder / f"grade-{key(look)}.cube"
    if path.is_file():
        path.touch()
        return path
    for old in folder.glob("grade-*.cube"):
        try:
            if time.time() - old.stat().st_mtime > _UNUSED_S:
                old.unlink()
        except OSError:
            pass
    write_cube(path, lambda _: table(look), POINTS)
    return path


def look_of(rec: Recording, lumetri: Lumetri | None = None, mood: ColourLook | None = None) -> Look:
    """The look of a recording's own files."""
    has = bool(rec.media)
    return Look(lut=rec_lut(rec) if has else None, lumetri=lumetri, mood=None if is_plain(mood) else mood,
                profile=profile_of(rec) if has else None, full_range=full_range(rec))


def mood_of(project: Project, camera_id: str) -> ColourLook:
    """The look on a camera: its own, else the whole set's."""
    return project.grade.looks.get(camera_id, project.colour_look)


def _same_look(a: ColourLook, b: ColourLook) -> bool:
    return a == b or (is_plain(a) and is_plain(b))


def graded_cameras(project: Project) -> set[str]:
    """The cameras whose colour is more than a conversion, a match and the set's look: an editor gets all of it in one
    file. One left Natural under the set's look has nothing of its own to put in it."""
    def own_file(cam: Camera) -> bool:
        g, mood = project.grade.cameras.get(cam.id), mood_of(project, cam.id)
        return (any(x.moves_colour or x.detail.fade for x in (project.grade.all.live, g.live if g is not None else Grade()))
                or (not is_plain(mood) and (is_file(mood) or not follows_look(project, cam.id))))

    return {c.id for c in project.cameras if own_file(c)}


def detailed(project: Project) -> bool:
    """Some camera has Detail that isn't in any table, so only what BoothSync draws has it."""
    return any(any(detail_of([project.grade.all.live, g.live]).drawn) for c in project.cameras if (g := project.grade.cameras.get(c.id, Grade())))


def follows_look(project: Project, camera_id: str) -> bool:
    """The camera has the whole set's look, not one of its own."""
    return _same_look(mood_of(project, camera_id), project.colour_look)


def as_drawn(project: Project, project_dir: Path) -> Project:
    """The project with every look whose colour file is gone taken off, as the pictures and the exports draw it."""
    gone = {f.id for f in project.colour_files if missing(project_dir, f.id)}
    known = {f.id for f in project.colour_files} - gone

    def lost(m: ColourLook) -> bool:
        return is_file(m) and m.file not in known

    sections = project.grade.sections
    if not gone and not any(lost(m) for m in (project.colour_look, *project.grade.looks.values(), *(s.look for s in sections if s.look is not None))):
        return project
    looks = {k: ColourLook() if lost(m) else m for k, m in project.grade.looks.items()}
    sections = [s.model_copy(update={"look": ColourLook()}) if s.look is not None and lost(s.look) else s for s in sections]
    return project.model_copy(update={"colour_look": ColourLook() if lost(project.colour_look) else project.colour_look,
                                      "colour_files": [f for f in project.colour_files if f.id in known],  # a cut's look is in the edit: `saved_state` misses its file here
                                      "grade": project.grade.model_copy(update={"looks": looks, "sections": sections})})


def lit(project: Project, camera_id: str) -> bool:
    """What Auto grade adds in each light is drawn on this camera: not once its Light settings were put back to nothing,
    nor while Light is off. It was worked out on top of them."""
    own = project.grade.cameras.get(camera_id)
    return camera_id not in project.grade.unlit and (own is None or "light" not in own.off)


def saved_state(project: Project, shots: Sequence = ()) -> dict:
    """`shots`: the set's cuts, whose looks can use colour files too. What the look, the grades and the colour files in use add to an export's fingerprint; {} with none. Only what is
    drawn counts (give it `as_drawn`): not a tool that is off, nor a camera's own look when it is the set's."""
    out: dict = {} if is_plain(project.colour_look) else {"look": project.colour_look.model_dump(mode="json")}
    g, here = project.grade, [c.id for c in project.cameras]
    grade = {"all": None if g.all.live.plain else g.all.live.model_dump(mode="json"),
             "cameras": {i: g.cameras[i].live.model_dump(mode="json") for i in here if i in g.cameras and not g.cameras[i].live.plain},
             "looks": {i: g.looks[i].model_dump(mode="json") for i in here if i in g.looks and not follows_look(project, i)}}
    sections = [{"t": s.t, "grade": s.grade.live.model_dump(mode="json"), "look": s.look and s.look.model_dump(mode="json")}
                for s in g.sections if s.look is not None or not s.grade.live.plain]
    if sections:
        grade["sections"] = sections
    lights = [{"start": x.start, "cameras": {i: x.cameras[i].model_dump(mode="json") for i in here if i in x.cameras and lit(project, i)}} for x in g.lights]
    if any(x["cameras"] for x in lights):
        grade["lights"] = lights
    if any(grade.values()):
        out["grade"] = grade
    used = {m.file for m in (project.colour_look, *(g.looks[i] for i in here if i in g.looks), *(s.look for s in g.sections), *(s.look for s in shots)) if is_file(m) and not is_plain(m)}
    files = [[f.id, f.made_for] for f in project.colour_files if f.id in used]
    return out | ({"colour_files": files} if files else {})


def file_of(project: Project, project_dir: Path, mood: ColourLook | None) -> LookFile | None:
    """The colour file a look is, None when it isn't one or its copy is gone (the picture is then drawn without it)."""
    if not is_file(mood) or is_plain(mood):
        return None
    entry = next((f for f in project.colour_files if f.id == mood.file), None)
    if entry is None or missing(project_dir, entry.id):
        return None
    return LookFile(table_path(project_dir, entry.id), entry.made_for)


def section_grade(project: Project, parts: Sequence, t: float) -> SectionGrade | None:
    """The colour of the section `t` is in; None outside every section, or when it has none of its own."""
    part = part_at(parts, t)
    return next((s for s in reversed(project.grade.sections) if part_at(parts, s.t) is part), None) if part is not None else None


def part_at(parts: Sequence, t: float):
    return next((p for p in parts if p.start - 1e-6 <= t < p.end - 1e-6), None)


def light_at(project: Project, t: float) -> LightStretch | None:
    """The stretch of light `t` is in; None when the light never changes for good."""
    lights = project.grade.lights
    return next((x for x in reversed(lights) if x.start - 1e-6 <= t), lights[0] if lights else None)


def at_end(grade: Grade | None, to: Grade) -> Grade:
    """A cut's grade at its end: Detail stays as it is at the start (`grade`)."""
    return to.model_copy(update={"detail": (grade or Grade()).live.detail, "off": [t for t in to.off if t != "detail"]})


def cut_colour(project: Project, parts: Sequence, start: float, end: float, grade: Grade | None, look: ColourLook | None,
               camera_id: str | None = None, to: Grade | None = None) -> CutColour | None:
    """What a cut's stretch of light (on its camera), its section and the cut itself add to its camera's colour; None for
    nothing. A cut is in the light and the section its middle is in, from end to end. `to`: what its own grade has become at
    its end. Detail doesn't change on the way."""
    light = light_at(project, (start + end) / 2) if camera_id is not None else None
    section = section_grade(project, parts, (start + end) / 2)
    added = light.cameras.get(camera_id) if light is not None and lit(project, camera_id) else None
    around = [g for g in (added, section.grade if section is not None else None) if g is not None]

    def with_own(g: Grade | None) -> list[Grade]:
        return [x.live for x in (*around, *([g] if g is not None else [])) if not x.live.plain]

    grades = with_own(grade)
    end = with_own(at_end(grade, to)) if to is not None else None
    if end == grades:
        end = None
    look = look if look is not None else section.look if section is not None else None
    return CutColour(grades=grades, look=look, to=end) if grades or end or look is not None else None


def camera_look(project: Project, project_dir: Path, camera_id: str, rec: Recording, lumetri: Lumetri | None = None,
                more: CutColour | None = None) -> Look:
    """Everything done to a camera's recording: its colour, match, grade and look. `more`: in one cut (`cut_colour`)."""
    mood = more.look if more is not None and more.look is not None else mood_of(project, camera_id)
    levels = (project.grade.all, project.grade.cameras.get(camera_id))

    def with_cut(own: Sequence[Grade]) -> tuple[Grade, ...]:
        return tuple(g.live for g in (*levels, *own) if g is not None and not g.live.plain)

    try:
        look = look_of(rec, lumetri, mood)
    except OSError as exc:  # no room for the camera's colour file: the picture as filmed
        log.warning("no color file for %s: %s", rec.id, exc)
        look = Look(lumetri=lumetri, mood=None if is_plain(mood) else mood)
    look = replace(look, grades=with_cut(more.grades if more is not None else ()), file=file_of(project, project_dir, mood))
    if any(a.follow is not None for g in (*look.grades, *(with_cut(more.to) if more is not None and more.to is not None else ())) for a in g.areas):
        look = replace(look, way=way_of(project, project_dir, rec))
    return look if more is None or more.to is None else replace(look, end=replace(look, grades=with_cut(more.to)), over=more.over)


def converted(look: Look) -> Look:
    """Only the camera's own colour: what Before shows."""
    return Look(lut=look.lut, profile=look.profile, full_range=look.full_range, was=look.was)


def grade_alone(project: Project, project_dir: Path, camera_id: str | None, more: CutColour | None = None) -> Look:
    """The grade and look by themselves, for a picture that has normal colour: the whole set's, a camera's with it, and
    `more`, a section's or a cut's."""
    mood = mood_of(project, camera_id) if camera_id is not None else project.colour_look
    if more is not None and more.look is not None:
        mood = more.look
    own = project.grade.cameras.get(camera_id) if camera_id is not None else None
    levels = (project.grade.all, own, *(more.grades if more is not None else ()))
    return Look(mood=None if is_plain(mood) else mood, grades=tuple(g.live for g in levels if g is not None),
                file=file_of(project, project_dir, mood))


def picked(look: Look, rgb: np.ndarray, level: Grade) -> dict:
    """What a spot of the picture says (api/colour.py `pick`). `rgb`: the spot before the look; `level`: the grade the
    white balance is for, one of the look's."""
    v = np.asarray(rgb, dtype=np.float64)[None]
    fn = _input(look)
    normal = np.clip(fn(v), 0.0, 1.0) if fn is not None else v
    if look.lumetri is not None:
        normal = apply_match(normal, look.lumetri)
    light = _light(look, v, normal)
    white = None
    if 0.04 < normal.max() < 0.985:  # neither black nor cut off, where the colour is gone
        t, tint = grade_tools.white_for(light.rgb[0])
        others = [sum(getattr(g, k) for g in look.grades) - getattr(level.live, k) for k in ("temperature", "tint")]
        white = {k: round(float(np.clip(x - o, -100, 100)), 1) for k, x, o in zip(("temperature", "tint"), (t, tint), others, strict=True)}
    seen, _ = grade_tools.develop(light, tuple(g.model_copy(update={"colours": {}}) for g in look.grades))
    return {"white": white, "hue": grade_tools.hue_at(seen.rgb[0])}


def shown_look(rec: Recording, look: Look, original: bool = False) -> Look | None:
    """What the app still has to draw over the recording's preview, or over its own files as the browser plays them
    (which turns HDR and wide colour into normal colour itself). None for nothing."""
    done = look.lut is None or not is_log(profile_of(rec)) if original else preview_lut(rec) is None
    rest = replace(look, lut=None, profile=None, was=look.profile, end=look.end and shown_look(rec, look.end, original)) if done else look
    return None if rest.plain else rest
