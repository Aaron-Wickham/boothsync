"""What a project says about the event it is, or the event it came from (boothsync.project.models)."""
from __future__ import annotations

from datetime import datetime, timezone

from boothsync.project.models import Event, EventSet, FromEvent, Project


def _project(**more) -> Project:
    return Project(id="p1", name="Night", created_at=datetime.now(timezone.utc), **more)


def test_an_ordinary_project_says_nothing_about_events():
    assert not {"event", "from_event", "one_set"} & set(_project().model_dump(mode="json"))


def test_an_event_and_a_set_read_back_as_they_were():
    night = _project(event=Event(sets=[EventSet(id="s1", name="Browny", start=240.0, end=4320.0, cameras={"c4": False}, project_id="p2")]))
    one = _project(from_event=FromEvent(event_id="p1", event_name="Night", set_id="s1", order=0, zero_s=300.0, end_s=4380.0), one_set=True)
    for p in (night, one):
        assert Project.model_validate_json(p.model_dump_json()) == p


def test_a_set_that_is_not_ready_yet_can_be_saved():
    s = EventSet(id="s1", name="", start=10.0, end=12.0)
    assert Event(sets=[s]).sets[0].name == ""
