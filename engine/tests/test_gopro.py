from __future__ import annotations

from datetime import datetime, timezone
from hashlib import sha1
from pathlib import Path

from setcut.media.gopro import (
    GoProName,
    collect_media_files,
    group_recordings,
    parse_gopro_name,
)
from setcut.project.models import Fps, MediaInfo


def info(path: Path, duration: float = 10.0, created: datetime | None = None) -> MediaInfo:
    return MediaInfo(
        path=str(path), duration_s=duration, width=3840, height=2160,
        fps=Fps(num=30, den=1), video_codec="hevc", bit_depth=10,
        aspect_label="16:9", color_profile="standard", color_confidence=1.0,
        has_audio=True, audio_sample_rate=48000, creation_time=created,
        camera_model=None, is_gopro=True, variable_fps=False,
    )


def infos(*paths: Path, **kw) -> dict[Path, MediaInfo]:
    return {p: info(p, **kw) for p in paths}


def test_parse_names():
    assert parse_gopro_name("GX010042.MP4") == GoProName("GX", 1, 42)
    assert parse_gopro_name("gh020007.mp4") == GoProName("GH", 2, 7)
    assert parse_gopro_name("GL010042.LRV") is None
    assert parse_gopro_name("clip.mp4") is None


def test_chapters_chained_in_order(tmp_path):
    a, b = tmp_path / "GX020042.MP4", tmp_path / "GX010042.MP4"
    recs = group_recordings([a, b], infos(a, b))
    assert len(recs) == 1
    assert recs[0].files == [str(b), str(a)]
    assert [m.path for m in recs[0].media] == [str(b), str(a)]
    assert recs[0].duration_s == 20.0
    assert recs[0].warnings == []
    assert recs[0].id == sha1(str(b.resolve()).encode()).hexdigest()[:12]


def test_two_recordings_separate(tmp_path):
    a, b = tmp_path / "GX010042.MP4", tmp_path / "GX010043.MP4"
    recs = group_recordings([a, b], infos(a, b))
    assert [r.files for r in recs] == [[str(a)], [str(b)]]
    assert recs[0].id != recs[1].id


def test_sidecars_and_appledouble_ignored(tmp_path):
    for n in ["GX010042.MP4", "GL010042.LRV", "GX010042.THM", "._GX010042.MP4", ".DS_Store"]:
        (tmp_path / n).write_bytes(b"x")
    assert collect_media_files([tmp_path]) == [tmp_path / "GX010042.MP4"]


def test_collect_folders_non_recursive_and_files(tmp_path):
    (tmp_path / "GOPRO 1").mkdir()
    (tmp_path / "GOPRO 1" / "GX010021.MP4").write_bytes(b"x")
    (tmp_path / "GOPRO 2").mkdir()
    (tmp_path / "GOPRO 2" / "GX010023.MP4").write_bytes(b"x")
    (tmp_path / ".DS_Store").write_bytes(b"x")
    (tmp_path / "notes.txt").write_bytes(b"x")
    (tmp_path / "GOPRO 1" / "sub").mkdir()
    (tmp_path / "GOPRO 1" / "sub" / "GX010099.MP4").write_bytes(b"x")
    got = collect_media_files([tmp_path / "GOPRO 1", tmp_path / "GOPRO 2", tmp_path])
    assert got == [tmp_path / "GOPRO 1" / "GX010021.MP4", tmp_path / "GOPRO 2" / "GX010023.MP4"]


def test_missing_middle_chapter_splits_with_warning(tmp_path):
    a, b = tmp_path / "GX010042.MP4", tmp_path / "GX030042.MP4"
    recs = group_recordings([a, b], infos(a, b))
    assert len(recs) == 2
    expected = "Chapter 2 missing between GX010042.MP4 and GX030042.MP4"
    for r in recs:
        assert expected in r.warnings
    assert recs[0].id != recs[1].id
    assert recs[0].files == [str(a)] and recs[1].files == [str(b)]


def test_non_gopro_ordered_by_creation_time(tmp_path):
    a, b, c = tmp_path / "a.mp4", tmp_path / "b.mp4", tmp_path / "c.mp4"
    t = lambda h: datetime(2026, 1, 1, h, tzinfo=timezone.utc)  # noqa: E731
    m = {a: info(a, created=t(12)), b: info(b, created=t(9)), c: info(c, created=t(9))}
    recs = group_recordings([a, b, c], m)
    assert [r.files[0] for r in recs] == [str(b), str(c), str(a)]


def test_same_name_in_different_folders_not_merged(tmp_path):
    a = tmp_path / "GOPRO 1" / "GX010042.MP4"
    b = tmp_path / "GOPRO 2" / "GX010042.MP4"
    recs = group_recordings([a, b], infos(a, b))
    assert len(recs) == 2
    assert [r.files for r in recs] == [[str(a)], [str(b)]]
    assert recs[0].id != recs[1].id
    assert all(r.warnings == [] for r in recs)


def test_duplicate_chapter_in_same_folder_ignored_with_warning(tmp_path):
    a = tmp_path / "GX010042.MP4"
    b = tmp_path / "gx010042.mp4"
    recs = group_recordings([a, b], infos(a, b))
    assert len(recs) == 1
    assert len(recs[0].files) == 1
    assert any(w.startswith("Duplicate chapter 1 ignored") for w in recs[0].warnings)
