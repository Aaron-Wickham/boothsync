"""Colour on a section and on one cut: how it adds up, what the app and the exports draw, and what a change to the edit does to it."""
from __future__ import annotations

from types import SimpleNamespace as N

import numpy as np
import pytest

from boothsync import grade
from boothsync.api import clips as clips_api, export as export_api
from boothsync.api.edit_service import EditService
from boothsync.colour_files import editor_notes, files_gone, save_beside
from boothsync.export.common import apply_cuts
from boothsync.export.full_set import full_set_sequence
from boothsync.export.render import project_looks
from boothsync.project.grading import Grade
from boothsync.project.models import ColourLook, LightStretch

from test_api import client, media  # noqa: F401
from test_api_analysis import fake  # noqa: F401
from test_api_edit import gen, ops, shots
from test_api_export import rig  # noqa: F401
from test_api_grading import _base, _file, _read, _table


@pytest.fixture
def cut(client, rig):
    """The rig with an edit: sections change at 45, 60, 120 and 180 s, and the first cut (0 to 15 s) shows GOPRO 1."""
    pid, loud, quiet = rig
    return client, pid, loud, quiet, shots(gen(client, pid))


def _put(client, pid, **body):
    r = client.put(f"{_base(pid)}/grade", json=body)
    assert r.status_code == 200, r.text
    return r.json()


def _sequence(client, pid):
    svc = client.app.state.services
    es = EditService(svc)
    edit, c = es.current(pid)
    return c.project, c.project_dir, edit, c.a


def _looks_drawn(client, pid):
    """[(start in the music, the grades drawn, the look drawn)] of the full set's picture."""
    p, folder, edit, a = _sequence(client, pid)
    seq = full_set_sequence(p, edit.shots, a, p.export_settings)
    look = project_looks(p, folder)
    rate = seq.rate.timebase / (1.001 if seq.rate.ntsc else 1)
    zero = next(m.frame for m in seq.markers if m.kind == "song")  # the first song starts at 0
    out = []
    for i in seq.video[0]:
        got = look(i)
        out.append(((i.start - zero) / rate, [g.exposure for g in got.grades] if got else [], got.mood.name if got and got.mood else None))
    return out


def test_all_four_levels_add_up_in_the_app_and_the_export(cut):
    client, pid, loud, _, s = cut
    first = s[0]
    _put(client, pid, camera_id=None, grade={"exposure": 0.1})
    _put(client, pid, camera_id=loud, grade={"exposure": 0.2})
    _put(client, pid, section_t=20, grade={"exposure": 0.4})
    v = _put(client, pid, cut_t=5, grade={"exposure": 0.8})
    assert [x["grade"]["exposure"] for x in v["grade"]["sections"]] == [0.4] and v["grade"]["cuts"][0]["start"] == first["start"]
    live = v["grade"]["cuts"][0]
    assert (live["start"], live["end"], list(live["recs"])) == (first["start"], first["end"], ["r-loud"])
    section = v["grade"]["sections"][0]
    assert (section["start"], section["end"], sorted(section["recs"])) == (0, 45, ["r-loud", "r-quiet"])
    _, got = _table(client, pid, "r-loud", section["recs"]["r-loud"]["original"])
    assert np.abs(got - grade.values(grade.Look(grades=tuple(Grade(exposure=x) for x in (0.1, 0.2, 0.4))), grade.grid(65))).max() < 0.002
    _, got = _table(client, pid, "r-loud", live["recs"]["r-loud"]["original"])
    want = grade.values(grade.Look(grades=tuple(Grade(exposure=x) for x in (0.1, 0.2, 0.4, 0.8))), grade.grid(65))
    assert np.abs(got - want).max() < 0.002
    drawn = _looks_drawn(client, pid)
    assert drawn[0][1] == [0.1, 0.2, 0.4, 0.8]
    assert next(g for t, g, _ in drawn if abs(t - s[1]["start"]) < 0.05) == [0.1, 0.4]  # another camera, the same section
    assert {tuple(g) for t, g, _ in drawn if t > 61} == {(0.1, 0.2), (0.1,)}


