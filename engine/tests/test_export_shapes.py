"""A full set in another shape (export/framed.py): the same cuts and timing, each camera framed as in the clips, or whole
with black around it."""
from __future__ import annotations

import subprocess

import numpy as np
import pytest

from boothsync.clips_framing import clamp_x, fit, offset_px
from boothsync.edit.models import ShotEffect
from boothsync.edit.people import Box, PeopleAnalysis
from boothsync.export import video
from boothsync.export.framed import Framed
from boothsync.export.full_set import full_set_sequence
from boothsync.export.recipe import Spec, presets_for
from boothsync.export.render import render_mp4
from boothsync.export.watermark import MarkDraw
from boothsync.project.models import Camera, ExportSettings, Framing, Recipe

from test_export_clip import _a, _clip, _cams, _edit
from test_export_full_set import _analysis, _project, _rec, _shot, _sync

TALL, SQUARE = (1080, 1920), (1080, 1080)


def _set(p, shots, size=TALL, people=lambda _r: None, **kw):
    s = ExportSettings(lead_s=0, tail_s=0, **kw)
    return full_set_sequence(p, shots, _analysis(span=(shots[0].start, shots[-1].end)), s, framed=Framed(size, people) if size else None)


def _param(item, name):
    return next((x for x in item.params if x.name == name), None)


# -- the maths ---------------------------------------------------------------------


def test_the_window_is_as_wide_as_the_frame_asks():
    assert fit(3840, 2160, SQUARE) == pytest.approx(0.5)
    assert clamp_x(0.0, 3840, 2160, 1.0, TALL) == clamp_x(0.0, 3840, 2160, 1.0) == pytest.approx(607.5 / 3840)
    assert clamp_x(0.0, 3840, 2160, 1.0, SQUARE) == pytest.approx(1080 / 3840)
    assert offset_px(0.0, 3840, 2160, 1.0, SQUARE) == pytest.approx(1920 / 2 - 540)
    assert clamp_x(0.1, 1080, 1920, 1.0, SQUARE) == 0.5  # an upright camera fills it across


# -- the recipe --------------------------------------------------------------------


@pytest.mark.parametrize(("shape", "size", "want"), [
    ("own", "project", (3840, 2160)), ("9:16", "project", (1216, 2160)), ("1:1", "project", (2160, 2160)), ("4:5", "project", (1728, 2160)),
    ("9:16", "1080", (1080, 1920)), ("4:5", "1080", (1080, 1350)), ("1:1", "720", (720, 720)), ("9:16", "2160", (2160, 3840))])
def test_a_set_comes_out_in_the_shape_asked_for(shape, size, want):
    p = _cams()
    p.settings.width, p.settings.height = 3840, 2160
    p.export_settings.video = Recipe(shape=shape, size=size)
    s = video.spec_of(p, "set", 60)
    assert (s.w, s.h) == want


def test_a_clip_can_be_square_or_a_little_tall():
    p = _cams()
    for shape, want in (("own", (1080, 1920)), ("9:16", (1080, 1920)), ("4:5", (1080, 1350)), ("1:1", (1080, 1080))):
        p.clip_video = Recipe(shape=shape, size="1080")
        s = video.spec_of(p, "clip", 60)
        assert (s.w, s.h) == want
    p.clip_video = Recipe(shape="9:16")
    assert video.recipe_of(p, "clip").shape == "own"  # said one way only


def test_the_presets_go_with_the_shape():
    names = {k: [p.id for p in presets_for(*k)] for k in ((16, 9), (9, 16), (4, 5), (1, 1))}
    assert "youtube-4k" in names[(16, 9)] and "tiktok" not in names[(16, 9)]
    assert "tiktok" in names[(9, 16)] and not {"youtube-4k", "facebook"} & set(names[(9, 16)])
    assert {"instagram-reels", "facebook", "x"} <= set(names[(1, 1)]) and names[(1, 1)] == names[(4, 5)]
    assert all("prores-master" in n for n in names.values())


def test_a_vertical_crop_of_4k_is_not_called_enlarged():
    p = _project([Camera(id="c1", label="CAM", recordings=[_rec("r1", [("a.mp4", 100.0)], w=3840, h=2160)])], {"r1": _sync(0.0)})
    p.settings.width, p.settings.height = 3840, 2160
    p.export_settings.video = Recipe(shape="9:16", size="1080")
    assert video._enlarged(p, video.spec_of(p, "set", 60), "set") is None
    p.export_settings.video = Recipe(shape="9:16", size="2160")
    assert video._enlarged(p, video.spec_of(p, "set", 60), "set") == "Enlarged from 4K: not sharper."
    p.export_settings.video = Recipe(shape="9:16", size="2160", fit=True)  # whole: 2160 across from 3840
    assert video._enlarged(p, video.spec_of(p, "set", 60), "set") is None


