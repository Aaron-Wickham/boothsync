"""The analyze pipeline (heavy steps faked, every pure step real) and analysis.json storage."""
from __future__ import annotations

import json
import os
from pathlib import Path

import numpy as np
import pytest
import soundfile as sf

from conftest import make_drum_loop
from boothsync.analysis import grid as G
from boothsync.analysis import pipeline as P
from boothsync.analysis import stems as S
from boothsync.analysis import structure as ST
from boothsync.analysis.beats import RawBeats
from boothsync.analysis.models import ModelUnavailable
from boothsync.analysis.store import (
    ANALYSIS_VERSION, AnalysisStamp, StoredAnalysis, analysis_path, is_current, load_analysis, save_analysis, stamp_for,
)
from boothsync.jobs.queue import JobCancelled
from boothsync.project.models import MediaInfo

SR = 44100
BPM = 128.0
LEAD_IN = 4.0  # s of silence before the music: outside the music span
BREAKDOWN = range(24, 32)  # 0-based bars without kick, bass or pads -> the drop is bar 33 (1-based)


@pytest.fixture(scope="module")
def synth_set(tmp_path_factory):
    """A 64-bar four-on-the-floor set after 4 s of silence: master + its true stems + true beats."""
    d = tmp_path_factory.mktemp("set")
    _, sr, beats, downs, st = make_drum_loop((BPM, BPM), 64, sr=SR, kick_on_1=False,
                                             breakdown_bars=BREAKDOWN, return_stems=True)
    n = len(st["drums"])
    t = np.arange(n) / sr
    other = (0.15 * np.sin(2 * np.pi * 440 * t) + 0.1 * np.sin(2 * np.pi * 660 * t)).astype(np.float32)
    bar_s = 4 * 60 / BPM
    other[int(BREAKDOWN[0] * bar_s * sr): int((BREAKDOWN[-1] + 1) * bar_s * sr)] = 0
    vocals = 1e-4 * np.random.default_rng(0).standard_normal(n).astype(np.float32)
    pad = np.zeros(int(LEAD_IN * sr), np.float32)
    stems = {k: np.concatenate([pad, v]).astype(np.float32)
             for k, v in {"drums": st["drums"], "bass": st["bass"], "other": other, "vocals": vocals}.items()}
    sf.write(d / "master.wav", np.clip(sum(stems.values()), -1, 1), sr, subtype="PCM_16")
    for k, v in stems.items():
        sf.write(d / f"{k}.wav", v, sr, subtype="PCM_16")
    q = lambda xs: [round((x + LEAD_IN) / 0.02) * 0.02 for x in xs]  # noqa: E731 - beat_this's 50 fps frames
    raw = RawBeats(beats=q(beats), downbeats=q(downs))
    return d, raw, [x + LEAD_IN for x in downs]


def fake_steps(d: Path, raw: RawBeats, log: list | None = None, **over) -> P.Steps:
    def track(master, project_dir, progress):
        progress(0.5, "Finding beats")
        log is not None and log.append("track_beats")
        return raw

    def separate(master, out_dir, progress):
        progress(0.5, "Separating")
        log is not None and log.append("separate")
        return S.Stems(paths={k: d / f"{k}.wav" for k in S.STEM_NAMES})

    return P.Steps(track_beats=over.get("track_beats", track), separate=over.get("separate", separate),
                   **{k: v for k, v in over.items() if k not in ("track_beats", "separate")})


STAMP = AnalysisStamp(master_path="/master.wav", master_mtime_ns=1)


def run(d, raw, steps=None, progress=None):
    return P.analyze_project(d / "master.wav", d / "proj", progress or (lambda f, m="": None), STAMP,
                             steps or fake_steps(d, raw))


def test_pipeline_finds_the_drop_on_the_synthetic_set(synth_set):
    d, raw, downs = synth_set
    a = run(d, raw)
    assert a.music_span[0] == pytest.approx(LEAD_IN, abs=0.2)  # the silent lead-in is not music
    assert a.grid.beats[0].t >= a.music_span[0] - 0.05  # no beat invented in it
    assert a.grid_stats.beats == 256 and a.grid_stats.bars == 64 and a.grid_stats.unsure_frac == 0.0
    assert a.grid_stats.bpm_median == pytest.approx(BPM, abs=0.2)
    vis = [x for x in a.drops if x.visible]
    assert [(x.bar, x.timed) for x in vis] == [(33, True)]
    assert vis[0].t == pytest.approx(downs[32], abs=0.012)
    kinds = [p.kind for p in a.parts]
    assert "build" in kinds and "drop" in kinds
    assert len(a.songs) == 1 and a.songs[0].bpm == pytest.approx(BPM, abs=0.2)
    assert len(a.features) == 64 and len(a.energy) == 64
    assert set(a.timings) == {s for s, _ in P.STAGES} | {"total"}
    assert a.stamp == STAMP


