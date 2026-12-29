"""Room sound from its own recorder (boothsync.room): reading its files, joining parts, the prepared sound,
and syncing it to the music."""
from __future__ import annotations

import struct
import subprocess
from datetime import datetime
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from conftest import make_camera, make_wav, noise_bursts
from boothsync import room as room_mod
from boothsync.media.audio_clip import clip_samples
from boothsync.media.ffmpeg import FFmpegError
from boothsync.media.probe import probe_file
from boothsync.project.models import Camera, MediaInfo, Project, Recording, RoomSound, SyncResult
from boothsync.room import (
    channel_choices, gain_for, join_parts, make_room_audio, new_room, read_room_file, room_files, sound_view, take_recording,
)
from boothsync.sync.service import sync_recording

SR = 48000


def quiet(_f, _m=""):
    pass


def write(path: Path, x: np.ndarray, sr: int = SR, subtype: str = "FLOAT") -> Path:
    path.parent.mkdir(parents=True, exist_ok=True)
    sf.write(str(path), x.astype(np.float32), sr, subtype=subtype, format="WAV")
    return path


def tone(hz: float, seconds: float, amp: float = 0.5) -> np.ndarray:
    return amp * np.sin(2 * np.pi * hz * np.arange(int(seconds * SR)) / SR)


def with_chunk(path: Path, name: bytes, body: bytes) -> Path:
    """`path` with a RIFF chunk added at its end, as recorders write their track names."""
    raw = bytearray(path.read_bytes())
    raw += name + struct.pack("<I", len(body)) + body + b"\0" * (len(body) % 2)
    raw[4:8] = struct.pack("<I", len(raw) - 8)
    path.write_bytes(bytes(raw))
    return path


def ixml(names: list[str]) -> bytes:
    tracks = "".join(f"<TRACK><CHANNEL_INDEX>{i}</CHANNEL_INDEX><INTERLEAVE_INDEX>{i}</INTERLEAVE_INDEX>"
                     f"<NAME>{n}</NAME></TRACK>" for i, n in enumerate(names, 1))
    return f"<BWFXML><TRACK_LIST>{tracks}</TRACK_LIST></BWFXML>".encode()


# -- reading files


def test_only_sound_files_are_room_sound_in_the_order_people_count(tmp_path):
    for n in ("b10.wav", "b2.WAV", "a.mp4", "notes.txt", ".hidden.wav", "x.flac", "y.aiff", "z.m4a", "w.bwf"):
        (tmp_path / n).write_bytes(b"x")
    assert [p.name for p in room_files([tmp_path])] == ["b2.WAV", "b10.wav", "w.bwf", "x.flac", "y.aiff", "z.m4a"]


@pytest.mark.parametrize("subtype,bits,is_float", [("PCM_16", 16, False), ("PCM_24", 24, False), ("FLOAT", 32, True)])
def test_a_file_says_what_it_is(tmp_path, subtype, bits, is_float):
    f = read_room_file(write(tmp_path / "r.wav", np.stack([tone(440, 1)] * 2, axis=1), subtype=subtype))
    m = f.info
    assert (m.audio_channels, m.audio_sample_rate, m.bit_depth, m.audio_float) == (2, SR, bits, is_float)
    assert (m.width, m.height, m.video_codec) == (0, 0, None)


@pytest.mark.parametrize("ext,args", [("mp3", []), ("m4a", ["-c:a", "aac"]), ("aiff", []), ("flac", [])])
def test_other_formats_are_read(tmp_path, ext, args):
    src = write(tmp_path / "r.wav", tone(440, 2), subtype="PCM_16")
    out = tmp_path / f"r.{ext}"
    subprocess.run(["ffmpeg", "-v", "error", "-i", str(src), *args, str(out)], check=True)
    assert read_room_file(out).info.duration_s == pytest.approx(2.0, abs=0.1)


def test_a_file_without_sound_is_refused(tmp_path):
    (tmp_path / "r.wav").write_bytes(b"not a wav at all")
    with pytest.raises(FFmpegError):
        read_room_file(tmp_path / "r.wav")


