import numpy as np
import pytest

from boothsync.export.fades import (
    CROSSFADE_CURVE,
    fade_keys,
    fade_plan,
    master_gain,
    picture_opacity,
    rise,
    room_gain,
)
from boothsync.project.models import ExportSettings, Project

CURVES = ["equal_power", "equal_gain"]


def _plan(settings=None):
    return fade_plan(settings or ExportSettings(), (0.4, 1884.33), 15, 15)


def test_defaults_and_old_project_loads():
    p = Project.model_validate({"id": "a", "name": "n", "created_at": "2026-01-01T00:00:00"})
    e = p.export_settings
    assert (e.lead_s, e.tail_s) == (15, 15)
    assert (e.picture_fade_s, e.room_fade_s, e.crossfade_s) == (1.0, 1.0, 2.0)
    assert e.last_export is None and e.room_camera_id is None


def test_settings_validation():
    with pytest.raises(ValueError):
        ExportSettings(crossfade_s=0.7)
    with pytest.raises(ValueError):
        ExportSettings(picture_fade_s=10.5)
    with pytest.raises(ValueError):
        ExportSettings(lead_s=601)


@pytest.mark.parametrize("curve", CURVES)
def test_rise_ends_and_monotone(curve):
    assert rise(0.0, curve) == pytest.approx(0)
    assert rise(1.0, curve) == pytest.approx(1)
    v = rise(np.linspace(0, 1, 11), curve)
    assert np.all(np.diff(v) > 0)


def test_crossfade_constant_power_and_gain():
    u = np.linspace(0, 1, 50)
    assert np.allclose(rise(u, "equal_power") ** 2 + rise(1 - u, "equal_power") ** 2, 1, atol=1e-9)
    assert np.allclose(rise(u, "equal_gain") + rise(1 - u, "equal_gain"), 1, atol=1e-9)


def test_outro_mirrors_intro():
    plan = fade_plan(ExportSettings(), (0.4, 1884.33), 15, 15)
    assert plan.start == pytest.approx(-14.6) and plan.end == pytest.approx(1899.33)
    for d in np.arange(0, 3.01, 0.25):
        assert room_gain(plan.start + d, plan) == pytest.approx(room_gain(plan.end - d, plan))
        assert picture_opacity(plan.start + d, plan) == pytest.approx(picture_opacity(plan.end - d, plan))
        assert master_gain(plan.music_start + d, plan) == pytest.approx(master_gain(plan.music_end - d, plan))


def test_room_full_until_music_and_master_silent_before():
    plan = _plan()
    assert room_gain(plan.music_start - 0.01, plan) == pytest.approx(1.0)
    assert master_gain(plan.music_start, plan) == pytest.approx(0.0)
    assert master_gain(plan.music_start - 5, plan) == 0.0
    assert room_gain(plan.start - 1, plan) == 0.0
    assert picture_opacity(plan.start - 1, plan) == 0.0 and picture_opacity(plan.end + 1, plan) == 0.0


def test_sum_power_through_crossfade():
    assert CROSSFADE_CURVE == "equal_power"
    plan = _plan()
    t = np.linspace(plan.music_start, plan.music_start + plan.cross, 40)
    assert np.allclose(room_gain(t, plan) ** 2 + master_gain(t, plan) ** 2, 1, atol=1e-9)
    t = np.linspace(plan.music_end - plan.cross, plan.music_end, 40)
    assert np.allclose(room_gain(t, plan) ** 2 + master_gain(t, plan) ** 2, 1, atol=1e-9)


def test_array_and_scalar_agree():
    plan = _plan()
    t = np.array([plan.start + 0.3, plan.music_start + 0.5, plan.end - 0.2])
    for fn in (picture_opacity, room_gain, master_gain):
        assert np.allclose(fn(t, plan), [fn(float(x), plan) for x in t])


def test_fade_keys_sampled():
    fps = 30000 / 1001
    keys = fade_keys(lambda t: rise(t / 2, "equal_power"), 0.0, 2.0, lambda t: round(t * fps), scale=0.8)
    assert len(keys) == 21
    assert keys[0].value == pytest.approx(0) and keys[-1].value == pytest.approx(0.8)
    assert all(b.frame > a.frame for a, b in zip(keys, keys[1:]))
    assert keys[0].frame == 0 and keys[-1].frame == round(2 * fps)


def test_fade_keys_dedupes_same_frame():
    keys = fade_keys(lambda t: t, 0.0, 1.0, lambda t: round(t), scale=1.0)
    assert [k.frame for k in keys] == [0, 1]
    assert keys[-1].value == pytest.approx(1.0)


def test_fade_keys_last_sample_always_kept():
    # a single early sample sharing the last frame must not swallow the end value
    keys = fade_keys(lambda t: t, 0.0, 0.05, lambda t: 0, scale=1.0)
    assert [k.frame for k in keys] == [0]
    assert keys[-1].value == pytest.approx(0.05)


def test_unequal_fades_use_their_own_durations():
    s = ExportSettings(picture_fade_s=2.0, room_fade_s=1.0, crossfade_s=3.0)
    plan = fade_plan(s, (100.0, 400.0), 15, 15)
    to_frame = lambda t: round(t * 10)
    pic = fade_keys(lambda t: picture_opacity(t, plan), plan.start, plan.start + plan.picture, to_frame)
    room = fade_keys(lambda t: room_gain(t, plan), plan.start, plan.start + plan.room, to_frame)
    master = fade_keys(lambda t: master_gain(t, plan), plan.music_start, plan.music_start + plan.cross, to_frame)
    assert (pic[-1].frame - pic[0].frame, pic[-1].value) == (20, pytest.approx(1.0))
    assert (room[-1].frame - room[0].frame, room[-1].value) == (10, pytest.approx(1.0))
    assert (master[-1].frame - master[0].frame, master[-1].value) == (30, pytest.approx(1.0))
