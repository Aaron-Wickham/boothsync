from __future__ import annotations

import re
import uuid
from collections.abc import Callable
from pathlib import Path

import numpy as np

from boothsync import paths
from boothsync.media.camera_notes import camera_notes
from boothsync.media.ffmpeg import FFmpegError, one_shot, read_args, run_ffprobe
from boothsync.media.log_curves import LOG_PROFILES, compress_gamut, oetf_709, to_normal
from boothsync.project.models import ColorProfile

_SAMPLES = 5
_WIDTH = 160
_SPREAD_MAX = 0.55
_SAT_MAX = 0.12


# Log curves cameras name in their tags, the longer names first ("D-Log M" before "D-Log").
_LOG_NAMES = [
    (re.compile(rf"(?<![a-z0-9]){pattern}(?![a-z0-9])", re.IGNORECASE), name)
    for pattern, name in (
        (r"gp[-_ ]?log", "GP-Log"),
        (r"d[-_ ]?log[-_ ]?m", "D-Log M"),
        (r"d[-_ ]?log[-_ ]?2", "D-Log 2"),
        (r"d[-_ ]?log", "D-Log"),
        (r"s[-_ ]?log[-_ ]?3\b(?=.*s[-_ ]?gamut[-_ ]?3(?![-_. ]?cine))", "S-Log3, S-Gamut3"),
        (r"s[-_ ]?log[-_ ]?3", "S-Log3"),
        (r"s[-_ ]?log[-_ ]?2", "S-Log2"),
        (r"c(?:anon)?[-_ ]?log[-_ ]?3", "C-Log3"),
        (r"c(?:anon)?[-_ ]?log[-_ ]?2", "C-Log2"),
        (r"c(?:anon)?[-_ ]?log", "C-Log"),
        (r"v[-_ ]?log", "V-Log"),
        (r"f[-_ ]?log[-_ ]?2[-_ ]?c", "F-Log2 C"),
        (r"f[-_ ]?log[-_ ]?2", "F-Log2"),
        (r"f[-_ ]?log", "F-Log"),
        (r"n[-_ ]?log", "N-Log"),
        (r"i[-_ ]?log", "I-Log"),
        (r"apple[-_ ]?log[-_ ]?2", "Apple Log 2"),
        (r"apple[-_ ]?log", "Apple Log"),
        (r"samsung[-_ ]?log", "Samsung Log"),
        (r"blackmagic(?: design)? film[-_ ]?(?:gen(?:eration)?[-_ ]?5)", "Film Gen 5"),
        (r"l[-_ ]?log", "L-Log"),
        (r"om[-_ ]?log(?:[-_ ]?400)?", "OM-Log"),
        (r"log[-_ ]?c[-_ ]?4", "LogC4"),
        (r"log[-_ ]?c(?:[-_ ]?3)?", "LogC3"),
        (r"log[-_ ]?3g10", "Log3G10"),
    )
]
# Tags that hold a name someone typed or a path, not what the camera recorded.
_FREE_TEXT = {"title", "filename", "description", "synopsis", "album", "artist", "genre", "keywords", "show", "category", "copyright", "lyrics"}
# Some cameras name their curve in a comment, and people write about their "vlog" there: it counts written as a maker does.
_COMMENT = {"comment", "information", "usercomment"}


def _names_log(key: str, value: str) -> str | None:
    """The log curve a tag names, unless it is somebody's own words."""
    key = re.sub(r"-[a-z]{3}$", "", key.lower()).rsplit(".", 1)[-1]  # "comment-eng", "com.apple.quicktime.comment"
    if key in _FREE_TEXT:
        return None
    for pattern, name in _LOG_NAMES:
        if (hit := pattern.search(value)) and (key not in _COMMENT or re.search(r"[-_]", hit[0])):
            return name
    return None


# The names above whose maths media/log_curves.py has; the others are "log", the generic curve.
_PROFILE_OF = {p.name: k for k, p in LOG_PROFILES.items()}