def test_the_stages_fill_the_whole_bar():
    assert sum(share for _, share in P.STAGES) == pytest.approx(1.0)


def test_pipeline_order_and_data_flow(synth_set, monkeypatch):
    d, raw, _ = synth_set
    log: list = []
    seen: dict = {}

    def spy(mod, name, check=None):
        real = getattr(mod, name)

        def f(*a, **k):
            log.append(name)
            out = real(*a, **k)
            if check:
                check(out, *a, **k)
            return out

        monkeypatch.setattr(mod, name, f)

    spy(ST, "music_span", lambda out, *a, **k: seen.update(span=out))
    spy(G, "build_grid", lambda out, raw_, env, rate, span: (seen.update(built=out), seen.update(build_span=span)))
    spy(G, "refine_grid", lambda out, g, raw_, env, rate: seen.update(refine_in=g, refined=out, refine_rate=rate,
                                                                       refine_raw=raw_))
    spy(G, "align_grid", lambda out, g, env, rate, bands: seen.update(align_in=g, aligned=out, align_rate=rate,
                                                                      bands=set(bands)))
    spy(ST, "find_drops", lambda out, f, g, kick_env, env_rate: seen.update(drops_grid=g, drops_rate=env_rate,
                                                                            drops_env=len(kick_env)))
    spy(ST, "songs")
    spy(ST, "parts")

    def kick(path, rate):
        log.append(f"kick@{rate}")
        assert Path(path).name == "drums.wav"
        return G.kick_onset_envelope(path, rate)

    def bands(master, rate):
        log.append(f"bands@{rate}")
        return G.band_onset_envelopes(master, rate)

    def feats(stems, grid):
        log.append("bar_features")
        seen["features_grid"] = grid
        return P.F.bar_features(stems, grid)

    a = run(d, raw, fake_steps(d, raw, log, kick_envelope=kick, band_envelopes=bands, bar_features=feats))
    assert log == ["track_beats", "music_span", "build_grid", "separate", f"kick@{G.ENV_RATE}",
                   f"kick@{G.ALIGN_RATE}", f"bands@{G.ALIGN_RATE}", "refine_grid", "align_grid", "bar_features",
                   "find_drops", "songs", "parts"]
    assert seen["build_span"] == seen["span"] == a.music_span
    assert seen["refine_in"] is seen["built"] and seen["refine_raw"] is raw  # refined in this run, never reloaded
    assert seen["refine_rate"] == G.ENV_RATE and seen["align_rate"] == G.ALIGN_RATE
    assert seen["align_in"] is seen["refined"] and seen["bands"] == {"hats", "mids"}
    assert seen["features_grid"] is seen["aligned"] and seen["drops_grid"] is seen["aligned"]
    assert seen["drops_rate"] == G.ENV_RATE and seen["drops_env"] > 0
    assert a.grid == seen["aligned"]


def test_pipeline_stores_kick_cuts_computed_on_the_final_grid(synth_set, monkeypatch):
    d, raw, _ = synth_set
    from boothsync.analysis import kicks as K

    seen = {}
    real = K.kick_cuts

    def spy(grid, env, rate):
        seen.update(grid=grid, rate=rate)
        return real(grid, env, rate)

    monkeypatch.setattr(K, "kick_cuts", spy)
    a = run(d, raw)
    assert seen["grid"] is a.grid and seen["rate"] == G.ENV_RATE
    assert isinstance(a.kick_cuts, list)  # [] when the grid has no unsure span
    assert StoredAnalysis.model_validate_json(a.model_dump_json()).kick_cuts == a.kick_cuts


def test_progress_is_monotonic_and_names_every_stage(synth_set):
    d, raw, _ = synth_set
    seen = []
    run(d, raw, progress=lambda f, m="": seen.append((f, m)))
    fs = [f for f, _ in seen]
    assert fs == sorted(fs) and fs[0] == 0.0 and fs[-1] == 1.0
    msgs = {m for _, m in seen}
    assert set(P.STAGE_LABEL.values()) <= msgs


def test_cancel_lands_at_the_next_stage_boundary(synth_set):
    d, raw, _ = synth_set
    log: list = []

    def progress(f, m=""):
        if m == P.STAGE_LABEL["stems"]:
            raise JobCancelled()

    with pytest.raises(JobCancelled):
        run(d, raw, fake_steps(d, raw, log), progress=progress)
    assert log == ["track_beats"]  # never separated


def test_missing_models_surface_as_model_unavailable(synth_set):
    d, raw, _ = synth_set

    def no_demucs(master, out_dir, progress):
        raise ModelUnavailable("Could not load the demucs model: offline")

    with pytest.raises(ModelUnavailable, match="demucs"):
        run(d, raw, fake_steps(d, raw, separate=no_demucs))