def test_a_cut_is_in_the_section_its_middle_is_in_and_never_changes_half_way(cut):
    client, pid, _, _, s = cut
    _put(client, pid, section_t=50, grade={"exposure": 1})
    inside = [x["start"] for x in s if 45 <= (x["start"] + x["end"]) / 2 < 60]
    assert [t for t, g, _ in _looks_drawn(client, pid) if g] == pytest.approx(inside, abs=0.05)


def test_nothing_of_its_own_leaves_no_trace(cut):
    client, pid, *_ = cut
    svc = client.app.state.services
    p, _, edit, a = _sequence(client, pid)
    was = export_api.export_fingerprint(p, edit.shots, a)
    assert all("colour" not in i.model_dump() for i in full_set_sequence(p, edit.shots, a, p.export_settings).video[0])
    _put(client, pid, section_t=20, grade={"exposure": 1})
    v = _put(client, pid, cut_t=5, grade={"exposure": 1})
    p, _, edit, a = _sequence(client, pid)
    assert export_api.export_fingerprint(p, edit.shots, a) != was
    assert v["grade"]["cuts"][0]["locked"] is True
    _put(client, pid, section_t=30, grade={})
    v = _put(client, pid, cut_t=5, grade={}, locked=False)
    assert (v["grade"]["sections"], v["grade"]["cuts"]) == ([], [])
    p, _, edit, a = _sequence(client, pid)
    assert export_api.export_fingerprint(p, edit.shots, a) == was and svc.load(pid).grade.plain


def test_the_narrowest_look_wins_and_can_be_let_go(cut):
    client, pid, loud, _, s = cut
    patch = lambda **b: client.patch(f"{_base(pid)}/look", json=b)  # noqa: E731
    for body in ({"name": "warm"}, {"camera_id": loud, "name": "cool"}, {"section_t": 20, "name": "punchy"}, {"cut_t": 5, "name": "mono", "strength": 60}):
        assert patch(**body).status_code == 200
    drawn = _looks_drawn(client, pid)
    assert drawn[0][2] == "mono" and next(m for t, _, m in drawn if abs(t - s[1]["start"]) < 0.05) == "punchy"
    assert {m for t, _, m in drawn if t > 60} == {"warm", "cool"}
    v = patch(cut_t=5, name=None).json()
    assert v["grade"]["cuts"] == [] and _looks_drawn(client, pid)[0][2] == "punchy"
    assert patch(section_t=20, name=None).json()["grade"]["sections"] == []
    assert patch(cut_t=5, strength=40).json()["grade"]["cuts"][0]["look"] == {"name": "cool", "strength": 40}  # from the look it had


@pytest.mark.parametrize(("body", "status"), [
    ({"grade": {}}, 400), ({"section_t": 20, "cut_t": 5, "grade": {}}, 400), ({"section_t": "x", "grade": {}}, 400),
    ({"section_t": 99999, "grade": {"exposure": 1}}, 404), ({"cut_t": 99999, "grade": {"exposure": 1}}, 404)])
def test_a_level_that_is_not_there_changes_nothing(cut, body, status):
    client, pid, *_ = cut
    r = client.put(f"{_base(pid)}/grade", json=body)
    assert r.status_code == status and r.json()["detail"]
    v = client.get(_base(pid)).json()["grade"]
    assert (v["sections"], v["cuts"]) == ([], [])


def test_a_cuts_colour_stays_through_a_new_edit_and_a_change_of_camera(cut):
    client, pid, _, quiet, s = cut
    _put(client, pid, cut_t=5, grade={"exposure": 1})
    again = shots(gen(client, pid))
    assert again[0]["grade"]["exposure"] == 1 and again[0]["end"] == s[0]["end"]
    assert ops(client, pid, {"op": "set_camera", "t": 5, "camera_id": quiet}).status_code == 200
    v = client.get(_base(pid)).json()["grade"]
    assert v["cuts"][0]["grade"]["exposure"] == 1 and list(v["cuts"][0]["recs"]) == ["r-quiet"]


