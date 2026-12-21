"""The crowd riding the music (export/crowd_ride.py) and its Level keys in the full set and clips."""
from __future__ import annotations

import numpy as np
import pytest

from boothsync.analysis.effective import EffectiveDrop, EffectivePart, EffectiveSong
from boothsync.export.crowd_ride import DENSE_DB, GAP_DB, LIFT_DB, SWELL_DB, crowd_ride
from boothsync.export.full_set import full_set_sequence
from boothsync.project.models import ExportSettings

from test_export_full_set import _analysis, _basic, _shot


def _part(kind, a, b, i):
    return EffectivePart(id=f"p{i}", kind=kind, start=a, end=b)


def _drop(t):
    return EffectiveDrop(id=f"d{t}", t=t, bar=0, confidence="high", kind="full", visible=True)


def _song(a, b, i):
    return EffectiveSong(id=f"s{i}", start=a, end=b, bpm=125.0)


def _a():
    parts = [_part("intro", 100, 140, 0), _part("build", 140, 160, 1), _part("drop", 160, 220, 2),
             _part("breakdown", 220, 250, 3), _part("drop", 250, 400, 4)]
    return _analysis(parts=parts, drops=[_drop(160.0), _drop(250.0)], songs=[_song(100, 300, 0), _song(300, 400, 1)])


def db_at(ride, t):
    return 20 * np.log10(ride.gain(t))


def test_lifts_quiet_parts_settles_dense_ones_and_swells_into_drops():
    r = crowd_ride(_a())
    assert db_at(r, 120.0) == pytest.approx(LIFT_DB)  # intro
    assert db_at(r, 160.0) == pytest.approx(SWELL_DB)  # the drop's hit
    assert db_at(r, 190.0) == pytest.approx(DENSE_DB)  # inside the drop
    assert db_at(r, 235.0) == pytest.approx(LIFT_DB)  # breakdown
    assert db_at(r, 300.0) == pytest.approx(GAP_DB)  # between the two songs
    assert db_at(r, 150.0) < db_at(r, 158.0) < SWELL_DB  # rising into the drop
    assert len(r.points) < 30  # sparse: a handful of keys an editor can move


def test_the_ride_is_straight_in_linear_gain_between_points():
    r = crowd_ride(_a())
    (t0, d0), (t1, d1) = r.points[3], r.points[4]
    mid = (t0 + t1) / 2
    assert r.gain(mid) == pytest.approx((10 ** (d0 / 20) + 10 ** (d1 / 20)) / 2)


def test_full_set_crowd_item_has_a_key_on_every_ride_point():
    p = _basic()
    a = _a()
    ride = crowd_ride(a)
    seq = full_set_sequence(p, [_shot(100.0, 400.0)], a, ExportSettings(crowd_level="medium"), (0.0, 0.0),
                            crowd_db=-12.0, ride=ride)
    (item,) = seq.audio[1]
    keys = next(x for x in item.params if x.name == "level").keys
    frames = [k.frame for k in keys]
    assert frames == sorted(set(frames))
    start = 85.0
    for t, db in ride.points:
        if 102 < t < 398:  # outside the crossfades: the key is the crowd's level times the ride
            k = next(k for k in keys if k.frame == round((t - start) * 25))
            assert 20 * np.log10(k.value) == pytest.approx(-12.0 + db, abs=0.3)
    flat = full_set_sequence(p, [_shot(100.0, 400.0)], a, ExportSettings(crowd_level="medium"), (0.0, 0.0),
                             crowd_db=-12.0)
    assert len(next(x for x in flat.audio[1][0].params if x.name == "level").keys) < len(keys)
