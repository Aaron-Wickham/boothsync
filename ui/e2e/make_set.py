"""A small made-up set for the browser tests: under three minutes of music and three cameras that filmed it.

    python make_set.py <folder>

Nothing in it is a recording of anyone. The music is a 125 BPM house beat with two choruses; each camera hears it through
a dull microphone in a noisy room, from a known moment. Each picture is a grid of flat color patches (the ones
engine/tests/test_preview_is_export.py measures, turned around for each camera so no two look alike) over a row that
counts the camera's own seconds in light and dark cells, so a wrong camera or a wrong second is a wrong picture.

Writes music.wav, <Camera>/<camera>.mp4, stems/*.wav (the parts the music was mixed from) and set.json (what is true about it all).
night/ has the same for a whole event: the music four times over, each at a speed of its own so no minute sounds like another,
and four cameras, one of which stopped for a while and one of which began late.
"""
from __future__ import annotations

import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np
import soundfile as sf
from scipy.signal import butter, fftconvolve, resample_poly, sosfiltfilt

SR = 44100
STEM_SR = 22050  # as the engine keeps them (analysis/stems.py)
BPM = 125
BEAT = 60 / BPM
BAR = 4 * BEAT
LEAD_IN = 1.0  # quiet before the first beat
# bars of each part; the kick is out in the breaks, and comes back with the bass on the chorus
PARTS = [("intro", 16), ("break", 8), ("chorus", 16), ("break", 12), ("chorus", 16), ("outro", 18)]

FPS = 30
SIZE = (1280, 720)
CAMERAS = [  # name, the music's time when it began to film, how long it filmed
    ("Booth", -3.2, 172.0),
    ("Crowd", 5.437, 150.0),
    ("Decks", 11.25, 140.0),
]

SPEEDS = [1.0, 0.94, 1.06, 0.97]  # the event's music: the set's again and again
NIGHT = [  # the event's cameras: name, and each time it filmed (the music's time when it began, how long)
    ("Booth", [(-3.2, 690.0)]),
    ("Crowd", [(5.437, 190.0), (262.3, 420.0)]),
    ("Decks", [(11.25, 660.0)]),
    ("Roamer", [(250.5, 430.0)]),
]
NIGHT_SIZE = (640, 360)
NIGHT_SETS = [("Opener", 0.0, 255.0), ("Marisol", 240.0, 480.0), ("Closer", 470.0, 670.0)]  # who played when; the handovers are shared

COLS, ROWS = 8, 6
LEVELS = np.linspace(0.05, 0.92, COLS)
HUES = np.array([[1, 1, 1], [1, 0.45, 0.4], [0.45, 1, 0.5], [0.4, 0.5, 1], [1, 0.9, 0.35], [0.9, 0.4, 1]])
CELL = {0: 0.15, 1: 0.75}  # a cell of the row that counts