def test_splitting_a_graded_cut_leaves_the_new_one_plain(cut):
    client, pid, *_ = cut
    _put(client, pid, cut_t=5, grade={"exposure": 1})
    assert ops(client, pid, {"op": "split", "t": 7.5}).status_code == 200
    v = client.get(_base(pid)).json()["grade"]
    assert [x["start"] for x in v["cuts"]] == [0.0] and v["cuts"][0]["end"] < 15


@pytest.mark.parametrize("level", [{"section_t": 20}, {"cut_t": 5}, {"camera_id": None, "t": 5}])
def test_a_draft_is_drawn_with_the_section_and_cut_on_screen(cut, level):
    client, pid, *_ = cut
    _put(client, pid, section_t=20, grade={"exposure": 0.25})
    _put(client, pid, cut_t=5, grade={"contrast": 20})
    body = {"rec_id": "r-loud", "of": "original", "t": 5, "grade": {"exposure": -1}} | level
    r = client.post(f"{_base(pid)}/draft", json=body)
    assert r.status_code == 200, r.text
    section, cut_ = Grade(exposure=0.25), Grade(contrast=20)
    levels = {"section_t": (Grade(exposure=-1), cut_), "cut_t": (section, Grade(exposure=-1)), "camera_id": (Grade(exposure=-1), section, cut_)}
    want = grade.values(grade.Look(grades=levels[next(iter(level))]), grade.grid(33))
    assert np.abs(_read(r.content)[1] - want).max() < 0.002
    v = client.get(_base(pid)).json()["grade"]
    assert v["sections"][0]["grade"]["exposure"] == 0.25 and v["cuts"][0]["grade"]["contrast"] == 20


def test_a_colour_file_taken_off_or_lost_leaves_the_section_and_cut_drawn(cut, tmp_path):
    client, pid, *_ = cut
    fid = client.post(f"{_base(pid)}/files", json={"paths": [str(_file(tmp_path))]}).json()["added"][0]
    for level in ({"section_t": 20}, {"cut_t": 5}):
        assert client.patch(f"{_base(pid)}/look", json={**level, "name": "file", "file": fid}).status_code == 200
    assert _looks_drawn(client, pid)[0][2] == "file"
    assert client.delete(f"{_base(pid)}/files/{fid}").status_code == 200
    assert client.get(_base(pid)).json()["grade"]["sections"] == []
    p, folder, edit, _ = _sequence(client, pid)
    look = grade.camera_look(p, folder, p.cameras[0].id, p.cameras[0].recordings[0], None, grade.cut_colour(p, [], 0, 15, edit.shots[0].grade, edit.shots[0].look))
    grade.values(look, grade.grid(5))


def test_an_editor_is_told_what_does_not_travel(cut):
    client, pid, *_ = cut
    p, folder, edit, _ = _sequence(client, pid)
    assert editor_notes(p, folder, edit.shots) == []
    _put(client, pid, cut_t=5, grade={"exposure": 1})
    p, folder, edit, _ = _sequence(client, pid)
    assert [n for n in editor_notes(p, folder, edit.shots) if "only in the MP4" in n]


def test_a_section_keeps_its_colour_when_its_edge_moves():
    from boothsync.project.models import SectionGrade
    p = N(grade=N(sections=[SectionGrade(t=50, grade=Grade(exposure=1), look=ColourLook(name="cool"))]))
    for parts in ([N(start=0, end=45), N(start=45, end=60)], [N(start=0, end=30), N(start=30, end=90)]):
        got = grade.cut_colour(p, parts, 46, 56, None, None)
        assert got.grades == [Grade(exposure=1)] and got.look.name == "cool"
    assert grade.cut_colour(p, [N(start=0, end=45)], 46, 56, None, None) is None


