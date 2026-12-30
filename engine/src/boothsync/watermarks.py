"""The images used as a watermark: `paths.app_dir()/watermarks/<id>.png`, BoothSync's own copies, so moving the original
breaks nothing. Each is stood up the way its camera meant it and in sRGB, with its transparency. The one used last is
remembered (`last.json` beside them) and offered, switched off, where there is none yet."""
from __future__ import annotations

import hashlib
import logging
import re
import tempfile
import threading
import uuid
from pathlib import Path

import numpy as np
from pydantic import ValidationError

from boothsync.media.ffmpeg import one_shot
from boothsync.paths import app_dir
from boothsync.project.models import Watermark

log = logging.getLogger(__name__)
_lock = threading.Lock()
SRGB = "/System/Library/ColorSync/Profiles/sRGB Profile.icc"
SIDE_MAX = 8192
TOO_BIG = f"That image is too big. Use one up to {SIDE_MAX} pixels wide."
_ID = re.compile(r"[0-9a-f]{16}")
_KINDS = (b"\x89PNG\r\n\x1a\n", b"\xff\xd8\xff")


def folder() -> Path:
    return app_dir() / "watermarks"


def path_of(image: str) -> Path:
    if not _ID.fullmatch(image):
        raise ValueError("not a watermark's id")
    return folder() / f"{image}.png"


def _size(source: Path) -> tuple[int, int] | None:
    """A PNG's or JPEG's size as its first bytes say it, before any of it is drawn: a small file can hold a picture that
    fills the memory. None when they don't say."""
    with open(source, "rb") as f:
        if f.read(8) == _KINDS[0]:
            head = f.read(16)
            return int.from_bytes(head[8:12], "big"), int.from_bytes(head[12:16], "big")
        f.seek(2)
        while (mark := f.read(2)) and len(mark) == 2 and mark[0] == 0xFF:
            if mark[1] == 0xFF:  # filling between two markers
                f.seek(-1, 1)
                continue
            length = int.from_bytes(f.read(2), "big")
            if 0xC0 <= mark[1] <= 0xCF and mark[1] not in (0xC4, 0xC8, 0xCC):
                body = f.read(5)
                return int.from_bytes(body[3:5], "big"), int.from_bytes(body[1:3], "big")
            if length < 2:
                return None
            f.seek(length - 2, 1)
    return None


def add(source: Path) -> dict:
    """`source` copied in: {id, name, width, height}. ValueError in the user's words when it can't be."""
    try:
        with open(source, "rb") as f:
            if not f.read(8).startswith(_KINDS):
                raise ValueError("Use a PNG or a JPEG.")
        said = _size(source)
    except OSError:
        raise ValueError("Can't find that image. Is its drive connected?") from None
    if said is not None and max(said) > SIDE_MAX:
        raise ValueError(TOO_BIG)
    with tempfile.TemporaryDirectory(prefix="boothsync-watermark-") as tmp:
        plain, out = Path(tmp) / "srgb.png", Path(tmp) / "out.png"
        # the Mac's own tool knows every color profile; ffmpeg then stands it up
        kept = one_shot(["sips", "--matchTo", SRGB, "-s", "format", "png", str(source), "--out", str(plain)])
        if kept.returncode != 0 or not plain.is_file():
            plain = source
        done = one_shot(["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-y", "-i", str(plain), "-frames:v", "1", "-pix_fmt", "rgba", str(out)])
        if done.returncode != 0 or not out.is_file():
            log.warning("couldn't read the watermark %s: %s", source, done.stderr[-300:])
            raise ValueError("That image can't be read. Save it again as a PNG.")
        body = out.read_bytes()
        size = int.from_bytes(body[16:20], "big"), int.from_bytes(body[20:24], "big")  # a PNG begins with it
        if max(size) > SIDE_MAX:
            raise ValueError(TOO_BIG)
    image = hashlib.sha256(body).hexdigest()[:16]
    dest = path_of(image)
    if not dest.is_file():
        dest.parent.mkdir(parents=True, exist_ok=True)
        part = dest.with_suffix(f".{uuid.uuid4().hex}.part")
        part.write_bytes(body)
        part.replace(dest)
    return {"id": image, "name": source.name, "width": size[0], "height": size[1]}


_SEEN: dict[str, tuple[float, float, float, float]] = {}


def seen_box(image: str) -> tuple[float, float, float, float]:
    """(left, top, right, bottom) of what can be seen of the image, as shares of it: a full overlay is mostly
    see-through. The whole of it when it can't be read, or nothing in it shows."""
    whole = (0.0, 0.0, 1.0, 1.0)
    if image in _SEEN:
        return _SEEN[image]
    path = path_of(image)
    if not path.is_file():
        return whole
    done = one_shot(["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-i", str(path), "-frames:v", "1",
                     "-vf", "format=rgba,extractplanes=a", "-f", "rawvideo", "-pix_fmt", "gray", "-"])
    head = path.read_bytes()[16:24]
    w, h = int.from_bytes(head[:4], "big"), int.from_bytes(head[4:], "big")
    if done.returncode != 0 or len(done.stdout) != w * h:
        return whole
    shows = np.frombuffer(done.stdout, dtype=np.uint8).reshape(h, w) > 12  # (fainter than a twentieth: a stray edge)
    across, down = np.flatnonzero(shows.any(axis=0)), np.flatnonzero(shows.any(axis=1))
    box = (across[0] / w, down[0] / h, (across[-1] + 1) / w, (down[-1] + 1) / h) if len(across) else whole
    _SEEN[image] = tuple(float(v) for v in box)
    return _SEEN[image]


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