def test_the_shape_and_the_framing_are_in_the_fingerprint():
    p = _cams()
    plain = video.mark(p)
    assert '"shape"' not in plain and '"fit"' not in plain  # videos saved before still read as saved
    p.vertical_framing = {"c1": Framing(x=0.3)}
    assert video.mark(p) == plain
    p.export_settings.video = video.recipe_of(p, "set").model_copy(update={"shape": "9:16"})
    tall = video.mark(p)
    p.vertical_framing = {"c1": Framing(x=0.4)}
    assert len({plain, tall, video.mark(p)}) == 3
    whole = Recipe(shape="9:16", fit=True)
    p.export_settings.video = whole
    a = video.mark(p)
    p.vertical_framing = {}
    assert video.mark(p) == a  # nothing is cut off, so the framing has no say


def test_a_clips_shape_is_in_its_fingerprint():
    p = _cams()
    p.clip_video = Recipe(old_times=1.0, fps="29.97")  # from before clips had settings of their own
    assert video.clip_mark(p) == ""
    p.clip_video = Recipe(old_times=1.0, fps="29.97", shape="1:1")
    assert video.clip_mark(p) != ""


# -- the sequence ------------------------------------------------------------------


def test_the_same_cuts_at_the_same_frames():
    p = _cams()
    shots = [_shot(100.0, 110.3), _shot(110.3, 130.0, cam="c2", rec="r2")]
    wide, tall = _set(p, shots, None), _set(p, shots)
    assert (tall.width, tall.height, tall.duration) == (*TALL, wide.duration)
    assert [(i.name, i.start, i.end, i.src_in) for i in tall.video[0]] == [(i.name, i.start, i.end, i.src_in) for i in wide.video[0]]
    assert tall.audio == wide.audio


def test_each_camera_sits_where_its_framing_says_and_a_cuts_own_goes_first():
    p = _cams()
    p.vertical_framing = {"c1": Framing(x=0.3)}
    own = _shot(110.0, 120.0).model_copy(update={"framing": Framing(x=0.7)})
    a, b, c = _set(p, [_shot(100.0, 110.0), own, _shot(120.0, 130.0, cam="c2", rec="r2")]).video[0]
    for item, x in ((a, 0.3), (b, 0.7), (c, 0.5)):
        m = next(r.media[0] for cam in p.cameras for r in cam.recordings if r.id == item.rec_id)
        assert _param(item, "scale").value == pytest.approx(fit(m.width, m.height, TALL) * 100)
        assert _param(item, "position").point == pytest.approx((offset_px(x, m.width, m.height, 1.0, TALL), 0.0))


def test_a_zoom_stays_and_a_sideways_move_goes():
    p = _cams()
    move = ShotEffect(kind="motion", start=100.0, end=110.0, amount=0.2, scale_from=1.0, scale_to=1.2, x_from=0.4, x_to=0.6)
    item = _set(p, [_shot(100.0, 110.0, effects=[move])]).video[0][0]
    sc, pos = _param(item, "scale"), [x for x in item.params if x.name == "position"]
    assert sc.keys[-1].value / sc.keys[0].value == pytest.approx(1.2, abs=0.01)
    assert len(pos) == 1 and all(k.point == pytest.approx((0.0, 0.0), abs=1e-6) for k in pos[0].keys)


def test_it_follows_the_dj_over_the_cut():
    p = _cams()
    p.vertical_framing = {"c1": Framing(mode="follow", x=0.5)}
    walk = PeopleAnalysis(rec_id="r1", proxy_mtime_ns=0, rate=4.0, samples=[[Box(x=0.2 + 0.6 * min(1, max(0, (i / 4 - 103) / 4)), w=0.1, h=0.6, conf=0.9, y=0.5)] for i in range(4 * 140)])
    item = _set(p, [_shot(100.0, 112.0)], people=lambda _r: walk).video[0][0]
    keys = _param(item, "position").keys
    assert len(keys) > 2 and keys[0].point[0] > 0 > keys[-1].point[0]


def test_the_stand_ins_around_the_cuts_are_framed_too():
    """GOPRO 1 starts 2 s into the set: GOPRO 2 fills in, where its own framing puts it."""
    p = _cams(sync1=_sync(102.0))
    p.vertical_framing = {"c2": Framing(x=0.2)}
    first = _set(p, [_shot(100.0, 110.0)]).video[0][0]
    m = p.cameras[1].recordings[0].media[0]
    assert first.rec_id == "r2" and _param(first, "position").point[0] == pytest.approx(offset_px(0.2, m.width, m.height, 1.0, TALL))


