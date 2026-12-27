"""How much picture data a saved video really holds, in Mbit/s: Apple's encoder treats the rate it is asked for as a wish."""
from __future__ import annotations

import subprocess
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

OVER = 1.1  # a file this much bigger than planned is said


@dataclass(frozen=True)
class Bitrate:
    average: float
    seconds: tuple[float, ...]  # each whole second; a last part-second only when it is all there is, as a full one

    @property
    def peak(self) -> float:
        """The biggest second after the first, where an encoder is still finding its feet."""
        return max(self.seconds[1:] or self.seconds)


def per_second(packets: Iterable[tuple[float, int]], length: float) -> Bitrate:
    """`packets`: (time, bytes), in any order, over `length` seconds."""
    whole = int(length + 1e-3)
    sums = [0] * max(1, whole)
    total = 0
    for t, size in packets:
        total += size
        if 0 <= int(t) < len(sums):
            sums[int(t)] += size
    unit = 1.0 if whole else length
    return Bitrate(total * 8 / 1e6 / length, tuple(s * 8 / 1e6 / unit for s in sums))


def _probe(path: Path, entries: str) -> list[list[str]]:
    got = subprocess.run(["ffprobe", "-v", "error", "-select_streams", "v:0", "-show_entries", entries, "-of", "csv=p=0", str(path)],
                         capture_output=True, text=True, check=False)
    rows = [line.rstrip(",").split(",") for line in got.stdout.splitlines() if line.strip()]
    if got.returncode != 0 or not rows:
        raise ValueError(f"can't read the bitrate of {path.name}: {got.stderr.strip()}")
    return rows


def read_bitrate(path: Path) -> Bitrate:
    """Second by second. Reads the whole file, so it is for measuring; an export asks `read_average`."""
    rows = [(float(t), float(d), int(n)) for t, d, n in _probe(path, "packet=pts_time,duration_time,size")]
    first = min(t for t, _, _ in rows)
    return per_second(((t - first, n) for t, _, n in rows), max(t + d for t, d, _ in rows) - first)


def read_average(path: Path) -> float:
    """The picture's average, from the file's own index: quick, however long the file is."""
    return float(_probe(path, "stream=bit_rate")[0][0]) / 1e6


def over_target(average: float, target: float) -> str | None:
    """What to say when a file came out too big. Under is fine: black or a still wall needs little."""
    return f"The file is bigger than planned: {average:.0f} Mbps, not {target:.0f}." if average > target * OVER else None