def profile_named(name: str) -> ColorProfile:
    return _PROFILE_OF.get(name, "log")  # type: ignore[return-value]


def named_log_profile(video: dict, fmt: dict, path: Path | None = None) -> str | None:
    """The log curve the file says it was filmed in: from its tags and colour transfer, then (with `path`)
    from the camera's own notes (media/camera_notes.py: GoPro, DJI, Sony, iPhone). None when it doesn't say."""
    for tags in (video.get("tags") or {}, fmt.get("tags") or {}):
        for key, value in tags.items():
            if (name := _names_log(key, str(value))) is not None:
                return name
    if video.get("color_transfer") in ("log100", "log316"):
        return "Log"
    if path is None:
        return None
    notes = camera_notes(path)
    if notes.gopro_colour and re.fullmatch(r"(GP[-_ ]?)?LOG[-_ ]?2?", notes.gopro_colour):
        # HERO12 and HERO13 write "LOG" for GP-Log; GP-Log2 came with the cameras after them
        second = notes.gopro_colour.endswith("2") or "MISSION" in (notes.gopro_model or "").upper()
        return "GP-Log2" if second else "GP-Log"
    if notes.dji in ("D-Log", "D-Log M"):
        return notes.dji
    if notes.gamma:
        return next((name for pattern, name in _LOG_NAMES if pattern.search(notes.gamma)), None)
    return None


def dolby_vision(video: dict) -> tuple[int, int] | None:
    """(profile, which ordinary video its picture is as well: 0 none, 1 HDR10, 2 normal, 4 HLG); None without it."""
    for side in video.get("side_data_list") or []:
        if "dv_profile" in side:
            return int(side["dv_profile"]), int(side.get("dv_bl_signal_compatibility_id") or 0)
    return None