def test_channels_are_named_from_the_file(tmp_path):
    x = np.stack([tone(200 * (i + 1), 0.5) for i in range(6)], axis=1)
    plain = read_room_file(write(tmp_path / "plain.wav", x))
    assert [c.label for c in channel_choices(plain.tracks)] == ["Mics 1\u20132", "Mics 3\u20134", "Mics 5\u20136"]
    named = with_chunk(write(tmp_path / "zoom.wav", x), b"iXML", ixml(["TrL", "TrR", "Tr1", "Tr2", "Tr3", "Tr4"]))
    f = read_room_file(named)
    assert [(c.first, c.label) for c in channel_choices(f.tracks)] == [
        (0, "Stereo mix"), (2, "Mics 1\u20132"), (4, "Mics 3\u20134")]
    assert channel_choices(["", ""]) == [] and channel_choices([""]) == []
    assert [(c.first, c.count, c.label) for c in channel_choices(["", "", ""])] == [
        (0, 2, "Mics 1\u20132"), (2, 1, "Mic 3")]


# -- parts of one take


def test_parts_cut_at_the_size_limit_are_one_take(tmp_path, monkeypatch):
    one = write(tmp_path / "ZOOM0004_1.WAV", tone(440, 3))
    two = write(tmp_path / "ZOOM0004_2.WAV", tone(440, 1))
    files = [read_room_file(p) for p in (two, one)]
    assert len(join_parts(files)) == 2  # small files that happen to count on: two takes
    monkeypatch.setattr(room_mod, "SPLIT_SIZES", (one.stat().st_size,))
    (take,) = join_parts(files)
    assert [f.path for f in take] == [one, two]
    rec = take_recording(take)
    assert rec.files == [str(one), str(two)] and rec.duration_s == pytest.approx(4.0)


def test_parts_are_joined_by_the_files_own_clock(tmp_path):
    def part(name: str, seconds: float, at: float) -> Path:
        src = write(tmp_path / "src" / name, tone(300, seconds), subtype="PCM_24")
        out = tmp_path / name
        subprocess.run(["ffmpeg", "-v", "error", "-i", str(src), "-c", "copy", "-write_bext", "1",
                        "-metadata", f"time_reference={int(at * SR)}", str(out)], check=True)
        return out

    files = [read_room_file(p) for p in (part("a-001.wav", 4, 100), part("a-002.wav", 4, 104), part("a-003.wav", 4, 150))]
    takes = join_parts(files)
    assert [[f.path.name for f in t] for t in takes] == [["a-001.wav", "a-002.wav"], ["a-003.wav"]]


def test_files_of_another_kind_are_never_joined(tmp_path, monkeypatch):
    a = write(tmp_path / "R1.wav", tone(440, 2))
    b = write(tmp_path / "R2.wav", np.stack([tone(440, 1)] * 2, axis=1))
    monkeypatch.setattr(room_mod, "SPLIT_SIZES", (a.stat().st_size,))
    assert len(join_parts([read_room_file(a), read_room_file(b)])) == 2


# -- the prepared sound


def rms(x: np.ndarray) -> float:
    return float(np.sqrt(np.mean(np.square(x))))


@pytest.mark.parametrize("peak", [0.0005, 3.0])
def test_a_float_file_far_too_quiet_or_too_loud_is_brought_to_level(tmp_path, peak):
    src = write(tmp_path / "r.wav", tone(440, 2, peak))
    before = src.read_bytes()
    rec = take_recording([read_room_file(src)])
    path, gain = make_room_audio(rec, tmp_path / "p", quiet)
    assert path == tmp_path / "p" / "proxies" / f"{rec.id}.flac"
    x, sr = sf.read(str(path))
    assert sr == SR and np.abs(x).max() == pytest.approx(10 ** (-1 / 20), rel=0.01)
    assert gain == pytest.approx(-1 - 20 * np.log10(peak), abs=0.05)
    assert src.read_bytes() == before  # the recording itself is never changed


