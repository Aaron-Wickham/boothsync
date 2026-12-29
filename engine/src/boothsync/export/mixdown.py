"""An export sequence's sound, mixed as Premiere plays it: every sound item read from its file at its
in-point, times its Level (the keys drawn straight between frames, as Premiere does), summed.

One reading of the sequence serves the loudness measurement (export/lufs.py) and the direct MP4 render's
sound (export/render.py), so what is measured is what is rendered. A mono item plays on both sides at
full level (as the crowd bed and "Hear it" do). Read in blocks, one ffmpeg per item, front to back.
"""
from __future__ import annotations

import logging
import math
import subprocess
from collections.abc import Callable, Iterable, Iterator
from dataclasses import dataclass
from pathlib import Path

import numpy as np

from boothsync.export.lufs import PEAK_CEILING_DB, RING, Loudness, LoudnessMeter, true_peaks
from boothsync.export.timeline import ClipItem, ExportSequence, Media, Rate
from boothsync.media.audio_clip import real_numbers
from boothsync.media.concat import CHAPTER_TIMELINE_AF

log = logging.getLogger(__name__)

SR = 48000
BLOCK_S = 10.0


class MixCancelled(Exception):
    """The mix was asked to stop."""


def seq_fps(rate: Rate) -> float:
    return rate.timebase * 1000 / 1001 if rate.ntsc else float(rate.timebase)


def level_at(item: ClipItem, frames: np.ndarray) -> np.ndarray:
    """The item's linear Level at sequence frames (fractional allowed): straight between keys, held
    before the first and after the last; the plain value with no keys; 1 with no Level at all."""
    p = next((x for x in item.params if x.name == "level"), None)
    if p is None:
        return np.ones_like(frames, dtype=np.float64)
    if not p.keys:
        return np.full_like(frames, p.value, dtype=np.float64)
    return np.interp(frames, [k.frame for k in p.keys], [k.value for k in p.keys])


class _Reader:
    """A file's sound from a time on, as (n, 2) float32, read front to back."""

    def __init__(self, path: str, t0: float, sr: int, first: int | None = None):
        """`first`: the first channel (0-based) of the pair to read; None: the file as it is."""
        self.missing = not Path(path).is_file()
        self.proc: subprocess.Popen | None = None
        self.lead = max(0, int(round(-t0 * sr)))  # silence before the file starts
        if self.missing:
            return
        cmd = ["ffmpeg", "-hide_banner", "-nostdin", "-loglevel", "error"]
        if t0 > 0:
            cmd += ["-ss", f"{t0:.6f}"]
        # a mono file is read as mono and put on both sides (ffmpeg's own upmix would lower it 3 dB)
        from boothsync.media.probe import audio_channels

        total = audio_channels(path)
        self.ch = 1 if total == 1 else 2
        # the sound on the file's own timeline: a late start or a hole is silence, not a slide (as export/crowd_stem.py)
        chain = [CHAPTER_TIMELINE_AF]
        if first is not None:
            self.ch = max(1, min(2, total - first))
            chain.append(f"pan=mono|c0=c{first}" if self.ch == 1 else f"pan=stereo|c0=c{first}|c1=c{first + 1}")
        cmd += ["-i", path, "-map", "0:a:0", "-vn", "-af", ",".join(chain), "-ac", str(self.ch), "-ar", str(sr), "-f", "f32le", "pipe:1"]
        try:
            self.proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)
        except OSError:
            self.missing = True

    def read(self, n: int) -> np.ndarray:
        out = np.zeros((n, 2), dtype=np.float32)
        if self.proc is None or self.proc.stdout is None:
            return out
        skip = min(self.lead, n)
        self.lead -= skip
        size = 4 * self.ch
        want = (n - skip) * size
        buf = bytearray()
        while len(buf) < want:
            chunk = self.proc.stdout.read(want - len(buf))
            if not chunk:
                break
            buf += chunk
        got = real_numbers(np.frombuffer(buf[: len(buf) - len(buf) % size], dtype="<f4").reshape(-1, self.ch))
        out[skip: skip + len(got)] = got if self.ch == 2 else np.repeat(got, 2, axis=1)
        return out

    def close(self) -> None:
        if self.proc is not None:
            self.proc.kill()
            self.proc.wait()
            if self.proc.stdout is not None:
                self.proc.stdout.close()
            self.proc = None


@dataclass
class _Item:
    item: ClipItem
    media: Media
    a: int  # first sample (sequence)
    b: int  # one past the last
    reader: _Reader | None = None


