"""One colour, written in every kind of colour file people have, reads back as that colour."""
from __future__ import annotations

import subprocess

import numpy as np
import pytest

from boothsync.media.color import _OTHERS, apply_cube, lut_for, read_cube, write_cube
from boothsync.media.colour_file import keep, read_colour_file

N = 17


def warm(v):
    """Not the same in any two channels, so a file read in the wrong order shows."""
    r, g, b = np.moveaxis(np.asarray(v, float), -1, 0)
    return np.stack([0.9 * r + 0.1 * g, g ** 1.2, 0.05 + 0.6 * b + 0.2 * r], axis=-1)


def rows(red_first, n=N):
    x = np.linspace(0, 1, n)
    a, b, c = np.meshgrid(x, x, x, indexing="ij")
    return np.stack([c, b, a] if red_first else [a, b, c], axis=-1).reshape(-1, 3)


def text(values, fmt="{:.6f}"):
    return "\n".join(" ".join(fmt.format(x) for x in r) for r in values)


def cube(p):
    p.write_text(f'TITLE "x"\nLUT_3D_SIZE {N}\n{text(warm(rows(True)))}\n')


def cube_wide(p):  # made for values from -0.5 to 1.5
    p.write_text(f"DOMAIN_MIN -0.5 -0.5 -0.5\nDOMAIN_MAX 1.5 1.5 1.5\nLUT_3D_SIZE 65\n{text(warm(np.clip(rows(True, 65) * 2 - 0.5, 0, 1)))}\n")


def cube_both(p):  # Resolve's: a curve, then the cube for what comes out of it
    x = np.linspace(0, 1, 1024)[:, None].repeat(3, 1)
    p.write_text(f"LUT_1D_SIZE 1024\nLUT_1D_INPUT_RANGE 0.0 1.0\nLUT_3D_SIZE 65\nLUT_3D_INPUT_RANGE 0.0 1.0\n{text(x ** 0.5)}\n{text(warm(rows(True, 65) ** 2))}\n")


def dl3(p):
    p.write_text("# made for a test\n" + " ".join(str(round(x)) for x in np.linspace(0, 1023, N)) + "\n" + text(np.round(warm(rows(False)) * 4095), "{:.0f}") + "\n")


def csp(p):
    shaper = "2\n0.0 1.0\n0.0 1.0\n" * 3
    p.write_text(f'CSPLUTV100\n3D\n\nBEGIN METADATA\n"x"\nEND METADATA\n\n{shaper}\n{N} {N} {N}\n{text(warm(rows(True)))}\n')


def clf(p):
    p.write_text(f'<?xml version="1.0"?><ProcessList xmlns="urn:x" id="a" compCLFversion="3"><Description>x</Description>'
                 f'<LUT3D inBitDepth="32f" outBitDepth="10i"><Array dim="{N} {N} {N} 3">{text(warm(rows(False)) * 1023)}</Array></LUT3D></ProcessList>')


def look(p):
    data = warm(rows(True)).astype("<f4").tobytes().hex().upper()
    p.write_text(f'<?xml version="1.0" ?><look><shaders></shaders><LUT><size>"{N}"</size><data>"{data}"</data></LUT></look>')


def png(p, fn=warm, level=5):
    side = level ** 3
    px = np.round(np.clip(fn(rows(True, level ** 2)), 0, 1) * 65535).astype("<u2").tobytes()
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "rawvideo", "-pix_fmt", "rgb48le", "-s", f"{side}x{side}", "-i", "-", str(p)], input=px, check=True)


PROBE = np.random.default_rng(1).random((400, 3))
KINDS = [("a.cube", cube), ("wide.cube", cube_wide), ("both.cube", cube_both), ("a.3dl", dl3), ("a.csp", csp), ("a.clf", clf), ("a.look", look), ("a.png", png)]


@pytest.mark.parametrize(("name", "make"), KINDS)
def test_each_kind_reads_as_the_colour_in_it(tmp_path, name, make):
    p = tmp_path / name
    make(p)
    assert np.abs(read_colour_file(p)(PROBE) - warm(PROBE)).max() < 0.012
    keep(p, tmp_path / "kept.cube")
    assert np.abs(apply_cube(read_cube(tmp_path / "kept.cube"), PROBE) - warm(PROBE)).max() < 0.012
    assert (tmp_path / "kept.cube").read_bytes() == p.read_bytes() or name != "a.cube"  # a plain one is kept as it is


def test_brightness_curves_alone(tmp_path):
    p = tmp_path / "c.cube"
    x = np.linspace(0, 1, 256)[:, None]
    p.write_text(f"LUT_1D_SIZE 256\n{text(np.hstack([x ** 0.5, x, x ** 2]))}\n")
    assert np.abs(read_colour_file(p)(PROBE) - PROBE ** [0.5, 1, 2]).max() < 0.03


