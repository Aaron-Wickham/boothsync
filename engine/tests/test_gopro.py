from __future__ import annotations

from datetime import datetime, timezone
from hashlib import sha1
from pathlib import Path

from boothsync.media.gopro import (
    GoProName,
    collect_media_files,
    group_recordings,
    parse_gopro_name,
)
from boothsync.project.models import Fps, MediaInfo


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


def test_parse_gs_legacy_and_case():
    assert parse_gopro_name("GS010005.MP4") == GoProName("GS", 1, 5)
    assert parse_gopro_name("gx010024.mp4") == GoProName("GX", 1, 24)
    assert parse_gopro_name("GOPR0024.MP4") == GoProName("GOPR", 1, 24)
    assert parse_gopro_name("GP010024.MP4") == GoProName("GOPR", 2, 24)
    assert parse_gopro_name("gp020024.mp4") == GoProName("GOPR", 3, 24)
    assert parse_gopro_name("GS010005.360") is None
    for n in ["IMG_1234.MOV", "DJI_0001.MP4", "C0001.MP4", "MVI_0042.MOV"]:
        assert parse_gopro_name(n) is None


def test_legacy_chain_is_one_recording(tmp_path):
    fs = [tmp_path / n for n in ["GP020024.MP4", "GOPR0024.MP4", "GP010024.MP4"]]
    recs = group_recordings(fs, infos(*fs))
    assert len(recs) == 1
    assert recs[0].files == [str(tmp_path / n) for n in ["GOPR0024.MP4", "GP010024.MP4", "GP020024.MP4"]]
    assert recs[0].warnings == []


def test_mixed_case_modern_name_groups(tmp_path):
    a, b = tmp_path / "gx010024.mp4", tmp_path / "GX020024.MP4"
    recs = group_recordings([a, b], infos(a, b))
    assert len(recs) == 1 and recs[0].files == [str(a), str(b)]


def test_gs_mp4_is_parsed_and_grouped(tmp_path):
    a, b = tmp_path / "GS010005.MP4", tmp_path / "GS020005.MP4"
    recs = group_recordings([a, b], infos(a, b))
    assert len(recs) == 1


def test_collect_accepts_more_extensions_and_ignores_hidden(tmp_path):
    names = ["a.MTS", "b.m2ts", "c.AVI", "d.mkv", "e.M4V", "f.MOV", "g.lrv", "h.THM", ".hidden.mp4", "GS010005.360"]
    for n in names:
        (tmp_path / n).write_bytes(b"x")
    got = [p.name for p in collect_media_files([tmp_path])]
    assert got == ["a.MTS", "b.m2ts", "c.AVI", "d.mkv", "e.M4V", "f.MOV"]


def test_collect_natural_order(tmp_path):
    for n in ["clip10.mov", "clip2.mov", "Clip1.mov"]:
        (tmp_path / n).write_bytes(b"x")
    assert [p.name for p in collect_media_files([tmp_path])] == ["Clip1.mov", "clip2.mov", "clip10.mov"]


def test_natural_order_when_creation_missing(tmp_path):
    a, b = tmp_path / "clip10.mov", tmp_path / "clip2.mov"
    recs = group_recordings([a, b], infos(a, b))
    assert [r.files[0] for r in recs] == [str(b), str(a)]


def test_missing_creation_time_sorts_last(tmp_path):
    a, b = tmp_path / "a.mov", tmp_path / "b.mov"
    m = {a: info(a), b: info(b, created=datetime(2026, 1, 1, tzinfo=timezone.utc))}
    recs = group_recordings([a, b], m)
    assert [r.files[0] for r in recs] == [str(b), str(a)]


def test_non_gopro_names_are_single_recordings(tmp_path):
    fs = [tmp_path / n for n in ["IMG_1234.MOV", "DJI_0001.MP4", "C0001.MP4", "MVI_0042.MOV"]]
    recs = group_recordings(fs, infos(*fs))
    assert len(recs) == 4 and all(len(r.files) == 1 for r in recs)


def test_same_name_on_two_cards_one_camera_is_two_recordings(tmp_path):
    a = tmp_path / "Card A" / "GX010001.MP4"
    b = tmp_path / "Card B" / "GX010001.MP4"
    recs = group_recordings([a, b], infos(a, b))
    assert len(recs) == 2
    assert recs[0].id != recs[1].id
    assert [r.files for r in recs] == [[str(a)], [str(b)]]


def test_two_cameras_same_names_distinct_ids(tmp_path):
    c1 = [tmp_path / "GOPRO 1" / "GX010024.MP4"]
    c2 = [tmp_path / "GOPRO 2" / "GX010024.MP4"]
    r1 = group_recordings(c1, infos(*c1))
    r2 = group_recordings(c2, infos(*c2))
    assert r1[0].id != r2[0].id


def test_natural_key_survives_unicode_digits():
    from boothsync.media.gopro import natural_key

    natural_key("clip².mov")  # superscript two: isdigit() but not int()-able
    natural_key("clip٣.mov")
    assert natural_key("a2") < natural_key("a10")


def test_collect_card_root_and_dcim_descend(tmp_path):
    for sub, name in [("100GOPRO", "GX010001.MP4"), ("101GOPRO", "GX010002.MP4")]:
        (tmp_path / "DCIM" / sub).mkdir(parents=True, exist_ok=True)
        (tmp_path / "DCIM" / sub / name).write_bytes(b"x")
    (tmp_path / "DCIM" / "100GOPRO" / "deep").mkdir()
    (tmp_path / "DCIM" / "100GOPRO" / "deep" / "GX010099.MP4").write_bytes(b"x")
    want = [tmp_path / "DCIM" / "100GOPRO" / "GX010001.MP4", tmp_path / "DCIM" / "101GOPRO" / "GX010002.MP4"]
    assert collect_media_files([tmp_path]) == want
    assert collect_media_files([tmp_path / "DCIM"]) == want
    assert collect_media_files([tmp_path / "DCIM" / "100GOPRO"]) == want[:1]
