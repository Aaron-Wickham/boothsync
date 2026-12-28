"""What this Mac can save, found by trying it (export/can_encode.py)."""
from __future__ import annotations

import platform

import pytest

from boothsync.export import can_encode as mod
from boothsync.export import video
from boothsync.export.can_encode import can_encode
from boothsync.export.recipe import options
from boothsync.project.models import Fps, Recipe
from boothsync.export.render import RenderCancelled


@pytest.fixture(autouse=True)
def tries(monkeypatch):
    """Counts the trials. The encoder is a software one: GitHub's Macs have no video encoder."""
    real, seen = mod.run, []
    monkeypatch.setattr(mod, "encoder_args", lambda codec, soft, seq: ("", ["-c:v", "libx264", "-preset", "ultrafast", "-pix_fmt", "yuv420p"]))
    monkeypatch.setattr(mod, "run", lambda *a, **k: (seen.append(1), real(*a, **k)))
    return seen


def test_a_common_size_works():
    assert can_encode("h264", 1920, 1080, 30)
    assert can_encode("h264", 1080, 1920, 29.97)


def test_a_size_no_encoder_takes_is_refused():
    assert not can_encode("h264", 32768, 32768, 30)


def test_a_yes_is_kept(tries):
    assert can_encode("h264", 640, 360, 30) and can_encode("h264", 640, 360, 30)
    assert len(tries) == 1
    assert can_encode("h264", 640, 360, 60)
    assert len(tries) == 2


def test_a_no_is_asked_again(tries, monkeypatch):
    good = mod.encoder_args
    monkeypatch.setattr(mod, "encoder_args", lambda *a: ("", ["-c:v", "no_such_encoder"]))
    assert not can_encode("h264", 640, 360, 30)
    monkeypatch.setattr(mod, "encoder_args", good)  # the encoder was only busy, or the disk full
    assert can_encode("h264", 640, 360, 30)


def test_a_new_macos_asks_again(tries, monkeypatch):
    assert can_encode("h264", 640, 360, 30)
    monkeypatch.setattr(platform, "mac_ver", lambda: ("99.0", ("", "", ""), "arm64"))
    assert can_encode("h264", 640, 360, 30)
    assert len(tries) == 2


def test_a_trial_that_hangs_is_a_no(monkeypatch):
    def hangs(cmd, cancel=None, **k):
        clock[0] += mod.TRIAL_S + 1
        assert cancel()
        raise RenderCancelled()

    clock = [0.0]
    monkeypatch.setattr(mod.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(mod, "run", hangs)
    assert not can_encode("h264", 640, 360, 30)


def test_an_encoder_that_makes_nothing_is_tried_once(monkeypatch):
    """Each trial of one that hangs takes 20 s, and a screen asks about every size."""
    tried = []
    monkeypatch.setattr(video, "_refused", {})
    monkeypatch.setattr(video, "can_encode", lambda *a: tried.append(a) or False)
    r = Recipe()
    options(r, (3840, 2160), Fps(num=30, den=1), [], video.able)
    assert not video.able("h264", 3840, 2160, 29.97) and not video.able("h264", 1920, 1080, 25.0)
    assert tried == [("h264", 1280, 720, 30.0)]
