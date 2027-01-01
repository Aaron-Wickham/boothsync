from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, BeforeValidator, ConfigDict, Field, StringConstraints, field_validator, model_serializer, model_validator

from boothsync.project.grading import AutoGrade, ColourFile, Grade, Strict

# A time the user gave: never NaN or infinity, which project.json can only hold as null (and then can't be opened).
Seconds = Annotated[float, Field(allow_inf_nan=False)]


def _file_name(v: str) -> str:
    if not v or v.startswith(".") or "/" in v or "\0" in v or len(v) > 200:
        raise ValueError("an id that can't be a file name")
    return v


# An id that names files in the project's folder (previews, checks, a clip's edit): never one that leads out of it.
FileId = Annotated[str, AfterValidator(_file_name)]
# A camera's share of the shots. Far more than any screen sets, and still a number that can be worked with.
Share = Annotated[int, Field(le=1_000_000)]


class Fps(BaseModel):
    num: int
    den: int

    @property
    def value(self) -> float:
        return self.num / self.den


# The rates an edit can be built at (Premiere's timebases). A file's own rate is often written
# another way (2997/100, 30000/1001, 90000/3003): standard_fps reads it as one of these.
STANDARD_FPS: tuple[tuple[int, int], ...] = (
    (24000, 1001), (24, 1), (25, 1), (30000, 1001), (30, 1), (50, 1), (60000, 1001), (60, 1),
)
STANDARD_FPS_TOLERANCE = 0.0005  # 23.976 and 24 are 0.1% apart: a rate snaps only well inside that


def standard_fps(fps: Fps) -> Fps | None:
    """The standard rate `fps` is another spelling of; None when it is none of them
    (a variable-rate phone clip's 28.7, a container's 90000 tick rate)."""
    if fps.num <= 0 or fps.den <= 0:
        return None
    value = fps.num / fps.den
    num, den = min(STANDARD_FPS, key=lambda r: abs(r[0] / r[1] - value))
    if abs(num / den - value) > value * STANDARD_FPS_TOLERANCE:
        return None
    return Fps(num=num, den=den)


# How a camera's picture is stored. From "gp_log" on: log curves (boothsync.media.log_curves), "log" one whose
# maths isn't known. ui/src/api/types.ts mirrors it.
ColorProfile = Literal["standard", "hdr_hlg", "hdr_pq", "unknown", "gp_log", "gp_log2", "slog3", "slog2",
                       "apple_log", "vlog", "clog3", "clog2", "dlog", "dlog2", "dlog_m", "log",
                       "slog3_sg3", "clog", "nlog", "flog", "flog2", "flog2c", "apple_log2", "samsung_log", "ilog", "bmd5",
                       "llog", "omlog", "logc3", "logc4", "log3g10",
                       "sdr_2020", "sdr_p3",  # normal brightness, in a wider range of colours
                       "graded"]  # only ever chosen by hand: a look is in the picture already. No conversion, and only its brightness is matched


class View(BaseModel):
    """Where an angle of a 360 camera looks, in degrees (boothsync.media.sphere)."""

    yaw: float = Field(default=0.0, ge=-180, le=180, allow_inf_nan=False)
    pitch: float = Field(default=0.0, ge=-90, le=90, allow_inf_nan=False)
    roll: float = Field(default=0.0, ge=-180, le=180, allow_inf_nan=False)
    fov: float = Field(default=95.0, ge=30, le=130, allow_inf_nan=False)


class Aim(BaseModel):
    """How a cut of a 360 angle looks (boothsync.aim): `hold` still at `view`; `follow` the DJ, who mostly is where `view` has
    them; `move` from `view` to `end` over the cut."""

    mode: Literal["hold", "follow", "move"] = "hold"
    view: View = Field(default_factory=View)
    end: View | None = Field(default=None, exclude_if=lambda v: v is None)


class Lens(BaseModel):
    """How one lens of a 360 camera draws the room on its square picture (boothsync.media.insv, boothsync.media.turning)."""

    xi: float | None = None  # the lens model's (Mei); None: only how wide it is, `fx` of the picture for 100 degrees
    fx: float
    fy: float
    cx: float  # its middle and its size are shares of the picture
    cy: float
    k: list[float] = Field(default_factory=lambda: [0.0] * 5, min_length=5, max_length=5)
    p: list[float] = Field(default_factory=lambda: [0.0] * 2, min_length=2, max_length=2)
    turn: list[float] = Field(min_length=9, max_length=9)  # row by row, from the view (x right, y down, z ahead) to the lens


class Lenses(BaseModel):
    """A file that has the pictures of both lenses, as filmed: the whole picture is made of them each time it is read."""

    kind: Literal["beside", "tracks", "files"]  # side by side in one picture, a video track each, or a file each
    order: list[int]  # which half, track or file each lens has
    other: str | None = Field(default=None, exclude_if=lambda v: v is None)  # the second file's name, in the same folder
    side: int  # pixels along one lens's picture
    pair: list[Lens] = Field(min_length=2, max_length=2)


class MediaInfo(BaseModel):
    path: str
    duration_s: float
    width: int
    height: int
    fps: Fps | None
    video_codec: str | None
    bit_depth: int | None
    aspect_label: str
    color_profile: ColorProfile
    color_confidence: float
    has_audio: bool
    audio_sample_rate: int | None
    creation_time: datetime | None
    camera_model: str | None
    is_gopro: bool
    variable_fps: bool
    # Facts for Import's Details. None in projects made before these were read, or when the file doesn't say.
    audio_channels: int | None = None
    color_transfer: str | None = None
    color_primaries: str | None = None
    # The log curve the file names itself ("S-Log3"); never a guess from the picture (that is color_profile).
    log_profile: str | None = None
    color_range: Literal["tv", "pc"] | None = Field(default=None, exclude_if=lambda v: v is None)  # video or full range
    # The file's own YUV matrix, "untagged" when it doesn't say; None in projects made before it was read.
    color_space: str | None = Field(default=None, exclude_if=lambda v: v is None)
    # Squeezed pixels ("4:3"): width is then the width it is shown at, not the one stored. None: square.
    pixel_aspect: str | None = Field(default=None, exclude_if=lambda v: v is None)
    # ... and the size it is stored at, turned as it is shown.
    stored_size: tuple[int, int] | None = Field(default=None, exclude_if=lambda v: v is None)
    # A 360 picture's own size. `width` and `height` are then the flat view's an angle shows (boothsync.media.sphere).
    sphere: tuple[int, int] | None = Field(default=None, exclude_if=lambda v: v is None)
    # ... which the file has as its two lenses filmed it. None: put together already.
    lenses: Lenses | None = Field(default=None, exclude_if=lambda v: v is None)
    # Filmed as half pictures (interlaced): the half shown first. None: whole frames.
    interlaced: Literal["top", "bottom"] | None = Field(default=None, exclude_if=lambda v: v is None)
    # Nothing in the file settles how it was filmed: the likely answer, for the user to check. None: settled.
    color_ask: ColorProfile | None = Field(default=None, exclude_if=lambda v: v is None)
    # its samples are floating point (a 32-bit float recorder); only read for room sound (boothsync.room)
    audio_float: bool = Field(default=False, exclude_if=lambda v: not v)