def music() -> tuple[dict[str, np.ndarray], list[float], list[float], list[float]]:
    """(parts of the mix, beats, first beats of bars, where the choruses begin)"""
    bars = [kind for kind, n in PARTS for _ in range(n)]
    n = int((LEAD_IN + len(bars) * BAR + 1.0) * SR)
    out = {k: np.zeros(n) for k in ("drums", "bass", "other", "vocals")}
    rng = np.random.default_rng(125)

    def add(to: str, at: float, sound: np.ndarray, level: float) -> None:
        i = int(round(at * SR))
        m = min(len(sound), n - i)
        out[to][i:i + m] += sound[:m] * level

    t = np.arange(int(0.2 * SR)) / SR
    kick = np.sin(2 * np.pi * (50 * t + 100 * (1 - np.exp(-t * 30)) / 30)) * np.exp(-t * 20)
    clap = rng.standard_normal(len(t)) * np.exp(-t * 28)
    hat = np.diff(rng.standard_normal(len(t) + 1)) * np.exp(-t * 110)

    def note(freq: float, seconds: float, fall: float) -> np.ndarray:
        x = np.arange(int(seconds * SR)) / SR
        return sum(np.sin(2 * np.pi * freq * k * x) / k for k in (1, 2, 3)) * np.exp(-x * fall) * np.minimum(1, x * 200)

    beats, firsts, choruses = [], [], []
    for b, kind in enumerate(bars):
        at = LEAD_IN + b * BAR
        firsts.append(at)
        if kind == "chorus" and bars[b - 1] != "chorus":
            choruses.append(at)
        loud = kind == "chorus"
        for k in range(4):
            bt = at + k * BEAT
            beats.append(bt)
            if kind != "break":
                add("drums", bt, kick, 0.9 if loud else 0.7)
                if k in (1, 3):
                    add("drums", bt, clap, 0.22 if loud else 0.1)
            add("drums", bt + BEAT / 2, hat, 0.16 if loud else 0.05)
            if loud:
                add("bass", bt + BEAT / 2, note(rng.choice([43.65, 49.0, 55.0, 58.27]), 0.22, 4), 0.35)
        # a tune that never repeats, so there is one place only where a camera's sound fits
        for s in range(8):
            if rng.random() < (0.85 if loud else 0.6):
                add("other", at + s * BEAT / 2, note(220 * 2 ** (rng.choice([0, 3, 5, 7, 10, 12, 15]) / 12), 0.5, 6), 0.13 if loud else 0.09)
    return out, beats, firsts, choruses


def heard(mix: np.ndarray, start: float, seconds: float, seed: int) -> np.ndarray:
    """What a camera's microphone makes of the music from `start` on: the room before it, an echo, no top, some noise."""
    rng = np.random.default_rng(seed)
    n = int(round(seconds * SR))
    x = np.zeros(n)
    i = int(round(start * SR))
    piece = mix[max(0, i):max(0, i + n)]
    lead = max(0, -i)
    x[lead:lead + len(piece)] = piece[:n - lead]
    x = sosfiltfilt(butter(6, 5000, fs=SR, output="sos"), x)
    t = np.arange(int(0.06 * SR)) / SR
    room = rng.standard_normal(len(t)) * 0.03 * np.exp(-t / 0.015)
    room[0] = 1.0
    x = fftconvolve(x, room)[:n]
    return 0.6 * x + rng.standard_normal(n) * 0.01


def patches(cam: int) -> np.ndarray:
    """(ROWS, COLS, 3) picture values: the hues start one further down for each camera."""
    return LEVELS[None, :, None] * np.roll(HUES, cam, axis=0)[:, None, :]


