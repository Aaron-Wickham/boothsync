from datetime import datetime

from boothsync.analysis.effective import EffectiveAnalysis, EffectiveSong
from boothsync.export.chapters import chapter_list, fmt_time
from boothsync.export.common import Builder, music_markers
from boothsync.export.full_set import effective, limits
from boothsync.project.models import Camera, ExportSettings, Fps, MediaInfo, Project, ProjectSettings, Recording, SyncResult

FEW = "YouTube needs at least 3 chapters to show them. Split the set into songs on the song map (Drops step) first."


def _media(name, dur, fps):
    return MediaInfo(
        path=f"/v/{name}", duration_s=dur, width=3840, height=2160, fps=fps, video_codec="h264",
        bit_depth=8, aspect_label="16:9", color_profile="standard", color_confidence=1.0, has_audio=True,
        audio_sample_rate=48000, creation_time=None, camera_model=None, is_gopro=False, variable_fps=False,
    )


def _project(num=25, den=1, dur=2000.0):
    fps = Fps(num=num, den=den)
    m = _media("a.mp4", dur, fps)
    rec = Recording(id="r1", files=[m.path], media=[m], duration_s=dur)
    return Project(
        id="p", name="Set", created_at=datetime(2026, 1, 1),
        cameras=[Camera(id="c1", label="GOPRO 1", recordings=[rec])],
        sync={"r1": SyncResult(offset_s=0.0, drift_ppm=0.0, confidence=0.9, status="ok")},
        master_audio=_media("master.wav", dur, fps),
        settings=ProjectSettings(width=3840, height=2160, fps=fps),
    )


def _analysis(starts, span=(100.0, 400.0), names=None):
    names = names or {}
    songs = [
        EffectiveSong(id=f"s{i}", start=t, end=t + 1, bpm=120.0, name=names.get(i))
        for i, t in enumerate(starts, start=1)
    ]
    return EffectiveAnalysis.model_construct(music_span=span, songs=songs, parts=[], drops=[])


def _run(p, a, settings=None):
    settings = settings or ExportSettings()
    return chapter_list(p, a, settings)


S = 85.0  # music 100 minus the default 15 s lead