def test_a_clips_cuts_take_the_colour_of_the_sets_cuts_and_sections_as_they_are_now(cut):
    client, pid, _, quiet, s = cut
    clips = f"/api/projects/{pid}/clips"
    assert client.patch(clips, json={"ops": [{"op": "add_span", "start": 3, "end": 25}]}).status_code == 200
    cid = client.get(clips).json()["clips"][0]["id"]
    assert client.post(f"{clips}/{cid}/edit/generate", json={"copy": True}).status_code == 200
    svc = client.app.state.services
    es = EditService(svc)

    def drawn():
        edit, c = es.current(pid, cid)
        clip = next(x for x in c.project.clips if x.id == cid)
        seq = export_api.clip_sequence(c.project, clip, edit, c.a, lambda _r: None, set_shots=es.current(pid)[0].shots)
        look = project_looks(c.project, c.project_dir)
        return [[g.exposure for g in got.grades] if (got := look(i)) else [] for i in seq.video[0]], export_api.clip_fingerprints(es, pid, c.project, [cid])[cid]

    plain, was = drawn()
    assert not any(plain)
    card = lambda: clips_api._colour(es, pid, svc.load(pid))  # noqa: E731  (what its card's picture is named after)
    had = card()
    _put(client, pid, cut_t=5, grade={"exposure": 1})
    got, now = drawn()
    assert got[0] == [1] and not any(got[1:]) and now != was
    assert card() != had
    _put(client, pid, section_t=20, grade={"exposure": 0.5})
    got, _ = drawn()
    assert got[0] == [0.5, 1] and all(x == [0.5] for x in got[1:])
    assert ops(client, pid, {"op": "set_camera", "t": 5, "camera_id": quiet}).status_code == 200
    assert drawn()[0][0] == [0.5]  # the clip still shows the other camera


def test_one_cuts_colour_alone_reads_as_changed_since_the_export(cut):
    client, pid, *_ = cut
    p, _, edit, a = _sequence(client, pid)
    was = export_api.export_fingerprint(p, edit.shots, a)
    _put(client, pid, cut_t=16, grade={"exposure": 1})
    p, _, edit, a = _sequence(client, pid)
    assert export_api.export_fingerprint(p, edit.shots, a) != was


def test_a_levels_grade_saves_as_a_colour_file(cut):
    client, pid, *_ = cut
    get = lambda **q: client.get(f"{_base(pid)}/export.cube", params=q)  # noqa: E731
    assert get(section_t=20).status_code == 409
    _put(client, pid, section_t=20, grade={"exposure": 0.5})
    _put(client, pid, cut_t=5, grade={"contrast": 30})
    section, one, other = get(section_t=20), get(cut_t=5), get(cut_t=16)
    assert {r.status_code for r in (section, one, other)} == {200}
    assert section.content == other.content != one.content
    assert get(section_t=99999).status_code == 404 and get(section_t=20, cut_t=5).status_code == 400


def test_a_cuts_table_is_found_again_after_the_engine_starts_again(cut):
    client, pid, *_ = cut
    tag = _put(client, pid, cut_t=5, grade={"exposure": 1})["grade"]["cuts"][0]["recs"]["r-loud"]["original"]
    _, was = _table(client, pid, "r-loud", tag)
    grade._named.clear()
    _, now = _table(client, pid, "r-loud", tag)
    assert np.array_equal(was, now)


def test_detail_alone_needs_no_colour_file_and_an_editor_is_told(cut, tmp_path):
    """Its filters are drawn by BoothSync only; a fade is in the table, so that does go."""
    client, pid, loud, _, _ = cut
    for detail, files, said in (({"sharpen": 40}, 0, True), ({"sharpen": 40, "fade": 20}, 1, True), ({"fade": 20}, 1, False)):
        _put(client, pid, camera_id=loud, grade={"detail": detail})
        p, folder, edit, _ = _sequence(client, pid)
        assert len(save_beside(p, folder, tmp_path / str(files + said), {})) == files
        assert any("Sharpen, less noise" in n for n in editor_notes(p, folder, edit.shots)) is said
    assert client.get(f"{_base(pid)}/export.cube", params={"camera_id": loud}).status_code == 200
    _put(client, pid, camera_id=loud, grade={"detail": {"grain": 40}})
    assert client.get(f"{_base(pid)}/export.cube", params={"camera_id": loud}).status_code == 409


def _lights(client, pid, *stretches):
    client.app.state.services.mutate(pid, lambda p: setattr(p.grade, "lights", [
        LightStretch(start=t, cameras={c: Grade(exposure=x) for c, x in cams.items()}) for t, cams in stretches]))


