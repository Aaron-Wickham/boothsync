"""The recipe: one description of an export, its presets, and what it comes to."""
import pytest

from boothsync.export.recipe import PRESETS, default_recipe, encoder_args, limits, options, preset, resolve, sound_args
from boothsync.project.models import ExportSettings, Fps, Project, Recipe

SET, CLIP = (3840, 2160), (1080, 1920)
P30, P60 = Fps(num=30000, den=1001), Fps(num=60000, den=1001)


def spec(frame=SET, fps=P30, seconds=600.0, **kw):
    return resolve(Recipe(**kw), frame, fps, seconds)


@pytest.mark.parametrize("pid, frame, size, codec, slow, fast, kbps", [
    ("youtube-4k", SET, (3840, 2160), "h264", (45, 68), (68, 100), 320),
    ("youtube-1440p", SET, (2560, 1440), "h264", (24, 36), (36, 54), 320),
    ("youtube-1080p", SET, (1920, 1080), "h264", (16, 24), (24, 36), 320),
    ("youtube-shorts", CLIP, (1080, 1920), "h264", (16, 24), (24, 36), 320),
    ("instagram-reels", CLIP, (1080, 1920), "h264", (12, 20), (16, 24), 128),
    ("tiktok", CLIP, (1080, 1920), "h264", (12, 20), (16, 24), 256),
    ("facebook", SET, (1920, 1080), "h264", (12, 20), (16, 24), 256),
    ("x", SET, (1920, 1080), "h264", (10, 20), (10, 20), 128),
    ("vimeo", SET, (3840, 2160), "hevc", (50, None), (60, None), 320),
    ("client-review", SET, (1280, 720), "h264", (5, 8), (7, 11), 192),
])
def test_a_preset_comes_to_what_the_design_says(pid, frame, size, codec, slow, fast, kbps):
    r = preset(pid).recipe
    for fps, (mbps, most) in ((P30, slow), (P60, fast)):
        s = resolve(r, frame, fps, 600)
        assert ((s.w, s.h), s.codec, s.mbps, s.max_mbps, s.aac_kbps) == (size, codec, mbps, most, kbps)


@pytest.mark.parametrize("pid, grade", [("prores-master", "hq"), ("prores-small", "lt")])
def test_the_prores_presets_keep_the_projects_size(pid, grade):
    s = resolve(preset(pid).recipe, SET, P30, 600)
    assert (s.w, s.h, s.prores, s.sound, s.suffix, s.max_mbps) == (3840, 2160, grade, "pcm24", ".mov", None)


def test_every_preset_says_where_its_numbers_are_from():
    assert all(p.checked for p in PRESETS)
    assert len({p.id for p in PRESETS}) == len(PRESETS) == 12


@pytest.mark.parametrize("size, wide, tall", [
    ("4320", (7680, 4320), (4320, 7680)), ("2160", (3840, 2160), (2160, 3840)), ("1440", (2560, 1440), (1440, 2560)),
    ("1080", (1920, 1080), (1080, 1920)), ("720", (1280, 720), (720, 1280)), ("480", (854, 480), (480, 854)), ("project", SET, CLIP)])
def test_a_size_is_the_short_side(size, wide, tall):
    assert [(s.w, s.h) for s in (spec(size=size), spec(CLIP, size=size))] == [wide, tall]


def test_a_typed_size_is_made_even():
    s = spec(size="custom", width=1281, height=721)
    assert (s.w, s.h) == (1282, 722)


def test_a_bitrate_left_alone_follows_size_rate_and_format():
    assert spec(size="2160").mbps == 45 and spec(size="1080").mbps == 16 and spec(size="1440").mbps == 24
    assert spec(size="1080", fps=P60).mbps == 24
    assert spec(size="2160", codec="hevc").mbps < 45
    assert spec(size="1080").max_mbps == 24 and spec(size="2160", codec="hevc").max_mbps is None


def test_a_typed_bitrate_stands():
    assert (spec(mbps=30).mbps, spec(mbps=30).max_mbps) == (30, 45)
    assert spec(mbps=30, max_mbps=33).max_mbps == 33
    assert spec(mbps=30, max_mbps=10).max_mbps == 30  # never under the target
    assert spec(codec="hevc", mbps=30, max_mbps=33).max_mbps is None  # HEVC keeps none (round 1)