def _items(seq: ExportSequence, sr: int) -> list[_Item]:
    fps = seq_fps(seq.rate)
    media = {m.id: m for m in seq.media}
    out = []
    for track in seq.audio:
        for it in track:
            m = media.get(it.media_id)
            if m is None or m.audio_channels <= 0 or it.end <= it.start or not it.enabled:
                continue
            out.append(_Item(it, m, int(round(it.start / fps * sr)), int(round(it.end / fps * sr))))
    return sorted(out, key=lambda x: x.a)


def total_samples(seq: ExportSequence, sr: int = SR) -> int:
    return int(round(seq.duration / seq_fps(seq.rate) * sr))


def mix_blocks(seq: ExportSequence, sr: int = SR, trim_db: float = 0.0, cancel: Callable[[], bool] | None = None,
               progress: Callable[[float], None] | None = None, missing: list[str] | None = None,
               block_s: float = BLOCK_S) -> Iterator[np.ndarray]:
    """The sequence's sound as (n, 2) float32 blocks from frame 0 to its end, times `trim_db`. Files that
    can't be read are silence (their paths go in `missing`)."""
    fps = seq_fps(seq.rate)
    items = _items(seq, sr)
    total = total_samples(seq, sr)
    trim = 10 ** (trim_db / 20)
    block = int(round(block_s * sr))
    try:
        for s0 in range(0, total, block):
            if cancel is not None and cancel():
                raise MixCancelled()
            n = min(block, total - s0)
            out = np.zeros((n, 2), dtype=np.float64)
            for x in items:
                lo, hi = max(s0, x.a), min(s0 + n, x.b)
                if hi <= lo:
                    if x.reader is not None and x.b <= s0:
                        x.reader.close()
                        x.reader = None
                    continue
                if x.reader is None:
                    src = x.item.src_in / fps + (lo - x.a) / sr
                    x.reader = _Reader(x.media.path, src, sr, x.item.first_channel)
                    if x.reader.missing and missing is not None and x.media.path not in missing:
                        missing.append(x.media.path)
                samples = x.reader.read(hi - lo).astype(np.float64)
                frames = (np.arange(lo, hi) / sr) * fps
                out[lo - s0: hi - s0] += samples * level_at(x.item, frames)[:, None]
            if progress is not None:
                progress(min(1.0, (s0 + n) / max(1, total)))
            yield (out * trim).astype(np.float32)
    finally:
        for x in items:
            if x.reader is not None:
                x.reader.close()


def measure_sequence(seq: ExportSequence, cancel: Callable[[], bool] | None = None,
                     progress: Callable[[float], None] | None = None) -> Loudness:
    """Integrated loudness and true peak of the sequence's mix."""
    meter = LoudnessMeter(SR, 2)
    for block in mix_blocks(seq, SR, cancel=cancel, progress=progress):
        meter.add(block)
    return meter.result()


LIMIT_S = 0.004  # how long before and after a peak the level eases down and back


def limited(blocks: Iterable[np.ndarray], sr: int = SR, ceiling_db: float = PEAK_CEILING_DB) -> Iterator[np.ndarray]:
    """The mix with its true peak at `ceiling_db` at most: the level eases down round each moment that is over it and
    back. A sound that never goes over comes out exactly as it went in (a master kept under the ceiling is never touched)."""
    from scipy.ndimage import minimum_filter1d

    top = 10 ** (ceiling_db / 20)
    aim = top * 0.997  # a hair under: easing the level moves the wave between the samples a little
    w = max(1, int(round(LIMIT_S * sr)))
    ease = np.hanning(2 * w + 3)[1:-1]
    ease /= ease.sum()
    pad = 2 * w + RING  # a gain looks this far either way, past where a stretch's cut end is heard
    held = np.zeros((pad, 2), dtype=np.float32)  # silence before the start, then what later samples still weigh on

    def out_of(x: np.ndarray) -> np.ndarray:
        """`x` without its first and last `pad` samples, limited."""
        mid = x[pad: len(x) - pad]
        peak = true_peaks(x, top)[RING: len(x) - RING]
        if peak.max(initial=0.0) <= top:
            return mid
        gain = np.where(peak > top, aim / np.maximum(peak, 1e-9), 1.0)
        eased = np.convolve(minimum_filter1d(gain, 2 * w + 1, mode="nearest"), ease, mode="same")[2 * w: len(peak) - 2 * w]
        return (mid * np.where(eased > 1 - 1e-9, 1.0, eased)[:, None]).astype(np.float32)

    for block in blocks:
        held = np.concatenate([held, block])
        if len(held) <= 2 * pad:
            continue
        yield out_of(held)
        held = held[-2 * pad:]
    held = np.concatenate([held, np.zeros((pad, 2), dtype=np.float32)])
    if len(held) > 2 * pad:
        yield out_of(held)