def test_every_cut_has_the_light_it_is_in_under_its_section_and_its_own(cut):
    client, pid, loud, quiet, s = cut
    _lights(client, pid, (0, {loud: 1.0, quiet: 2.0}), (50, {}))
    _put(client, pid, section_t=20, grade={"exposure": 0.4})
    v = _put(client, pid, cut_t=5, grade={"exposure": 0.8})
    owner = {"r-loud": 1.0, "r-quiet": 2.0}
    drawn = _looks_drawn(client, pid)
    p, folder, edit, a = _sequence(client, pid)
    recs = [i.rec_id for i in full_set_sequence(p, edit.shots, a, p.export_settings).video[0]]
    assert drawn[0][1] == [1.0, 0.4, 0.8]
    ends = [t for t, *_ in drawn[1:]] + [drawn[-1][0] + 1]
    for (t, exposures, _), end, rec in zip(drawn[1:], ends[1:], recs[1:], strict=False):
        mid = (t + end) / 2
        assert exposures == ([owner[rec]] if mid < 50 else []) + ([0.4] if mid < 45 else []), t
    # the app draws the same: the light and the sections where they cross
    spans = v["grade"]["spans"]
    assert [(x["start"], x["end"]) for x in spans] == [(-1e6, 0), (0, 45), (45, 50), (50, 1e6)]
    want = [[1.0], [1.0, 0.4], [1.0], []]
    for x, exposures in zip(spans, want, strict=True):
        _, got = _table(client, pid, "r-loud", x["recs"]["r-loud"]["original"]) if exposures else (0, grade.grid(65))
        assert np.abs(got - grade.values(grade.Look(grades=tuple(Grade(exposure=e) for e in exposures)), grade.grid(65))).max() < 0.002
    assert any("Where the light changes" in n for n in editor_notes(p, folder, edit.shots))


def test_a_light_changes_what_an_export_and_a_clip_picture_are_made_of(cut):
    client, pid, loud, *_ = cut
    p, folder, *_ = _sequence(client, pid)
    before = grade.saved_state(p)
    _lights(client, pid, (0, {}), (50, {}))
    assert grade.saved_state(_sequence(client, pid)[0]) == before  # nothing to draw
    _lights(client, pid, (0, {loud: 1.0}), (50, {}))
    assert grade.saved_state(_sequence(client, pid)[0]) != before


def test_a_control_being_moved_is_drawn_in_the_light_at_the_playhead(cut):
    client, pid, loud, *_ = cut
    _lights(client, pid, (0, {loud: 1.0}), (50, {}))
    ask = {"rec_id": "r-loud", "of": "original", "camera_id": loud, "grade": {"exposure": 0.3}}
    early, late = (client.post(f"{_base(pid)}/draft", json=ask | {"t": t}).content for t in (5, 100))
    assert early != late
    assert client.get(f"{_base(pid)}/frame", params={"camera_id": loud}).status_code in (200, 404)
    assert client.get(f"{_base(pid)}/frame", params={"section_t": 20}).status_code in (200, 404)


def test_putting_a_cameras_light_back_or_off_takes_the_lights_layer_with_it(cut):
    client, pid, loud, *_ = cut
    _put(client, pid, camera_id=loud, grade={"exposure": 0.5})
    _lights(client, pid, (0, {loud: 1.0}), (50, {}))
    first = lambda: _looks_drawn(client, pid)[0][1]  # noqa: E731
    assert first() == [0.5, 1.0]
    _put(client, pid, camera_id=loud, grade={"exposure": 0.5, "off": ["light"]})
    assert first() == []
    _put(client, pid, camera_id=loud, grade={"exposure": 0.5})
    assert first() == [0.5, 1.0]
    v = _put(client, pid, camera_id=loud, grade={})  # Reset every tool
    assert first() == [] and v["grade"]["unlit"] == [loud]
    assert "lights" not in grade.saved_state(_sequence(client, pid)[0]).get("grade", {})
    _put(client, pid, camera_id=loud, grade={"exposure": 0.2})  # and it stays off for what is set after
    assert first() == [0.2]
    v = _put(client, pid, camera_id=loud, grade={"exposure": 0.5}, lights=True)  # undo
    assert first() == [0.5, 1.0] and v["grade"]["unlit"] == []