def test_a_file_size_sets_the_bitrate():
    s = spec(fit_gb=2, seconds=2559, size="720")
    assert 0.94 * 2e9 < s.bytes(2559) <= 2e9
    assert spec(fit_gb=0.01, seconds=2559).mbps >= 0.2


@pytest.mark.parametrize("old, mbps", [({}, 62), ({"render_quality": "small"}, 31), ({"render_quality": "best"}, 112),
                                      ({"render_size": "1080"}, 16), ({"render_codec": "hevc"}, 37)])
def test_an_older_project_keeps_what_it_exported(old, mbps):
    p = Project.model_validate({"id": "p", "name": "P", "created_at": "2026-01-01T00:00:00Z", "export_settings": {"lead_s": 9, **old}})
    s = resolve(p.export_settings.video, SET, P30, 600)
    assert (s.mbps, s.codec) == (mbps, old.get("render_codec", "h264"))
    assert s.aac_kbps == 320 and p.export_settings.lead_s == 9
    assert (s.w, s.h) == ((1920, 1080) if "render_size" in old else SET)


def test_an_older_projects_rate_goes_to_the_video_and_stays_for_the_editors():
    raw = {"id": "p", "name": "P", "created_at": "2026-01-01T00:00:00Z", "export_settings": {"fps": "24"}}
    ntsc = Project.model_validate(raw | {"settings": {"fps": {"num": 30000, "den": 1001}}})
    pal = Project.model_validate(raw | {"settings": {"fps": {"num": 25, "den": 1}}})
    assert (ntsc.export_settings.fps, ntsc.export_settings.video.fps, ntsc.clip_video.fps) == ("24", "23.976", "23.976")
    assert pal.export_settings.video.fps == "24"


def test_an_older_projects_clips_stay_vertical_h264():
    p = Project.model_validate({"id": "p", "name": "P", "created_at": "2026-01-01T00:00:00Z",
                                "export_settings": {"render_codec": "prores", "render_size": "2160"}})
    s = resolve(p.clip_video, CLIP, P30, 30)
    assert (s.w, s.h, s.codec, s.mbps) == (1080, 1920, "h264", 16)


def test_what_was_read_once_is_saved_as_a_recipe():
    p = Project.model_validate({"id": "p", "name": "P", "created_at": "2026-01-01T00:00:00Z", "export_settings": {"render_quality": "best"}})
    raw = p.model_dump(mode="json")
    assert not any(k.startswith("render_") for k in raw["export_settings"])
    assert Project.model_validate(raw) == p


def test_a_new_project_has_not_chosen_yet():
    p = Project.model_validate({"id": "p", "name": "P", "created_at": "2026-01-01T00:00:00Z"})
    assert p.export_settings.video is None and p.clip_video is None
    assert Project.model_validate(p.model_dump(mode="json")).export_settings.video is None
    assert ExportSettings().video is None


@pytest.mark.parametrize("tallest, pid", [(2160, "youtube-4k"), (2988, "youtube-4k"), (1440, "youtube-1440p"), (1080, "youtube-1080p"),
                                         (720, "youtube-1080p"), (None, "youtube-4k")])
def test_a_new_set_starts_on_the_youtube_size_a_camera_fills(tallest, pid):
    assert default_recipe("set", tallest).preset == pid
    assert default_recipe("clip", tallest).preset == "youtube-shorts"


def test_what_this_mac_cannot_make_is_off_with_a_reason():
    able = lambda codec, w, h, fps: not (codec == "h264" and max(w, h) > 4096)  # noqa: E731
    sizes = {o["id"]: o for o in options(Recipe(), SET, P30, [P30], able)["size"]}
    assert sizes["4320"]["off"] and "HEVC" in sizes["4320"]["off"]
    assert sizes["2160"]["off"] is None
    assert {o["id"]: o["off"] for o in options(Recipe(codec="hevc"), SET, P30, [P30], able)["size"]}["4320"] is None


def test_a_mac_without_a_video_encoder_has_nothing_switched_off_for_it():
    assert all(o["off"] is None for o in options(Recipe(), SET, P30, [P30], lambda *_: False)["size"])


def test_rates_no_camera_films_are_off():
    fps = {o["id"]: o["off"] for o in options(Recipe(), SET, P30, [P30], lambda *_: True)["fps"]}
    assert fps["60"] and fps["59.94"] and fps["48"] and fps["50"]
    assert all(fps[k] is None for k in ("source", "23.976", "24", "25", "29.97", "30"))


