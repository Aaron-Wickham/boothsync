from __future__ import annotations

from pathlib import Path

from setcut.jobs.queue import ProgressFn
from setcut.media.color import lut_for
from setcut.media.ffmpeg import run_ffmpeg
from setcut.project.models import Recording

PROXY_WIDTH = 960
_KEY_INTERVAL_S = 0.5
_FALLBACK_FPS = 30.0


def _concat_quote(path: str) -> str:
    # concat demuxer: single-quoted, with ' written as '\''
    return "'" + path.replace("'", "'\\''") + "'"


def write_concat_list(rec: Recording, concat_list: Path) -> Path:
    concat_list.parent.mkdir(parents=True, exist_ok=True)
    concat_list.write_text(
        "".join(f"file {_concat_quote(f)}\n" for f in rec.files), encoding="utf-8"
    )
    return concat_list


def _key_interval_frames(rec: Recording) -> int:
    fps = rec.media[0].fps.value if rec.media and rec.media[0].fps else _FALLBACK_FPS
    return max(1, round(fps * _KEY_INTERVAL_S))


def build_proxy_command(
    rec: Recording, out: Path, lut: Path | None, concat_list: Path
) -> list[str]:
    vf = []
    if lut is not None:
        # lut3d's filename option is parsed by the filtergraph: escape specials.
        esc = str(lut).replace("\\", "\\\\").replace(":", "\\:").replace("'", "\\'")
        vf.append(f"lut3d=file='{esc}'")
    vf += [f"scale={PROXY_WIDTH}:-2", "format=yuv420p"]
    has_audio = any(m.has_audio for m in rec.media)
    cmd = [
        "-f", "concat", "-safe", "0", "-i", str(concat_list),
        "-map", "0:v:0",
        "-vf", ",".join(vf),
        "-c:v", "h264_videotoolbox", "-b:v", "4M",
        "-g", str(_key_interval_frames(rec)),
    ]
    if has_audio:
        cmd += ["-map", "0:a:0", "-c:a", "aac", "-ar", "48000", "-ac", "2"]
    else:
        cmd += ["-an"]
    cmd += ["-movflags", "+faststart", "-f", "mp4", str(out)]
    return cmd


def _is_fresh(proxy: Path, rec: Recording) -> bool:
    if not proxy.exists():
        return False
    pm = proxy.stat().st_mtime
    for f in rec.files:
        try:
            if Path(f).stat().st_mtime >= pm:
                return False
        except OSError:
            return False
    return True


def make_proxy(rec: Recording, project_dir: Path, on_progress: ProgressFn) -> Path:
    proxies = Path(project_dir) / "proxies"
    proxies.mkdir(parents=True, exist_ok=True)
    final = proxies / f"{rec.id}.mp4"
    if _is_fresh(final, rec):
        return final
    part = proxies / f"{rec.id}.mp4.part"
    concat_list = write_concat_list(rec, proxies / f"{rec.id}.concat.txt")
    if rec.color_override is not None:
        profile = rec.color_override
    else:
        profile = rec.media[0].color_profile if rec.media else "unknown"
    cmd = build_proxy_command(rec, part, lut_for(profile), concat_list)
    try:
        run_ffmpeg(cmd, rec.duration_s, lambda f: on_progress(f, "Encoding proxy"))
        part.replace(final)
    except BaseException:
        part.unlink(missing_ok=True)
        raise
    return final