class RoomTrack(BaseModel):
    """One of the files a recorder wrote at the same time (its own mics, its inputs, its mix): room sound only."""

    name: str  # what the recorder calls it in the file's name: "Mic", "Tr1_2"; "" when it doesn't say
    label: str  # "Room mics", "Inputs 1\u20132", "Recorder's mix"
    files: list[str]
    media: list[MediaInfo]
    on: bool = False  # heard: the tracks that are on are added together
    music: bool = Field(default=False, exclude_if=lambda v: not v)  # it is the music itself (the mixer plugged in, or a mix with it)
    silent: bool = Field(default=False, exclude_if=lambda v: not v)  # nothing was plugged in


class Recording(BaseModel):
    id: FileId
    files: list[str]
    media: list[MediaInfo]
    duration_s: float
    offline: bool = False
    # Worked out on every load, beside `offline`: the files that aren't there, and whether it is their drive that is away
    # (else the drive is here and they were moved, renamed or deleted: boothsync.locate).
    missing: list[str] = Field(default_factory=list, exclude_if=lambda v: not v)
    drive_away: bool = Field(default=False, exclude_if=lambda v: not v)
    color_override: ColorProfile | None = None
    proxy_path: str | None = None
    # Where a 360 recording looks; None: straight ahead (or it isn't 360).
    view: View | None = Field(default=None, exclude_if=lambda v: v is None)
    # Another angle of this recording: its files, preview and place on the music are that one's (boothsync.angles).
    angle_of: FileId | None = Field(default=None, exclude_if=lambda v: v is None)
    # What its picture was to the cuts before this angle was aimed again (VideoAnalysis.picture, people_print): aiming it is
    # no new footage, so an edit that is there stays as it is (edit.store.inputs_doc).
    picture_was: int | None = Field(default=None, exclude_if=lambda v: v is None)
    people_was: str | None = Field(default=None, exclude_if=lambda v: v is None)
    warnings: list[str] = Field(default_factory=list)
    # Room sound only (RoomSound): the first channel (0-based) of the pair that is used, and the gain that
    # brings its loudest moment to just under full scale (a 32-bit float file can be far quieter, or over).
    audio_pair: int = Field(default=0, ge=0, exclude_if=lambda v: v == 0)
    audio_gain_db: float = Field(default=0.0, exclude_if=lambda v: v == 0.0)
    # Room sound only: the take's files side by side, one clock (boothsync.room). `files` and `media` are the first
    # one that is on. `tracks_set`: the user chose which are on; until then BoothSync does.
    tracks: list[RoomTrack] = Field(default_factory=list, exclude_if=lambda v: not v)
    tracks_set: bool = Field(default=False, exclude_if=lambda v: not v)


PRESET_ROLES = ("wide", "decks", "dj_face", "crowd", "booth", "behind_dj", "other")
_ROLE_LABELS = {
    "wide": "Wide", "decks": "Decks", "dj_face": "DJ face", "crowd": "Crowd",
    "booth": "Booth side", "behind_dj": "Behind the DJ", "other": "Other",
}
_ROLE_LOOKUP = {k.lower(): k for k in PRESET_ROLES} | {v.lower(): k for k, v in _ROLE_LABELS.items()}


def _preset_role(value):
    """A preset's label (or key, any case) is stored as its key; anything else is a custom role."""
    if isinstance(value, str):
        value = value.strip()  # before the length check, so a blank role is rejected
        return _ROLE_LOOKUP.get(value.lower(), value)
    return value


# A preset key or a free-text custom role (1-40 characters).
Role = Annotated[
    str, BeforeValidator(_preset_role), StringConstraints(strip_whitespace=True, min_length=1, max_length=40)
]
Motion = Literal["fixed", "mobile", "gimbal"]  # the camera's mount (the UI calls it "Mount")
CameraZoom = Literal["full", "half", "off"]  # how much of the Motion zoom this camera's cuts take
ZOOM_FACTOR: dict[str, float] = {"full": 1.0, "half": 0.5, "off": 0.0}
MOUNT_ZOOM: dict[str, CameraZoom] = {"fixed": "full", "gimbal": "half", "mobile": "off"}


class Camera(BaseModel):
    id: FileId
    label: str
    role: Role = "other"
    motion: Motion = "fixed"
    # the user's own zoom for this camera's cuts; None follows the mount (MOUNT_ZOOM)
    zoom: CameraZoom | None = None
    # how much of all Motion this camera's cuts take, in % (over `zoom` when set)
    motion_pct: int | None = Field(default=None, ge=0, le=100, exclude_if=lambda v: v is None)
    recordings: list[Recording] = Field(default_factory=list)
    # how far the camera's mic was from the speakers (m): its sound arrives this much late, so sync
    # puts its picture early by distance / 343 s; the export moves the picture back (0: no change)
    mic_distance_m: float = Field(default=0.0, ge=0.0, le=200.0)
    # in the full set's automatic edit: None = by its shape (a portrait or odd-shaped camera is left out,
    # boothsync.edit.guard.odd_aspect); True / False = the user's "Use in the full set" switch
    full_set: bool | None = None
    # another angle of this 360 camera (boothsync.angles)
    angle_of: FileId | None = Field(default=None, exclude_if=lambda v: v is None)
    # where this angle of a 360 camera looks, in all its recordings (each has it as its own `view`); None: straight ahead
    view: View | None = Field(default=None, exclude_if=lambda v: v is None)
    follow: bool = Field(default=False, exclude_if=lambda v: not v)  # ... and turns with the DJ
    # what the 360 camera itself is called, once its first angle has a name of its own (every angle carries it)
    source: str | None = Field(default=None, exclude_if=lambda v: v is None)

    def zoom_level(self) -> CameraZoom:
        return self.zoom if self.zoom is not None else MOUNT_ZOOM.get(self.motion, "full")


class ChannelChoice(BaseModel):
    """One pair (or lone channel) of a recorder's file that can be the room sound."""

    first: int  # 0-based
    count: int  # 2, or 1 for a lone last channel
    label: str  # "Stereo mix", "Mics 1\u20132"


class RoomSound(BaseModel):
    """A recording of the room made with its own recorder (a Zoom, say): sound only, synced to the music
    like a camera and offered beside the cameras as the room sound (boothsync.room). Its recordings share
    `Project.sync` with the cameras'."""

    id: FileId
    label: str
    recordings: list[Recording] = Field(default_factory=list)
    # how far the recorder was from the speakers (m): its sound is played distance / 343 s later than sync
    # puts it, so the crowd in it is where the cameras saw them (0: tight on the music)
    mic_distance_m: float = Field(default=0.0, ge=0.0, le=80.0)
    channels: list[ChannelChoice] = Field(default_factory=list)  # empty: one or two channels, nothing to choose


def camera_zoom(cameras: list[Camera]) -> dict[str, float]:
    """Each camera's Motion multiplier (its own %, else Full 1, Half 0.5, Off 0), by camera id."""
    return {c.id: c.motion_pct / 100 if c.motion_pct is not None else ZOOM_FACTOR[c.zoom_level()] for c in cameras}


