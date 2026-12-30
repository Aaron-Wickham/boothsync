"""Connect an AI: the tools do what the app's screens do, and what they change can be taken back."""
from __future__ import annotations

import json
import shutil

import pytest

from test_analysis_effective import bar_t
from test_api import client, media, new_camera, new_project, wait_idle  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import rig  # noqa: F401  (fixture)


class Ai:
    def __init__(self, client):  # noqa: F811
        self.app = client
        self.key = {"authorization": "Bearer " + client.patch("/api/ai", json={"on": True}).json()["key"]}

    def raw(self, tool, **args):
        body = {"jsonrpc": "2.0", "id": 1, "method": "tools/call", "params": {"name": tool, "arguments": args}}
        return self.app.post("/mcp", json=body, headers=self.key).json()["result"]

    def __call__(self, tool, **args):
        got = self.raw(tool, **args)
        assert not got["isError"], got["content"][0]["text"]
        return json.loads(got["content"][0]["text"])

    def no(self, tool, **args) -> str:
        got = self.raw(tool, **args)
        assert got["isError"], got
        return got["content"][0]["text"]


@pytest.fixture
def ai(client):  # noqa: F811
    return Ai(client)


def project(client, pid):  # noqa: F811
    return client.get(f"/api/projects/{pid}").json()


def cuts(client, pid):  # noqa: F811
    v = client.get(f"/api/projects/{pid}/edit").json()
    return v["edit"] and [(s["start"], s["camera_id"], s["locked"]) for s in v["edit"]["shots"]]


def steps(client, pid):  # noqa: F811
    return client.get(f"/api/projects/{pid}/ai/steps").json()


def test_cuts_can_be_made_and_taken_back(client, rig, ai):  # noqa: F811
    pid, cams = rig
    assert cuts(client, pid) is None
    made = ai("make_cuts", project_id=pid)
    first = cuts(client, pid)
    assert made["cuts"] == len(first) > 5 and set(made["screen_time"]) == {"Wide", "Crowd"}
    ai("set_cut_settings", project_id=pid, pace="faster")
    faster = cuts(client, pid)
    assert len(faster) > len(first)
    t = faster[3][0] + 0.1
    other = next(c for c in cams if c != faster[3][1])
    ai("change_cuts", project_id=pid, changes=[{"do": "camera", "t": t, "camera_id": other}, {"do": "lock", "start": t, "end": t + 0.1}])
    by_hand = cuts(client, pid)
    assert by_hand != faster and any(x[2] for x in by_hand)
    ai("set_motion", project_id=pid, preset="cinematic", intensity=80)
    assert project(client, pid)["effect_settings"]["motion"]["intensity"] == 80

    assert ai("undo_last_change", project_id=pid) == {"undone": "AI: motion of the full set"}
    ai("undo_last_change", project_id=pid)
    assert cuts(client, pid) == faster
    ai("undo_last_change", project_id=pid)
    assert cuts(client, pid) == first and project(client, pid)["edit_settings"]["energy"] == 1
    ai("undo_last_change", project_id=pid)
    assert cuts(client, pid) is None
    assert "nothing of yours" in ai.no("undo_last_change", project_id=pid)


def test_the_app_undoes_and_redoes_a_step(client, rig, ai):  # noqa: F811
    pid, _ = rig
    ai("make_cuts", project_id=pid)
    made = cuts(client, pid)
    (step,) = steps(client, pid)
    assert step["label"] == "AI: cuts of the full set" and step["undone"] is False
    at = f"/api/projects/{pid}/ai/steps/{step['n']}"
    assert client.post(at + "/redo").status_code == 404  # it is made already
    assert client.post(at + "/undo").json()["undone"] is True and cuts(client, pid) is None
    assert client.post(at + "/undo").status_code == 404
    assert client.post(at + "/redo").json()["undone"] is False and cuts(client, pid) == made
    assert client.post(f"/api/projects/{pid}/ai/steps/999/undo").status_code == 404


def test_a_later_change_by_the_user_is_never_written_over(client, rig, ai):  # noqa: F811
    pid, _ = rig
    ai("make_cuts", project_id=pid)
    client.patch(f"/api/projects/{pid}/edit/shots", json={"ops": [{"op": "split", "t": bar_t(10) + 0.4}]})
    mine = cuts(client, pid)
    assert "changed again since" in ai.no("undo_last_change", project_id=pid)
    assert cuts(client, pid) == mine


def test_the_pause_for_the_drops_says_what_the_user_did(client, rig, ai):  # noqa: F811
    pid, _ = rig
    assert ai("drops_check_result", project_id=pid)["changed"] is None
    asked = ai("ask_user_to_check_drops", project_id=pid)
    assert asked["stop"] is True and asked["drops"] == asked["to_check"] > 0
    assert ai("drops_check_result", project_id=pid)["changed"] is False
    gone = ai("list_drops_and_songs", project_id=pid)["drops"][0]["t"]
    r = client.patch(f"/api/projects/{pid}/analysis/overrides", json={"ops": [{"op": "remove_drop", "t": gone}, {"op": "add_drop", "t": bar_t(50)}]})
    assert r.status_code == 200, r.text
    got = ai("drops_check_result", project_id=pid)
    assert got["changed"] and got["removed_or_moved_from"] == [gone] and len(got["new_or_moved_to"]) == 1


