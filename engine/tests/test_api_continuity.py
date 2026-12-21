"""The continuity rules through the app: the edit view's issues and waiting count, hand edits never make a
sliver, a recording waiting for sync stays out of the automatic edit (and out of the crowd sound), the
Export view's issues, the frame-rate line on import, clip edges on clean cuts."""
from __future__ import annotations

from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import add_recording, gen, ops, rig, shots, url  # noqa: F401
from test_continuity import A, media as minfo

from boothsync.api.services import rate_lines
from boothsync.clips import clean_edges
from boothsync.edit.models import Shot
from boothsync.export.crowd_stem import bed_stretches
from boothsync.project.models import Fps


def test_view_carries_issues_and_the_recordings_waiting_for_sync(client, rig):
    pid, cams = rig
    add_recording(client, pid, cams[1], "late", offset=50.0, duration=60.0, status="needs_review")
    v = gen(client, pid)
    assert isinstance(v["issues"], list) and v["waiting_sync"] == 1
    assert all(s["recording_id"] != "late" for s in shots(v))  # waits for sync: not in the automatic edit
    assert all({"kind", "t", "end", "text", "camera_id"} <= set(i) for i in v["issues"])


def test_a_hand_edit_never_makes_a_cut_under_two_beats(client, rig):
    pid, _ = rig
    v = gen(client, pid)
    s = shots(v)[2]
    r = ops(client, pid, {"op": "set_length", "t": s["start"] + 0.01, "beats": 1})
    assert r.status_code == 400 and r.json()["reason"] == "A cut is at least 2 beats."


def test_a_short_restart_clip_is_not_in_the_crowd_sound_until_confirmed(client, rig):
    pid, cams = rig
    add_recording(client, pid, cams[1], "restart", offset=500.0, duration=2.4)
    p = client.app.state.services.load(pid)
    assert all(x.rec.id != "restart" for x in bed_stretches(p, cams[1]))

    def accept(p):
        p.sync["restart"].decision_rev = 1

    client.app.state.services.mutate(pid, accept)
    p = client.app.state.services.load(pid)
    assert any(x.rec.id == "restart" for x in bed_stretches(p, cams[1]))


def test_export_view_lists_issues_and_the_colour_hint(client, rig):
    pid, _ = rig
    gen(client, pid)
    v = client.get(f"/api/projects/{pid}/export").json()
    assert isinstance(v["issues"], list)
    assert v["colour"]["suggest"] is False  # no picture to measure: never a guess


def test_frame_rate_line_on_the_recording():
    from datetime import datetime

    from boothsync.project.models import Camera, Project, ProjectSettings, Recording

    p = Project(id="p", name="p", created_at=datetime(2026, 1, 1), settings=ProjectSettings(fps=Fps(num=30000, den=1001)),
                cameras=[Camera(id="a", label="A", recordings=[Recording(id="r", files=[], media=[minfo(fps=(25, 1))],
                                                                         duration_s=10)])])
    rate_lines(p)
    assert p.cameras[0].recordings[0].warnings == ["Runs at 25 fps, the set at 29.97: its motion may stutter."]
    p.settings.fps = Fps(num=25, den=1)
    rate_lines(p)
    assert p.cameras[0].recordings[0].warnings == []


def test_clip_edges_go_to_clean_cuts_of_the_full_set():
    def shot(t0, t1, cam, **kw):
        return Shot(start=t0, end=t1, camera_id=cam, recording_id=cam and f"{cam}1", cut="beat", **kw)

    bt = [b.t for b in A.grid.beats]
    cuts = [0.0, bt[40], bt[41], bt[80], bt[120], A.duration_s]
    shots = [shot(cuts[0], cuts[1], "a"), shot(cuts[1], cuts[2], "b"),  # a one-beat sliver at bt[40]
             shot(cuts[2], cuts[3], "a"), shot(cuts[3], cuts[4], None, flags=["no_footage"]), shot(cuts[4], cuts[5], "b")]
    s, e = clean_edges(A, bt[41] + 0.1, bt[81], shots)
    assert s == bt[41] and e == bt[80]  # never on the sliver, never on the stretch without picture
    assert clean_edges(A, bt[39], bt[80] + 0.2, shots) == (bt[41], bt[80])  # past the sliver to the next clean cut
    assert clean_edges(A, bt[60], bt[100], shots) == (bt[60], bt[100])  # nothing clean near: stays