class SyncWindow(BaseModel):
    rec_t: float
    offset_s: float
    score: float
    inlier: bool


SyncStatus = Literal["pending", "ok", "needs_review", "manual_required", "manual"]


ReasonCode = Literal[
    "few_check_points",
    "low_agreement",
    "ambiguous_match",
    "music_not_heard",
    "overlaps_recording",
    "clock_disagrees",
    "no_audio",
    "placed_by_clock",
    "clock_estimate_only",
    "lined_up_closer",
]


class SyncReason(BaseModel):
    """Why a result needs a look ("warn") or how it was placed ("info")."""

    code: ReasonCode
    short: str  # <= 6 words, shown on the row
    detail: str = ""  # one sentence with the numbers
    level: Literal["info", "warn"] = "warn"
    # The other recording an overlap reason is about; the UI names it with its camera.
    ref_recording_id: str | None = None


class PreAccept(BaseModel):
    """What "Accept" replaced, so Undo can put it back."""

    status: SyncStatus
    accepted_overlaps: list[str] = Field(default_factory=list)


# How closely a sync lines a recording up, counted: 1 since every check point is put on the first sound to reach the
# mic (boothsync.sync.arrival). A result from before is lined up again when its project opens (boothsync.api.tighten).
SYNC_VERSION = 1


class SyncResult(BaseModel):
    offset_s: float
    drift_ppm: float
    confidence: float
    status: SyncStatus
    windows: list[SyncWindow] = Field(default_factory=list)
    nudge_s: float = 0.0
    # The master this result was computed against (see project.sync_state); None in
    # results written before this was recorded.
    master_path: str | None = None
    master_mtime_ns: int | None = None
    reasons: list[SyncReason] = Field(default_factory=list)
    # Bumped by every user decision (nudge, manual offset, accept); sync jobs use it to
    # tell a user change from a review-driven status change.
    decision_rev: int = 0
    # Overlap details the user accepted; review keeps the result ok while they still match.
    accepted_overlaps: list[str] = Field(default_factory=list)
    # The status before review flagged an overlap; restored when the overlap clears, so a
    # result never stays needs_review with no warn reason of its own.
    pre_overlap_status: SyncStatus | None = None
    # Set by Accept, cleared by any later decision (nudge, manual offset, new sync result);
    # while set, the accept is the last decision and Undo is allowed.
    pre_accept: PreAccept | None = None
    sync_version: int = 0  # SYNC_VERSION when it was made (0: before that was recorded)


class SyncSummary(BaseModel):
    ok: int  # ok + manual
    review: int  # needs_review
    manual_required: int
    pending: int  # no SyncResult yet, or status pending


class ProjectSummary(BaseModel):
    id: str
    name: str
    folder: str
    created_at: datetime
    camera_count: int
    offline: bool  # the project's own folder, or some of its footage or music, can't be read
    offline_folder: str | None = None  # where the first missing file was: the drive to connect
    sync_summary: SyncSummary | None = None  # None: the project itself can't be read
    # the Projects home's view of it (boothsync.home.overview): stage, set length, songs, drops, strip, picture
    home: dict | None = None
    event: Event | None = None  # a whole event: its sets, and the project of each, so they show as one


class ProjectSettings(BaseModel):
    width: int = 3840
    height: int = 2160
    fps: Fps | None = None


class DropRef(BaseModel):
    """A drop named by time: a user-added drop, or an analysed drop by its analysed time."""

    t: Seconds


class DropMove(BaseModel):
    from_t: Seconds  # the analysed drop's own time (its anchor)
    to_t: Seconds  # where the user put it (re-snapped to the nearest downbeat at read time)


class SongCut(BaseModel):
    t: Seconds  # a song boundary: added (split) or removed (merge)


class NameOverride(BaseModel):
    target: Literal["song", "part"]
    t: Seconds  # a time inside the named song / part (its midpoint when named)
    name: str


class BarShift(BaseModel):
    """Move bar lines by one beat for the grid beats in [start, end) (+1: beat 1 one beat later)."""

    start: Seconds
    end: Seconds
    shift: Literal[-1, 1]


class BarRange(BaseModel):
    """The user confirmed the bar lines in [start, end): the stretch is no longer contested."""

    start: Seconds
    end: Seconds


class MusicBound(BaseModel):
    """Where the user says the music starts or ends (master seconds), over the analysis' own."""

    edge: Literal["start", "end"]
    t: Seconds


# a song's sections, in the order they usually come; time outside every part has no kind level
PartKind = Literal["intro", "verse", "hook", "groove", "build", "drop", "breakdown", "outro", "mix"]
PART_KINDS: tuple[str, ...] = ("intro", "verse", "hook", "groove", "build", "drop", "breakdown", "outro", "mix")
# kinds saved before 3.0: "calm" was every quiet stretch, now an intro, a breakdown or an outro
LEGACY_KIND = {"calm": "breakdown"}
LEGACY_KIND_SPREAD = {"calm": ("intro", "breakdown", "outro")}


def legacy_kind(v):
    """A single kind saved before 3.0, read as today's (a before-validator)."""
    return LEGACY_KIND.get(v, v) if isinstance(v, str) else v


def legacy_kind_keys(v):
    """A per-kind dict saved before 3.0: a "calm" setting becomes the setting of every kind calm
    covered (unless that kind has its own); any other unknown kind is left to fail validation (a
    before-validator)."""
    if not isinstance(v, dict) or not any(k in LEGACY_KIND_SPREAD for k in v):
        return v
    out = {k: x for k, x in v.items() if k not in LEGACY_KIND_SPREAD}
    for old, new in LEGACY_KIND_SPREAD.items():
        if old in v:
            for k in new:
                out.setdefault(k, v[old])
    return out


class PartEdit(BaseModel):
    """One edit of the sections (parts), applied in list order on top of the analysed parts:
    move_edge {t, to}: the boundary at t moves to `to` (clamped so both neighbours keep a bar);
    split {t, kind?}: the part containing t splits there, the right piece takes `kind` (default:
    the same); delete {t}: the part containing t joins the part before (the first joins the next);
    set_kind {t, kind}: the part containing t gets `kind`."""

    op: Literal["move_edge", "split", "delete", "set_kind"]
    t: Seconds
    to: Seconds | None = None
    kind: Annotated[PartKind | None, BeforeValidator(legacy_kind)] = None
    # which sections it was made on: the phrase grid's, with rekordbox's phrases in them, or (None) those
    # from before the phrase grid. Read against others, what it changed is laid over them
    # (boothsync.analysis.effective._edited_parts)
    on: Literal["phrases", "rekordbox"] | None = Field(default=None, exclude_if=lambda v: v is None)


