"""The color tables drawn by the graphics chip (export/color_chip.py, desktop/native/color): the same picture as ffmpeg's."""
from __future__ import annotations

import os
import subprocess
import sys
from pathlib import Path

import numpy as np
import pytest

from boothsync.export import color_chip
from boothsync.export.encode import COLOUR_TAGS
from boothsync.export.watermark import MarkDraw, mark_graph
from boothsync.media.ffmpeg import lut_filter

W, H, N = 640, 360, 3
IN = {"yuv420p": "yuv420p10", "yuv420p10": "yuv420p10", "yuv422p10": "yuv422p10"}

SOURCE = Path(__file__).resolve().parents[2] / "desktop" / "native" / "color" / "main.swift"

chip = pytest.mark.usefixtures("on_the_chip")


@pytest.fixture(scope="module")
def built(tmp_path_factory) -> Path:
    """The program made from today's source, as desktop/scripts/build-color.sh makes it: the folder it is in."""
    if os.environ.get("CI"):
        pytest.skip("GitHub's machines have no graphics chip")
    if sys.platform != "darwin" or subprocess.run(["xcrun", "--find", "swiftc"], capture_output=True).returncode != 0:
        pytest.skip("needs a Mac with Xcode's command line tools")
    folder = tmp_path_factory.mktemp("chip")
    exe = folder / color_chip.NAME
    done = subprocess.run(["xcrun", "swiftc", "-O", "-swift-version", "5", "-target", "arm64-apple-macos13.0", "-framework", "Metal",
                           "-framework", "Foundation", str(SOURCE), "-o", str(exe)], capture_output=True, text=True)
    assert done.returncode == 0, done.stderr
    ran = subprocess.run([str(exe), "--check"], capture_output=True, text=True, timeout=60)
    if "no graphics chip" in ran.stderr:
        pytest.skip("this Mac has no graphics chip to use")
    assert ran.returncode == 0, ran.stderr  # its shaders didn't compile, or drew the wrong picture
    return folder


@pytest.fixture
def on_the_chip(built, monkeypatch):
    monkeypatch.setenv("PATH", f"{built}{os.pathsep}{os.environ['PATH']}")
    color_chip.available.cache_clear()
    assert color_chip.program() == str(built / color_chip.NAME) and color_chip.available()
    yield
    color_chip.available.cache_clear()


def _cube(path: Path, lift: float = 0.0) -> Path:
    """A bent table: every channel moves, and each a different way."""
    n = 33
    x = np.linspace(0, 1, n)
    b, g, r = np.meshgrid(x, x, x, indexing="ij")
    out = np.stack([r ** 0.7 * 0.9 + 0.1 * g, g ** 1.2, 0.8 * b + 0.2 * r * g], -1).reshape(-1, 3)
    out = lift + (1 - lift) * out
    path.write_text(f"LUT_3D_SIZE {n}\n" + "\n".join("%.6f %.6f %.6f" % tuple(v) for v in out) + "\n")
    return path


def _ffmpeg(args: list[str], stdin: bytes | None = None) -> bytes:
    done = subprocess.run(["ffmpeg", "-loglevel", "error", *args], input=stdin, capture_output=True)
    assert done.returncode == 0, done.stderr.decode()
    return done.stdout


