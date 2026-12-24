from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

from pydantic import BaseModel, BeforeValidator, Field, StringConstraints, field_validator, model_validator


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


ColorProfile = Literal["standard", "hdr_hlg", "hdr_pq", "gp_log", "unknown"]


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


class Recording(BaseModel):
    id: str
    files: list[str]
    media: list[MediaInfo]
    duration_s: float
    offline: bool = False
    color_override: ColorProfile | None = None
    proxy_path: str | None = None
    warnings: list[str] = Field(default_factory=list)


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
    id: str
    label: str
    role: Role = "other"
    motion: Motion = "fixed"
    # the user's own zoom for this camera's cuts; None follows the mount (MOUNT_ZOOM)
    zoom: CameraZoom | None = None
    recordings: list[Recording] = Field(default_factory=list)
    # how far the camera's mic was from the speakers (m): its sound arrives this much late, so sync
    # puts its picture early by distance / 343 s; the export moves the picture back (0: no change)
    mic_distance_m: float = Field(default=0.0, ge=0.0, le=200.0)
    # in the full set's automatic edit: None = by its shape (a portrait or odd-shaped camera is left out,
    # boothsync.edit.guard.odd_aspect); True / False = the user's "Use in the full set" switch
    full_set: bool | None = None

    def zoom_level(self) -> CameraZoom:
        return self.zoom if self.zoom is not None else MOUNT_ZOOM.get(self.motion, "full")


def camera_zoom(cameras: list[Camera]) -> dict[str, float]:
    """Each camera's Motion multiplier (Full 1, Half 0.5, Off 0), by camera id."""
    return {c.id: ZOOM_FACTOR[c.zoom_level()] for c in cameras}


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
    "overlaps_recording",
    "clock_disagrees",
    "no_audio",
    "placed_by_clock",
    "clock_estimate_only",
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
    offline: bool
    sync_summary: SyncSummary | None = None
    # the Projects home's view of it (boothsync.home.overview): stage, set length, songs, drops, strip, picture
    home: dict | None = None


class ProjectSettings(BaseModel):
    width: int = 3840
    height: int = 2160
    fps: Fps | None = None


class DropRef(BaseModel):
    """A drop named by time: a user-added drop, or an analysed drop by its analysed time."""

    t: float


class DropMove(BaseModel):
    from_t: float  # the analysed drop's own time (its anchor)
    to_t: float  # where the user put it (re-snapped to the nearest downbeat at read time)


class SongCut(BaseModel):
    t: float  # a song boundary: added (split) or removed (merge)


class NameOverride(BaseModel):
    target: Literal["song", "part"]
    t: float  # a time inside the named song / part (its midpoint when named)
    name: str


class BarShift(BaseModel):
    """Move bar lines by one beat for the grid beats in [start, end) (+1: beat 1 one beat later)."""

    start: float
    end: float
    shift: Literal[-1, 1]


class BarRange(BaseModel):
    """The user confirmed the bar lines in [start, end): the stretch is no longer contested."""

    start: float
    end: float


class MusicBound(BaseModel):
    """Where the user says the music starts or ends (master seconds), over the analysis' own."""

    edge: Literal["start", "end"]
    t: float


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
    t: float
    to: float | None = None
    kind: Annotated[PartKind | None, BeforeValidator(legacy_kind)] = None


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

    t: float
    rate: CutRate | None = None  # beats per shot; replaces the computed rate (Energy not applied)
    ratios: dict[str, int] | None = None  # replaces the global shot-size targets inside the part


class KindOverride(BaseModel):
    """Settings for every part of one kind ("All drops"). `rate` and the build `ramp` are scaled by
    Energy; a `rate` replaces the ramp. `ramp` is read for builds only."""

    rate: CutRate | None = None
    ramp: tuple[CutRate, CutRate] | None = None  # (start, end): a build's first and last quarter
    ratios: dict[str, int] | None = None


class SongOverride(BaseModel):
    """Per-song edit settings. `t` is a time inside the song, resolved to the containing song at
    read time, like PartOverride's. `rate` is scaled by Energy."""

    t: float
    rate: CutRate | None = None
    ratios: dict[str, int] | None = None


class EditSettings(BaseModel):
    """Most specific wins: section (part_overrides) > kind > song > whole set."""

    energy: Literal[0.5, 1, 2] = 1  # Calmer / Normal / Faster: divides the beats per shot
    # shot plan: which camera roles each kind of section favours (boothsync.edit.plans); "even" = ratios
    # only. A project saved before plans existed reads "even" (its cuts stay as made); a new one
    # starts from the defaults ("club")
    plan: Literal["club", "crowd", "dj", "even"] = "even"
    ratios: dict[str, int] = Field(default_factory=dict)  # global shot-size targets
    part_overrides: list[PartOverride] = Field(default_factory=list)
    kind_overrides: Annotated[dict[PartKind, KindOverride], BeforeValidator(legacy_kind_keys)] = Field(default_factory=dict)
    song_overrides: list[SongOverride] = Field(default_factory=list)
    # cut features (boothsync.edit.generate). A saved punch_ins (same-camera cuts to a tighter crop, gone: the
    # same camera never jumps) is an unknown key now, ignored on load
    hero_drops: bool = True  # a drop opens on the DJ for two bars by default, never the same camera twice running
    strobe: bool = False  # the last bar before a drop flips between two cameras on every beat
    pace_from_energy: bool = True  # busier bars of a section get shorter shots, calmer ones longer
    role_rules: bool = True  # crowd only while it moves, crowd shots kept short, a wide shot every few close ones