class AnalysisOverrides(BaseModel):
    """User edits on top of the stored analysis (analysis.json). Keyed by time, never by the
    analysis' own ids, so they survive a re-analysis: at read time each is re-snapped to the
    current grid, and one whose target is gone is kept but reported orphaned
    (boothsync.analysis.effective)."""

    drops_added: list[DropRef] = Field(default_factory=list)
    drops_removed: list[DropRef] = Field(default_factory=list)
    drops_moved: list[DropMove] = Field(default_factory=list)
    drops_promoted: list[DropRef] = Field(default_factory=list)
    song_splits: list[SongCut] = Field(default_factory=list)
    song_merges: list[SongCut] = Field(default_factory=list)
    # possible song changes the user said are not one (by the analysed time)
    song_maybes_dismissed: list[SongCut] = Field(default_factory=list)
    names: list[NameOverride] = Field(default_factory=list)
    bar_shifts: list[BarShift] = Field(default_factory=list)
    bars_confirmed: list[BarRange] = Field(default_factory=list)
    drops_confirmed: list[DropRef] = Field(default_factory=list)  # a drop's time the user confirmed
    # possible drops the user said are "not a drop" (by their analysed time): still possible, marked
    drops_dismissed: list[DropRef] = Field(default_factory=list)
    # "bass jumps here" moments the user said are not a drop (by the moment's downbeat time)
    missed_dismissed: list[DropRef] = Field(default_factory=list)
    # the music's start / end set by the user (at most one of each): the export, fades and chapters follow
    music_bounds: list[MusicBound] = Field(default_factory=list)
    # section edits (move an edge, split, delete, set the kind), applied in order over the analysed parts
    part_edits: list[PartEdit] = Field(default_factory=list)


CutRate = Literal[2, 4, 8, 16, 32]  # beats per shot


class PartOverride(BaseModel):
    """Per-part (section) edit settings. `t` is a time inside the part, resolved to the containing
    part at read time (as part names are), so it survives a re-analysis."""

    t: Seconds
    rate: CutRate | None = None  # beats per shot; replaces the computed rate (Energy not applied)
    ratios: dict[str, Share] | None = None  # replaces the global shot-size targets inside the part


class KindOverride(BaseModel):
    """Settings for every part of one kind ("All drops"). `rate` and the build `ramp` are scaled by
    Energy; a `rate` replaces the ramp. `ramp` is read for builds only."""

    rate: CutRate | None = None
    ramp: tuple[CutRate, CutRate] | None = None  # (start, end): a build's first and last quarter
    ratios: dict[str, Share] | None = None


class SongOverride(BaseModel):
    """Per-song edit settings. `t` is a time inside the song, resolved to the containing song at
    read time, like PartOverride's. `rate` is scaled by Energy."""

    t: Seconds
    rate: CutRate | None = None
    ratios: dict[str, Share] | None = None


class EditSettings(BaseModel):
    """Most specific wins: section (part_overrides) > kind > song > whole set."""

    energy: Literal[0.5, 1, 2] = 1  # Calmer / Normal / Faster: divides the beats per shot
    # shot plan: which camera roles each kind of section favours (boothsync.edit.plans); "even" = ratios
    # only. A project saved before plans existed reads "even" (its cuts stay as made); a new one
    # starts from the defaults ("club")
    plan: Literal["club", "crowd", "dj", "even"] = "even"
    ratios: dict[str, Share] = Field(default_factory=dict)  # global shot-size targets
    part_overrides: list[PartOverride] = Field(default_factory=list)
    kind_overrides: Annotated[dict[PartKind, KindOverride], BeforeValidator(legacy_kind_keys)] = Field(default_factory=dict)
    song_overrides: list[SongOverride] = Field(default_factory=list)
    # cut features (boothsync.edit.generate). A saved punch_ins (same-camera cuts to a tighter crop, gone: the
    # same camera never jumps) is an unknown key now, ignored on load
    hero_drops: bool = True  # a drop opens on the DJ for two bars by default
    strobe: bool = False  # the last bar before a drop flips between two cameras on every beat
    pace_from_energy: bool = True  # busier bars of a section get shorter shots, calmer ones longer
    role_rules: bool = True  # crowd only while it moves, crowd shots kept short, a wide shot every few close ones


EffectKind = Literal["motion"]
EFFECT_KINDS = ("motion",)  # a saved file may carry flash, or 2c punch_in / pulse / stutter / push_in: dropped on load


# "other": time outside every part
ZOOM_KINDS: tuple[str, ...] = (*PART_KINDS, "other")
ZoomKind = Literal["intro", "verse", "hook", "groove", "build", "drop", "breakdown", "outro", "mix", "other"]
MotionEase = Literal["linear", "ease_in", "ease_out", "ease_in_out", "snap"]
MotionDirection = Literal["music", "in", "out", "alternate"]


def _step(step: float):
    """A number moved to the nearest `step` (a slider's own rounding never fails a save)."""
    def to(v):
        if not isinstance(v, (int, float)) or isinstance(v, bool):
            return v
        try:
            return round(round(v / step) * step, 6)
        except OverflowError:  # infinity, or a number too long to be one
            raise ValueError("not a number") from None
    return BeforeValidator(to)


class MotionParams(BaseModel):
    """Motion's numbers at one level (EffectSetting.params). None: not set here, so the next level down
    decides (cut > section > section type > song > whole set), then the switches of EffectSettings.
    Ranges, steps and defaults for the screens: boothsync.edit.motion_presets.FIELDS. An unknown key is ignored."""

    # zoom %, what a cut of 4 beats or more really zooms (a shorter one its share): `zoom` per section
    # type, `zoom_pct` one number for whatever the level covers. `zoom` wins where it has the type
    zoom: dict[ZoomKind, Annotated[float, _step(0.5), Field(ge=0, le=30)]] | None = None
    zoom_pct: Annotated[float, _step(0.5), Field(ge=0, le=30)] | None = None
    direction: MotionDirection | None = None  # music: turns, builds in, drops out
    ease: MotionEase | None = None
    punch_pct: Annotated[float, _step(0.5), Field(ge=0, le=30)] | None = None  # tighter on a drop's hit
    punch_beats: Annotated[float, _step(0.25), Field(ge=0.25, le=4)] | None = None  # ... easing back over this
    pulse_pct: Annotated[float, _step(0.5), Field(ge=0, le=10)] | None = None
    pulse_every: Literal[1, 2, 4] | None = None  # beats
    pulse_kinds: list[PartKind] | None = None
    shake: int | None = Field(default=None, ge=0, le=100)
    shake_speed: Annotated[float, _step(0.1), Field(ge=0.2, le=4)] | None = None  # sways a second
    pan_pct: Annotated[float, _step(0.1), Field(ge=0, le=5)] | None = None  # % of the picture's width a second
    aim: Literal["dj", "centre"] | None = None
    drop_in: Literal["cut", "flash", "whip"] | None = None
    drop_in_s: Annotated[float, _step(0.05), Field(ge=0.05, le=1)] | None = None
    light: Literal["off", "flash", "strobe"] | None = None  # from each drop: one flash, or one on each beat
    light_pct: int | None = Field(default=None, ge=0, le=100)
    light_beats: Annotated[float, _step(0.5), Field(ge=0.5, le=8)] | None = None
    split_pct: int | None = Field(default=None, ge=0, le=100)  # colour split on a drop's hit (MP4 only)

    @model_serializer(mode="wrap")
    def _only_what_is_set(self, handler):
        return {k: v for k, v in handler(self).items() if v is not None}

    def sets_zoom(self) -> bool:
        return self.zoom is not None or self.zoom_pct is not None