def test_first_chapter_is_0_00_and_times_count_from_start():
    p = _project(30000, 1001)
    fps = 30000 / 1001
    starts = [100.0, 100.0 + 292.4, 100.0 + 571.0]
    c = _run(p, _analysis(starts, span=(100.0, 900.0)))
    exp = ["0:00"] + [fmt_time(int(round((t - S) * fps) / fps // 1), False) for t in starts[1:]]
    assert [ln.time for ln in c.lines] == exp
    assert c.lines[1].time == "5:07"  # 307.4 s after start
    assert [ln.title for ln in c.lines] == ["Song 1", "Song 2", "Song 3"]
    assert c.ok and c.notes == []
    assert c.lines[0].frame == 0 and c.lines[0].seconds == 0


def test_named_song_uses_its_name_and_markers_agree():
    p = _project()
    a = _analysis([100.0, 200.0, 300.0], names={2: "Closer"})
    c = _run(p, a)
    assert [ln.title for ln in c.lines] == ["Song 1", "Closer", "Song 3"]
    assert [ln.named for ln in c.lines] == [False, True, False]
    settings = ExportSettings()
    eff = effective(settings, limits(p, settings, a.music_span), a.music_span)
    b = Builder(p, p.settings.fps, eff.start)
    marks = [m for m in music_markers(b, a, b.frame(eff.end), songs=True) if m.name in {ln.title for ln in c.lines}]
    assert [m.name for m in marks] == [ln.title for ln in c.lines]
    for m, ln in list(zip(marks, c.lines))[1:]:
        assert m.frame == ln.frame


def test_fewer_than_three_not_ok_with_note():
    c = _run(_project(), _analysis([100.0]))
    assert [ln.time + " " + ln.title for ln in c.lines] == ["0:00 Song 1"]
    assert c.ok is False
    assert c.notes == [FEW]


def test_short_song_folds_into_previous():
    c = _run(_project(), _analysis([100.0, 200.0, 300.0, 308.0]))
    assert [ln.title for ln in c.lines] == ["Song 1", "Song 2", "Song 4"]
    assert c.notes == ["“Song 3” is under 10 s, so it's part of “Song 2” here."]
    assert c.ok


def test_short_first_song_folds_forward():
    c = _run(_project(), _analysis([85.0, 91.0, 200.0, 300.0]))
    assert c.lines[0].time == "0:00" and c.lines[0].title == "Song 2"
    assert [ln.title for ln in c.lines] == ["Song 2", "Song 3", "Song 4"]
    assert c.notes == ["“Song 1” is under 10 s, so it's part of “Song 2” here."]


def test_start_after_first_song_start():
    c = _run(_project(), _analysis([80.0, 200.0, 300.0]))
    assert c.lines[0].frame == 0 and c.lines[0].time == "0:00" and c.lines[0].title == "Song 1"
    assert all(ln.frame >= 0 for ln in c.lines)


def test_past_an_hour():
    p = _project(dur=6000.0)
    c = _run(p, _analysis([100.0, 85.0 + 3599, 85.0 + 3723], span=(100.0, 4000.0)))
    assert [ln.time for ln in c.lines] == ["0:00", "59:59", "1:02:03"]
    assert c.text.splitlines()[2] == "1:02:03 Song 3"


def test_25_fps_real_seconds():
    c = _run(_project(), _analysis([100.0, 185.0, 300.0]))
    assert [ln.seconds for ln in c.lines] == [0, 100, 215]
    assert c.lines[1].time == "1:40"


def test_text_has_one_line_each_and_trailing_newline():
    c = _run(_project(), _analysis([100.0, 200.0, 300.0]))
    assert c.text == "0:00 Song 1\n1:55 Song 2\n3:35 Song 3\n"
    assert len(c.text.splitlines()) == len(c.lines)


def test_short_last_song_folds_into_previous():
    # the video ends at 415 (music end 400 + the 15 s tail): a song starting at 410 has 5 s left
    c = _run(_project(), _analysis([100.0, 200.0, 300.0, 410.0]))
    assert [ln.title for ln in c.lines] == ["Song 1", "Song 2", "Song 3"]
    assert c.notes == ["“Song 4” is under 10 s, so it's part of “Song 3” here."]


def test_song_at_or_after_the_end_is_left_out():
    # music ends at 400, plus the default 15 s tail: the video ends at 415
    c = _run(_project(), _analysis([100.0, 200.0, 300.0, 420.0, 500.0]))
    assert [ln.title for ln in c.lines] == ["Song 1", "Song 2", "Song 3"]
    assert c.notes == []


def test_song_index_is_zero_based_in_the_effective_songs():
    c = _run(_project(), _analysis([100.0, 200.0, 300.0]))
    assert [ln.song_index for ln in c.lines] == [0, 1, 2]


def test_folded_songs_keep_their_original_indexes():
    c = _run(_project(), _analysis([100.0, 200.0, 300.0, 308.0]))
    assert [ln.title for ln in c.lines] == ["Song 1", "Song 2", "Song 4"]
    assert [ln.song_index for ln in c.lines] == [0, 1, 3]
    c = _run(_project(), _analysis([85.0, 91.0, 200.0, 300.0]))
    assert [ln.song_index for ln in c.lines] == [1, 2, 3]


def test_several_songs_before_start_only_the_last_is_0_00():
    # Start is 85: songs at 50 and 70 are not in the video; the one at 80 is the 0:00 chapter
    c = _run(_project(), _analysis([50.0, 70.0, 80.0, 200.0, 300.0]), ExportSettings(lead_s=15))
    assert [ln.title for ln in c.lines] == ["Song 3", "Song 4", "Song 5"]
    assert [ln.song_index for ln in c.lines] == [2, 3, 4]
    assert c.lines[0].time == "0:00"
    assert c.notes == []