def test_clf_steps_in_order(tmp_path):
    p = tmp_path / "s.clf"
    p.write_text('<ProcessList id="a" compCLFversion="3"><Range inBitDepth="10i" outBitDepth="32f"><minInValue>0</minInValue><maxInValue>1023</maxInValue>'
                 '<minOutValue>0</minOutValue><maxOutValue>0.5</maxOutValue></Range><Matrix inBitDepth="32f" outBitDepth="32f">'
                 '<Array dim="3 3">0 1 0 1 0 0 0 0 1</Array></Matrix></ProcessList>')
    assert read_colour_file(p)(np.array([[1.0, 0.4, 0.2]])) == pytest.approx(np.array([[0.2, 0.5, 0.1]]))


@pytest.mark.parametrize(("name", "content"), [
    ("short.cube", f"LUT_3D_SIZE 17\n{'0 0 0' + chr(10)}" * 1), ("empty.cube", ""), ("nan.cube", "LUT_3D_SIZE 2\n" + "nan 0 0\n" * 8),
    ("words.cube", "LUT_3D_SIZE many\n"), ("huge.cube", "LUT_3D_SIZE 100000\n0 0 0\n"), ("a.3dl", "0 512 1023\n1 2 3\n"), ("a.csp", "CSPLUTV100\n3D\n"),
    ("a.clf", "<ProcessList><Log/></ProcessList>"), ("b.clf", "not xml"), ("bomb.clf", '<!DOCTYPE x [<!ENTITY a "b">]><ProcessList/>'),
    ("a.look", "<look><shaders/></look>"), ("b.look", '<look><LUT><size>"4"</size><data>"00"</data></LUT></look>'), ("a.txt", "hello"),
])
def test_a_broken_file_is_refused_in_words(tmp_path, name, content):
    p = tmp_path / name
    p.write_text(content)
    with pytest.raises(ValueError) as e:
        read_colour_file(p)
    assert str(e.value).startswith(("it ", "that ", "the ")) and not (tmp_path / "kept.cube").exists()


def test_a_photo_is_no_colour_file(tmp_path):
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=512x512", "-frames:v", "1", str(tmp_path / "p.png")], check=True)
    subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=640x360", "-frames:v", "1", str(tmp_path / "q.png")], check=True)
    for n in ("p.png", "q.png"):
        with pytest.raises(ValueError, match="isn't a colour file"):
            read_colour_file(tmp_path / n)
    png(tmp_path / "strong.png", lambda v: np.clip((np.asarray(v) - 0.5) * 1.8 + 0.5, 0, 1), 8)  # a hard look is still one
    read_colour_file(tmp_path / "strong.png")


def test_pq_is_kept_fine_enough(tmp_path, monkeypatch):
    monkeypatch.setenv("BOOTHSYNC_HOME", str(tmp_path / "home"))
    fn = _OTHERS["hdr_pq"][1]
    greys = np.linspace(0.05, 0.75, 500)[:, None].repeat(3, 1)
    off = lambda c: np.abs(apply_cube(c, greys) - fn(greys)).max()  # noqa: E731
    write_cube(tmp_path / "33.cube", fn, 33)
    fine = off(read_cube(lut_for("hdr_pq")))
    print("33:", off(read_cube(tmp_path / "33.cube")) * 255, "65:", fine * 255)
    assert fine < 0.5 * off(read_cube(tmp_path / "33.cube")) and fine < 3.5 / 255  # 8 of 255 off at 33 points


@pytest.mark.parametrize(("head", "top"), [("Mesh 4 8\n", 255), ("", 255), ("", 4096), ("Mesh 4 12\n", 4095)])
def test_a_3dl_is_read_at_its_own_depth(tmp_path, head, top):
    p = tmp_path / "a.3dl"
    p.write_text(head + " ".join(str(round(x)) for x in np.linspace(0, 1023, N)) + "\n" + text(np.round(rows(False) * top), "{:.0f}") + "\n")
    got = read_colour_file(p)(np.array([[0.8, 0.5, 0.2], [1.0, 1.0, 1.0]]))
    assert np.abs(got - [[0.8, 0.5, 0.2], [1, 1, 1]]).max() < 0.005


_CLF = '<ProcessList id="a">{}</ProcessList>'


@pytest.mark.parametrize("step", [
    '<Matrix inBitDepth="32f" outBitDepth="32f"><Array dim="3 3">1 0 0 0 nan 0 0 0 1</Array></Matrix>',
    '<LUT1D inBitDepth="32f" outBitDepth="32f"><IndexMap dim="2">64@0 940@1</IndexMap><Array dim="2 1">0 1</Array></LUT1D>',
])
def test_a_clf_it_would_get_wrong_is_refused(tmp_path, step):
    p = tmp_path / "a.clf"
    p.write_text(_CLF.format(step))
    with pytest.raises(ValueError):
        read_colour_file(p)


def test_an_older_clf_is_read(tmp_path):
    p = tmp_path / "a.clf"
    p.write_text(_CLF.format('<Matrix inBitDepth="32f" outBitDepth="32f"><Array dim="3 3 3">0.5 0 0 0 0.5 0 0 0 0.5</Array></Matrix>'
                             '<LUT1D inBitDepth="32f" outBitDepth="32f" halfDomain="false"><Array dim="2 1">0 1</Array></LUT1D>'))
    assert np.allclose(read_colour_file(p)(np.array([0.2, 0.4, 0.6])), [0.1, 0.2, 0.3])