class EffectSetting(BaseModel):
    """Motion at one level: on or off, and how far. `intensity` (0-100) is the shortcut (Low 25, Medium 50,
    High 75): it stands for a zoom per section type (boothsync.edit.effects.zoom_table), and is read only
    where `params` sets no zoom. `inherit_zoom`: only `params` is this level's own; the zoom comes from
    the next level down (a cut that adds a shake and keeps its section's zoom)."""

    on: bool
    intensity: int = Field(default=50, ge=0, le=100)
    params: MotionParams | None = Field(default=None, exclude_if=lambda v: v is None)
    inherit_zoom: bool = Field(default=False, exclude_if=lambda v: not v)

    @field_validator("params")
    @classmethod
    def _no_empty_params(cls, v: MotionParams | None) -> MotionParams | None:
        return v if v is not None and v.model_dump() else None

    def owns_zoom(self) -> bool:
        return not self.inherit_zoom or (self.params is not None and self.params.sets_zoom())


class PartEffects(BaseModel):
    """Per-part effect settings. `t` is a time inside the part, resolved to the containing part at
    read time (as PartOverride's is); a kind listed here replaces the project setting in the part."""

    t: Seconds
    effects: dict[EffectKind, EffectSetting] = Field(default_factory=dict)

    @field_validator("effects", mode="before")
    @classmethod
    def _drop_removed_kinds(cls, v):
        return {k: x for k, x in v.items() if k in EFFECT_KINDS} if isinstance(v, dict) else v


class SongEffects(BaseModel):
    """Per-song Motion. `t` is a time inside the song, resolved to the containing song at read time,
    like SongOverride's."""

    t: Seconds
    motion: EffectSetting


class EffectSettings(BaseModel):
    """Unknown top-level keys (a saved flash, a 2c file's punch_in, pulse, ...) are ignored; a missing kind takes its default.

    Motion's ladder, most specific first (boothsync.edit.effects.motion_at): a cut's own (Shot.motion),
    the section's (`parts`), the part kind's (`kinds`), the song's (`songs`), the whole set's
    (`motion`). Cut, section and kind are absolute; song and whole set are scaled by the part's factor."""

    motion: EffectSetting = Field(default_factory=lambda: EffectSetting(on=True))
    parts: list[PartEffects] = Field(default_factory=list)
    kinds: Annotated[dict[PartKind, EffectSetting], BeforeValidator(legacy_kind_keys)] = Field(default_factory=dict)
    songs: list[SongEffects] = Field(default_factory=list)
    # Motion styles (boothsync.edit.effects). Never named after a 2c kind (flash, pulse, ...): a saved 2c
    # file still carries those keys.
    aim_at_dj: bool = True  # zooms close in on where the DJ stands (people check) instead of the middle
    pan_wides: bool = True  # wide shots drift slowly sideways instead of zooming
    snap_on_drop: bool = False  # a quick zoom on the hit of each drop
    beat_pulse: bool = False  # a small push (at most 2 %) on every beat of a drop
    drop_in: Literal["off", "flash", "whip"] = "off"  # into each drop: a white flash or a fast whip move
    # (these five are the switches from before MotionParams: read where no level sets the number they stand for)
    # never zoom a camera past its own pixels (guard.zoom_caps); off: every camera zooms as far as asked
    keep_sharp: bool = True


    @field_validator("parts")
    @classmethod
    def _no_empty_part_overrides(cls, v: list[PartEffects]) -> list[PartEffects]:
        """A part whose kinds were all removed (or never set) overrides nothing."""
        return [p for p in v if p.effects]


class LastExport(BaseModel):
    path: str
    at: datetime
    fingerprint: str


PICKED = "@360"  # a pick made in a 360 picture has its recording's id and this, and its place in the whole picture


class DjPick(BaseModel):
    """"This is the DJ": the user clicked them at `t` (recording time) of a recording, at x, y of the picture
    (0..1; y None: only across). Follow the DJ then follows that person through the recording (edit.dj_track)."""

    rec_id: str
    t: float = Field(ge=0.0, allow_inf_nan=False)
    x: float = Field(ge=0.0, le=1.0)
    y: float | None = Field(default=None, ge=0.0, le=1.0)


class Framing(BaseModel):
    """Where a vertical (9:16) crop sits in a landscape camera: fixed at `x`, or following the people."""

    mode: Literal["fixed", "follow"] = "fixed"
    x: float = Field(0.5, ge=0, le=1)  # the crop's centre across the frame, 0 = left edge, 1 = right edge
    # who the DJ is, where the user said so (a camera's own framing only; a cut's follows its camera's)
    dj: list[DjPick] = Field(default_factory=list, max_length=200, exclude_if=lambda v: not v)


class Clip(BaseModel):
    """A saved piece of the set (the clip bank), keyed by master time. Its song and drop are
    resolved at read time (boothsync.clips), so it survives a re-analysis and is never deleted
    automatically. `name` None = automatic (drop clips only); `drop_t` is the drop's anchor time."""

    id: FileId  # 12 hex chars
    start: Seconds
    end: Seconds
    name: str | None = None
    source: Literal["drop", "span"]
    drop_t: Seconds | None = None
    created_at: datetime
    # the clip's own vertical edit: None until it is first made (then copied from the project's)
    edit_settings: EditSettings | None = None
    effect_settings: EffectSettings | None = None
    fade_out_s: float = 2.0
    last_export: LastExport | None = None
    # the poster picked for it (master seconds); None: the app picks a frame
    poster_t: float | None = Field(default=None, allow_inf_nan=False, exclude_if=lambda v: v is None)

    @field_validator("fade_out_s")
    @classmethod
    def _fade_out_step(cls, v: float) -> float:
        if not 0 <= v <= 4 or abs(v * 2 - round(v * 2)) > 1e-9:
            raise ValueError("a fade out is 0 to 4 seconds, in steps of 0.5")
        return v


CrowdLevel = Literal["off", "low", "medium", "high", "custom"]
# dB under the master's loudness during the music
CROWD_DB: dict[str, float] = {"low": -18.0, "medium": -12.0, "high": -6.0}
CROWD_CUSTOM_MIN, CROWD_CUSTOM_MAX = -30, 0


def crowd_offset(level: str, custom_db: int) -> float | None:
    """dB under the master for a crowd level (custom: the slider's own value); None when off."""
    if level == "off":
        return None
    return float(custom_db) if level == "custom" else CROWD_DB[level]


class WatermarkPlace(BaseModel):
    """Where a watermark is on one shape of frame, in shares, so it covers the same part of it at every size."""

    model_config = ConfigDict(extra="forbid")

    x: float = Field(ge=-3, le=4, allow_inf_nan=False)  # its center, across the frame
    y: float = Field(ge=-3, le=4, allow_inf_nan=False)
    size: float = Field(ge=0.001, le=8, allow_inf_nan=False)  # its width, of the frame's shorter side


