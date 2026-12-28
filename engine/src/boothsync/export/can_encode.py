"""Whether this Mac's encoder makes a format at a size and frame rate, found by trying it: chips differ, and Apple
publishes no list."""
from __future__ import annotations

import platform
import shutil
import tempfile
import time
from pathlib import Path

from boothsync import kept
from boothsync.export.render import PIXELS, SUFFIX, RenderCancelled, RenderFailed, encoder_args, run
from boothsync.export.timeline import ExportSequence, Rate

FRAMES = 5
TRIAL_S = 20.0  # no trial takes this long unless the encoder hangs


def can_encode(codec: str, w: int, h: int, fps: float) -> bool:
    """A yes is kept until macOS or ffmpeg changes. A no is asked again: the encoder may only have been busy."""
    ntsc = abs(fps - round(fps)) > 0.005
    rate = Rate(timebase=round(fps), ntsc=ntsc)
    key = (codec, w, h, rate.timebase, ntsc, platform.mac_ver()[0], kept.file_mark(shutil.which("ffmpeg") or "ffmpeg"))
    if kept.load_json("can-encode", key):
        return True
    seq = ExportSequence(name="trial", width=w, height=h, rate=rate, duration=FRAMES)
    until = time.monotonic() + TRIAL_S
    with tempfile.TemporaryDirectory(prefix="boothsync-trial-") as folder:
        try:
            run(["-f", "lavfi", "-i", f"color=c=black:s={w}x{h}:r={fps},format={PIXELS[codec]}", "-frames:v", str(FRAMES),
                 *encoder_args(codec, False, seq)[1], str(Path(folder) / f"trial{SUFFIX[codec]}")],
                cancel=lambda: time.monotonic() > until)
        except (RenderFailed, RenderCancelled):
            return False
    kept.save_json("can-encode", key, True)
    return True