def test_a_file_with_a_good_level_keeps_it():
    assert gain_for(0.5) == 0.0 and gain_for(1.0) == 0.0 and gain_for(0.0) == 0.0 and gain_for(1e-6) == 0.0
    assert gain_for(1.5) < 0 < gain_for(0.05)


@pytest.mark.parametrize("bad", [np.inf, -np.inf, np.nan])
def test_one_broken_sample_does_not_decide_the_level(tmp_path, bad):
    x = tone(440, 2, 0.0005)
    x[1000] = bad
    rec = take_recording([read_room_file(write(tmp_path / "r.wav", x))])
    path, gain = make_room_audio(rec, tmp_path / "p", quiet)
    assert gain == pytest.approx(-1 - 20 * np.log10(0.0005), abs=0.05)
    side = path.with_name(path.name + ".json")  # one made before this was seen to is made again
    side.write_text(side.read_text().replace(str(gain), "-Infinity"))
    assert make_room_audio(rec, tmp_path / "p", quiet)[1] == gain
    assert gain_for(np.inf) == gain_for(np.nan) == 0.0


def test_the_picked_pair_and_joined_parts_are_what_plays(tmp_path):
    def four(seconds):
        return np.stack([tone(hz, seconds) for hz in (200, 400, 800, 1600)], axis=1)

    a, b = write(tmp_path / "a.wav", four(2)), write(tmp_path / "b.wav", four(1))
    rec = take_recording([read_room_file(a), read_room_file(b)])
    rec.audio_pair = 2
    path, _ = make_room_audio(rec, tmp_path, quiet)
    x, _ = sf.read(str(path))
    assert x.shape == (3 * SR, 2)
    for ch, hz in ((0, 800), (1, 1600)):
        spec = np.abs(np.fft.rfft(x[:SR, ch]))
        assert int(np.argmax(spec)) == hz
    made = path.stat().st_mtime_ns
    make_room_audio(rec, tmp_path, quiet)
    assert path.stat().st_mtime_ns == made  # nothing changed: not made again
    rec.audio_pair = 0
    make_room_audio(rec, tmp_path, quiet)
    x, _ = sf.read(str(path))
    assert int(np.argmax(np.abs(np.fft.rfft(x[:SR, 0])))) == 200


def test_the_prepared_sound_is_read_to_the_sample(tmp_path):
    rng = np.random.default_rng(3)
    x = (rng.standard_normal(90 * SR) * 0.1).astype(np.float32)
    rec = take_recording([read_room_file(write(tmp_path / "r.wav", x))])
    path, gain = make_room_audio(rec, tmp_path, quiet)
    got = clip_samples(path, 61.23456, 62.23456, SR)
    i = round(61.23456 * SR)
    want = x[i: i + SR] * 10 ** (gain / 20)
    assert np.corrcoef(got, want)[0, 1] > 0.999


# -- in the project


def project(tmp_path, rooms=(), cams=(), sync=None) -> Project:
    return Project(id="p", name="p", created_at=datetime(2026, 1, 1), cameras=list(cams), room_sounds=list(rooms),
                   sync=sync or {})


def test_an_old_project_loads_and_saves_without_a_word_about_rooms(tmp_path):
    cam = Camera(id="c", label="Cam 1", recordings=[Recording(id="r", files=[], media=[], duration_s=1)])
    text = project(tmp_path, cams=[cam]).model_dump_json()
    assert "room_sounds" not in text and "audio_pair" not in text and "audio_gain_db" not in text
    assert Project.model_validate_json(text).room_sounds == []