def _sample_frames(path: Path, duration: float) -> list[np.ndarray]:
    """Decode evenly spaced frames, scaled to 160 px wide, as (h, w, 3) float RGB in [0,1]."""
    frames: list[np.ndarray] = []
    for i in range(_SAMPLES):
        t = max(0.0, duration * (i + 0.5) / _SAMPLES) if duration > 0 else 0.0
        proc = one_shot(
            ["ffmpeg", "-hide_banner", "-loglevel", "error", "-nostdin",
             *read_args(path), "-ss", f"{t:.3f}", "-i", str(path), "-frames:v", "1",
             "-vf", f"scale={_WIDTH}:-2", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
        )
        row = _WIDTH * 3
        n = len(proc.stdout) // row
        if proc.returncode != 0 or n == 0:
            continue
        buf = np.frombuffer(proc.stdout[: n * row], dtype=np.uint8)
        frames.append(buf.reshape(n, _WIDTH, 3).astype(np.float64) / 255.0)
    return frames


def _guess_of(video: dict, fmt: dict) -> ColorProfile:
    """The log curve a flat, grey picture most likely has, by whose camera made it."""
    says = " ".join(str(v) for t in (video.get("tags"), fmt.get("tags")) for v in (t or {}).values()).lower()
    if "gopro" in says:
        return "gp_log"
    return next((p for word, p in _GUESS if word in says), "log")


# a word a maker leaves in its files, and the log most people film with on its cameras
_GUESS: tuple[tuple[str, ColorProfile], ...] = (
    ("dji", "dlog_m"), ("sony", "slog3"), ("xavc", "slog3"), ("fujifilm", "flog2"), ("nikon", "nlog"), ("panasonic", "vlog"),
    ("canon", "clog3"), ("insta360", "ilog"), ("blackmagic", "bmd5"), ("samsung", "samsung_log"), ("leica", "llog"))


# Normal brightness, but the file's colours reach further than Rec.709's.
_WIDE: dict[str, ColorProfile] = {"bt2020": "sdr_2020", "smpte432": "sdr_p3", "smpte431": "sdr_p3"}
_NO_LOG = {"mjpeg", "mpeg1video", "mpeg2video", "dvvideo", "h263", "msmpeg4v2", "msmpeg4v3", "wmv2", "wmv3", "vc1"}  # older than log


def wide_profile(primaries: str | None) -> ColorProfile | None:
    """The profile of footage of normal brightness with these primaries; None when they are the usual ones."""
    return _WIDE.get(primaries or "")


def _video_of(streams: dict) -> dict | None:
    return next((s for s in streams.get("streams", []) if s.get("codec_type") == "video"
                 and (s.get("disposition") or {}).get("attached_pic") != 1), None)


def _settled(video: dict, fmt: dict, path: Path) -> bool:
    """Whether the file itself says it wasn't filmed in log: its maker's notes, or a kind of file that never is. A
    plain Rec.709 tag doesn't: many cameras put one on their log footage."""
    notes = camera_notes(path)
    if notes.gopro_colour is not None or notes.dji in ("normal", "D-Cinelike"):
        return True
    if notes.gamma:
        return notes.gamma != "?"
    tags = {k.lower(): str(v) for t in (fmt.get("tags"), video.get("tags")) for k, v in (t or {}).items()}
    return (tags.get("com.apple.quicktime.make") == "Apple" and "com.apple.quicktime.model" in tags) or video.get("codec_name") in _NO_LOG


def detect_color_profile(path: Path, streams: dict) -> tuple[ColorProfile, float]:
    """(profile, how sure 0 to 1); 1.0 only when the file says so."""
    video = _video_of(streams)
    if video is None:
        return "standard", 0.0
    trc = video.get("color_transfer")
    inside = (dolby_vision(video) or (0, 0))[1]
    if trc == "arib-std-b67" or inside == 4:
        return "hdr_hlg", 1.0
    if trc == "smpte2084" or inside == 1:
        return "hdr_pq", 1.0

    fmt = streams.get("format") or {}
    name = named_log_profile(video, fmt, path)
    if name is not None:
        return profile_named(name), 1.0
    if camera_notes(path).dji == "HLG":
        return "hdr_hlg", 1.0
    plain = wide_profile(video.get("color_primaries")) or "standard"
    if _settled(video, fmt, path):
        return plain, 1.0
    duration = float(fmt.get("duration") or video.get("duration") or 0.0)
    frames = _sample_frames(Path(path), duration)
    if not frames:
        return plain, 0.0
    rgb = np.concatenate([f.reshape(-1, 3) for f in frames])
    luma = rgb @ np.array([0.299, 0.587, 0.114])
    lo, hi = np.percentile(luma, [2, 98])
    spread = float(hi - lo)
    mx, mn = rgb.max(axis=1), rgb.min(axis=1)
    sat = float(np.mean(np.where(mx > 1e-6, (mx - mn) / np.maximum(mx, 1e-6), 0.0)))

    if spread < _SPREAD_MAX and sat < _SAT_MAX:
        margin = min((_SPREAD_MAX - spread) / _SPREAD_MAX, (_SAT_MAX - sat) / _SAT_MAX)
        return _guess_of(video, fmt), 0.55 + 0.3 * float(np.clip(margin, 0.0, 1.0))
    margin = max((spread - _SPREAD_MAX) / _SPREAD_MAX, (sat - _SAT_MAX) / _SAT_MAX)
    return plain, 0.6 + 0.3 * float(np.clip(margin, 0.0, 1.0))


def colour_facts(path: Path, data: dict) -> dict:
    """What MediaInfo keeps of a file's colour, from its ffprobe answer, its notes and (when those don't settle it)
    a few of its frames."""
    video = _video_of(data)
    if video is None:
        return {"color_profile": "standard", "color_confidence": 0.0}
    profile, sure = detect_color_profile(path, data)
    rng, space = video.get("color_range"), video.get("color_space")
    return {
        "color_profile": profile, "color_confidence": sure,
        "log_profile": named_log_profile(video, data.get("format") or {}, path),
        "color_range": rng if rng in ("tv", "pc") else None,
        "color_space": space if space not in (None, "", "unknown", "reserved", "unspecified") else
        "gbr" if "gbr" in (fmt := video.get("pix_fmt") or "") or "rgb" in fmt or "bgr" in fmt else "untagged",
        "color_ask": profile if sure < 1.0 else None,
    }


def read_colour(path: Path) -> dict | None:
    """`colour_facts` read from the file again; None when it is away."""
    try:
        data = run_ffprobe(path)
    except (FFmpegError, OSError, ValueError):
        return None
    return colour_facts(path, data) if _video_of(data) is not None else None


# --- LUT generation -------------------------------------------------------

_BT2020_TO_709 = np.array(
    [[1.6605, -0.5876, -0.0728],
     [-0.1246, 1.1329, -0.0083],
     [-0.0182, -0.1006, 1.1187]]
)
_HLG_A, _HLG_B, _HLG_C = 0.17883277, 0.28466892, 0.55991073
_HLG_REF_WHITE = 0.2652  # scene-linear value of HLG reference white (signal 0.75)
_PQ_REF_WHITE_NITS = 203.0
_KNEE = 0.8


def _tonemap_to_709(lin2020: np.ndarray) -> np.ndarray:
    """Linear light relative to reference white (1.0) in BT.2020 -> BT.709 signal."""
    lin = np.clip(lin2020 @ _BT2020_TO_709.T, 0.0, None)
    room = 1.0 - _KNEE
    over = np.maximum(lin - _KNEE, 0.0)
    mapped = np.where(lin <= _KNEE, lin, _KNEE + room * over / (room + over))
    mapped = np.clip(mapped, 0.0, 1.0)
    return np.where(
        mapped < 0.018, 4.5 * mapped, 1.099 * np.power(mapped, 0.45) - 0.099
    )


def hlg_to_rec709(rgb: np.ndarray) -> np.ndarray:
    e = np.clip(np.asarray(rgb, dtype=np.float64), 0.0, 1.0)
    scene = np.where(
        e <= 0.5, e * e / 3.0, (np.exp((e - _HLG_C) / _HLG_A) + _HLG_B) / 12.0
    )
    return _tonemap_to_709(scene / _HLG_REF_WHITE)


def pq_to_rec709(rgb: np.ndarray) -> np.ndarray:
    m1, m2 = 2610 / 16384, 2523 / 4096 * 128
    c1, c2, c3 = 3424 / 4096, 2413 / 4096 * 32, 2392 / 4096 * 32
    e = np.clip(np.asarray(rgb, dtype=np.float64), 0.0, 1.0)
    p = np.power(e, 1.0 / m2)
    nits = 10000.0 * np.power(np.maximum(p - c1, 0.0) / (c2 - c3 * p), 1.0 / m1)
    return _tonemap_to_709(nits / _PQ_REF_WHITE_NITS)


_P3_TO_709 = np.array([[1.2249, -0.2249, 0.0], [-0.0420, 1.0420, 0.0], [-0.0196, -0.0786, 1.0982]])


def _wide_to_709(rgb: np.ndarray, matrix: np.ndarray) -> np.ndarray:
    """Picture values of normal brightness in wider colours -> Rec.709's, the ones outside it eased in."""
    v = np.clip(np.asarray(rgb, dtype=np.float64), 0.0, 1.0)
    lin = np.where(v < 0.081, v / 4.5, np.power((v + 0.099) / 1.099, 1 / 0.45))
    return np.clip(oetf_709(compress_gamut(lin @ matrix.T, 0.9, 1.3)), 0.0, 1.0)


# Colour that isn't log and isn't normal: the file its table is kept in, and its maths.
_OTHERS: dict[str, tuple[str, Callable[[np.ndarray], np.ndarray]]] = {
    "hdr_hlg": ("hlg_to_rec709.cube", hlg_to_rec709),
    "hdr_pq": ("pq_to_rec709-v2.cube", pq_to_rec709),
    "sdr_2020": ("sdr2020_to_rec709.cube", lambda v: _wide_to_709(v, _BT2020_TO_709)),
    "sdr_p3": ("p3_to_rec709.cube", lambda v: _wide_to_709(v, _P3_TO_709)),
}


def cube_text(fn: Callable[[np.ndarray], np.ndarray], size: int = 33) -> str:
    """A .cube 3D LUT (red varies fastest), made by evaluating fn on an (N, 3) grid."""
    axis = np.linspace(0.0, 1.0, size)
    b, g, r = np.meshgrid(axis, axis, axis, indexing="ij")
    grid = np.stack([r.ravel(), g.ravel(), b.ravel()], axis=1)
    out = np.clip(np.asarray(fn(grid), dtype=np.float64), 0.0, 1.0)
    body = "\n".join(f"{x:.6f} {y:.6f} {z:.6f}" for x, y, z in out)
    return f"LUT_3D_SIZE {size}\n{body}\n"


def write_cube(path: Path, fn: Callable[[np.ndarray], np.ndarray], size: int = 33) -> None:
    """Write `cube_text` as a file."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    text = cube_text(fn, size)
    tmp = path.with_name(f"{path.name}.{uuid.uuid4().hex[:8]}.tmp")  # proxies and renders make it at once
    tmp.write_text(text)
    tmp.replace(path)


def read_cube(path: Path) -> np.ndarray:
    """A 3D .cube file as (n, n, n, 3), indexed [r, g, b]. ValueError when it isn't one that can be used:
    not a 3D cube, an odd size, a row missing or unreadable, or an input range other than 0 to 1."""
    size, rows = 0, []
    if Path(path).stat().st_size > 32 * 1024 * 1024:
        raise ValueError("the file is too big for a color file")
    for raw in Path(path).read_text(encoding="utf-8", errors="replace").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or line.upper().startswith("TITLE"):
            continue
        word, *rest = line.split()
        key = word.upper()
        if key == "LUT_3D_SIZE":
            size = int(rest[0])
        elif key == "LUT_1D_SIZE":
            raise ValueError("it holds brightness curves only, not color")
        elif key in ("DOMAIN_MIN", "DOMAIN_MAX", "LUT_3D_INPUT_RANGE"):
            vals = [float(x) for x in rest]
            want = {"DOMAIN_MIN": [0.0] * 3, "DOMAIN_MAX": [1.0] * 3, "LUT_3D_INPUT_RANGE": [0.0, 1.0]}[key]
            if len(vals) != len(want) or any(abs(a - b) > 1e-3 for a, b in zip(vals, want)):
                raise ValueError("it is made for another range of values")
        elif re.match(r"[-+.\d]", word):
            rows.append([float(x) for x in line.split()[:3]])
    if not 2 <= size <= 129 or len(rows) != size ** 3:
        raise ValueError("it isn't a complete 3D color file (.cube)")
    out = np.array(rows, dtype=np.float64)
    if out.shape[1] != 3 or not np.isfinite(out).all():
        raise ValueError("it isn't a complete 3D color file (.cube)")
    return out.reshape(size, size, size, 3).transpose(2, 1, 0, 3)


def apply_cube(cube: np.ndarray, rgb: np.ndarray) -> np.ndarray:
    """(…, 3) values through a cube from `read_cube`, by tetrahedra: as ffmpeg's lut3d and the app's graphics chip do."""
    n = cube.shape[0]
    x = np.clip(np.asarray(rgb, dtype=np.float64), 0.0, 1.0).reshape(-1, 3) * (n - 1)
    i = np.minimum(x.astype(np.int64), n - 2)
    f = x - i
    order = np.argsort(-f, axis=1, kind="stable")  # from the near corner to the far one, the largest part first
    parts = np.take_along_axis(f, order, axis=1)
    flat, step = cube.reshape(-1, 3), np.array([n * n, n, 1])
    at = i @ step
    out = flat[at] * (1 - parts[:, :1])
    for k in range(3):
        at = at + step[order[:, k]]
        out += flat[at] * (parts[:, k: k + 1] - (parts[:, k + 1: k + 2] if k < 2 else 0.0))
    return out.reshape(np.shape(rgb))


def own_cube_path(profile: str) -> Path:
    """Where the maker's own colour file, once chosen by the user, is kept for `profile`."""
    if profile == "gp_log":
        return paths.gplog_lut_path()  # where it always was: a file put there by hand still counts
    return paths.app_dir() / "luts" / f"own-{profile}.cube"


_CUBES: dict[tuple[str, int], np.ndarray] = {}


def _own_cube(profile: str) -> np.ndarray | None:
    """The user's chosen file for `profile`, None when there is none or it can't be read."""
    path = own_cube_path(profile)
    try:
        key = (str(path), path.stat().st_mtime_ns)
        if key not in _CUBES:
            _CUBES[key] = read_cube(path)
        return _CUBES[key]
    except (OSError, ValueError):
        return None


CLIPS_MORE = 0.25  # this much more of the strong colours cut to the edge than our own maths does


def _strong_colours() -> np.ndarray:
    """(n, 3) log file values of strong coloured light: every hue, from dim to bright, from half to very saturated."""
    hue = np.arange(24) / 24
    pure = np.clip(np.abs((hue[:, None] * 6 + np.array([0, 4, 2])) % 6 - 3) - 1, 0.0, 1.0)
    top = np.linspace(0.35, 0.75, 7)[:, None, None, None]
    low = np.linspace(0.3, 0.8, 6)[:, None, None]
    return (top * (low + (1 - low) * pure)).reshape(-1, 3)


def cut_off(fn: Callable[[np.ndarray], np.ndarray]) -> float:
    """How much of strong coloured light (0 to 1) a log conversion pushes to the edge of a channel, where its detail is gone."""
    out = np.clip(fn(_strong_colours()), 0.0, 1.0)
    return float(((out <= 0.004) | (out >= 0.996)).any(axis=1).mean())


_CLIPS: dict[tuple[str, str, int], bool] = {}


def own_file_clips(profile: str) -> bool:
    """Whether the colour file the user chose for `profile` cuts off much more of strong coloured light than BoothSync's own maths."""
    if profile not in LOG_PROFILES or (own := _own_cube(profile)) is None:
        return False
    path = own_cube_path(profile)
    try:
        k = (profile, str(path), path.stat().st_mtime_ns)
    except OSError:
        return False
    if k not in _CLIPS:
        _CLIPS[k] = cut_off(lambda v: apply_cube(own, v)) > cut_off(lambda v: to_normal(profile, v)) + CLIPS_MORE
    return _CLIPS[k]


def converter(profile: str, full_range: bool = False) -> Callable[[np.ndarray], np.ndarray] | None:
    """(…, 3) picture values as filmed -> normal colour, for a camera filmed in `profile`; None when its
    picture is already normal. A colour file the user chose for the profile is used over our own maths."""
    if profile in _OTHERS:
        return _OTHERS[profile][1]
    if profile not in LOG_PROFILES:
        return None
    own = _own_cube(profile)
    if own is not None:
        return lambda rgb: np.clip(apply_cube(own, rgb), 0.0, 1.0)
    return lambda rgb: to_normal(profile, rgb, full_range)


def lut_for(profile: ColorProfile, full_range: bool = False) -> Path | None:
    """The .cube that turns footage filmed in `profile` into normal colour, made the first time it is
    needed; None when the picture is already normal."""
    luts = paths.app_dir() / "luts"
    if profile in LOG_PROFILES:
        if _own_cube(profile) is not None:
            return own_cube_path(profile)
        wide = full_range and LOG_PROFILES[profile].codes  # the others read the same in both
        name, fn = f"{profile}{'-full' if wide else ''}-v{LOG_PROFILES[profile].version}.cube", lambda g: to_normal(profile, g, full_range)
    elif profile in _OTHERS:
        name, fn = _OTHERS[profile]
    else:
        return None
    p = luts / name
    if not p.exists():  # PQ's curve is the steepest: at 33 points its dark tones are off
        write_cube(p, fn, 65 if profile == "hdr_pq" else 33)
    return p
