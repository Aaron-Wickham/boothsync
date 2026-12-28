"""Whether this Mac's encoder makes a format at a size and frame rate, found by trying it: chips differ, and Apple
publishes no list."""
from __future__ import annotations

import platform
import shutil
import tempfile
import time
from pathlib import Path

from boothsync import kept
from boothsync.export.recipe import Spec, auto_mbps, encoder_args
from boothsync.export.render import RenderCancelled, RenderFailed, run

FRAMES = 5
TRIAL_S = 20.0  # no trial takes this long unless the encoder hangs


def can_encode(codec: str, w: int, h: int, fps: float) -> bool:
    """A yes is kept until macOS or ffmpeg changes. A no is asked again: the encoder may only have been busy."""
    ntsc = abs(fps - round(fps)) > 0.005
    key = (codec, w, h, round(fps), ntsc, platform.mac_ver()[0], kept.file_mark(shutil.which("ffmpeg") or "ffmpeg"))
    if kept.load_json("can-encode", key):
        return True
    spec = Spec(w, h, codec, mbps=auto_mbps(codec, w, h, fps))
    until = time.monotonic() + TRIAL_S
    with tempfile.TemporaryDirectory(prefix="boothsync-trial-") as folder:
        try:
            run(["-f", "lavfi", "-i", f"color=c=black:s={w}x{h}:r={fps},format={spec.pix}", "-frames:v", str(FRAMES),
                 *encoder_args(spec, fps, False)[1], str(Path(folder) / f"trial{spec.suffix}")],
                cancel=lambda: time.monotonic() > until)
        except (RenderFailed, RenderCancelled):
            return False
    kept.save_json("can-encode", key, True)
    return True