def test_light_changes_only_what_is_given(client, rig, ai):  # noqa: F811
    pid, (wide, _) = rig
    ai("set_light", project_id=pid, camera_id=wide, exposure=0.5, shadows=10)
    ai("set_light", project_id=pid, camera_id=wide, temperature=-8)
    light = lambda: next(c["light"] for c in ai("color_state", project_id=pid)["cameras"] if c["id"] == wide)  # noqa: E731
    assert light() == {"exposure": 0.5, "shadows": 10.0, "temperature": -8.0}
    ai("set_light", project_id=pid, camera_id=wide, reset=True, contrast=5)
    assert light() == {"contrast": 5.0}
    for _ in range(3):
        ai("undo_last_change", project_id=pid)
    assert light() == {}
    ai("set_look", project_id=pid, look="warm", strength=60)
    assert ai("color_state", project_id=pid)["look"] == {"id": "warm", "strength": 60}
    assert "one of camera_id" in ai.no("set_light", project_id=pid, camera_id=wide, cut_at=3, exposure=1)
    assert "The looks:" in ai.no("set_look", project_id=pid, look="teal")


def test_clips_and_their_own_cuts(client, rig, ai):  # noqa: F811
    pid, _ = rig
    ai("make_cuts", project_id=pid)
    got = ai("add_clips", project_id=pid, drops=[bar_t(33)], seconds=60)
    assert got["added"] == 1 and 50 < got["clips"][0]["seconds"] <= 60
    cid = got["clips"][0]["id"]
    ai("make_cuts", project_id=pid, clip_id=cid)
    assert ai("list_clips", project_id=pid)["clips"][0]["own_cuts"] is True
    assert steps(client, pid)[-1]["label"] == f"AI: cuts of “{got['clips'][0]['name']}”"
    assert ai("set_clip_length", project_id=pid, seconds=30)["clips"][0]["seconds"] <= 30
    ai("change_clip", project_id=pid, clip_id=cid, name="Peak")
    ai("change_clip", project_id=pid, clip_id=cid, remove=True)
    assert ai("list_clips", project_id=pid)["clips"] == []
    ai("undo_last_change", project_id=pid)
    (back,) = ai("list_clips", project_id=pid)["clips"]
    assert back["name"] == "Peak" and back["own_cuts"] is True  # with its own cuts, not only the name


def test_the_export_presets_are_the_engines_own(client, rig, ai):  # noqa: F811
    pid, _ = rig
    ai("make_cuts", project_id=pid)
    have = {p["id"] for p in client.get(f"/api/projects/{pid}/export/video?for=clip").json()["presets"]}
    offered = {p["id"] for p in ai("list_choices", project_id=pid)["export_presets"]["clips"]}
    assert offered == have
    one = sorted(have - {ai("export_settings", project_id=pid)["clips"]["preset"]})[0]
    assert ai("set_export", project_id=pid, what="clips", preset=one)["preset"] == one
    assert one in ai.no("set_export", project_id=pid, what="clips", preset="nope")


def test_a_camera_and_what_it_films(client, rig, ai):  # noqa: F811
    pid, (wide, _) = rig
    assert ai("set_camera", project_id=pid, camera_id=wide, role="DJ face", mount="gimbal")["role"] == "dj_face"
    ai("undo_last_change", project_id=pid)
    cam = next(c for c in project(client, pid)["cameras"] if c["id"] == wide)
    assert cam["label"] == "Wide" and cam["role"] != "dj_face"


def test_a_camera_without_a_picture_is_said(client, rig, ai):  # noqa: F811
    pid, cams = rig  # its cameras have no files
    assert len(cams) == 2 and ai.no("see_cameras", project_id=pid, t=20) == "No camera has a picture at 0:20."


def test_import_goes_in_the_order_it_needs_and_failures_are_said(client, media, ai, tmp_path):  # noqa: F811
    pid = new_project(client)
    got = ai("import_media", project_id=pid, music=str(media[0]), cameras=[{"name": "Wide", "files": [str(media[1])]}, {"name": "Gone", "files": [str(tmp_path / "no.mp4")]}])
    assert got["added"] == ["the music", "Wide"] and [f["what"] for f in got["failed"]] == ["Gone"]
    wait_idle(client, pid)
    status = ai("project_status", project_id=pid)
    assert status["music"]["file"] and [len(c["recordings"]) for c in status["cameras"]] == [1, 0]
    # the same again: the empty camera is used, not made twice
    shutil.copy(media[1], tmp_path / "no.mp4")
    ai("import_media", project_id=pid, cameras=[{"name": "Gone", "files": [str(tmp_path / "no.mp4")]}])
    wait_idle(client, pid)
    assert [(c["name"], len(c["recordings"])) for c in ai("project_status", project_id=pid)["cameras"]] == [("Wide", 1), ("Gone", 1)]
    # real files now: a picture comes back for every camera that filmed then
    shown = ai.raw("see_cameras", project_id=pid, t=3)
    assert not shown["isError"], shown["content"][0]["text"]
    pictures = [c for c in shown["content"] if c["type"] == "image"]
    assert pictures and all(c["mimeType"] == "image/jpeg" and c["data"].startswith("/9j/") for c in pictures)