def picture(cam: int, second: int, size: tuple[int, int]) -> bytes:
    w, h = size
    grid = np.concatenate([patches(cam), np.zeros((1, COLS, 3))])
    for k in range(COLS):
        grid[ROWS, k] = CELL[(second >> k) & 1]
    ys = np.minimum(np.arange(h) * (ROWS + 1) // h, ROWS)
    xs = np.arange(w) * COLS // w
    return (grid[ys][:, xs] * 255).round().astype(np.uint8).tobytes()


def film(folder: Path, cam: int, name: str, sound: np.ndarray, seconds: float, size: tuple[int, int] = SIZE, take: str = "") -> Path:
    (folder / name).mkdir(exist_ok=True)  # the app names a camera after its folder
    wav, out = folder / f"{name}{take}.sound.wav", folder / name / f"{name.lower()}{take}.mp4"
    sf.write(wav, np.clip(sound, -1, 1), SR, subtype="PCM_16")
    w, h = size
    # one picture a second goes in, and each is shown for a second
    ffmpeg = subprocess.Popen(
        ["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-r", "1", "-i", "-", "-i", str(wav),
         "-vf", f"fps={FPS},scale=out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709:range=tv",
         "-c:v", "libx264", "-preset", "ultrafast", "-crf", "8", "-g", str(FPS),
         "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
         "-c:a", "aac", "-b:a", "192k", "-t", f"{seconds}", str(out)], stdin=subprocess.PIPE)
    for s in range(int(seconds) + 1):
        ffmpeg.stdin.write(picture(cam, s, size))
    ffmpeg.stdin.close()
    if ffmpeg.wait():
        raise SystemExit(f"ffmpeg could not make {out.name}")
    wav.unlink()
    return out


def write(folder: Path, mix: np.ndarray, stems: dict[str, np.ndarray]) -> None:
    sf.write(folder / "music.wav", np.stack([mix, mix], axis=1), SR, subtype="PCM_16")
    (folder / "stems").mkdir(exist_ok=True)
    for name, x in stems.items():
        sf.write(folder / "stems" / f"{name}.wav", resample_poly(x, 1, SR // STEM_SR), STEM_SR, subtype="PCM_16")


def night(folder: Path, stems: dict[str, np.ndarray], beats: list[float], firsts: list[float]) -> None:
    folder.mkdir(exist_ok=True)
    n = len(next(iter(stems.values())))

    def faster(x: np.ndarray, by: float) -> np.ndarray:
        at = np.arange(int(n / by)) * by
        return np.interp(at, np.arange(n), x)

    starts = np.cumsum([0.0, *(int(n / v) / SR for v in SPEEDS)])
    all_of = lambda times: [float(a + t / v) for a, v in zip(starts, SPEEDS) for t in times]  # noqa: E731
    parts = {k: np.concatenate([faster(x, v) for v in SPEEDS]) for k, x in stems.items()}
    mix = sum(parts.values())
    write(folder, mix, parts)
    takes = [(i, name, k, start, seconds) for i, (name, filmed) in enumerate(NIGHT) for k, (start, seconds) in enumerate(filmed)]
    with ThreadPoolExecutor(4) as pool:
        files = list(pool.map(lambda x: film(folder, x[0], x[1], heard(mix, x[3], x[4], seed=10 + x[0] * 2 + x[2]), x[4], NIGHT_SIZE, f"-{x[2] + 1}"), takes))
    cameras = [{"label": name, "file": str(file), "offset_s": start, "seconds": seconds, "patches": patches(i).reshape(-1, 3).tolist()}
               for (i, name, _, start, seconds), file in zip(takes, files)]
    (folder / "set.json").write_text(json.dumps({
        "music": str(folder / "music.wav"), "seconds": len(mix) / SR, "beats": all_of(beats), "downbeats": all_of(firsts), "stems": str(folder / "stems"),
        "cameras": cameras, "sets": [{"name": a, "start": b, "end": c} for a, b, c in NIGHT_SETS]}))


def main(folder: Path) -> None:
    folder.mkdir(parents=True, exist_ok=True)
    stems, beats, firsts, choruses = music()
    mix = sum(stems.values())
    level = 0.89 / np.abs(mix).max()
    mix, stems = mix * level, {k: x * level for k, x in stems.items()}
    write(folder, mix, stems)
    with ThreadPoolExecutor() as pool:
        files = list(pool.map(lambda i: film(folder, i, CAMERAS[i][0], heard(mix, *CAMERAS[i][1:], seed=i), CAMERAS[i][2]), range(len(CAMERAS))))
    cameras = [{"label": name, "file": str(file), "offset_s": start, "seconds": seconds, "patches": patches(i).reshape(-1, 3).tolist()}
               for i, ((name, start, seconds), file) in enumerate(zip(CAMERAS, files))]
    (folder / "set.json").write_text(json.dumps({
        "music": str(folder / "music.wav"), "seconds": len(mix) / SR, "fps": FPS, "bpm": BPM, "beats": beats, "downbeats": firsts,
        "choruses": choruses, "stems": str(folder / "stems"), "cameras": cameras,
        "grid": {"cols": COLS, "rows": ROWS + 1, "cell": [CELL[0], CELL[1]]}}))
    night(folder / "night", stems, beats, firsts)


if __name__ == "__main__":
    main(Path(sys.argv[1]).resolve())
