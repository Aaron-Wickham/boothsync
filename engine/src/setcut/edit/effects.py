"""Effect placement: beat-locked events on an edit's shots (pure).

`place_effects(shots, effective analysis, bar features, effect settings)` returns the same shots
with `effects` filled in; camera, edges, lock and flags are never touched, so effects can be
re-placed on every read and follow the song map at once. The engine stores events, the UI
evaluates their shapes (ui/src/lib/effects.ts).

- punch_in / flash: start exactly at a drop that would force a cut (visible, timed, on the
  downbeat). The punch-in lasts 4 beats, the flash max(0.5 beat, 0.12 s); both are clipped to the
  shot holding the drop (and so to the next drop's cut).
- pulse: grid beats with confidence >= 0.5 (outside `grid.unsure`) in drop parts that hold an effect drop
  and whose bar has a kick, plus the kick cuts inside those parts. A placed punch-in already hits its drop's first beat.
- stutter: one event per confident beat in the last 1 / 2 / 4 beats before a drop (by intensity),
  never before 0 nor before the previous effect drop + 4 beats.
- push_in: a build part that ends at an effect drop; every shot it spans carries the full ramp.

A kind's setting comes from the part containing its anchor (`setting_at`).
"""
from __future__ import annotations

import hashlib

import numpy as np

from setcut.analysis.effective import EffectiveAnalysis, EffectiveDrop, _containing
from setcut.analysis.features import BarFeatures
from setcut.analysis.grid import CONF_THRESHOLD
from setcut.edit.cadence import KICK_TOL, _spans
from setcut.edit.models import Shot, ShotEffect
from setcut.project.models import EffectKind, EffectSetting, EffectSettings

_EPS = 1e-6
PUNCH_BEATS = 4
FLASH_BEATS, FLASH_MIN_S = 0.5, 0.12
PULSE_BEATS = 0.5
KICK_SHARE = 0.5  # a bar pulses when its kick is at least this share of the drop parts' median kick
STUTTER_AFTER_DROP_BEATS = 4


def setting_at(fx: EffectSettings, a: EffectiveAnalysis, kind: EffectKind, t: float) -> EffectSetting:
    """The part override for the part containing `t`, else the project setting."""
    part = next((p for p in a.parts if p.start - _EPS <= t < p.end - _EPS), None)
    if part is not None:
        for o in reversed(fx.parts):  # the last override of a part wins
            if kind in o.effects and _containing(a.parts, o.t) is part:
                return o.effects[kind]
    return getattr(fx, kind)


def _active(s: EffectSetting) -> bool:
    return s.on and s.intensity > 0


def effect_drops(a: EffectiveAnalysis) -> list[EffectiveDrop]:
    """The drops that force a cut (and so get effects), in time order."""
    return sorted((d for d in a.drops if d.visible and d.timed and not d.off_downbeat), key=lambda d: d.t)