def test_the_lights_are_drawn_on_a_camera_auto_grade_left_plain(cut):
    client, pid, loud, *_ = cut
    _lights(client, pid, (0, {loud: 1.0}), (50, {}))
    assert _looks_drawn(client, pid)[0][1] == [1.0]
    _put(client, pid, camera_id=loud, grade={"wheels": {"shadows": {"x": 0.1, "y": 0, "level": 0}}})
    assert _looks_drawn(client, pid)[0][1] == [0, 1.0]


def test_a_control_moved_on_another_camera_has_nothing_of_the_cut_under_the_playhead(cut):
    client, pid, loud, quiet, _ = cut
    ask = {"rec_id": "r-quiet", "of": "original", "camera_id": quiet, "grade": {"exposure": 0.3}, "t": 5}
    was = client.post(f"{_base(pid)}/draft", json=ask).content
    _put(client, pid, cut_t=5, grade={"exposure": 1}, look={"name": "warm", "strength": 100})
    assert client.post(f"{_base(pid)}/draft", json=ask).content == was
    mine = ask | {"rec_id": "r-loud", "camera_id": loud}
    assert client.post(f"{_base(pid)}/draft", json=mine).content != was


def test_a_clips_cut_is_in_the_light_the_graded_cut_is_in(cut):
    """The clip starts late in the set's cut, past the light's change; the cut as a whole is before it."""
    client, pid, loud, *_ = cut
    _lights(client, pid, (0, {loud: 1.0}), (9, {}))
    _put(client, pid, cut_t=5, grade={"contrast": 10})
    p, _, edit, a = _sequence(client, pid)
    item = N(rec_id="r-loud", start=0, colour=None)
    clip = [edit.shots[0].model_copy(update={"start": 10.0, "end": 14.0, "grade": None})]
    apply_cuts(N(frame=lambda t: int(t * 30)), p, clip, [item], a.parts, edit.shots)
    assert [g.exposure for g in item.colour.grades] == [1.0, 0]


def _colour_file(client, pid, tmp_path):
    return client.post(f"{_base(pid)}/files", json={"paths": [str(_file(tmp_path / "in"))]}).json()["files"][0]["id"]


def test_a_colour_file_only_a_cut_uses_counts_and_is_named_when_its_copy_is_gone(cut, tmp_path):
    client, pid, *_ = cut
    fid = _colour_file(client, pid, tmp_path)
    _put(client, pid, cut_t=5, grade={}, look={"name": "file", "file": fid, "strength": 100})
    es = EditService(client.app.state.services)

    def made_of():
        p, folder, edit, a = _sequence(client, pid)
        q = grade.as_drawn(p, folder)
        return export_api.export_fingerprint(q, edit.shots, a), clips_api._colour(es, pid, p)

    was = made_of()
    client.app.state.services.mutate(pid, lambda p: setattr(p.colour_files[0], "made_for", "film" if p.colour_files[0].made_for != "film" else "normal"))
    now = made_of()
    assert now[0] != was[0] and now[1] != was[1]
    p, folder, edit, _ = _sequence(client, pid)
    assert files_gone(p, folder, edit.shots) == []
    for f in (folder / "colour").iterdir():
        f.unlink()
    gone = made_of()
    assert gone[0] != now[0] and gone[1] != now[1]
    assert "Night film is missing" in files_gone(p, folder, edit.shots)[0] and "Night film is missing" in " ".join(editor_notes(p, folder, edit.shots))


def test_a_held_frame_is_drawn_plain_where_the_preview_is(cut, monkeypatch):
    from boothsync.api import media as media_api

    client, pid, loud, *_ = cut
    _put(client, pid, camera_id=loud, grade={"exposure": 1})
    seen = []
    monkeypatch.setattr(media_api, "key", lambda look: seen.append(look) or "k")
    client.get(f"/api/projects/{pid}/proxies/r-loud/still", params={"t": 1, "v": "as-is"})
    assert seen == []