class Watermark(BaseModel):
    """An image over a saved video (export/watermark.py). `image`: BoothSync's own copy (boothsync.watermarks)."""

    model_config = ConfigDict(extra="forbid")

    image: str = Field(pattern="^[0-9a-f]{16}$")
    name: str = Field(max_length=300)
    width: int = Field(ge=1, le=8192)  # the image's own pixels
    height: int = Field(ge=1, le=8192)
    on: bool = True
    opacity: int = Field(default=100, ge=1, le=100)
    places: dict[Annotated[str, Field(pattern=r"^[0-9]{1,4}\.[0-9]{2}$")], WatermarkPlace] = Field(min_length=1, max_length=50)  # by shape (width / height), the last one set last


class Recipe(BaseModel):
    """What a saved video is made as (export/recipe.py works out the numbers). A rate left None follows the preset, or
    the size, frame rate and format."""

    model_config = ConfigDict(extra="forbid")

    preset: str | None = Field(default=None, max_length=60)  # the one it came from, also once something was changed
    shape: Literal["own", "9:16", "4:5", "1:1"] = "own"  # "own": the project's for the set, 9:16 for a clip
    fit: bool = False  # in another shape: the whole picture with black around it, not a part of it filling the frame
    codec: Literal["h264", "hevc", "prores"] = "h264"
    prores: Literal["proxy", "lt", "422", "hq", "4444", "xq"] = "hq"
    container: Literal["mp4", "mov"] = "mp4"
    size: Literal["project", "4320", "2160", "1440", "1080", "720", "480", "custom"] = "project"  # the short side; "project": as cut
    width: int | None = Field(default=None, ge=64, le=8192)  # with "custom"
    height: int | None = Field(default=None, ge=64, le=8192)
    fps: Literal["source", "23.976", "24", "25", "29.97", "30", "48", "50", "59.94", "60"] = "source"
    mbps: float | None = Field(default=None, ge=0.2, le=2000, allow_inf_nan=False)
    max_mbps: float | None = Field(default=None, ge=0.2, le=2000, allow_inf_nan=False)  # H.264 only
    fit_gb: float | None = Field(default=None, ge=0.01, le=2000, allow_inf_nan=False)  # the whole file; sets the rate
    old_times: float | None = Field(default=None, gt=0, le=4)  # from before recipes: that rate, times this
    profile: Literal["high", "main", "baseline"] = "high"  # H.264 only, as `level`
    level: Literal["auto", "3.0", "3.1", "3.2", "4.0", "4.1", "4.2", "5.0", "5.1", "5.2"] = "auto"
    keyframe_s: float = Field(default=0.5, ge=0.1, le=10, allow_inf_nan=False)  # half a second, as YouTube asks
    b_frames: bool = True
    hdr: bool = False  # HEVC and ProRes only
    sound: Literal["aac", "pcm16", "pcm24", "none"] = "aac"
    aac_kbps: Literal[128, 192, 256, 320] = 320
    hz: Literal[48000, 44100] = 48000
    mono: bool = False
    watermark: Watermark | None = None

    @model_validator(mode="after")
    def _whole(self) -> Recipe:
        if self.size == "custom" and not (self.width and self.height):
            raise ValueError("a size of your own needs a width and a height")
        return self


def _recipes_from_before(raw: dict) -> tuple[dict, dict]:
    """The set's and the clips' recipe of a project saved before there were any, from its export settings."""
    was = raw.get("export_settings") or {}
    codec = was.get("render_codec", "h264")
    times = {"small": 0.5, "best": 1.8}.get(was.get("render_quality"), 1.0)
    fps = was.get("fps", "source")
    if fps in ("24", "30", "60"):  # an editor's "24" was 23.976 for cameras that film so
        own = (raw.get("settings") or {}).get("fps")
        rates = [(own, 1.0)] if own else [(m.get("fps"), m.get("duration_s") or 0.0) for c in raw.get("cameras") or [] for r in c.get("recordings") or [] for m in r.get("media") or []]
        lasts: dict[bool, float] = {}  # by how much of the footage films so
        for x, s in rates:
            if x:
                ntsc = (x.get("den") if isinstance(x, dict) else getattr(x, "den", 1)) == 1001
                lasts[ntsc] = lasts.get(ntsc, 0.0) + s
        if True in lasts and lasts[True] >= lasts.get(False, 0.0):
            fps = {"24": "23.976", "30": "29.97", "60": "59.94"}[fps]
    both = {"fps": fps, "old_times": times}
    of_set = both | {"codec": codec, "size": was.get("render_size", "project")}
    if codec == "prores":
        of_set |= {"container": "mov", "sound": "pcm24"}
    return of_set, both | {"codec": "h264" if codec == "prores" else codec}


class ExportSettings(BaseModel):
    lead_s: int = Field(default=15, ge=0, le=600)
    tail_s: int = Field(default=15, ge=0, le=600)
    room_camera_id: str | None = None
    # the room camera's sound kept under the master during the music
    crowd_level: CrowdLevel = "off"
    crowd_custom_db: int = Field(default=-15, ge=CROWD_CUSTOM_MIN, le=CROWD_CUSTOM_MAX)  # used when "custom"
    picture_fade_s: float = 1.0
    room_fade_s: float = 1.0
    crossfade_s: float = 2.0
    last_export: LastExport | None = None
    # the full set's last saved MP4
    last_video: LastExport | None = Field(default=None, exclude_if=lambda v: v is None)
    # the full set's last Resolve / Final Cut file
    last_editor: LastExport | None = Field(default=None, exclude_if=lambda v: v is None)
    # the crowd bed with the PA taken out (the master subtracted, else a high-pass); used when the crowd is on
    crowd_remove_pa: bool = True
    crowd_pa_method: Literal["subtract", "high_pass"] = "subtract"
    # the crowd's level follows the music (lift in breakdowns, swell into drops) as sparse Level keys
    crowd_ride: bool = True
    # a master trim so the mix lands on a loudness (never over -1 dBTP); off: only the peak warning
    loudness: Literal["off", "youtube", "custom"] = "off"
    loudness_custom_lufs: float = Field(default=-14.0, ge=-30.0, le=-6.0)
    song_sequences: bool = False  # one more sequence per song in the same XML
    multicam_sequence: bool = False  # one more sequence: every camera on its own track over the master
    graded_clips: bool = False  # the editors' files point at ProRes files that have their colour already
    posters: bool = True  # a JPEG per chapter (and per clip) beside the export
    video: Recipe | None = None  # the full set's saved video; None: not chosen yet (export/recipe.py: default_recipe)
    folder: str | None = None  # where exports are saved; None: the default folder in Settings, else the project's own
    file_name: str | None = Field(default=None, max_length=400)  # without extension; None: the project's name
    poster_t: float | None = Field(default=None, allow_inf_nan=False)  # the poster picked (master seconds)
    # the end of the YouTube description (links, credits); None: what was last written in any project
    description_note: str | None = Field(default=None, max_length=4000)
    # the editors' files; the video has its own, in its recipe. "source": as the cameras (export/rate.py)
    fps: Literal["source", "24", "25", "30", "50", "60"] = "source"
    mp3_quality: Literal["standard", "high"] = "high"
    artist: str | None = Field(default=None, max_length=200)  # in the sound files' tags; None: as last written

    @field_validator("picture_fade_s", "room_fade_s", "crossfade_s")
    @classmethod
    def _fade_step(cls, v: float) -> float:
        if not 0.5 <= v <= 10 or abs(v * 2 - round(v * 2)) > 1e-9:
            raise ValueError("a fade is 0.5 to 10 seconds, in steps of 0.5")
        return v


