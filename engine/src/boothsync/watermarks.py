"""The images used as a watermark: `paths.app_dir()/watermarks/<id>.png`, BoothSync's own copies, so moving the original
breaks nothing. Each is stood up the way its camera meant it and in sRGB, with its transparency. The one used last is
remembered (`last.json` beside them) and offered, switched off, where there is none yet."""
from __future__ import annotations

import hashlib
import logging
import re
import subprocess
import tempfile
import threading
import uuid
from pathlib import Path

from pydantic import ValidationError

from boothsync.paths import app_dir
from boothsync.project.models import Watermark

log = logging.getLogger(__name__)
_lock = threading.Lock()
SRGB = "/System/Library/ColorSync/Profiles/sRGB Profile.icc"
SIDE_MAX = 8192
_ID = re.compile(r"[0-9a-f]{16}")
_KINDS = (b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff")


def folder() -> Path:
    return app_dir() / "watermarks"


def path_of(image: str) -> Path:
    if not _ID.fullmatch(image):
        raise ValueError("not a watermark's id")
    return folder() / f"{image}.png"


def add(source: Path) -> dict:
    """`source` copied in: {id, name, width, height}. ValueError in the user's words when it can't be."""
    try:
        with open(source, "rb") as f:
            if not f.read(8).startswith(_KINDS):
                raise ValueError("Use a PNG or a JPEG.")
    except OSError:
        raise ValueError("Can't find that image. Is its drive connected?") from None
    with tempfile.TemporaryDirectory(prefix="boothsync-watermark-") as tmp:
        plain, out = Path(tmp) / "srgb.png", Path(tmp) / "out.png"
        # the Mac's own tool knows every color profile; ffmpeg then stands it up
        kept = subprocess.run(["sips", "--matchTo", SRGB, "-s", "format", "png", str(source), "--out", str(plain)], capture_output=True)
        if kept.returncode != 0 or not plain.is_file():
            plain = source
        done = subprocess.run(["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-i", str(plain), "-frames:v", "1", "-pix_fmt", "rgba", str(out)],
                              capture_output=True)
        if done.returncode != 0 or not out.is_file():
            log.warning("couldn't read the watermark %s: %s", source, done.stderr[-300:])
            raise ValueError("That image can't be read. Save it again as a PNG.")
        body = out.read_bytes()
        size = int.from_bytes(body[16:20], "big"), int.from_bytes(body[20:24], "big")  # a PNG begins with it
        if max(size) > SIDE_MAX:
            raise ValueError(f"That image is too big. Use one up to {SIDE_MAX} pixels wide.")
    image = hashlib.sha256(body).hexdigest()[:16]
    dest = path_of(image)
    if not dest.is_file():
        dest.parent.mkdir(parents=True, exist_ok=True)
        part = dest.with_suffix(f".{uuid.uuid4().hex}.part")
        part.write_bytes(body)
        part.replace(dest)
    return {"id": image, "name": source.name, "width": size[0], "height": size[1]}


def _last() -> Path:
    return folder() / "last.json"


def remember(mark: Watermark | None) -> None:
    if mark is None:
        return
    from boothsync.project.store import _atomic_write  # lazy: project.store imports the models

    with _lock:
        try:
            _last().parent.mkdir(parents=True, exist_ok=True)
            _atomic_write(_last(), mark.model_dump_json(indent=2))
        except OSError as exc:  # only what is offered next time
            log.warning("couldn't remember the watermark: %s", exc)


def last() -> Watermark | None:
    try:
        got = Watermark.model_validate_json(_last().read_text(encoding="utf-8"))
    except (OSError, ValueError, ValidationError):
        return None
    return got.model_copy(update={"on": False}) if path_of(got.image).is_file() else None