def test_the_sound_view_puts_rooms_first_and_leaves_the_project_alone(tmp_path):
    rec = take_recording([read_room_file(write(tmp_path / "r.wav", np.stack([tone(300, 2)] * 4, axis=1)))])
    path, gain = make_room_audio(rec, tmp_path, quiet)
    rec.proxy_path, rec.audio_gain_db = str(path), gain
    room = RoomSound(id="zoom", label="Zoom", recordings=[rec], mic_distance_m=34.3)
    cam = Camera(id="c", label="Cam 1")
    p = project(tmp_path, [room], [cam], {rec.id: SyncResult(offset_s=5, drift_ppm=0, confidence=0.9, status="ok")})
    v = sound_view(p)
    assert [c.id for c in v.cameras] == ["zoom", "c"] and [c.id for c in p.cameras] == ["c"]
    assert v.cameras[0].recordings[0].files == [str(path)]
    assert v.cameras[0].recordings[0].media[0].audio_channels == 2
    assert v.sync[rec.id].nudge_s == pytest.approx(0.1) and p.sync[rec.id].nudge_s == 0
    assert sound_view(v) is v  # asking twice does not move it twice
    plain = project(tmp_path, cams=[cam])
    assert sound_view(plain) is plain


@pytest.mark.parametrize("amp", [1.0, 0.0004])
def test_a_float_recording_syncs_like_a_camera_however_quiet(tmp_path, amp):
    src = noise_bursts(450, 16000, seed=4)
    master = make_wav(tmp_path, "music.wav", src, sr=16000)
    cam = make_camera(src, start_s=20.0, seconds=400.0, drift_ppm=40.0)
    x = np.zeros((len(cam), 4), dtype=np.float32)
    x[:, 2] = x[:, 3] = cam * amp  # only the second pair heard the room
    room = new_room([read_room_file(write(tmp_path / "zoom.wav", x, sr=16000))], set())
    room.recordings[0].audio_pair = 2
    p = project(tmp_path, [room])
    p.master_audio = probe_file(master)
    got = sync_recording(p, room.recordings[0], master, quiet)
    assert got.status == "ok", (got.reasons, got.offset_s, got.drift_ppm)
    assert got.offset_s == pytest.approx(20.0, abs=0.002)
    assert got.drift_ppm == pytest.approx(40.0, abs=3)


def test_split_parts_sync_as_one_recording(tmp_path):
    src = noise_bursts(450, 16000, seed=9)
    master = make_wav(tmp_path, "music.wav", src, sr=16000)
    cam = make_camera(src, start_s=12.0, seconds=400.0, drift_ppm=-30.0)
    cut = 170 * 16000 + 123
    parts = [read_room_file(write(tmp_path / f"z{i}.wav", x, sr=16000)) for i, x in enumerate((cam[:cut], cam[cut:]))]
    room = new_room(parts, set())
    p = project(tmp_path, [room])
    p.master_audio = probe_file(master)
    got = sync_recording(p, room.recordings[0], master, quiet)
    assert got.status == "ok", got.reasons
    assert got.offset_s == pytest.approx(12.0, abs=0.002)
    assert max(w.rec_t for w in got.windows if w.inlier) > 200  # heard past the join


def test_a_drifting_recorder_near_a_wall_locks_to_the_direct_sound(tmp_path):
    """A clean echo 10 ms behind the direct sound, and a clock 70 ppm off: the smeared direct peak must not lose to it."""
    from boothsync.sync.correlate import fine_offset

    src = noise_bursts(320, 16000, seed=11)
    cam = make_camera(src, start_s=20.0, seconds=280.0, drift_ppm=70.0)
    master = make_wav(tmp_path, "music.wav", src, sr=16000)
    x = cam.copy()
    x[160:] += 0.95 * cam[:-160]
    room = new_room([read_room_file(write(tmp_path / "zoom.wav", (x * 0.4).astype(np.float32), sr=16000))], set())
    p = project(tmp_path, [room])
    p.master_audio = probe_file(master)
    got = sync_recording(p, room.recordings[0], master, quiet)
    assert got.offset_s == pytest.approx(20.0, abs=0.001) and got.drift_ppm == pytest.approx(70.0, abs=3)
    # with the drift taken out a window's peak stands well clear of the echo's
    at = 20.0 + 140 * 70e-6
    smeared = fine_offset(src, cam, 16000, 140.0, at)
    steady = fine_offset(src, cam, 16000, 140.0, at, drift=70e-6)
    assert steady[0] == pytest.approx(at, abs=0.0001) and smeared[0] == pytest.approx(at, abs=0.001)


# -- tracks of one take