class ClipCrowd(BaseModel):
    """One crowd setting for every clip. No camera: the full set's room camera."""

    camera_id: str | None = None
    level: CrowdLevel = "off"
    custom_db: int = Field(default=-15, ge=CROWD_CUSTOM_MIN, le=CROWD_CUSTOM_MAX)  # used when "custom"
    remove_pa: bool = True  # as ExportSettings.crowd_remove_pa, for every clip
    ride: bool = True  # as ExportSettings.crowd_ride
    loudness: Literal["off", "youtube", "custom"] = "off"  # the clips' MP4 render and XML master trim
    loudness_custom_lufs: float = Field(default=-14.0, ge=-30.0, le=-6.0)


class ColourMatch(BaseModel):
    """Every camera at the reference camera's white balance, brightness and contrast (a Lumetri Color per
    camera in Premiere). No reference: the camera with the most picture in the full set's edit."""

    on: bool = False
    reference_id: str | None = None
    # how far each camera moves towards the reference (%); left out at 100, so older exports still read as done
    strength: int = Field(default=100, ge=0, le=100, exclude_if=lambda v: v == 100)
    # how the match is worked out (colour_match.match_one): a project matched before 3 keeps its own, and its
    # export, until the match is turned on again
    version: Literal[1, 2, 3] = Field(default=1, exclude_if=lambda v: v == 1)

    def turned_on(self) -> ColourMatch:
        """This match, on, worked out the way it is now."""
        return self.model_copy(update={"on": True, "version": 3})


class ColourLook(BaseModel):
    """One look over the whole set or a camera (boothsync.looks), after the cameras are normal and matched; or one of
    the project's own colour files (`file`: its id)."""

    name: Literal["natural", "warm", "cool", "punchy", "mono", "file"] = "natural"
    strength: int = Field(default=100, ge=0, le=100)
    file: str | None = Field(default=None, exclude_if=lambda v: v is None)

    @model_validator(mode="after")
    def _file(self) -> ColourLook:
        if (self.name == "file") != (self.file is not None):
            raise ValueError("file: goes with the name \"file\"")
        return self


class SectionGrade(Strict):
    """A song section's own colour, on every camera in it. `t`: a time inside the section, as PartEffects' is."""

    t: float = Field(allow_inf_nan=False)
    grade: Grade = Field(default_factory=Grade)
    look: ColourLook | None = None


class LightStretch(Strict):
    """The light of the room from `start` (master time) to the next one's, and what Auto grade adds to each camera in it."""

    start: float = Field(allow_inf_nan=False)
    cameras: dict[str, Grade] = Field(default_factory=dict)


class ProjectGrade(BaseModel):
    """The Colour step's work. The grades of the whole set, a camera, a section and a cut (edit.models.Shot) add up; a
    look is one choice: the narrowest level's that has one."""

    version: Literal[1] = 1
    all: Grade = Field(default_factory=Grade)
    cameras: dict[str, Grade] = Field(default_factory=dict)
    looks: dict[str, ColourLook] = Field(default_factory=dict)
    sections: list[SectionGrade] = Field(default_factory=list, exclude_if=lambda v: not v)
    lights: list[LightStretch] = Field(default_factory=list, exclude_if=lambda v: not v)  # none: the light never changes for good, or was not looked for
    unlit: list[str] = Field(default_factory=list, exclude_if=lambda v: not v)  # cameras whose Light was put back to nothing: `lights` aren't drawn on them
    auto: AutoGrade | None = Field(default=None, exclude_if=lambda v: v is None)  # what Auto grade did; its settings are in `cameras`

    @property
    def plain(self) -> bool:
        return self.all.plain and not self.cameras and not self.looks and not self.sections and not self.lights and self.auto is None


class TrackPhrases(BaseModel):
    """rekordbox's phrases of a track, where they fall in the set (boothsync.rekordbox)."""

    mood: Literal["high", "mid", "low"] | None = None  # None: rekordbox has none for this file
    phrases: list[tuple[float, float, str]] = Field(default_factory=list)  # (start, end: master s, its word)


class Track(BaseModel):
    artist: str | None = None
    title: str
    t: float | None = None  # where it starts in the set (master seconds), when the list says
    # from SoundCloud: the track's length and its public waveform (peak per 1/n of the track)
    duration_s: float | None = None
    waveform: list[int] | None = None
    # where its waveform was found in the set (boothsync.tracklist.locate): start and end (master s),
    # how alike (0-1); None = not looked for, or not found clearly enough
    found_t: float | None = None
    found_end: float | None = None
    found_score: float | None = None
    found_by: Literal["waveform", "file"] | None = None  # its SoundCloud waveform, or its own file
    file: str | None = None  # the user's own copy of the track (boothsync.trackfiles), when given
    # from its own file: where it is heard at all (master s), its drops and its sung stretches there
    heard: tuple[float, float] | None = None
    drops: list[float] = Field(default_factory=list)
    # where its full low end comes back after a shorter or staged breakdown (boothsync.trackfiles.file_returns):
    # a drop only where the set's own analysis heard one too
    drop_hints: list[float] = Field(default_factory=list)
    sung: list[tuple[float, float]] = Field(default_factory=list)
    vocals_checked: bool = False  # its own vocals were separated and `sung` read from them
    # how sure its place is: found_score less the best fit anywhere else (0-1; None: found before this was kept)
    found_margin: float | None = None
    # every stretch it is heard in the set (master s), not only the longest (boothsync.trackfiles / tracklist.locate)
    heard_spans: list[tuple[float, float]] = Field(default_factory=list)
    # read from the user's rekordbox while MusicSettings.rekordbox_phrases is on; None: not looked for yet
    rekordbox: TrackPhrases | None = None
    file_hint: str | None = None  # a file a DJ history named for it (boothsync.history_import), not yet found in the set


def track_name(artist: str | None, title: str) -> str:
    """"Artist – Title": the artist once, when the title already begins "Artist - " (a file's tags
    often repeat it). Also the key a track is known by when the list is edited as text."""
    if not artist:
        return title
    for sep in (" - ", " – ", " — "):
        if title.casefold().startswith((artist + sep).casefold()):
            title = title[len(artist) + len(sep):].strip() or title
            break
    return f"{artist} – {title}"