# -- the picture ---------------------------------------------------------------------


@pytest.fixture(scope="module")
def filmed(tmp_path_factory):
    """A camera whose left third is red, middle green and right blue, and an upright one, all white."""
    folder = tmp_path_factory.mktemp("shapes")
    cams = []
    for name, size, look in (("wide", (640, 360), "color=red:s=214x360[a];color=lime:s=212x360[b];color=blue:s=214x360[c];[a][b][c]hstack=3"), ("tall", (360, 640), "color=white:s=360x640")):
        path = folder / f"{name}.mp4"
        subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", f"{look},format=yuv420p", "-r", "25", "-t", "12", "-c:v", "libx264", "-preset", "ultrafast", str(path)], check=True)
        cams.append((name, path, size))
    rig = [Camera(id=f"c{i}", label=n.upper(), recordings=[_rec(f"r{i}", [(str(p), 12.0)], w=s[0], h=s[1], audio=False)]) for i, (n, p, s) in enumerate(cams, 1)]
    for cam, (_, path, _) in zip(rig, cams):
        cam.recordings[0].media[0].path = str(path)
    p = _project(rig, {"r1": _sync(0.0), "r2": _sync(0.0)})
    p.master_audio = None
    p.settings.width, p.settings.height = 640, 360
    return p


@pytest.fixture
def soft(monkeypatch):
    from boothsync.export import render

    monkeypatch.setattr(render, "encoder_args", lambda s, fps, software: ("h264_videotoolbox", ["-c:v", "libx264", "-qp", "4", "-preset", "ultrafast", "-pix_fmt", "yuv420p"]))


def _frame(path, n, w, h):
    raw = subprocess.run(["ffmpeg", "-loglevel", "error", "-i", str(path), "-vf", f"select=eq(n\\,{n})", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], capture_output=True, check=True).stdout
    return np.frombuffer(raw, np.uint8).reshape(h, w, 3).astype(int)


SHOTS = [_shot(2.0, 4.0), _shot(4.0, 6.0, cam="c2", rec="r2")]
QUIET = {"picture_fade_s": 0.5, "crossfade_s": 0.5, "room_fade_s": 0.5}


def test_filled_shows_the_part_that_was_framed(filmed, soft, tmp_path):
    p = filmed.model_copy(update={"vertical_framing": {"c1": Framing(x=0.0)}})
    res = render_mp4(_set(p, SHOTS, **QUIET), tmp_path / "o.mp4", lambda _: None, Spec(180, 320, sound="none"))
    wide, tall = _frame(res.path, 25, 180, 320), _frame(res.path, 75, 180, 320)
    assert wide[:, 4:-8].min(axis=(0, 1))[0] > 200 and wide[:, 4:-8, 1:].max() < 60  # red to every edge
    assert tall.min() > 230


def test_whole_has_black_around_it_and_a_zoom_stays_inside(filmed, soft, tmp_path):
    zoom = ShotEffect(kind="motion", start=2.0, end=4.0, amount=0.5, scale_from=1.4, scale_to=1.5)
    shots = [_shot(2.0, 4.0, effects=[zoom]), SHOTS[1]]
    mark = tmp_path / "mark.png"
    subprocess.run(["ffmpeg", "-loglevel", "error", "-y", "-f", "lavfi", "-i", "color=white:s=20x20", "-frames:v", "1", str(mark)], check=True)
    spec = Spec(360, 640, sound="none", fit=True, mark=MarkDraw(str(mark), 10, 10, 20, 20))
    res = render_mp4(_set(filmed, shots, None, **QUIET), tmp_path / "o.mp4", lambda _: None, spec)
    img = _frame(res.path, 25, 360, 640)
    top = (640 - 202) // 2
    assert img[40: top - 4].max() < 8 and img[top + 206:].max() < 8  # black, not gray
    assert img[top + 4: top + 198].max(axis=2).min() > 90  # the picture, to its edges
    assert img[14:26, 14:26].min() > 230  # the mark is on the video, not on the picture


def test_a_clip_is_cut_in_its_own_shape():
    from boothsync.export.clip import clip_sequence

    p = _cams()
    p.vertical_framing = {"c1": Framing(x=0.3)}
    seq = clip_sequence(p, _clip(), _edit([_shot(100.0, 130.0)]), _a(), lambda _r: None, frame=SQUARE)
    m = p.cameras[0].recordings[0].media[0]
    assert (seq.width, seq.height) == SQUARE
    assert _param(seq.video[0][0], "position").point[0] == pytest.approx(offset_px(0.3, m.width, m.height, 1.0, SQUARE))