class _Placer:
    def __init__(self, shots: list[Shot], a: EffectiveAnalysis, bars: list[BarFeatures], fx: EffectSettings):
        self.a, self.bars, self.fx = a, bars, fx
        self.out = [s.model_copy(update={"effects": []}, deep=True) for s in shots]
        self.starts = np.array([s.start for s in shots])
        self.ends = np.array([s.end for s in shots])
        self.bt = np.array([b.t for b in a.grid.beats])
        conf = np.array([b.confidence for b in a.grid.beats])
        self.sure = (conf >= CONF_THRESHOLD) & ~_spans(self.bt, a.grid.unsure)
        self.drops = effect_drops(a)
        self.punched: list[float] = []  # drops whose first beat the punch-in already hits

    def period(self, t: float) -> float:
        bt = self.bt
        if len(bt) < 2:
            return 0.5
        i = int(np.clip(np.searchsorted(bt, t), 1, len(bt) - 1))
        return float(bt[i] - bt[i - 1])

    def shot_at(self, t: float) -> int | None:
        i = int(np.searchsorted(self.starts, t + _EPS, "right")) - 1
        return i if i >= 0 and t < self.ends[i] - _EPS else None

    def add(self, i: int, kind: EffectKind, start: float, end: float, s: EffectSetting, **kw) -> None:
        """One event on shot `i`, clipped to it (and to >= 0)."""
        start, end = max(start, self.starts[i], 0.0), min(end, self.ends[i])
        if end > start:
            self.out[i].effects.append(ShotEffect(kind=kind, start=float(start), end=float(end),
                                                  amount=s.intensity / 100, **kw))

    def drop_effects(self) -> None:
        for j, d in enumerate(self.drops):
            b, i = self.period(d.t), self.shot_at(d.t)
            if i is not None:
                ps = setting_at(self.fx, self.a, "punch_in", d.t)
                if _active(ps):
                    nxt = self.drops[j + 1].t if j + 1 < len(self.drops) else float("inf")
                    self.add(i, "punch_in", d.t, min(d.t + PUNCH_BEATS * b, nxt), ps, decay_s=PUNCH_BEATS * b)
                    self.punched.append(d.t)
                fs = setting_at(self.fx, self.a, "flash", d.t)
                if _active(fs):
                    self.add(i, "flash", d.t, d.t + max(FLASH_BEATS * b, FLASH_MIN_S), fs,
                             decay_s=max(FLASH_BEATS * b, FLASH_MIN_S))
            self.stutter(d, self.drops[j - 1] if j else None, b)

    def stutter(self, d: EffectiveDrop, prev: EffectiveDrop | None, b: float) -> None:
        st = setting_at(self.fx, self.a, "stutter", d.t - b)
        if not _active(st):
            return
        bt = self.bt
        n = 1 if st.intensity < 34 else 2 if st.intensity < 67 else 4
        hi = int(np.searchsorted(bt, d.t - _EPS, "left"))  # beats [hi - n, hi) precede the drop
        floor = 0.0 if prev is None else prev.t + STUTTER_AFTER_DROP_BEATS * self.period(prev.t)
        for k in range(max(hi - n, 0), hi):
            i = self.shot_at(bt[k])
            if not self.sure[k] or bt[k] < floor - _EPS or i is None:
                continue
            end = min(bt[k + 1] if k + 1 < len(bt) else bt[k] + b, d.t)
            self.add(i, "stutter", bt[k], end, st, slice_s=float((end - bt[k]) / (8 if k == hi - 1 else 4)))

    def pulse(self) -> None:
        a, bt = self.a, self.bt
        drop_parts = [p for p in a.parts if p.kind == "drop"
                      and any(p.start - _EPS <= d.t < p.end - _EPS for d in self.drops)]  # an effect drop inside
        bar_start = np.array([x.start for x in self.bars])
        bar_end = np.array([x.end for x in self.bars])
        kick = np.array([x.kick for x in self.bars])
        in_drop = _spans(bar_start, [(p.start, p.end - _EPS) for p in drop_parts]) if drop_parts else np.ones(len(kick), bool)
        floor = KICK_SHARE * float(np.median(kick[in_drop])) if in_drop.any() else 0.0
        kicks = np.sort(np.asarray(a.kick_cuts if a.kick_cuts is not None else [], float))
        hits = np.array([t for t in self.punched])
        for p in drop_parts:
            st = setting_at(self.fx, a, "pulse", p.start)
            if not _active(st):
                continue
            lo, hi = np.searchsorted(bt, [p.start - _EPS, p.end - _EPS], "left")
            ts = bt[lo:hi][self.sure[lo:hi]]
            if len(kick):
                bi = np.searchsorted(bar_start, ts, "right") - 1
                ok = (bi < 0) | (ts >= bar_end[np.maximum(bi, 0)] - _EPS) | (kick[np.maximum(bi, 0)] >= floor)
                ts = ts[ok]
            ks = kicks[(kicks >= p.start - _EPS) & (kicks < p.end - _EPS)]
            if len(ks) and len(ts):  # a kick cut on a pulse beat is the same hit
                pos = np.searchsorted(ts, ks)
                near = np.minimum(np.abs(ts[np.clip(pos - 1, 0, len(ts) - 1)] - ks),
                                  np.abs(ts[np.clip(pos, 0, len(ts) - 1)] - ks))
                ks = ks[near > KICK_TOL * self.period(p.start)]
            for t in np.sort(np.concatenate([ts, ks])):
                b = self.period(t)
                if len(hits) and np.abs(hits - t).min() <= b / 4:
                    continue
                i = self.shot_at(t)
                if i is not None:
                    self.add(i, "pulse", t, t + PULSE_BEATS * b, st, decay_s=PULSE_BEATS * b)

    def push_in(self) -> None:
        for p in self.a.parts:
            if p.kind != "build":
                continue
            d = next((d for d in self.drops if abs(d.t - p.end) <= self.period(d.t) / 4), None)
            st = setting_at(self.fx, self.a, "push_in", p.start)
            if d is None or not _active(st):
                continue
            r0, r1 = max(p.start, 0.0), d.t
            lo = max(int(np.searchsorted(self.ends, r0 + _EPS, "right")), 0)
            for i in range(lo, len(self.out)):
                if self.starts[i] >= r1 - _EPS:
                    break
                self.add(i, "push_in", r0, r1, st, ramp=(r0, r1))


def place_effects(shots: list[Shot], a: EffectiveAnalysis, bars: list[BarFeatures], fx: EffectSettings) -> list[Shot]:
    p = _Placer(shots, a, bars, fx)
    if p.out and len(p.bt):
        p.drop_effects()
        p.pulse()
        p.push_in()
        for s in p.out:
            s.effects.sort(key=lambda e: (e.start, e.kind))
    return p.out


def effects_hash(a: EffectiveAnalysis, bars: list[BarFeatures], fx: EffectSettings, shots: list[Shot]) -> str:
    """sha256 over everything placement reads: drops, parts and grid, kick features, settings and shot edges."""
    h = hashlib.sha256()
    h.update(b"effects-v2|")  # v2: events carry decay_s, so edits placed before it re-place on next view

    def feed(x) -> None:
        h.update(np.ascontiguousarray(x, dtype=np.float64).tobytes())
        h.update(b"|")

    feed([d.t for d in effect_drops(a)])
    for p in a.parts:
        h.update(f"{p.kind}:{p.start!r}:{p.end!r};".encode())
    feed([x for b in a.grid.beats for x in (b.t, b.confidence)])
    feed([x for span in a.grid.unsure for x in span])
    feed(a.kick_cuts if a.kick_cuts is not None else [])
    feed([x for b in bars for x in (b.start, b.end, b.kick)])
    h.update(fx.model_dump_json().encode())
    feed([x for s in shots for x in (s.start, s.end)])
    return h.hexdigest()
