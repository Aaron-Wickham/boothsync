import type { AnalysisData, AnalysisView, EffectiveDrop, EffectivePart, EffectiveSong, Grid, GridBeat } from "../api/types";

/** A steady 120 BPM grid (0.5 s beats, 2 s bars) from `from` to `to`; bar 1 starts at `from`. */
export function steadyGrid(from = 10, to = 1990, period = 0.5): Grid {
  const beats: GridBeat[] = [];
  const tempo: [number, number][] = [];
  for (let i = 0; from + i * period < to - 1e-9; i++) {
    const t = Math.round((from + i * period) * 1000) / 1000;
    const beat_in_bar = (i % 4) + 1;
    const bar = Math.floor(i / 4) + 1;
    beats.push({ t, bar, beat_in_bar, confidence: 0.9 });
    if (beat_in_bar === 1) tempo.push([t, 60 / period]);
  }
  return { beats, tempo, unsure: [], repaired: [], contested: [], shifted: [] };
}

export const drop = (t: number, over: Partial<EffectiveDrop> = {}): EffectiveDrop => ({
  id: "d0", t, bar: Math.round((t - 10) / 2) + 1, confidence: "high", kind: "full", beat_unsure: false, phase_contested: false,
  absence_bars: 16, promoted: false, timed: true, visible: true, source: "auto", moved: false, anchor_t: t, off_downbeat: false, confirmed: false, dismissed: false, ...over,
});

export const song = (id: string, start: number, end: number, bpm: number, name: string | null = null): EffectiveSong => ({ id, start, end, bpm, name });

export const part = (id: string, kind: EffectivePart["kind"], start: number, end: number, song_id = "s1", name: string | null = null): EffectivePart => ({
  id, kind, start, end, song_id, name,
});

const EMPTY_OVERRIDES = {
  drops_added: [], drops_removed: [], drops_moved: [], drops_promoted: [], song_splits: [], song_merges: [], names: [], bar_shifts: [],
  bars_confirmed: [], drops_confirmed: [], drops_dismissed: [],
};

/**
 * Master 2000 s, music 10..1990, 120 BPM (song 2 reads 121.0 → 123.0 in the grid tempo).
 * Drops: 410 (Song 1 · Drop 1, fine), 600 (possible, kick only), 810 (Song 1 · Drop 2, untimed),
 * 1710 (Song 2 · Drop 1, moved by the user, bar start unsure). Beat unsure 1500..1531, bar start
 * unsure 1700..1736.
 */
export function analysisData(over: Partial<AnalysisData> = {}): AnalysisData {
  const grid = steadyGrid();
  grid.tempo = grid.tempo.map(([t, bpm]) => [t, t >= 1000 ? 121 + ((t - 1000) / 990) * 2 : bpm]);
  grid.unsure = [[1500, 1531]];
  grid.contested = [[1700, 1736]];
  const drops = [
    drop(410),
    drop(600, { kind: "kick_only", confidence: "medium", visible: false }),
    drop(810, { timed: false }),
    drop(1710, { moved: true, phase_contested: true }),
  ].map((d, i) => ({ ...d, id: `d${i + 1}` }));
  return {
    schema_version: 1,
    stamp: { master_path: "/Volumes/T7/012/master.wav", master_mtime_ns: 1, analysis_version: "2a.1" },
    created_at: "2026-11-17T21:14:05",
    duration_s: 2000,
    music_span: [10, 1990],
    device: "mps",
    grid,
    grid_stats: {
      beats: grid.beats.length, bars: 990, music_start: 10, music_end: 1990, unsure_s: 31, unsure_frac: 0.0157, contested_s: 36, shifted: 0,
      bpm_min: 120, bpm_max: 123, bpm_median: 120,
    },
    energy: grid.beats.filter((b) => b.beat_in_bar === 1).map((b) => [b.bar, b.t >= 410 && b.t < 600 ? 0.9 : b.t >= 300 && b.t < 410 ? 0.5 : 0.2]),
    mix: [[900, 1100]],
    drops,
    songs: [song("s1", 10, 1000, 120), song("s2", 1000, 1990, 122)],
    parts: [
      part("p1", "intro", 10, 300),
      part("p2", "build", 300, 410),
      part("p3", "drop", 410, 600),
      part("p4", "groove", 600, 900),
      part("p5", "mix", 900, 1100, "s2"),
      part("p6", "groove", 1100, 1990, "s2"),
    ],
    overrides: { ...EMPTY_OVERRIDES },
    timings: { stems: 100, beats: 51 },
    missed: [],
    ...over,
  };
}

export const ready = (over: Partial<AnalysisData> = {}): AnalysisView => ({ status: "ready", current: true, job_id: "a1", ...analysisData(over) });
