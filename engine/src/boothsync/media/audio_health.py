"""After an import: is each recording's sound usable? Clipping (the mic was too close or the gain too
high) and silence (a mic that was off or covered) are measured over the whole recording, every chapter,
in its own channels and rate, and said on the recording (`Recording.warnings`) in plain words.

Runs on its own background worker (`submit_audio_check`), after the import has saved the recordings: it
never holds up sync or a proxy, and is not a job the screens list (it takes seconds and says nothing
unless something is wrong).
"""
from __future__ import annotations

import logging
import math
import subprocess
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from boothsync.media.ffmpeg import TEXT, one_shot
from boothsync.media.probe import audio_channels

log = logging.getLogger(__name__)

FULL = 32700  # |sample| at or over this (of 32767) is at full scale
RUN = 3  # full-scale samples in a row before it counts as clipping (a lone peak is not)
SILENT_DB = -60.0
CLIP_WARN = 0.001  # 0.1 % of samples clipped
SILENT_WARN = 0.2  # a fifth of it silent
CHUNK = 1 << 18

CLIP_PREFIX = "Its sound clips"
SILENT_PREFIX = "Its sound is silent"


@dataclass
class AudioHealth:
    seconds: float = 0.0
    clipped: float = 0.0  # share of samples in clipped runs
    silent: float = 0.0  # share of whole seconds under SILENT_DB
    read: bool = False


def _runs(mask: np.ndarray) -> int:
    """How many samples of `mask` (any channel) are in runs of RUN or more."""
    if not mask.any():
        return 0
    m = mask.astype(np.int8)
    k = np.ones(RUN, dtype=np.int8)
    hit = np.convolve(m, k, mode="valid") == RUN  # a run of RUN starts here
    if not hit.any():
        return 0
    cover = np.convolve(hit.astype(np.int8), k, mode="full")[: len(m)] > 0
    return int(cover.sum())


def measure_file(path: Path, acc: AudioHealth | None = None) -> AudioHealth:
    """Clipping and silence of one file's sound (added into `acc`, by sample count)."""
    acc = acc or AudioHealth()
    ch = max(1, min(2, audio_channels(path)))
    cmd = ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error", "-i", str(path), "-map", "0:a:0", "-vn",
           "-ac", str(ch), "-f", "s16le", "pipe:1"]
    sr = _rate(path)
    try:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
    except OSError:
        return acc
    assert proc.stdout is not None
    clipped = total = 0
    quiet = seconds = 0
    carry = np.zeros((0, ch), dtype=np.int16)
    try:
        while True:
            raw = proc.stdout.read(CHUNK * 2 * ch)
            if not raw:
                break
            pcm = np.frombuffer(raw[: len(raw) - len(raw) % (2 * ch)], dtype="<i2").reshape(-1, ch)
            pcm = np.concatenate([carry, pcm])
            whole = len(pcm) // sr * sr
            block, carry = pcm[:whole], pcm[whole:]
            if not len(block):
                continue
            mag = np.abs(block.astype(np.int32))
            clipped += _runs((mag >= FULL).any(axis=1))
            total += len(block)
            ms = np.mean(np.square(block.astype(np.float64) / 32768).reshape(-1, sr, ch), axis=(1, 2))
            quiet += int(np.count_nonzero(10 * np.log10(ms + 1e-20) < SILENT_DB))
            seconds += len(ms)
    finally:
        proc.kill()
        proc.wait()
        proc.stdout.close()
    if total == 0:
        return acc
    before = acc.seconds
    acc.seconds = before + seconds
    acc.clipped = (acc.clipped * before + clipped / total * seconds) / max(acc.seconds, 1e-9)
    acc.silent = (acc.silent * before + quiet) / max(acc.seconds, 1e-9)
    acc.read = True
    return acc


def _rate(path: Path) -> int:
    out = one_shot(["ffprobe", "-v", "error", "-select_streams", "a:0", "-show_entries", "stream=sample_rate",
                          "-of", "csv=p=0", str(path)], **TEXT)
    try:
        return max(8000, int(out.stdout.strip().split("\n")[0]))
    except ValueError:
        return 48000


def measure_recording(files: list[str], has_audio: list[bool]) -> AudioHealth:
    acc = AudioHealth()
    for f, a in zip(files, has_audio):
        if a and Path(f).is_file():
            measure_file(Path(f), acc)
    return acc


def health_warnings(h: AudioHealth, room: bool = False) -> list[str]:
    """The recording's warnings, in plain words (none when it can't be read: other warnings say so).
    `room`: a room sound's, which has no camera to swap."""
    if not h.read:
        return []
    out = []
    if h.silent >= 0.95:
        out.append(f"{SILENT_PREFIX}: its mic may have been off.")
    elif h.silent >= SILENT_WARN:
        out.append(f"{SILENT_PREFIX} for {round(h.silent * 100)}% of it.")
    if h.clipped >= CLIP_WARN:
        pct = h.clipped * 100
        out.append(f"{CLIP_PREFIX} in {pct:.1f}% of it: too loud for its mic." + ("" if room else " Pick another camera for the room sound."))
    return out


_POOL = None


def submit_audio_check(svc, project_id: str, rec_ids: list[str]) -> list:
    """Per recording, in the background: measure its sound, then put the warnings on it (replacing any this
    check wrote before). Answers the futures."""
    global _POOL
    from concurrent.futures import ThreadPoolExecutor

    if _POOL is None:
        _POOL = ThreadPoolExecutor(max_workers=1, thread_name_prefix="audio-check")
    jobs = []
    for rec_id in rec_ids:
        def run(rec_id=rec_id) -> None:
            from boothsync.api.services import find_recording

            try:
                rec = find_recording(svc.store.load(project_id), rec_id)
            except Exception:  # noqa: BLE001 - removed meanwhile: nothing to check
                return
            h = measure_recording(rec.files, [m.has_audio for m in rec.media] or [True] * len(rec.files))
            said = health_warnings(h)
            if not said:
                return

            def put(p) -> None:
                try:
                    r = find_recording(p, rec_id)
                except Exception:  # noqa: BLE001 - removed while it was measured
                    return
                r.warnings = [w for w in r.warnings if not w.startswith((CLIP_PREFIX, SILENT_PREFIX))] + said

            try:
                svc.mutate(project_id, put)
            except Exception:  # noqa: BLE001 - the project went away or can't be written: a warning lost
                log.warning("couldn't save the sound check of %s", rec_id, exc_info=True)

        jobs.append(_POOL.submit(run))
    return jobs


def db(x: float) -> float:
    return 20 * math.log10(max(x, 1e-12))
