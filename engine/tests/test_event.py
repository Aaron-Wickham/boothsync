"""Which cameras a set of an event gets, and which piece of the music (boothsync.event)."""
from __future__ import annotations

from datetime import datetime, timezone

import pytest

from boothsync.event import cameras_on, filmed_s, not_ready, piece
from boothsync.project.models import Camera, EventSet, MediaInfo, Project, Recording, SyncResult

MIN = 60.0
NIGHT_S = 272 * MIN


def media(path: str, seconds: float, **more) -> MediaInfo:
    return MediaInfo(**({"path": path, "duration_s": seconds, "width": 0, "height": 0, "fps": None, "video_codec": None, "bit_depth": None,
                         "aspect_label": "", "color_profile": "unknown", "color_confidence": 1.0, "has_audio": True, "audio_sample_rate": 48000,
                         "creation_time": None, "camera_model": None, "is_gopro": False, "variable_fps": False} | more))


def night(**cams: list[tuple[float, float]]) -> Project:
    """A project whose cameras recorded the given stretches of the music (s)."""
    p = Project(id="ev", name="Night", created_at=datetime.now(timezone.utc), master_audio=media("/none/night.wav", NIGHT_S))
    for name, stretches in cams.items():
        cam = Camera(id=name, label=name)
        for i, (a, b) in enumerate(stretches):
            rid = f"{name}{i}"
            cam.recordings.append(Recording(id=rid, files=[f"/none/{rid}.mp4"], media=[media(f"/none/{rid}.mp4", b - a)], duration_s=b - a))
            p.sync[rid] = SyncResult(offset_s=a, drift_ppm=0.0, confidence=0.9, status="ok")
        p.cameras.append(cam)
    return p


FIRST = EventSet(id="s1", name="Browny", start=4 * MIN, end=72 * MIN)


@pytest.fixture
def four() -> Project:
    return night(a=[(0, NIGHT_S)], b=[(0, 55 * MIN), (68 * MIN, NIGHT_S)], c=[(MIN, NIGHT_S)], d=[(69 * MIN, NIGHT_S)])


def test_the_first_set_gets_the_three_cameras_that_filmed_it(four):
    assert cameras_on(four, FIRST) == ["a", "b", "c"]  # d filmed 3 of its 68 minutes
    assert filmed_s(four, four.cameras[1], FIRST.start, FIRST.end) == pytest.approx(55 * MIN)  # stopped for a while, and still on
    assert cameras_on(four, EventSet(id="s2", name="Marisol", start=70 * MIN, end=138 * MIN)) == ["a", "b", "c", "d"]


def test_the_users_switch_wins_except_on_a_camera_that_filmed_nothing(four):
    assert cameras_on(four, FIRST.model_copy(update={"cameras": {"a": False, "d": True}})) == ["b", "c", "d"]
    early = EventSet(id="s0", name="Doors", start=0, end=30 * MIN, cameras={"d": True})
    assert "d" not in cameras_on(four, early)


def test_two_recordings_at_once_count_once():
    p = night(a=[(0, 600), (300, 900)])
    assert filmed_s(p, p.cameras[0], 0, 1200) == pytest.approx(900)


def test_a_recording_that_is_not_lined_up_filmed_nothing_yet(four):
    four.sync["a0"] = four.sync["a0"].model_copy(update={"status": "manual_required"})
    assert "a" not in cameras_on(four, FIRST)


def test_what_a_set_still_needs(four):
    assert not_ready(four, FIRST) is None
    assert not_ready(four, FIRST.model_copy(update={"name": "  "})) == "Name this set"
    assert not_ready(four, FIRST.model_copy(update={"end": FIRST.start + 9.9})) == "Make it at least 10 seconds"
    assert not_ready(four, FIRST.model_copy(update={"end": NIGHT_S + 5})) == "Keep it inside the music"
    assert not_ready(four, FIRST.model_copy(update={"cameras": dict.fromkeys("abcd", False)})) == "Turn on a camera"


def test_the_piece_has_five_spare_minutes_where_there_is_music(four):
    assert piece(four, FIRST) == (0.0, 77 * MIN)
    assert piece(four, EventSet(id="s2", name="x", start=70 * MIN, end=138 * MIN)) == (65 * MIN, 143 * MIN)
    assert piece(four, EventSet(id="s4", name="x", start=200 * MIN, end=270 * MIN)) == (195 * MIN, NIGHT_S)
