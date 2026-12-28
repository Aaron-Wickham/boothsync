"""One encoder for a whole video. Each piece is drawn by its own ffmpeg, which writes its raw frames straight into
the encoder's input: an encoder started again at every piece spends about twice its rate on each one's first second."""
from __future__ import annotations

import subprocess
import tempfile
import threading
from collections.abc import Callable
from pathlib import Path
from typing import IO

from boothsync.media.hdr import SAY as HDR_SAY, TAGS as HDR_TAGS

FFMPEG = ["ffmpeg", "-hide_banner", "-nostdin", "-y", "-loglevel", "error"]
# every file says it is normal video colour in the usual range, whatever the first camera's file was: a GoPro's
# full range went through as it was, and a site that ignores that note shows it too dark or too contrasty
COLOUR_TAGS = ["-color_range", "tv", "-colorspace", "bt709"]
# raw frames carry no such note, so the encoder is told what they are (and converts nothing)
RAW_IS_709 = "setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709,setsar=1"
CUT_SHORT = 3  # how a program between the two ends when its input did, before it should have
LAST_WORDS_S = 2.0  # how long a broken encoder may take to say why, once a piece can't write to it


# ffmpeg says so and goes on, holding the last frame it had: the drive with the recording went away
LOST = ("input/output error", "device not configured")


class RenderCancelled(Exception):
    """The render was asked to stop; nothing is left behind."""


class RenderFailed(Exception):
    pass


class RecordingLost(RenderFailed):
    """A recording couldn't be read to its end."""


class EncoderFailed(RenderFailed):
    """The encoder stopped, not the drawing of a piece."""


def _said(err: IO[bytes]) -> str:
    err.seek(0, 2)
    err.seek(max(0, err.tell() - 4000))
    return err.read().decode(errors="replace").strip()


class ThroughFailed(RenderFailed):
    """The program between a piece and the encoder stopped, not the drawing of the piece."""


class OneEncoder:
    """`feed` each piece in order, then `finish`; `stop` in a `finally`. `on_frame(frames encoded so far)` is called
    from the thread that feeds."""

    def __init__(self, dest: Path, w: int, h: int, rate: str, timescale: int, pix: str, args: list[str],
                 cancel: Callable[[], bool] | None = None, on_frame: Callable[[int], None] | None = None, hdr: bool = False):
        self.pix, self.cancel, self.on_frame = pix, cancel, on_frame
        self._tags = HDR_TAGS if hdr else COLOUR_TAGS
        self._frames = self._told = 0
        self._piece: subprocess.Popen | None = None
        self._through: subprocess.Popen | None = None
        self._err = tempfile.TemporaryFile()
        self._proc = subprocess.Popen(
            [*FFMPEG, "-progress", "pipe:1", "-nostats", "-f", "rawvideo", "-pixel_format", pix, "-video_size", f"{w}x{h}",
             "-framerate", rate, "-i", "pipe:0", "-vf", f"{HDR_SAY},setsar=1" if hdr else RAW_IS_709, "-an", "-r", rate, "-video_track_timescale", str(timescale),
             *args, *self._tags, str(dest)],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=self._err)
        self._reader = threading.Thread(target=self._count, daemon=True)
        self._reader.start()

    @property
    def running(self) -> int:
        """How many of its programs still run."""
        return sum(p is not None and p.poll() is None for p in (self._proc, self._through, self._piece))

    def _count(self) -> None:
        for line in self._proc.stdout:
            key, _, val = line.decode(errors="replace").strip().partition("=")
            if key == "frame" and val.strip().isdigit():
                self._frames = int(val)

    def _tell(self) -> None:
        if self.on_frame is not None and self._frames > self._told:
            self._told = self._frames
            self.on_frame(self._told)

    def _wait(self, proc: subprocess.Popen) -> int:
        while True:
            if self.cancel is not None and self.cancel():
                self.stop()
                raise RenderCancelled()
            try:
                return proc.wait(timeout=0.2)
            except subprocess.TimeoutExpired:
                self._tell()

    def feed(self, cmd: list[str], through: list[str] | None = None, pix: str | None = None) -> None:
        """Draw one piece: ffmpeg's arguments up to its output. `through`: a program its frames go through on their way,
        given them in `pix`."""
        with tempfile.TemporaryFile() as err, tempfile.TemporaryFile() as said:
            self._piece = subprocess.Popen([*FFMPEG, *cmd, "-an", "-pix_fmt", pix or self.pix, *self._tags, "-f", "rawvideo", "pipe:1"],
                                           stdout=self._proc.stdin if through is None else subprocess.PIPE, stderr=err)
            if through is not None:
                try:
                    self._through = subprocess.Popen(through, stdin=self._piece.stdout, stdout=self._proc.stdin, stderr=said)
                except OSError as exc:
                    raise ThroughFailed(str(exc)) from exc
                finally:
                    self._piece.stdout.close()  # its own now: the piece hears when that program ends
            drawn = self._wait(self._piece)
            passed = self._wait(self._through) if through is not None else 0
            if drawn == 0:
                if any(x in _said(err).lower() for x in LOST):
                    raise RecordingLost(_said(err))
                if passed == 0:
                    return
            # the encoder first: when it ends, all the piece knows is that nobody listens any more
            try:
                self._proc.wait(timeout=LAST_WORDS_S)
            except subprocess.TimeoutExpired:
                if passed not in (0, CUT_SHORT) or drawn == 0:
                    raise ThroughFailed(_said(said) or f"it ended with {passed}") from None
                raise RenderFailed(_said(err)) from None
            raise EncoderFailed(_said(self._err))

    def finish(self) -> None:
        """No more pieces: wait until the file is whole."""
        self._proc.stdin.close()
        rc = self._wait(self._proc)
        self._reader.join(timeout=2)
        if rc != 0:
            raise EncoderFailed(_said(self._err))
        self._tell()

    def stop(self) -> None:
        """End whatever still runs. Safe to call again, and after `finish`."""
        for p in (self._piece, self._through, self._proc):
            if p is not None and p.poll() is None:
                p.kill()
                p.wait()
        self._reader.join(timeout=2)
        for f in (self._proc.stdin, self._proc.stdout):
            f.close()
        if not self._err.closed:
            self._err.close()
