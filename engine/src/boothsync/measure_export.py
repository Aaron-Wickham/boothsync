"""How close saved videos come to the bitrate asked for, and Apple's encoder beside x264, on short copies of real footage.

    uv run python -m boothsync.measure_export rates <folder of excerpts>
    uv run python -m boothsync.measure_export pairs <folder of excerpts> <new folder>

`pairs` needs an ffmpeg with x264 (Homebrew's). It writes each moment twice, A and B, and which one is x264 in key.json:
look first, then open it."""
from __future__ import annotations

import json
import random
import sys
import tempfile
import time
from pathlib import Path

from boothsync.export.bitrate import Bitrate, read_bitrate
from boothsync.export.render import PIXELS, encoder_args, max_mbps, run, video_mbps
from boothsync.export.timeline import ExportSequence, Rate
from boothsync.media.probe import probe_file

SIZES = [(1920, 1080), (3840, 2160)]
PAIRS = [("720p", 1280, 720, 5), ("1080p", 1920, 1080, 16), ("4K", 3840, 2160, 45)]  # name, size, Mbit/s
MOMENTS = 10
FILMS = {".mp4", ".mov", ".mkv", ".mxf"}


def passes(b: Bitrate, target: float, maximum: float) -> bool:
    return b.average <= target * 1.05 and b.peak <= maximum * 1.1


def wins(answers: list[str], key: list[str]) -> int:
    """How many moments x264 won: `answers` say which looked better ("A", "B", "same"), `key` which was x264."""
    return sum(a == k for a, k in zip(answers, key, strict=True))


def _films(folder: Path) -> list[Path]:
    got = sorted(p for p in folder.iterdir() if p.suffix.lower() in FILMS)
    if not got:
        raise SystemExit(f"no videos in {folder}")
    return got


def _drawn(src: Path, w: int, h: int, pix: str) -> list[str]:
    return ["-hwaccel", "videotoolbox", "-i", str(src), "-map", "0:v:0", "-an", "-vf",
            f"scale={w}:{h}:force_original_aspect_ratio=increase:flags=bicubic,crop={w}:{h},format={pix}"]


def _seq(src: Path, w: int, h: int) -> ExportSequence:
    fps = probe_file(src).fps
    real = fps.num / fps.den if fps else 30.0
    return ExportSequence(name="m", width=w, height=h, rate=Rate(timebase=round(real), ntsc=abs(real - round(real)) > 0.005), duration=1)


def rates(folder: Path) -> None:
    print("| Excerpt | Format | Size | Target | Average | Biggest second | First second | |\n|---|---|---|---|---|---|---|---|")
    with tempfile.TemporaryDirectory(prefix="boothsync-measure-") as work:
        for src in _films(folder):
            for codec in ("h264", "hevc"):
                for w, h in SIZES:
                    seq, out = _seq(src, w, h), Path(work) / "o.mp4"
                    run([*_drawn(src, w, h, PIXELS[codec]), *encoder_args(codec, False, seq)[1], str(out)])
                    target = video_mbps(codec, w, h, seq.rate.timebase)
                    b = read_bitrate(out)
                    ok = passes(b, target, max_mbps(codec, target))
                    print(f"| {src.stem} | {codec} | {h}p | {target} | {b.average:.1f} | {b.peak:.1f} | {b.seconds[0]:.1f} | {'pass' if ok else 'FAIL'} |", flush=True)


def pairs(folder: Path, out: Path) -> None:
    out.mkdir(parents=True)
    key, spent = {}, {"Apple": 0.0, "x264": 0.0}
    with tempfile.TemporaryDirectory(prefix="boothsync-measure-") as work:
        for name, w, h, mbps in PAIRS:
            for i, src in enumerate(_films(folder)[:MOMENTS], 1):
                draw = _drawn(src, w, h, "yuv420p")
                apple, other = Path(work) / "apple.mp4", Path(work) / "x264.mp4"
                args = list(encoder_args("h264", False, _seq(src, w, h))[1])
                for flag, value in (("-b:v", mbps), ("-maxrate", round(mbps * 1.5)), ("-bufsize", round(mbps * 1.5))):
                    if flag in args:
                        args[args.index(flag) + 1] = f"{value}M"
                began = time.monotonic()
                run([*draw, *args, str(apple)])
                spent["Apple"] += time.monotonic() - began
                same = [*draw, "-c:v", "libx264", "-preset", "medium", "-b:v", str(round(read_bitrate(apple).average * 1e6)), "-passlogfile", str(Path(work) / "log")]
                began = time.monotonic()
                run([*same, "-pass", "1", "-f", "null", "-"])
                run([*same, "-pass", "2", str(other)])
                spent["x264"] += time.monotonic() - began
                a, b = random.sample([apple, other], 2)
                a.rename(out / f"{name}-{i:02d}-A.mp4")
                b.rename(out / f"{name}-{i:02d}-B.mp4")
                key[f"{name}-{i:02d}"] = "A" if a == other else "B"
    (out / "key.json").write_text(json.dumps(key, indent=1))
    print("Seconds spent:", {k: round(v, 1) for k, v in spent.items()})


if __name__ == "__main__":
    match sys.argv[1:]:
        case ["rates", folder]:
            rates(Path(folder))
        case ["pairs", folder, out]:
            pairs(Path(folder), Path(out))
        case _:
            raise SystemExit(__doc__)