def test_a_level_too_low_for_the_size_is_off():
    lv = {o["id"]: o["off"] for o in options(Recipe(size="2160"), SET, P30, [P30], lambda *_: True)["level"]}
    assert lv["auto"] is None and lv["5.1"] is None and lv["4.1"]


def test_uncompressed_sound_makes_a_mov_whatever_was_picked():
    assert spec(sound="pcm24", container="mp4").suffix == ".mov"
    assert spec(container="mov").suffix == ".mov" and spec().suffix == ".mp4"
    assert spec(codec="prores", container="mp4").suffix == ".mov"


def _after(args, key):
    return args[args.index(key) + 1]


def test_every_video_setting_reaches_the_encoder():
    a = encoder_args(spec(mbps=12, max_mbps=14, profile="main", level="5.1", keyframe_s=2, b_frames=False, size="1080"), 30, False)[1]
    assert (_after(a, "-b:v"), _after(a, "-maxrate"), _after(a, "-profile:v"), _after(a, "-level"), _after(a, "-g"), _after(a, "-bf")) \
        == ("12000k", "14000k", "main", "5.1", "60", "0")
    assert "-level" not in encoder_args(spec(), 30, False)[1] and _after(encoder_args(spec(), 30, False)[1], "-bf") == "2"
    for grade, name in (("proxy", "proxy"), ("422", "standard"), ("xq", "xq")):
        assert _after(encoder_args(spec(codec="prores", prores=grade), 30, False)[1], "-profile:v") == name


def test_every_sound_setting_reaches_the_encoder():
    a = sound_args(spec(aac_kbps=128, hz=44100, mono=True))
    assert (_after(a, "-b:a"), _after(a, "-ar"), _after(a, "-ac")) == ("128k", "44100", "1")
    assert _after(sound_args(spec(sound="pcm16")), "-c:a") == "pcm_s16le"
    assert sound_args(spec(sound="none")) == ["-an"]


@pytest.mark.parametrize("pid, frame, seconds, words", [
    ("instagram-reels", CLIP, 30, None), ("instagram-reels", CLIP, 16 * 60, "15 min"), ("instagram-reels", CLIP, 2, "3 s"),
    ("instagram-reels", CLIP, 14 * 60, "300 MB"), ("tiktok", CLIP, 4 * 60, "3 min"), ("tiktok", CLIP, 11 * 60, "10 min"),
    ("x", SET, 141, "140 s"), ("x", SET, 100, None), ("facebook", SET, 2700, "4 GB"), ("youtube-4k", SET, 9000, None)])
def test_a_platforms_limits_are_said_before_the_export(pid, frame, seconds, words):
    said = limits(preset(pid), resolve(preset(pid).recipe, frame, P30, seconds), P30, seconds)
    assert (not said) if words is None else any(words in s for s in said), said


def test_prores_is_always_a_mov():
    """An MP4 can't hold ProRes: ffmpeg refuses it, at the end of the queue rather than when it was picked."""
    s = resolve(Recipe(codec="prores", container="mp4"), (1920, 1080), Fps(num=30, den=1), 10)
    assert (s.container, s.suffix) == ("mov", ".mov")


@pytest.mark.parametrize("level, fps, more, made", [("4.0", P30, {}, "4.0"), ("4.0", Fps(num=60, den=1), {}, "auto"), ("4.0", P30, {"mbps": 40}, "auto"), ("5.1", P30, {"size": "2160"}, "5.1"), ("4.0", P30, {"size": "2160"}, "auto")])
def test_a_level_that_no_longer_fits_is_left_to_the_encoder(level, fps, more, made):
    s = spec(fps=fps, **{"codec": "h264", "size": "1080", "level": level, **more})
    assert s.level == made


def test_a_bitrate_stays_under_what_ffmpeg_can_be_told():
    assert spec(codec="h264", size="1080", mbps=1500).max_mbps == 2000


def test_mostly_pal_footage_keeps_its_whole_rate():
    def media(num, den, s):
        return {"media": [{"fps": {"num": num, "den": den}, "duration_s": s}]}

    from boothsync.project.models import _recipes_from_before
    raw = {"export_settings": {"fps": "30"}, "cameras": [{"recordings": [media(25, 1, 3000), media(30000, 1001, 5)]}]}
    assert _recipes_from_before(raw)[0]["fps"] == "30"
    raw["cameras"][0]["recordings"][1]["media"][0]["duration_s"] = 4000
    assert _recipes_from_before(raw)[0]["fps"] == "29.97"
