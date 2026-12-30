"""Strong coloured light that comes out flat: which moments count, and what the Color screen is told."""
from __future__ import annotations

import numpy as np

from boothsync import colour_flat as cf
from boothsync import colour_samples as cs
from boothsync.auto_grade import Moment
from boothsync.media.color import write_cube
from boothsync.project.grading import Grade
from boothsync.project.models import LightStretch

from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_colour import _here
from test_api_export import rig  # noqa: F401

NONE = np.zeros((0, 3))


def light(colour, n=400):
    """One colour of light, from dim to bright."""
    return np.linspace(0.25, 0.8, n)[:, None] * np.array(colour)


def harder(px):
    grey = px.mean(axis=1, keepdims=True)
    return np.clip(grey + (px - grey) * 4, 0, 1)


def test_only_colour_the_conversion_flattened_counts():
    blue = light((0.45, 0.5, 1.0))
    assert cf.lost_in(blue, blue) is None
    assert cf.lost_in(blue, harder(blue)) == "blue"
    assert cf.lost_in(light((1.0, 0.45, 0.45)), harder(light((1.0, 0.45, 0.45)))) == "red"
    pure = light((0.0, 0.0, 1.0))  # filmed like that: no conversion did it
    assert cf.lost_in(pure, pure) is None
    grey = light((1.0, 1.0, 1.0))
    assert cf.lost_in(np.vstack([grey] * 30 + [blue]), np.vstack([grey] * 30 + [harder(blue)])) is None  # a small lamp
    assert cf.lost_in(NONE, NONE) is None


def _seen(client, pid, cam, times, colour=(0.45, 0.5, 1.0), kind=""):
    folder = client.app.state.services.store.project_dir(pid) / "analysis" / "colour"
    cs._keep(folder / f"{kind}{cam}-0000.npz", {t: Moment(light(colour), NONE, NONE) for t in times})


def _times(client, pid, cam):
    from boothsync.edit.footage import recording_spans

    p = client.app.state.services.load(pid)
    rec = next(c for c in p.cameras if c.id == cam).recordings[0]
    lo, hi = recording_spans(p)[rec.id]
    return [float(t) for t in np.linspace(max(lo, 0) + 1, hi - 1, 8)]


def _hard_file(client, pid, cam, tmp_path):
    """The camera filmed in log, with a maker's file that pushes strong colour to the edge."""
    svc = client.app.state.services
    _here(svc, pid, tmp_path)
    base = f"/api/projects/{pid}/colour"
    client.put(f"{base}/cameras/{cam}", json={"profile": "gp_log"})
    write_cube(tmp_path / "maker.cube", lambda x: np.clip(x.mean(axis=-1, keepdims=True) + (x - x.mean(axis=-1, keepdims=True)) * 6, 0, 1), 17)
    return base, lambda path: client.post(f"{base}/file", json={"profile": "gp_log", "path": path and str(tmp_path / "maker.cube")})


def test_the_screen_is_told_which_camera_and_from_when(client, rig, tmp_path):
    pid, a, _ = rig
    base, use = _hard_file(client, pid, a, tmp_path)
    use(True)
    assert client.get(f"{base}/flat").json() == []  # nothing was read yet, and nothing is
    ts = _times(client, pid, a)
    _seen(client, pid, a, ts)
    assert client.get(f"{base}/flat").json() == [{"camera_id": a, "color": "blue", "t": ts[0]}]
    use(None)  # BoothSync's own keeps it
    assert client.get(f"{base}/flat").json() == []


def test_what_is_done_in_one_stretch_of_light_counts_only_there(client, rig, tmp_path):
    pid, a, _ = rig
    base, use = _hard_file(client, pid, a, tmp_path)
    use(True)
    ts = _times(client, pid, a)
    _seen(client, pid, a, ts, kind="light-")

    def change(p):  # no colour at all in the first
        p.grade.lights = [LightStretch(start=0.0, cameras={a: Grade(saturation=0)}), LightStretch(start=ts[4] - 0.01)]

    client.app.state.services.mutate(pid, change)
    assert client.get(f"{base}/flat").json() == [{"camera_id": a, "color": "blue", "t": ts[4]}]