def rf(name: str, seconds: float = 60.0, clock: int | None = None, channels: int = 2, size: int = 0) -> room_mod.RoomFile:
    info = MediaInfo(path=f"/z/{name}", duration_s=seconds, width=0, height=0, fps=None, video_codec=None, bit_depth=32,
                     aspect_label="", color_profile="standard", color_confidence=0.0, has_audio=True, audio_sample_rate=SR,
                     creation_time=None, camera_model=None, is_gopro=False, variable_fps=False, audio_channels=channels)
    return room_mod.RoomFile(Path(f"/z/{name}"), info, size, clock)


def grouped(*files: room_mod.RoomFile) -> list[list[list[str]]]:
    return [[[f.path.name for f in t] for t in g] for g in room_mod.group_takes(room_mod.join_parts(list(files)))]


def test_a_takes_files_go_together_and_others_do_not():
    one = [rf("A_Mic.WAV", clock=100), rf("A_Tr1_2.WAV", clock=100), rf("A_TrLR.WAV", clock=100)]
    assert grouped(*one) == [[["A_Mic.WAV"], ["A_Tr1_2.WAV"], ["A_TrLR.WAV"]]]
    # another take, another length, another start, more channels, plain names
    for other in (rf("B_TrLR.WAV", clock=100), rf("A_Tr3.WAV", 58.0, clock=100), rf("A_Tr3.WAV", clock=SR * 9), rf("A_Tr3.WAV", clock=100, channels=4)):
        assert len(grouped(one[0], other)) == 2
    assert len(grouped(rf("REC_1.WAV"), rf("REC_2.WAV"), rf("Mic.WAV"))) == 3


def test_parts_of_one_track_never_go_on_in_another():
    """Every track of a long take is cut at the same moment, so the clock alone would join the mics to the inputs."""
    n = 60 * SR
    files = [rf(f"A_{t}_000{i + 1}.WAV", clock=5 + i * n) for i in range(2) for t in ("Mic", "Tr1_2")]
    assert grouped(*files) == [[["A_Mic_0001.WAV", "A_Mic_0002.WAV"], ["A_Tr1_2_0001.WAV", "A_Tr1_2_0002.WAV"]]]


@pytest.mark.parametrize("names,labels,on", [
    (("ZOOM0001_LR.WAV", "ZOOM0001_Tr1.WAV", "ZOOM0001_Tr2.WAV"), ["Left and right", "Input 1", "Input 2"], ["LR"]),
    (("Z_Tr1.WAV", "Z_Tr2.WAV"), ["Input 1", "Input 2"], ["Tr1", "Tr2"]),
    (("Z_Tr12.WAV", "Z_TrMic.WAV"), ["Inputs 1\u20132", "Room mics"], ["TrMic"]),
])
def test_what_a_takes_tracks_are_called_and_which_is_heard(names, labels, on):
    rec = room_mod.take_recording(*[[rf(n)] for n in names])
    assert [t.label for t in rec.tracks] == labels and [t.name for t in rec.tracks if t.on] == on
    assert rec.files == rec.tracks[next(i for i, t in enumerate(rec.tracks) if t.on)].files


def test_an_unsure_mic_takes_the_clock_of_the_mixers_track():
    from boothsync.project.models import SyncWindow
    from boothsync.sync.take import _one_clock

    feed = SyncResult(offset_s=5.0, drift_ppm=10.0, confidence=1.0, status="ok")
    late = [SyncWindow(rec_t=t, offset_s=5.0 + t * 1e-5 - (0.016 if t % 90 else 0.2), score=0.2, inlier=False) for t in range(30, 600, 30)]
    mic = SyncResult(offset_s=1.0, drift_ppm=400.0, confidence=0.2, status="needs_review", windows=late)
    got = _one_clock(mic, [feed])
    assert got.status == "ok" and got.drift_ppm == 10.0 and got.offset_s == pytest.approx(4.984, abs=1e-6)
    assert _one_clock(mic.model_copy(update={"windows": []}), [feed]).offset_s == 5.0
    assert _one_clock(mic, []) is mic