def _pictures(pix: str) -> bytes:
    """Smooth ramps and flat patches in a camera's kind of picture: colors that fit inside RGB."""
    y, x = np.mgrid[0:H, 0:W]
    frames = []
    for k in range(N):
        rgb = np.stack([x / W, y / H, (x + y + 40 * k) % W / W], -1) * 0.9 + 0.05
        rgb[H // 2:, : W // 2] = np.array([[.1, .1, .12], [.8, .2, .2], [.2, .7, .3], [.2, .3, .9]])[(x[H // 2:, : W // 2] // 80) % 4]
        frames.append((rgb * 65535).astype("<u2"))
    return _ffmpeg(["-f", "rawvideo", "-pix_fmt", "rgb48le", "-s", f"{W}x{H}", "-i", "-", "-vf", f"scale=out_color_matrix=bt709:out_range=tv,format={pix}",
                    *COLOUR_TAGS, "-f", "rawvideo", "-"], np.stack(frames).tobytes())


def _raw(pix: str) -> list[str]:
    return ["-f", "rawvideo", "-pix_fmt", pix, "-s", f"{W}x{H}", "-r", "30", "-color_range", "tv", "-colorspace", "bt709", "-i", "-"]


def _today(raw: bytes, pix: str, vf: str) -> bytes:
    return _ffmpeg([*_raw(IN[pix]), "-vf", f"{vf},format={pix}", *COLOUR_TAGS, "-f", "rawvideo", "-"], raw)


def _chip(raw: bytes, pix: str, runs: list[str], *more: str) -> subprocess.CompletedProcess:
    return subprocess.run([color_chip.program(), "--size", f"{W}x{H}", "--out", pix, *more, *runs], input=raw, capture_output=True, timeout=30)


def _planes(raw: bytes, pix: str) -> tuple[np.ndarray, np.ndarray]:
    """Brightness and color, in steps of 255."""
    v = np.frombuffer(raw, np.uint8 if pix == "yuv420p" else "<u2").astype(float).reshape(N, -1) / (1 if pix == "yuv420p" else 4)
    return v[:, : W * H], v[:, W * H:]


def _same(got: bytes, want: bytes, pix: str) -> None:
    assert len(got) == len(want)
    # color: the chart's hard edges, one pixel wide, are smoothed a little differently
    for a, b, most in zip(_planes(got, pix), _planes(want, pix), (4, 8)):
        off = np.abs(a - b)
        said = (float(off.mean()), float((a - b).mean()), float(np.quantile(off, 0.999)))
        assert said[0] < 0.3 and abs(said[1]) < 0.15 and said[2] <= most, said


@chip
@pytest.mark.parametrize("pix", list(IN))
def test_a_table_gives_ffmpegs_picture(tmp_path, pix):
    cube, raw = _cube(tmp_path / "it's: a table.cube"), _pictures(IN[pix])
    plain = _cube(tmp_path / "a.cube")
    done = _chip(raw, pix, [f"{N}:{cube}"])
    assert done.returncode == 0, done.stderr
    _same(done.stdout, _today(raw, pix, lut_filter(plain)), pix)


@chip
def test_each_cut_has_its_own_table_or_none(tmp_path):
    raw = _pictures("yuv420p10")
    cube = _cube(tmp_path / "a.cube")
    done = _chip(raw, "yuv420p", ["1:-", f"1:{cube}", "1:-"])
    size = W * H * 3 // 2
    want = [_today(raw, "yuv420p", f) for f in ("null", lut_filter(cube), "null")]
    _same(done.stdout, b"".join(w[k * size: (k + 1) * size] for k, w in enumerate(want)), "yuv420p")


@chip
def test_a_slow_ramp_in_the_dark_gets_no_bands(tmp_path):
    """Steps of 8 bits would show as edges on a dark wall: like ffmpeg, the last two bits are spread over neighbors."""
    y = np.tile(np.linspace(100, 108, W), (H, 1)).astype("<u2")
    raw = (y.tobytes() + np.full(W * H // 2, 512, "<u2").tobytes()) * N
    got, _ = _planes(_chip(raw, "yuv420p", [f"{N}:-"]).stdout, "yuv420p")
    level = got[0].reshape(H, W)[: H // 8 * 8].mean(0).reshape(-1, 8).mean(1)
    assert np.abs(level - y[0].reshape(-1, 8).mean(1) / 4).max() < 0.2


@chip
@pytest.mark.parametrize("pix", list(IN))
def test_the_watermark_is_laid_as_today(tmp_path, pix):
    soft = np.zeros((90, 151, 4), np.uint8)
    soft[..., 0], soft[..., 1], soft[..., 3] = 250, 40, np.linspace(0, 255, 151)
    _ffmpeg(["-f", "rawvideo", "-pix_fmt", "rgba", "-s", "151x90", "-i", "-", str(tmp_path / "m.png")], soft.tobytes())
    cube, raw = _cube(tmp_path / "a.cube"), _pictures(IN[pix])
    for mark in (MarkDraw(str(tmp_path / "m.png"), 411, 33, 151, 90, 60), MarkDraw(str(tmp_path / "m.png"), -40, 301, 200, 120)):
        graph = f"[0:v]{lut_filter(cube)},format={pix},setparams=range=tv:colorspace=bt709[b];" + mark_graph(mark, "[1:v]", "[b]", "[o]", pix, "30", N, [])
        want = _ffmpeg([*_raw(IN[pix]), "-i", mark.path, "-filter_complex", graph, "-map", "[o]", "-frames:v", str(N), *COLOUR_TAGS, "-f", "rawvideo", "-"], raw)
        over = color_chip.draw_mark(mark, W, H, pix, tmp_path)
        done = _chip(raw, pix, [f"{N}:{cube}"], "--over", str(over))
        assert done.returncode == 0, done.stderr
        _same(done.stdout, want, pix)


@chip
def test_the_black_beside_the_picture_stays_black(tmp_path):
    raw = _pictures("yuv420p10")
    done = _chip(raw, "yuv420p", [f"{N}:{_cube(tmp_path / 'a.cube', lift=0.2)}"], "--box", "320x360+160+0")
    luma, _ = _planes(done.stdout, "yuv420p")
    side = luma.reshape(N, H, W)
    assert (side[:, :, :160] == 16).all() and (side[:, :, 480:] == 16).all() and side[:, :, 160:480].min() > 40
    chroma = np.frombuffer(done.stdout, np.uint8).reshape(N, -1)[0, W * H:].reshape(2, H // 2, W // 2)
    assert (chroma[:, :, :80] == 128).all() and (chroma[:, :, 240:] == 128).all()


@chip
def test_a_short_picture_is_an_error_and_says_which(tmp_path):
    done = _chip(_pictures("yuv420p10")[:-10], "yuv420p", [f"{N}:-"])
    assert done.returncode == color_chip.CUT_SHORT


@chip
def test_bad_words_and_a_broken_table_are_errors(tmp_path):
    (tmp_path / "bad.cube").write_text("LUT_3D_SIZE 33\n0 0 0\n")
    for runs in ([f"{N}:{tmp_path / 'bad.cube'}"], [f"{N}:{tmp_path / 'gone.cube'}"], ["x:-"], []):
        done = _chip(b"", "yuv420p", runs)
        assert done.returncode not in (0, color_chip.CUT_SHORT) and done.stderr and len(done.stderr) < 500


@chip
def test_a_closed_output_ends_it_without_a_word(tmp_path):
    p = subprocess.Popen([color_chip.program(), "--size", f"{W}x{H}", "--out", "yuv420p", "500:-"], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    p.stdout.close()
    one = bytes(W * H * 3)
    try:
        for _ in range(500):
            p.stdin.write(one)
    except BrokenPipeError:
        pass
    assert p.wait(timeout=30) not in (0, color_chip.CUT_SHORT) and p.stderr.read() == b""


@chip
def test_the_program_takes_the_words_the_engine_gives_it(tmp_path):
    """`command` as a save uses it, with everything in it: a picture narrower than the frame, a mark, a cut without a table."""
    raw, cube = _pictures("yuv420p10"), _cube(tmp_path / "a: b.cube", lift=0.2)
    _ffmpeg(["-f", "lavfi", "-i", "color=c=white:s=40x20,format=rgba", "-frames:v", "1", str(tmp_path / "m.png")])
    over = color_chip.draw_mark(MarkDraw(str(tmp_path / "m.png"), 20, 20, 40, 20, 100), W, H, "yuv420p", tmp_path)
    done = subprocess.run(color_chip.command([(1, None), (N - 1, cube)], W, H, "yuv420p", (320, 360), over), input=raw, capture_output=True, timeout=30)
    assert done.returncode == 0, done.stderr
    luma, _ = _planes(done.stdout, "yuv420p")
    y = luma.reshape(N, H, W)
    given = np.frombuffer(raw, "<u2").reshape(N, -1)[:, : W * H].reshape(N, H, W) / 4
    assert (y[:, 100:, :160] == 16).all() and (y[:, 100:, 480:] == 16).all()  # black beside the picture
    assert (y[:, 24:36, 24:56] > 230).all()  # the mark, on the black too
    assert np.abs(y[0, 100:, 160:480] - given[0, 100:, 160:480]).max() <= 1  # the first cut as it is
    assert (y[1:, 100:, 160:480] - given[1:, 100:, 160:480]).mean() > 10  # the others through a table that lifts


# -- around the program (these run everywhere)


def test_the_words_it_is_given(monkeypatch):
    monkeypatch.setattr(color_chip, "program", lambda: "/bin/boothsync-color")
    runs = [(10, None), (5, Path("/t/a:b.cube"))]
    assert color_chip.command(runs, 1920, 1080, "yuv420p10", (1440, 1080), Path("/t/mark.raw")) == [
        "/bin/boothsync-color", "--size", "1920x1080", "--out", "yuv420p10", "--box", "1440x1080+240+0", "--over", "/t/mark.raw", "10:-", "5:/t/a:b.cube"]
    # half a step of color can't be drawn: the picture starts on an even place
    plain = color_chip.command(runs[:1], 1920, 1080, "yuv420p", (606, 1078), None)
    assert plain[5:] == ["--box", "606x1078+656+0", "10:-"]


def _program(path: Path, says: str) -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(f"#!/bin/sh\n{says}\n")
    path.chmod(0o755)
    return path


def test_it_is_found_beside_ffmpeg_else_in_the_source_folder(tmp_path, monkeypatch):
    monkeypatch.setattr(color_chip, "__file__", str(tmp_path / "engine" / "src" / "boothsync" / "export" / "color_chip.py"))
    monkeypatch.setenv("PATH", str(tmp_path / "app"))
    assert color_chip.program() is None
    here = _program(tmp_path / "desktop" / "build" / "bin" / "boothsync-color", "exit 0")
    here.chmod(0o644)
    assert color_chip.program() is None  # there, but not a program
    here.chmod(0o755)
    assert color_chip.program() == str(here)
    beside = _program(tmp_path / "app" / "boothsync-color", "exit 0")
    assert color_chip.program() == str(beside)


@pytest.fixture
def asked(tmp_path, monkeypatch):
    """Asks whether it can run here, of a program that does as it is told; how often it was started is in `.runs`."""
    monkeypatch.delenv("CI", raising=False)
    monkeypatch.delenv("BOOTHSYNC_COLOR_CHIP", raising=False)
    monkeypatch.setattr(color_chip, "_given_up", False)

    def ask(says: str, runs: int = 1) -> bool:
        exe = _program(tmp_path / "boothsync-color", f'echo "$1" >> "$0.runs"\n{says}')
        monkeypatch.setattr(color_chip, "program", lambda: str(exe))
        color_chip.available.cache_clear()
        return [color_chip.available() for _ in range(runs)][-1]

    ask.runs = lambda: (tmp_path / "boothsync-color.runs").read_text().split() if (tmp_path / "boothsync-color.runs").exists() else []
    yield ask
    color_chip.available.cache_clear()


def test_it_is_asked_once_whether_it_can_run_here(asked):
    assert asked("exit 0", runs=3) is True
    assert asked.runs() == ["--check"]


def test_one_that_says_no_hangs_or_wont_start_is_left_alone(asked, monkeypatch, caplog):
    assert asked("echo no graphics chip >&2; exit 5") is False
    assert "color stays with ffmpeg: no graphics chip" in caplog.text
    monkeypatch.setattr(color_chip, "CHECK_S", 0.3)
    assert asked("exec sleep 30") is False
    monkeypatch.setattr(color_chip, "program", lambda: "/nowhere/boothsync-color")
    color_chip.available.cache_clear()
    assert color_chip.available() is False


@pytest.mark.parametrize("name, value", [("CI", "true"), ("BOOTHSYNC_COLOR_CHIP", "0")])
def test_where_it_is_not_wanted_it_is_not_even_asked(asked, monkeypatch, name, value):
    monkeypatch.setenv(name, value)
    assert asked("exit 0") is False and asked.runs() == []


def test_after_it_failed_in_a_save_nothing_uses_it(asked):
    assert asked("exit 0") is True and color_chip.usable()
    color_chip.give_up()
    assert not color_chip.usable() and color_chip.available()


@pytest.mark.parametrize("pix, tall", [("yuv420p", 2), ("yuv422p10", 1)])
def test_a_mark_is_told_by_what_it_leaves_of_nothing_and_of_everything(tmp_path, pix, tall):
    """The two frames `--over` takes: the mark over zeros, and over the most there is."""
    _ffmpeg(["-f", "lavfi", "-i", "color=c=white:s=40x20,format=rgba", "-frames:v", "1", str(tmp_path / "m.png")])
    both = {}
    for opacity in (100, 50):
        out = color_chip.draw_mark(MarkDraw(str(tmp_path / "m.png"), 100, 60, 40, 20, opacity), W, H, pix, tmp_path)
        v = np.fromfile(out, "<u2").astype(int)
        assert len(v) == 2 * (W * H + 2 * (W // 2) * (H // tall))
        both[opacity] = [f[: W * H].reshape(H, W) for f in v.reshape(2, -1)]
    for low, high in both.values():
        assert (low[:50] == 0).all() and (high[:50] == 1023).all()  # where there is no mark, all of the picture shows
        assert (low[90:] == 0).all() and (high[90:] == 1023).all()
    inside = np.s_[64:76, 104:136]
    low, high = both[100]
    assert np.abs(low[inside] - high[inside]).max() <= 4 and low[inside].min() > 900  # none of it does under a solid mark
    low, high = both[50]
    assert np.abs((high - low)[inside] - 511).max() <= 8  # and half of it under a half clear one


def test_a_mark_that_cant_be_read_is_trouble_with_the_chip(tmp_path):
    with pytest.raises(color_chip.ThroughFailed, match="gone.png"):
        color_chip.draw_mark(MarkDraw(str(tmp_path / "gone.png"), 0, 0, 40, 20, 100), W, H, "yuv420p", tmp_path)


# -- which pieces it draws


def _seq(**kw):
    from boothsync.export.timeline import ExportSequence, Media, Rate

    return ExportSequence(name="s", width=W, height=H, rate=Rate(timebase=30, ntsc=False), duration=60,
                          media=[Media(id="m", path="/m.mp4", duration=600)], **kw)


def _cut(start=0, end=30, params=()):
    from boothsync.export.timeline import ClipItem

    return ClipItem(name="c", media_id="m", start=start, end=end, src_in=0, src_out=end - start, params=list(params))


def _tables(tmp_path, look, *, params=(), lights=(), more=()):
    from boothsync.export.render import pieces

    seq = _seq(video=[[_cut(params=params), *more]], lights=list(lights))
    return color_chip.tables(pieces(seq)[:1], lambda _i: look, seq, tmp_path)


def _graded(**kw):
    from boothsync.grade import Look
    from boothsync.project.grading import Grade

    return Look(grades=(Grade(exposure=0.5, **kw),))


def test_a_cut_with_one_table_or_none_qualifies(tmp_path):
    from boothsync.grade import Look

    assert _tables(tmp_path, None) == [(30, None)] and _tables(tmp_path, Look()) == [(30, None)]
    [(frames, cube)] = _tables(tmp_path, _graded())
    assert frames == 30 and cube.is_file() and cube.suffix == ".cube"


def test_black_between_cuts_needs_no_table(tmp_path):
    from boothsync.export.render import pieces

    seq = _seq(video=[[_cut(10, 30)]])
    assert [n for n, t in color_chip.tables(pieces(seq), lambda _i: None, seq, tmp_path) if t is None] == [10, 20, 30]


def test_what_is_laid_over_the_color_or_is_not_a_table_goes_the_old_way(tmp_path):
    from dataclasses import replace

    from boothsync.export.timeline import Keyframe, Light, Param
    from boothsync.project.grading import Area, Detail

    look = _graded()
    assert _tables(tmp_path, _graded(areas=[Area(shape="oval", exposure=1.0)])) is None
    assert _tables(tmp_path, _graded(detail=Detail(sharpen=50))) is None
    assert _tables(tmp_path, replace(look, end=_graded(), over=(0, 30))) is None
    fade = Param(name="opacity", value=100.0, keys=[Keyframe(frame=0), Keyframe(frame=10, value=100.0)])
    assert _tables(tmp_path, look, params=[fade]) is None
    assert _tables(tmp_path, look, lights=[Light(kind="light", frame=-5, frames=6, amount=1.0)]) is None  # it began before
    assert _tables(tmp_path, look, lights=[Light(kind="light", frame=30, frames=6, amount=1.0)]) is not None  # the next cut's


def test_it_can_be_turned_off(monkeypatch):
    color_chip.available.cache_clear()
    monkeypatch.setenv("BOOTHSYNC_COLOR_CHIP", "0")
    assert not color_chip.available()
    color_chip.available.cache_clear()


# -- in a save

STAND_IN = r"""
import sys
size, runs = sys.argv[1], sys.argv[2:]
w, h = map(int, size.split("x"))
from pathlib import Path
Path(sys.argv[0]).with_suffix(".used").open("a").write("x")
n = w * h * 3
for k in range(sum(int(r.split(":")[0]) for r in runs)):
    if Path(sys.argv[0]).with_suffix(".breaks").exists() and k == 2:
        sys.exit("the chip had trouble")
    raw = b""
    while len(raw) < n:
        more = sys.stdin.buffer.read(n - len(raw))
        if not more: sys.exit(3)
        raw += more
    sys.stdout.buffer.write(bytes(v >> 2 for v in memoryview(raw).cast("H")))
"""


@pytest.fixture
def filmed(tmp_path):
    path = tmp_path / "cam.mp4"
    _ffmpeg(["-f", "lavfi", "-i", "testsrc2=s=320x180:r=30:d=3", "-c:v", "libx264", "-preset", "ultrafast", "-qp", "0", "-pix_fmt", "yuv420p", str(path)])
    return path


def _saving(path, cuts, w=320, h=180):
    from boothsync.export.timeline import ExportSequence, Media, Rate

    return ExportSequence(name="s", width=w, height=h, rate=Rate(timebase=30, ntsc=False), duration=cuts[-1].end, video=[cuts],
                          media=[Media(id="m", path=str(path), duration=90, width=320, height=180)])


@pytest.fixture
def stand_in(tmp_path, monkeypatch):
    """A program in the chip's place that only takes 10 bits to 8, so these run where there is no graphics chip."""
    exe = tmp_path / "chip" / "stand_in.py"
    exe.parent.mkdir()
    exe.write_text(STAND_IN)
    monkeypatch.setattr(color_chip, "_given_up", False)
    monkeypatch.setattr(color_chip, "available", lambda: True)
    monkeypatch.setattr(color_chip, "command", lambda runs, w, h, *_: [sys.executable, str(exe), f"{w}x{h}", *(f"{n}:-" for n, _t in runs)])
    return exe


def _saved(path: Path) -> np.ndarray:
    raw = _ffmpeg(["-i", str(path), "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"])
    return np.frombuffer(raw, np.uint8).reshape(-1, 320 * 180 * 3 // 2).astype(int)


def test_a_save_uses_it_for_the_pieces_it_can_draw(filmed, tmp_path, stand_in, monkeypatch):
    from boothsync.export import render
    from boothsync.export.timeline import Keyframe, Param

    monkeypatch.setattr(render, "CHUNK_ITEMS", 1)
    fade = Param(name="opacity", value=100.0, keys=[Keyframe(frame=20, value=0.0), Keyframe(frame=25, value=100.0)])
    render.render_mp4(_saving(filmed, [_cut(0, 10), _cut(10, 20), _cut(20, 30, [fade])]), tmp_path / "a.mp4", lambda _i: None)
    assert stand_in.with_suffix(".used").read_text() == "xx" and len(_saved(tmp_path / "a.mp4")) == 30


def test_trouble_halfway_starts_the_picture_again_without_it(filmed, tmp_path, stand_in, monkeypatch):
    from boothsync.export import render

    monkeypatch.setattr(render, "CHUNK_ITEMS", 1)
    used = stand_in.with_suffix(".used")
    say = render._chunk_cmd

    def breaks_on_the_second(*a, **k):
        if used.exists():
            stand_in.with_suffix(".breaks").touch()
        return say(*a, **k)

    monkeypatch.setattr(render, "_chunk_cmd", breaks_on_the_second)
    res = render.render_mp4(_saving(filmed, [_cut(0, 10), _cut(10, 20), _cut(20, 30)]), tmp_path / "a.mp4", lambda _i: None)
    monkeypatch.setattr(color_chip, "_given_up", True)
    render.render_mp4(_saving(filmed, [_cut(0, 10), _cut(10, 20), _cut(20, 30)]), tmp_path / "b.mp4", lambda _i: None)
    a, b = _saved(tmp_path / "a.mp4"), _saved(tmp_path / "b.mp4")
    assert used.read_text() == "xx" and res.notes == []  # nothing the user has to know: the video is the same
    assert a.shape == b.shape and len(a) == 30 and np.abs(a - b).mean() < 0.5
    assert not color_chip.usable()


def test_a_camera_that_goes_away_is_named_with_it_too(filmed, tmp_path, stand_in, monkeypatch):
    from boothsync.export import render
    from boothsync.jobs.failure import JobError

    feed = render.OneEncoder.feed

    def then_gone(self, *a):
        feed(self, *a)
        filmed.unlink()

    monkeypatch.setattr(render.OneEncoder, "feed", then_gone)
    dest = tmp_path / "out" / "a.mp4"
    dest.parent.mkdir()
    with pytest.raises(JobError, match="Can't find cam.mp4"):
        render.render_mp4(_saving(filmed, [_cut(0, 10)]), dest, lambda _i: None)
    assert list(dest.parent.iterdir()) == [] and stand_in.with_suffix(".used").exists()


@chip
@pytest.mark.parametrize("codec, fit", [("h264", False), ("hevc", True), ("prores", False)])
def test_a_save_is_the_same_picture_either_way(filmed, tmp_path, monkeypatch, codec, fit):
    """Also where a piece drawn by the chip meets one drawn by ffmpeg."""
    from boothsync.export import render
    from boothsync.export.recipe import Spec

    monkeypatch.setattr(render, "CHUNK_ITEMS", 1)
    _ffmpeg(["-f", "lavfi", "-i", "color=c=red@0.6:s=40x20,format=rgba", "-frames:v", "1", str(tmp_path / "m.png")])
    mark = MarkDraw(str(tmp_path / "m.png"), 20, 20, 40, 20, 80)
    spec = Spec(320, 240 if fit else 180, codec=codec, mbps=40, fit=fit, mark=mark)
    got = []
    for given_up in (True, False):
        monkeypatch.setattr(color_chip, "_given_up", given_up)
        out = tmp_path / f"{given_up}{spec.suffix}"
        render.render_mp4(_saving(filmed, [_cut(0, 10), _cut(10, 20)]), out, lambda _i: _graded(), spec)
        raw = _ffmpeg(["-i", str(out), "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"])
        got.append(np.frombuffer(raw, np.uint8).reshape(20, -1).astype(int))
    off = np.abs(got[0] - got[1])
    # (H.264 adds noise of its own on a chart this small: uncompressed, the two are 0.2 apart)
    assert off.mean() < 1.5 and abs((got[0] - got[1]).mean()) < 0.3, (off.mean(), (got[0] - got[1]).mean())


def test_a_moment_no_camera_filmed_gets_no_watermark(tmp_path):
    """The program lays it on every frame, so ffmpeg draws that piece."""
    from boothsync.export.render import pieces
    from boothsync.export.timeline import ClipItem, ExportSequence, Media, Rate

    item = ClipItem(name="a", media_id="m", start=0, end=30, src_in=0, src_out=30, params=[])
    seq = ExportSequence(name="s", width=640, height=360, rate=Rate(timebase=30, ntsc=False), duration=60, video=[[item]], audio=[],
                         media=[Media(id="m", path="/m.mp4", duration=30, width=640, height=360)])
    assert color_chip.tables(pieces(seq), lambda _i: None, seq, tmp_path) == [(30, None), (30, None)]
    assert color_chip.tables(pieces(seq), lambda _i: None, seq, tmp_path, True) is None
    assert color_chip.tables(pieces(seq)[:1], lambda _i: None, seq, tmp_path, True) == [(30, None)]