def write_mix(seq: ExportSequence, dest: Path, trim_db: float = 0.0, cancel: Callable[[], bool] | None = None,
              progress: Callable[[float], None] | None = None) -> Path:
    """The mix as a 32-bit float stereo WAV with its true peak at -1 dB at most (`limited`)."""
    import soundfile as sf

    dest.parent.mkdir(parents=True, exist_ok=True)
    kind = "WAV" if total_samples(seq) * 8 < 3_900_000_000 else "RF64"
    with sf.SoundFile(str(dest), "w", samplerate=SR, channels=2, subtype="FLOAT", format=kind) as fh:
        for block in limited(mix_blocks(seq, SR, trim_db, cancel, progress)):
            fh.write(block)
    return dest


CELL_S = 0.01  # a saved file's peaks are looked for this finely
DIP_S, DIP_EASE_S = 0.04, 0.02  # how long the sound is held down either side of one, and how long it takes to get there


def file_peaks(path: Path, on_seconds: Callable[[float], None] | None = None) -> np.ndarray:
    """The true peak (linear) of each CELL_S of a saved file's sound, as a player decodes it; empty when it can't be read.
    `on_seconds`: told how many seconds of it have been read."""
    cell = int(round(CELL_S * SR))
    out: list[np.ndarray] = []
    edge = np.zeros((RING, 2), dtype=np.float32)  # each stretch is read with a little of the ones beside it
    r = _Reader(str(path), 0.0, SR)
    try:
        held = edge
        while not r.missing:
            raw = r.proc.stdout.read(int(BLOCK_S * SR) * 4 * r.ch)
            x = np.frombuffer(raw[: len(raw) // (4 * r.ch) * 4 * r.ch], dtype="<f4").reshape(-1, r.ch)
            held = np.concatenate([held, x if r.ch == 2 else np.repeat(x, 2, axis=1), *([] if raw else [edge])])
            n = len(held) - 2 * RING
            n = n // cell * cell if raw else n
            if n > 0:
                peak = true_peaks(held[: n + 2 * RING], 1e-9)[RING: RING + n]
                peak = np.concatenate([peak, np.zeros(-n % cell)])
                out.append(peak.reshape(-1, cell).max(axis=1))
                held = held[n:]
                if on_seconds is not None:
                    on_seconds(sum(map(len, out)) * CELL_S)
            if not raw:
                break
    finally:
        r.close()
    return np.concatenate(out) if out else np.zeros(0)


def held_down(dips: dict[int, float], t: np.ndarray) -> np.ndarray:
    """How far (dB) the sound is held down at seconds `t` (rising) by `dips` {cell: dB}."""
    depth = np.zeros(len(t))
    reach = DIP_S + DIP_EASE_S
    for cell, by in dips.items():
        at = (cell + 0.5) * CELL_S
        i, j = np.searchsorted(t, [at - reach, at + reach])
        if j > i:
            away = np.clip((np.abs(t[i:j] - at) - DIP_S) / DIP_EASE_S, 0.0, 1.0)
            depth[i:j] = np.maximum(depth[i:j], by * (0.5 + 0.5 * np.cos(np.pi * away)))
    return depth


def write_dipped(src: Path, dest: Path, dips: dict[int, float], trim_db: float = 0.0, cancel: Callable[[], bool] | None = None) -> Path:
    """The WAV `src` as `dest`, held down for a moment round each of `dips` ({cell: dB}), and by `trim_db` all through."""
    import soundfile as sf

    with sf.SoundFile(str(src)) as fh, sf.SoundFile(str(dest), "w", samplerate=fh.samplerate, channels=fh.channels,
                                                   subtype="FLOAT", format=fh.format) as out:
        done = 0
        for x in fh.blocks(blocksize=int(BLOCK_S * fh.samplerate), dtype="float32", always_2d=True):
            if cancel is not None and cancel():
                raise MixCancelled()
            depth = held_down(dips, (done + np.arange(len(x))) / fh.samplerate) - trim_db
            out.write((x * 10 ** (-depth / 20)[:, None]).astype(np.float32) if depth.any() else x)
            done += len(x)
    return dest


def apply_trim(seq: ExportSequence, trim_db: float, ceiling: float) -> bool:
    """Every sound item's Level (value and keys) times `trim_db`, none over `ceiling` (Premiere's +12 dB).
    True when one had to stop at the ceiling."""
    if abs(trim_db) < 1e-9:
        return False
    g = 10 ** (trim_db / 20)
    capped = False
    for track in seq.audio:
        for it in track:
            p = next((x for x in it.params if x.name == "level"), None)
            if p is None:
                from boothsync.export.timeline import Param

                p = Param(name="level", value=1.0)
                it.params.append(p)
            for k in [p, *p.keys]:
                v = k.value * g
                if v > ceiling:
                    v, capped = ceiling, True
                k.value = v
    return capped


def db(x: float) -> float:
    return 20 * math.log10(max(x, 1e-12))