EffectKind = Literal["motion"]
EFFECT_KINDS = ("motion",)  # a saved file may carry flash, or 2c punch_in / pulse / stutter / push_in: dropped on load


class EffectSetting(BaseModel):
    on: bool
    intensity: int = Field(default=50, ge=0, le=100)


class PartEffects(BaseModel):
    """Per-part effect settings. `t` is a time inside the part, resolved to the containing part at
    read time (as PartOverride's is); a kind listed here replaces the project setting in the part."""

    t: float
    effects: dict[EffectKind, EffectSetting] = Field(default_factory=dict)

    @field_validator("effects", mode="before")
    @classmethod
    def _drop_removed_kinds(cls, v):
        return {k: x for k, x in v.items() if k in EFFECT_KINDS} if isinstance(v, dict) else v


class SongEffects(BaseModel):
    """Per-song Motion. `t` is a time inside the song, resolved to the containing song at read time,
    like SongOverride's."""

    t: float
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

    @classmethod
    def _untouched_2c_takes_the_new_defaults(cls, v):
        """A 2c dict nobody edited (punch_in and push_in on, pulse / flash / stutter off, all at 50, no
        parts, no motion) was never a choice, so it becomes {} and the new defaults apply."""
        if isinstance(v, dict) and "motion" not in v and not v.get("parts"):
            def is_(kind: str, on: bool) -> bool:
                return v.get(kind) == {"on": on, "intensity": 50}
            if (is_("punch_in", True) and is_("push_in", True) and is_("pulse", False)
                    and is_("flash", False) and is_("stutter", False)):
                return {}
        return v

    @field_validator("parts")
    @classmethod
    def _no_empty_part_overrides(cls, v: list[PartEffects]) -> list[PartEffects]:
        """A part whose kinds were all removed (or never set) overrides nothing."""
        return [p for p in v if p.effects]


class LastExport(BaseModel):
    path: str
    at: datetime
    fingerprint: str


class Framing(BaseModel):
    """Where a vertical (9:16) crop sits in a landscape camera: fixed at `x`, or following the people."""

    mode: Literal["fixed", "follow"] = "fixed"
    x: float = Field(0.5, ge=0, le=1)  # the crop's centre across the frame, 0 = left edge, 1 = right edge


class Clip(BaseModel):
    """A saved piece of the set (the clip bank), keyed by master time. Its song and drop are
    resolved at read time (boothsync.clips), so it survives a re-analysis and is never deleted
    automatically. `name` None = automatic (drop clips only); `drop_t` is the drop's anchor time."""

    id: str  # 12 hex chars
    start: float
    end: float
    name: str | None = None
    source: Literal["drop", "span"]
    drop_t: float | None = None
    created_at: datetime
    # the clip's own vertical edit: None until it is first made (then copied from the project's)
    edit_settings: EditSettings | None = None
    effect_settings: EffectSettings | None = None
    fade_out_s: float = 2.0
    last_export: LastExport | None = None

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
    posters: bool = True  # a JPEG per chapter (and per clip) beside the export
    render_codec: Literal["h264", "hevc"] = "h264"  # the direct MP4 render's picture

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
    """Every camera arrives in Premiere at the reference camera's white balance and brightness (a
    Lumetri Color per camera). No reference: the camera with the most picture in the full set's edit."""

    on: bool = False
    reference_id: str | None = None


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
    sung: list[tuple[float, float]] = Field(default_factory=list)
    vocals_checked: bool = False  # its own vocals were separated and `sung` read from them
    # how sure its place is: found_score less the best fit anywhere else (0-1; None: found before this was kept)
    found_margin: float | None = None
    # every stretch it is heard in the set (master s), not only the longest (boothsync.trackfiles / tracklist.locate)
    heard_spans: list[tuple[float, float]] = Field(default_factory=list)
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


class Project(BaseModel):
    schema_version: Literal[1] = 1
    id: str
    name: str
    created_at: datetime
    master_audio: MediaInfo | None = None
    master_offline: bool = False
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
    colour_match: ColourMatch = Field(default_factory=ColourMatch)
    tracklist: Tracklist | None = None


def framing_for(project: Project, camera_id: str) -> Framing:
    """The camera's vertical framing, or the default (fixed, centred) when none is set."""
    return project.vertical_framing.get(camera_id) or Framing()


class MusicSettings(BaseModel):
    """App-wide music settings, kept in app_dir()/music.json (boothsync.music_settings)."""

    learn_from_answers: bool = True  # drop scores learn from the user's drop answers (boothsync.analysis.learning)
    library_folder: str | None = None  # the user's music library (boothsync.library)
    acoustid_key: str = ""  # the user's own AcoustID key: online song lookup only when set (boothsync.acoustid)
