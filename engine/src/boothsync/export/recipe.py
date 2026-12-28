"""What an export is made as. A `Recipe` (project/models.py) is what the user picked; `resolve` works out the `Spec` the
renderer follows: every number is known by then. The built-in presets, the settings that are off here and why, and what
a platform will refuse, are answered from here too, so the screen never decides."""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from boothsync.export.watermark import MarkDraw
from boothsync.project.models import Fps, Recipe

SIZES = {"4320": "8K", "2160": "4K", "1440": "1440p", "1080": "1080p", "720": "720p", "480": "480p"}
RATES = {"23.976": (24000, 1001), "24": (24, 1), "25": (25, 1), "29.97": (30000, 1001), "30": (30, 1), "48": (48, 1), "50": (50, 1), "59.94": (60000, 1001), "60": (60, 1)}
# ProRes: (ffmpeg's name, bits a pixel; Apple's table is 220 Mbit/s at 1080p30 for HQ)
PRORES = {"proxy": ("proxy", 0.73), "lt": ("lt", 1.64), "422": ("standard", 2.37), "hq": ("hq", 3.55), "4444": ("4444", 5.31), "xq": ("xq", 8.05)}
# The pixels each format holds: 8 bits leave bands in a graded dark wall, so only H.264, which has to play everywhere, has them
PIXELS = {"h264": "yuv420p", "hevc": "yuv420p10", "prores": "yuv422p10"}
# H.264 levels: macroblocks a second, macroblocks a picture, Mbit/s in High (H.264 table A-1)
LEVELS = {"3.0": (40500, 1620, 12.5), "3.1": (108000, 3600, 17.5), "3.2": (216000, 5120, 25), "4.0": (245760, 8192, 25), "4.1": (245760, 8192, 62.5),
          "4.2": (522240, 8704, 62.5), "5.0": (589824, 22080, 168.75), "5.1": (983040, 36864, 300), "5.2": (2073600, 36864, 300)}
MOST = 2000  # Mbit/s: ffmpeg can't be told a maximum over 2147
FULL = 0.97  # of a typed file size is aimed for: an encoder lands within about 2%


@dataclass(frozen=True)
class Spec:
    """One export, all worked out. `mbps`: the picture's rate; `max_mbps`: the most any second should hold (H.264 only)."""

    w: int
    h: int
    codec: str = "h264"
    prores: str = "hq"
    mbps: float = 16
    max_mbps: float | None = None
    profile: str = "high"
    level: str = "auto"
    keyframe_s: float = 0.5
    b_frames: bool = True
    sound: str = "aac"
    aac_kbps: int = 320
    hz: int = 48000
    mono: bool = False
    container: str = "mp4"
    old_times: float | None = None
    fit: bool = False  # the whole picture, with black around it
    mark: MarkDraw | None = None  # drawn over it
    hdr: bool = False  # the bright parts as they were (media/hdr.py), in HLG

    @property
    def suffix(self) -> str:
        return ".mov" if self.codec == "prores" or self.sound.startswith("pcm") else f".{self.container}"

    @property
    def pix(self) -> str:
        return PIXELS[self.codec]

    @property
    def sound_mbps(self) -> float:
        if self.sound == "none":
            return 0.0
        if self.sound == "aac":
            return self.aac_kbps / 1000
        return self.hz * (1 if self.mono else 2) * (16 if self.sound == "pcm16" else 24) / 1e6

    def bytes(self, seconds: float) -> int:
        return round((self.mbps + self.sound_mbps) * 1e6 / 8 * seconds)


def old_mbps(codec: str, w: int, h: int, fps: float, times: float = 1.0) -> int:
    """The rate exports had before recipes: kept by projects made then."""
    return max(4, round(w * h * fps * (0.25 if codec == "h264" else 0.15) * times / 1e6))


def auto_mbps(codec: str, w: int, h: int, fps: float, hdr: bool = False) -> float:
    """A rate for any size: YouTube's presets (45 at 4K30, 24 at 1440p30, 16 at 1080p30, half as much again at 60)
    lie on this curve. HEVC needs about two thirds of it, and HDR a quarter more (YouTube's too)."""
    v = 45 * (w * h / (3840 * 2160)) ** 0.75 * (fps / 30) ** 0.585 * (1.0 if codec == "h264" else 0.65) * (1.25 if hdr else 1.0)
    return round(v) if v >= 10 else max(0.5, round(v, 1))