class HistoryAlignment(BaseModel):
    """How a DJ history's clock times were put on the set's (boothsync.history_import): set time = history
    time - offset_s. `confidence` high: several tracks placed in the set agree; medium: one or two do, or
    the times were the recording's own (a CUE sheet); low: nothing to check against (the first track at the
    music's start)."""

    format: str  # rekordbox_xml, rekordbox_txt, serato_csv, traktor_nml, cue
    offset_s: float = 0.0
    confidence: Literal["high", "medium", "low"] = "low"
    anchors: int = 0  # tracks whose place in the set agreed with the offset
    spread_s: float | None = None  # how far those anchors disagree (median distance from the offset)
    timed: bool = True  # False: the history had no times (an order only)


class Tracklist(BaseModel):
    """What was played, in order (boothsync.tracklist): sets the song count and names the songs."""

    tracks: list[Track] = Field(default_factory=list)
    source: str | None = None  # "paste" or the SoundCloud link it came from
    complete: bool = True  # False: some names are placeholders (SoundCloud shared only the first few)
    alignment: HistoryAlignment | None = None  # from a DJ history: how its times were put on the set's
    # track files given that play nowhere in the set (artist, title and file only). Kept apart from
    # `tracks`: they are not songs of the set, and the song map counts those
    not_found: list[Track] = Field(default_factory=list)

    def placeholder(self, i: int) -> bool:
        """A "Track n" stand-in for a name SoundCloud didn't share."""
        t = self.tracks[i]
        return t.artist is None and t.title == f"Track {i + 1}" and not self.complete

    def name(self, i: int) -> str:
        return track_name(self.tracks[i].artist, self.tracks[i].title)

    @property
    def timed(self) -> bool:
        return len(self.tracks) > 1 and all(t.t is not None for t in self.tracks)

    @property
    def some_timed(self) -> bool:
        """Some tracks say where they start and some don't (one "ID - ID" line without a time): the
        times there are still hold, as anchors (boothsync.analysis.effective)."""
        return len(self.tracks) > 1 and not self.timed and any(t.t is not None for t in self.tracks)


class EventSet(BaseModel):
    """One DJ's set in a night that was recorded in one go (boothsync.event). Times are seconds of the event's music, and
    two sets may share some. It is saved as it is being marked, so it may not be ready to be made yet."""

    id: FileId
    name: str
    start: Seconds
    end: Seconds
    # cameras the user turned on or off, by id; the others are on when they filmed enough of it (event.cameras_on)
    cameras: dict[str, bool] = Field(default_factory=dict)
    project_id: str | None = None  # the project made from it
    folder: str | None = None  # where that was made: what Put back opens once it is off the list


class Event(BaseModel):
    """A project that holds a whole night: it is imported and synced, then split into a project for each set."""

    sets: list[EventSet] = Field(default_factory=list)


class SetMusic(BaseModel):
    """Where a set is in the music that was cut for it, kept while other music is in its place."""

    path: str
    zero_s: Seconds
    end_s: Seconds
    from_s: Seconds | None


class FromEvent(BaseModel):
    """Where a set's project came from: how the sets of one night find each other."""

    event_id: str
    event_name: str
    set_id: str
    order: int  # its place in the night, from 0
    zero_s: Seconds  # where the set starts, its 0:00, in the project's own music, which has some spare minutes each side
    end_s: Seconds  # where it ends there
    from_s: Seconds | None = None  # where the project's music starts on the event's; None: it is other music
    # recording id -> the place it came with (offset_s, nudge_s, drift_ppm): at another one, by hand, it was moved here
    placed: dict[str, tuple[float, float, float]] = Field(default_factory=dict)
    cut: SetMusic | None = Field(default=None, exclude_if=lambda v: v is None)


class Project(BaseModel):
    schema_version: Literal[1] = 1
    id: str
    name: str
    created_at: datetime
    master_audio: MediaInfo | None = None
    master_offline: bool = False
    master_drive_away: bool = Field(default=False, exclude_if=lambda v: not v)  # its drive, not only the file (as Recording.drive_away)
    cameras: list[Camera] = Field(default_factory=list)
    sync: dict[str, SyncResult] = Field(default_factory=dict)
    settings: ProjectSettings = Field(default_factory=ProjectSettings)
    analysis_overrides: AnalysisOverrides = Field(default_factory=AnalysisOverrides)
    # Edits made on a previous master, keyed by its path: replacing the master stashes the
    # outgoing edits here and setting that path again brings them back.
    analysis_overrides_by_master: dict[str, AnalysisOverrides] = Field(default_factory=dict)
    edit_settings: EditSettings = Field(default_factory=EditSettings)
    effect_settings: EffectSettings = Field(default_factory=EffectSettings)
    export_settings: ExportSettings = Field(default_factory=ExportSettings)
    clips: list[Clip] = Field(default_factory=list)
    vertical_framing: dict[str, Framing] = Field(default_factory=dict)  # per camera id
    clip_crowd: ClipCrowd = Field(default_factory=ClipCrowd)
    clip_video: Recipe | None = None  # every clip's saved video; None: not chosen yet
    colour_match: ColourMatch = Field(default_factory=ColourMatch)
    colour_look: ColourLook = Field(default_factory=ColourLook, exclude_if=lambda v: v.name == "natural")
    grade: ProjectGrade = Field(default_factory=ProjectGrade, exclude_if=lambda v: v.plain)
    colour_files: list[ColourFile] = Field(default_factory=list, exclude_if=lambda v: not v)
    tracklist: Tracklist | None = None
    # sound recorded in the room with its own recorder (none in projects from before it could be added)
    room_sounds: list[RoomSound] = Field(default_factory=list, exclude_if=lambda v: not v)
    # warnings the user said are fine, by the key the app gives each (ui/src/lib/checks.ts); a drop's yes is in the overrides
    checked: list[str] = Field(default_factory=list, exclude_if=lambda v: not v)
    event: Event | None = Field(default=None, exclude_if=lambda v: v is None)  # it is a whole event, not a set
    from_event: FromEvent | None = Field(default=None, exclude_if=lambda v: v is None)  # it is a set made from one
    one_set: bool = Field(default=False, exclude_if=lambda v: not v)  # the user said its long music is one set

    @model_validator(mode="before")
    @classmethod
    def _recipes(cls, raw):
        """A project saved before there were recipes gets its two, once: what it exported stays what it exports."""
        was = raw.get("export_settings") if isinstance(raw, dict) else None
        if not isinstance(was, dict) or "video" in was:
            return raw
        of_set, of_clips = _recipes_from_before(raw)
        kept = {k: v for k, v in was.items() if not k.startswith("render_")}
        return raw | {"export_settings": kept | {"video": of_set}, "clip_video": of_clips}


def framing_for(project: Project, camera_id: str) -> Framing:
    """The camera's vertical framing, or the default (fixed, centred) when none is set."""
    return project.vertical_framing.get(camera_id) or Framing()


class MusicSettings(BaseModel):
    """App-wide music settings, kept in app_dir()/music.json (boothsync.music_settings)."""

    learn_from_answers: bool = True  # drop scores learn from the user's drop answers (boothsync.analysis.learning)
    library_folder: str | None = None  # the user's music library (boothsync.library)
    rekordbox_phrases: bool = False  # sections from the user's own rekordbox where it knows the song (boothsync.rekordbox)
    acoustid_key: str = ""  # the user's own AcoustID key: online song lookup only when set (boothsync.acoustid)