def test_empty_master_gives_an_empty_analysis(tmp_path):
    from conftest import empty_analysis_steps

    a = P.analyze_project(tmp_path / "m.wav", tmp_path, lambda f, m="": None, STAMP, empty_analysis_steps())
    assert a.grid.beats == [] and a.drops == [] and a.songs == [] and a.parts == [] and a.music_span == (0.0, 0.0)


# ------------------------------------------------------------------ analysis.json

def test_analysis_json_round_trip(synth_set, tmp_path):
    d, raw, _ = synth_set
    a = run(d, raw)
    path = save_analysis(tmp_path, a)
    assert path == analysis_path(tmp_path) == tmp_path / "analysis" / "analysis.json"
    raw_json = json.loads(path.read_text())
    assert raw_json["schema_version"] == 1
    assert {"beats", "tempo", "unsure", "repaired", "contested", "shifted"} <= set(raw_json["grid"])
    assert set(raw_json["grid"]["beats"][0]) == {"t", "bar", "beat_in_bar", "confidence"}
    back = load_analysis(tmp_path)
    assert back == a
    assert back.model_dump_json() == a.model_dump_json()
    assert not list(path.parent.glob(".analysis.*"))  # atomic write leaves no temp file


def test_unreadable_or_foreign_analysis_reads_as_none(tmp_path):
    assert load_analysis(tmp_path) is None
    p = analysis_path(tmp_path)
    p.parent.mkdir(parents=True)
    for text in ("{not json", json.dumps({"schema_version": 2}), json.dumps({"schema_version": 1, "stamp": 3}), "[]"):
        p.write_text(text)
        assert load_analysis(tmp_path) is None


def test_read_error_is_raised_not_read_as_unreadable(tmp_path, monkeypatch):
    p = analysis_path(tmp_path)
    p.parent.mkdir(parents=True)
    p.write_text("{}")
    from pathlib import Path

    def boom(self, *a, **k):
        raise PermissionError("drive hiccup")

    monkeypatch.setattr(Path, "read_text", boom)
    with pytest.raises(OSError):
        load_analysis(tmp_path)


def _media(path) -> MediaInfo:
    return MediaInfo(path=str(path), duration_s=1.0, width=0, height=0, fps=None, video_codec=None, bit_depth=None,
                     aspect_label="", color_profile="unknown", color_confidence=0.0, has_audio=True,
                     audio_sample_rate=48000, creation_time=None, camera_model=None, is_gopro=False,
                     variable_fps=False)


def test_stamp_names_master_path_mtime_and_version(tmp_path):
    m = tmp_path / "m.wav"
    m.write_bytes(b"x")
    master = _media(m)
    stamp = stamp_for(master)
    assert (stamp.master_path, stamp.master_mtime_ns, stamp.analysis_version) == (
        str(m), os.stat(m).st_mtime_ns, ANALYSIS_VERSION)
    a = StoredAnalysis.model_construct(stamp=stamp)
    assert is_current(a, master)
    assert not is_current(a, None)
    assert not is_current(a, _media(tmp_path / "other.wav"))  # another master
    os.utime(m, ns=(stamp.master_mtime_ns + 10**9, stamp.master_mtime_ns + 10**9))
    assert not is_current(a, master)  # edited in place
    old = StoredAnalysis.model_construct(stamp=stamp.model_copy(update={"analysis_version": "old"}))
    assert not is_current(old, master)  # older pipeline
    m.unlink()  # master offline: its path decides
    assert is_current(StoredAnalysis.model_construct(stamp=stamp.model_copy(update={"master_mtime_ns": 5})), master)


def test_the_master_and_the_drums_stem_are_each_decoded_once(synth_set, monkeypatch):
    # audit N9: the low envelope, the band envelopes and the two kick envelopes each decoded their file again
    from boothsync.analysis import beats as B

    d, raw, _ = synth_set
    decoded = []
    real = B._decode
    monkeypatch.setattr(B, "_decode", lambda path, sr: decoded.append((Path(path).name, sr)) or real(path, sr))
    a = run(d, raw)
    assert sorted(decoded) == [("drums.wav", G.ENV_SR), ("master.wav", G.ALIGN_SR)]
    assert [x.bar for x in a.drops if x.visible] == [33]
    # nothing is kept once the run is over
    assert B.decode_mono(d / "master.wav", G.ALIGN_SR) is not B.decode_mono(d / "master.wav", G.ALIGN_SR)


def test_a_long_master_is_let_go_before_the_stems(synth_set, monkeypatch):
    from boothsync.analysis import beats as B

    d, raw, _ = synth_set
    monkeypatch.setattr(P, "HOLD_MASTER_S", 1.0)
    decoded = []
    real = B._decode
    monkeypatch.setattr(B, "_decode", lambda path, sr: decoded.append(Path(path).name) or real(path, sr))
    run(d, raw)
    assert decoded.count("master.wav") == 2 and decoded.count("drums.wav") == 1