SHAPES = {"9:16": 9 / 16, "4:5": 4 / 5, "1:1": 1.0}


def frame_for(shape: str, own: tuple[int, int]) -> tuple[float, float]:
    """The frame of `shape`: the largest that fits in the one the video has of its own."""
    w, h = own
    if shape == "own":
        return w, h
    return min(w, h * SHAPES[shape]), min(h, w / SHAPES[shape])


def size_of(r: Recipe, frame: tuple[float, float]) -> tuple[int, int]:
    """The picture's size, in even pixels. A named size is the short side of the frame's own shape."""
    if r.size == "custom" and r.width and r.height:
        w, h = r.width, r.height
    else:
        k = 1.0 if r.size in ("project", "custom") else int(r.size) / min(frame)
        w, h = frame[0] * k, frame[1] * k
    return max(16, 2 * int(w / 2 + 0.5)), max(16, 2 * int(h / 2 + 0.5))


def fps_of_recipe(r: Recipe, source: Fps) -> Fps:
    return source if r.fps == "source" else Fps(num=RATES[r.fps][0], den=RATES[r.fps][1])


def level_fits(level: str, w: int, h: int, fps: float, max_mbps: float) -> bool:
    """Whether H.264's `level` can hold such a video: an encoder told one that can't doesn't start."""
    if level == "auto":
        return True
    rate, picture, most = LEVELS[level]
    blocks = -(-w // 16) * -(-h // 16)
    return blocks * fps <= rate * 1.001 and blocks <= picture and max_mbps <= most


def resolve(r: Recipe, frame: tuple[float, float], fps: Fps, seconds: float) -> Spec:
    """`frame`: the sequence's own size; `seconds`: how long it is, for a typed file size."""
    w, h = size_of(r, frame)
    s = Spec(w=w, h=h, codec=r.codec, prores=r.prores, profile=r.profile, level=r.level, keyframe_s=r.keyframe_s, b_frames=r.b_frames,
             sound=r.sound, aac_kbps=r.aac_kbps, hz=r.hz, mono=r.mono, container="mov" if r.codec == "prores" else r.container, old_times=r.old_times,
             hdr=r.hdr and r.codec != "h264")
    most: float | None = None
    if r.codec == "prores":
        mbps: float = round(w * h * fps.value * PRORES[r.prores][1] / 1e6)
    elif r.fit_gb is not None:
        mbps = max(0.2, int((r.fit_gb * 8000 * FULL / max(seconds, 1) - s.sound_mbps) * 10) / 10)
    elif r.mbps is not None:
        mbps, most = r.mbps, r.max_mbps
    elif r.old_times is not None:
        mbps = old_mbps(r.codec, w, h, fps.value, r.old_times)
    else:
        own = _rates(r, fps)
        mbps, most = own if own is not None else (auto_mbps(r.codec, w, h, fps.value, s.hdr), r.max_mbps)
    most = None if r.codec != "h264" else max(mbps, most) if most is not None else round(1.5 * mbps, 0 if mbps >= 10 else 1)
    if most is not None:
        most = min(most, MOST)
    level = r.level if level_fits(r.level, w, h, fps.value, most or 0) else "auto"
    return Spec(**{**s.__dict__, "mbps": mbps, "max_mbps": most, "level": level})


# -- presets ------------------------------------------------------------------


@dataclass(frozen=True)
class Preset:
    id: str
    name: str
    what: str  # the tile's second line
    vertical: bool
    recipe: Recipe
    rates: tuple[tuple[float, float | None], tuple[float, float | None]] | None = None  # (target, maximum) up to 30 fps, and above
    source: str = ""
    checked: str = "2026-12-27"


def _made(pid: str, name: str, what: str, size: str, rates=None, source: str = "", vertical: bool = False, **kw) -> Preset:
    return Preset(pid, name, what, vertical, Recipe(preset=pid, size=size, **kw), rates, source)


_YT = "support.google.com/youtube/answer/1722171"
PRESETS = [
    _made("youtube-4k", "YouTube 4K", "4K · H.264", "2160", ((45, 68), (68, 100)), _YT),
    _made("youtube-1440p", "YouTube 1440p", "1440p · H.264", "1440", ((24, 36), (36, 54)), _YT),
    _made("youtube-1080p", "YouTube 1080p", "1080p · H.264", "1080", ((16, 24), (24, 36)), _YT),
    _made("facebook", "Facebook", "1080p · H.264", "1080", ((12, 20), (16, 24)), "facebook.com/help", aac_kbps=256),
    _made("x", "X", "1080p · H.264", "1080", ((10, 20), (10, 20)), "help.x.com", aac_kbps=128),
    _made("vimeo", "Vimeo", "4K · HEVC", "2160", ((50, None), (60, None)), "help.vimeo.com", codec="hevc"),
    _made("youtube-shorts", "YouTube Shorts", "1080p · H.264", "1080", ((16, 24), (24, 36)), _YT, True),
    _made("instagram-reels", "Instagram Reels", "1080p · H.264", "1080", ((12, 20), (16, 24)), "developers.facebook.com, IG User Media", True, aac_kbps=128),
    _made("tiktok", "TikTok", "1080p · H.264", "1080", ((12, 20), (16, 24)), "developers.tiktok.com, media requirements", True, aac_kbps=256),
    _made("prores-master", "ProRes master", "Full size · 422 HQ", "project", codec="prores", prores="hq", container="mov", sound="pcm24"),
    _made("prores-small", "ProRes small", "Full size · 422 LT", "project", codec="prores", prores="lt", container="mov", sound="pcm24"),
    _made("client-review", "Client review", "720p · H.264", "720", ((5, 8), (7, 11)), aac_kbps=192),
]
ANY_SHAPE = ("prores-master", "prores-small", "client-review")
POSTS = ("facebook", "x")  # take a square or slightly tall post as well as a wide one
_BY_ID = {p.id: p for p in PRESETS}


def preset(pid: str | None) -> Preset | None:
    return _BY_ID.get(pid or "")


def presets_for(w: float, h: float) -> list[Preset]:
    """The built-in presets for a frame of this shape."""
    return [p for p in PRESETS if p.id in ANY_SHAPE or p.vertical == (w <= h) or (p.id in POSTS and h / w < 1.5)]


def _rates(r: Recipe, fps: Fps) -> tuple[float, float | None] | None:
    """The rates of the preset `r` came from, while the picture is still the one they are for."""
    p = preset(r.preset)
    if p is None or p.rates is None or (r.codec, r.size) != (p.recipe.codec, p.recipe.size):
        return None
    mbps, most = p.rates[fps.value > 30.5]
    return mbps, r.max_mbps if r.max_mbps is not None else most


def default_recipe(which: str, tallest: int | None) -> Recipe:
    """What a project that hasn't chosen exports as. `tallest`: the short side of the biggest camera."""
    if which == "clip":
        return _BY_ID["youtube-shorts"].recipe
    size = "4k" if tallest is None or tallest >= 2160 else "1440p" if tallest >= 1440 else "1080p"
    return _BY_ID[f"youtube-{size}"].recipe


# -- what can be picked ---------------------------------------------------------

Able = Callable[[str, int, int, float], bool]
FORMATS = {"h264": "H.264", "hevc": "HEVC", "prores": "ProRes"}


def options(r: Recipe, frame: tuple[float, float], source: Fps, cameras: list[Fps], able: Able) -> dict[str, list[dict]]:
    """Each choice of the settings that can be off: {id, label, off: why it can't be picked, or None}."""
    fps = fps_of_recipe(r, source)
    trust = able(r.codec, 1280, 720, 30.0)  # an encoder that can't do even this isn't asked: the software one is used
    sizes = []
    for sid, label in SIZES.items():
        w, h = size_of(r.model_copy(update={"size": sid}), frame)
        off = None
        if trust and not able(r.codec, w, h, fps.value):
            off = f"{label} needs HEVC or ProRes on this Mac" if r.codec == "h264" else f"This Mac can't make {label} in {FORMATS[r.codec]}"
        sizes.append({"id": sid, "label": label, "w": w, "h": h, "off": off})
    top = max([f.value for f in cameras] or [source.value])
    rates = [{"id": "source", "label": "Same", "off": None}]
    rates += [{"id": k, "label": k, "off": "No camera films this fast" if n / d > top * 1.002 else None} for k, (n, d) in RATES.items()]
    s = resolve(r, frame, fps, 3600)
    levels = [{"id": "auto", "label": "Auto", "off": None}]
    levels += [{"id": k, "label": k, "off": None if level_fits(k, s.w, s.h, fps.value, s.max_mbps or 0) else "Too low for this video"} for k in LEVELS]
    return {"size": sizes, "fps": rates, "level": levels}


def limits(p: Preset | None, s: Spec, fps: Fps, seconds: float) -> list[str]:
    """What the platform is known to refuse, one line each. Said before the export, never in its way."""
    if p is None:
        return []
    gb = s.bytes(seconds) / 1e9
    said = []
    if p.id == "instagram-reels":
        if seconds < 3:
            said.append("Reels are at least 3 s long.")
        if seconds > 15 * 60:
            said.append("Reels are 15 min at most.")
        if s.mbps > 25:
            said.append("Reels take 25 Mbps at most.")
        if gb > 0.3:
            said.append("Over 300 MB, the most other apps can post as a Reel.")
    elif p.id == "tiktok":
        if seconds > 10 * 60:
            said.append("TikTok takes 10 min at most.")
        elif seconds > 3 * 60:
            said.append("Some TikTok accounts stop at 3 min.")
        if gb > 4:
            said.append("TikTok takes 4 GB at most.")
        if not 23 <= round(fps.value, 3) <= 60:
            said.append("TikTok takes 23 to 60 frames a second.")
    elif p.id == "x":
        if seconds > 140:
            said.append("X takes 140 s without Premium.")
        if gb > 16:
            said.append("X takes 16 GB at most.")
    elif p.id == "facebook":
        if gb > 4:
            said.append("Facebook takes 4 GB at most.")
        if seconds > 241 * 60:
            said.append("Facebook takes 4 hours at most.")
    elif p.id == "youtube-shorts" and seconds > 180:
        said.append("Shorts are 3 min at most.")
    return said


# -- the encoder ------------------------------------------------------------------


def _k(mbps: float) -> str:
    return f"{round(mbps * 1000)}k"


def encoder_args(s: Spec, fps: float, software: bool) -> tuple[str, list[str]]:
    """The encoder's name and its arguments. Software goes by how it looks (CRF), and stays under the maximum."""
    if s.codec == "prores":
        name = PRORES[s.prores][0]
        rich = s.prores in ("4444", "xq")
        if software:
            return "prores_ks", ["-c:v", "prores_ks", "-profile:v", "4444xq" if name == "xq" else name, "-vendor", "apl0", "-pix_fmt", "yuv444p10le" if rich else "yuv422p10le"]
        # allow_sw: a Mac whose chip has no ProRes encoder makes it with Apple's own code
        return "prores_videotoolbox", ["-c:v", "prores_videotoolbox", "-profile:v", name, "-allow_sw", "1", "-pix_fmt", "p416le" if rich else "p210le"]
    every = ["-g", str(max(1, round(fps * s.keyframe_s)))]
    crf = 0 if s.old_times is None else 4 if s.old_times < 1 else -3 if s.old_times > 1 else 0
    b = ["-bf", "2" if s.b_frames and not (s.codec == "h264" and s.profile == "baseline") else "0"]
    if s.codec == "hevc":
        if software:
            return "libx265", ["-c:v", "libx265", "-preset", "medium", "-crf", str(20 + crf), *every, "-tag:v", "hvc1", "-pix_fmt", "yuv420p10le"]
        # no maximum: Apple's encoder pays its first second back with six very lean ones
        return "hevc_videotoolbox", ["-c:v", "hevc_videotoolbox", "-profile:v", "main10", "-b:v", _k(s.mbps), *every, *(b if not s.b_frames else []), "-tag:v", "hvc1", "-pix_fmt", "p010le"]
    most = s.max_mbps if s.max_mbps is not None else 1.5 * s.mbps
    shape = ["-profile:v", s.profile, *(["-level", s.level] if s.level != "auto" else []), "-pix_fmt", "yuv420p"]
    if software:
        return "libx264", ["-c:v", "libx264", "-preset", "medium", "-crf", str(18 + crf), *every, *b, *shape]
    return "h264_videotoolbox", ["-c:v", "h264_videotoolbox", "-b:v", _k(s.mbps), *every, "-maxrate", _k(most), "-bufsize", _k(most), *b, *shape]


def sound_args(s: Spec) -> list[str]:
    from boothsync.export.render import aac_args

    if s.sound == "none":
        return ["-an"]
    how = aac_args(s.aac_kbps) if s.sound == "aac" else ["-c:a", "pcm_s16le" if s.sound == "pcm16" else "pcm_s24le"]
    return [*how, "-ar", str(s.hz), *(["-ac", "1"] if s.mono else [])]
