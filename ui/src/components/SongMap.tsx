import { memo, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from "react";
import type { AnalysisData, EffectiveDrop } from "../api/types";
import {
  barNumbers,
  barsIn,
  dropAccessibleName,
  fitLabel,
  fmtTime,
  hiddenPossible,
  hitTest,
  kindWord,
  needsCheck,
  partLabel,
  partShortLabel,
  partSong,
  songBpmText,
  songName,
  type MapState,
  type Resolved,
  type Selection,
} from "../lib/songMap";
import { timeToX, xToTime, type View } from "../lib/timeline";
import ConfirmDialog from "./ConfirmDialog";

/**
 * Select an item. `seekT` seeks there; null leaves the seek to the track (a pointer click on a part
 * or song lets the track's own scrub seek to the point clicked).
 */
export type SelectFn = (sel: Selection, seekT: number | null) => void;

const CHIP_FONT_PX = 11;

interface StripProps {
  state: MapState;
  view: View;
  widthPx: number;
  selection: Resolved | null;
  /** the raw selection (for ⇧-click ranges) */
  rawSelection: Selection | null;
  onSelect: SelectFn;
  /** lane-note action: Retry / Re-run analysis (POST) */
  onRerun: () => void;
  rerunDisabled: boolean;
}

const inView = (a: number, b: number, v: View) => b >= v.start && a <= v.end;

/** Clipped left / width of [a, b] on the track. */
function span(a: number, b: number, view: View, widthPx: number) {
  const x0 = timeToX(a, view, widthPx);
  const x1 = timeToX(b, view, widthPx);
  const left = Math.max(0, x0);
  const right = Math.min(widthPx, x1);
  return { left, width: Math.max(0, right - left), clipL: x0 < 0, clipR: x1 > widthPx };
}

const selectedDrop = (sel: Resolved | null, d: EffectiveDrop) => (sel?.kind === "drop" || sel?.kind === "possible") && sel.drop === d;

/** Songs row: one block per song, a boundary hit zone at each song start after the first. */
function SongsRow({ data, view, widthPx, selection, onSelect }: { data: AnalysisData } & Pick<StripProps, "view" | "widthPx" | "selection" | "onSelect">) {
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || widthPx <= 0) return;
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const bound = data.songs.slice(1).find((s) => Math.abs(timeToX(s.start, view, widthPx) - x) <= 12);
    if (bound) {
      e.preventDefault();
      e.stopPropagation(); // a boundary is selected, never scrubbed
      onSelect({ kind: "boundary", t: bound.start }, bound.start);
      return;
    }
    const t = xToTime(x, view, widthPx);
    if (data.songs.some((s) => t >= s.start && t < s.end)) onSelect({ kind: "song", t }, null); // the track seeks to the point
  };
  return (
    <div className="tl-songs" data-testid="songs-row" onPointerDown={onPointerDown}>
      {data.songs.map((s, i) => {
        if (!inView(s.start, s.end, view)) return null;
        const g = span(s.start, s.end, view, widthPx);
        const name = songName(s, i);
        const bpm = songBpmText(data.grid, s);
        const shown = fitLabel(g.width, [bpm ? `${name} · ${bpm}` : name, name]);
        const current = selection?.kind === "song" && selection.song === s;
        return (
          <button
            key={`${s.start}`}
            type="button"
            className={`song${g.clipL ? " clip-l" : ""}${g.clipR ? " clip-r" : ""}${current ? " selected" : ""}`}
            style={{ left: `${g.left}px`, width: `${g.width}px` }}
            title={`${name}${bpm ? ` · ${bpm}` : ""}`}
            aria-label={`${name}${bpm ? `, ${bpm}` : ""}, ${fmtTime(s.start)} to ${fmtTime(s.end)}.`}
            aria-current={current || undefined}
            onClick={(e) => e.detail === 0 && onSelect({ kind: "song", t: s.start }, s.start)}
          >
            {shown && <span className="song-name">{name}</span>}
            {shown && shown !== name && <span className="mono muted song-bpm">{` · ${bpm}`}</span>}
          </button>
        );
      })}
      {data.songs.slice(1).map((s, k) => {
        if (!inView(s.start, s.start, view)) return null;
        const i = k + 1;
        const bar = barsIn(data.grid, s.start, s.end)?.[0];
        const current = selection?.kind === "boundary" && selection.index === i;
        return (
          <button
            key={`b${s.start}`}
            type="button"
            className={`song-boundary${current ? " selected" : ""}`}
            style={{ left: `${timeToX(s.start, view, widthPx)}px` }}
            aria-label={`Song boundary between ${songName(data.songs[i - 1], i - 1)} and ${songName(s, i)}${bar ? `, bar ${bar}` : ""}.`}
            aria-current={current || undefined}
            onClick={(e) => e.detail === 0 && onSelect({ kind: "boundary", t: s.start }, s.start)}
          />
        );
      })}
    </div>
  );
}

/** Parts row: parts, grid spans, possible drops, drops (in that stacking order), bar numbers. */
function PartsRow({ data, view, widthPx, selection, rawSelection, onSelect }: { data: AnalysisData } & Omit<StripProps, "state" | "onRerun" | "rerunDisabled">) {
  const markers = useMemo(() => data.drops.map((d) => ({ kind: d.visible ? ("drop" as const) : ("possible" as const), t: d.t, drop: d })), [data.drops]);
  const songOf = (p: AnalysisData["parts"][number]) => {
    const s = partSong(data, p);
    return s ? songName(s.song, s.index) : "";
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || widthPx <= 0) return;
    const x = e.clientX - e.currentTarget.getBoundingClientRect().left;
    const m = hitTest(markers, x, view, widthPx);
    if (m) {
      e.preventDefault();
      e.stopPropagation(); // pointer down on a drop never starts a scrub
      onSelect({ kind: m.kind, t: m.t }, m.t);
      return;
    }
    const chip = (e.target as Element).closest<HTMLElement>("[data-span]");
    const t = xToTime(x, view, widthPx);
    if (chip) {
      onSelect({ kind: chip.dataset.span as "unsure" | "contested", t: Number(chip.dataset.t) }, null);
      return;
    }
    if (!data.parts.some((p) => t >= p.start && t < p.end)) return;
    const anchor = rawSelection && (rawSelection.kind === "part" || rawSelection.kind === "range") ? rawSelection.t : null;
    if (e.shiftKey && anchor !== null) onSelect({ kind: "range", t: anchor, t2: t }, null);
    else onSelect({ kind: "part", t }, null);
  };

  const inRange = (p: AnalysisData["parts"][number]) =>
    (selection?.kind === "part" && selection.part === p) || (selection?.kind === "range" && selection.parts.includes(p));

  return (
    <div className="tl-parts" data-testid="parts-row" onPointerDown={onPointerDown}>
      {data.parts.map((p) => {
        if (!inView(p.start, p.end, view)) return null;
        const g = span(p.start, p.end, view, widthPx);
        const label = fitLabel(g.width, [partLabel(p), partShortLabel(p)]);
        const bars = barsIn(data.grid, p.start, p.end);
        const song = songOf(p);
        const current = inRange(p);
        return (
          <button
            key={`${p.start}`}
            type="button"
            className={`part ${p.kind}${g.clipL ? " clip-l" : ""}${g.clipR ? " clip-r" : ""}${current ? " selected" : ""}`}
            style={{ left: `${g.left}px`, width: `${g.width}px` }}
            title={partLabel(p)}
            aria-label={`${p.name ? `${p.name}, ` : ""}${kindWord(p.kind)}${song ? `, ${song}` : ""}${bars ? `, bars ${bars[0]} to ${bars[1]}` : ""}.`}
            aria-current={current || undefined}
            onClick={(e) => e.detail === 0 && onSelect({ kind: "part", t: p.start }, p.start)}
          >
            {label && <span className="part-label">{label}</span>}
          </button>
        );
      })}
      {(["unsure", "contested"] as const).flatMap((kind) =>
        data.grid[kind].map(([a, b]) => {
          if (!inView(a, b, view)) return null;
          const g = span(a, b, view, widthPx);
          const word = kind === "unsure" ? "Beat unsure" : "Bar start unsure";
          const fits = fitLabel(g.width, [word], CHIP_FONT_PX) !== "";
          const current = selection?.kind === kind && selection.span[0] === a;
          return (
            <div key={`${kind}${a}`} className={`grid-span ${kind}`} style={{ left: `${g.left}px`, width: `${g.width}px` }}>
              <button
                type="button"
                className={`span-chip${fits ? "" : " tight"}${current ? " selected" : ""}`}
                data-span={kind}
                data-t={a}
                aria-label={`${word}, ${fmtTime(a)} to ${fmtTime(b)}.`}
                aria-current={current || undefined}
                onClick={(e) => e.detail === 0 && onSelect({ kind, t: a }, a)}
              >
                {word}
              </button>
            </div>
          );
        }),
      )}
      {barNumbers(data.grid, view, widthPx).map((b) => (
        <span key={`n${b.bar}`} className="bar-num mono" style={{ left: `${b.x}px` }} aria-hidden="true">
          {b.bar}
        </span>
      ))}
      {data.drops.map((d) => {
        if (d.visible || !inView(d.t, d.t, view) || hiddenPossible(d, data.drops, view, widthPx)) return null;
        const current = selectedDrop(selection, d);
        return (
          <button
            key={`p${d.t}`}
            type="button"
            className={`drop-flag possible${current ? " selected" : ""}`}
            style={{ left: `${timeToX(d.t, view, widthPx)}px` }}
            aria-label={dropAccessibleName(data, d)}
            aria-current={current || undefined}
            onClick={(e) => e.detail === 0 && onSelect({ kind: "possible", t: d.t }, d.t)}
          >
            <span className="drop-head" aria-hidden="true">
              <span className="flag" />+
            </span>
          </button>
        );
      })}
      {data.drops.map((d) => {
        if (!d.visible || !inView(d.t, d.t, view)) return null;
        const current = selectedDrop(selection, d);
        return (
          <button
            key={`d${d.t}`}
            type="button"
            className={`drop-flag${current ? " selected" : ""}`}
            style={{ left: `${timeToX(d.t, view, widthPx)}px` }}
            aria-label={dropAccessibleName(data, d)}
            aria-current={current || undefined}
            onClick={(e) => e.detail === 0 && onSelect({ kind: "drop", t: d.t }, d.t)}
          >
            <span className="flag" aria-hidden="true" />
            {needsCheck(d) && (
              <span className="wi warn" aria-hidden="true">
                ▲
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** The song map strip: songs row and parts row between the ruler and the master lane. */
export const SongMapStrip = memo(function SongMapStrip(props: StripProps) {
  const { state, onRerun, rerunDisabled } = props;
  const data = state.data;
  return (
    <div className={`song-map${state.dim ? " dim" : ""}${state.readOnly ? " read-only" : ""}`} role="group" aria-label="Song map">
      {data && props.widthPx > 0 ? (
        <>
          <SongsRow data={data} {...props} />
          <PartsRow data={data} {...props} />
        </>
      ) : (
        <>
          <div className="tl-songs" data-testid="songs-row" />
          <div className="tl-parts" data-testid="parts-row" />
        </>
      )}
      {state.note && (
        <span className="lane-note">
          {state.note.text}
          {state.note.action && (
            <>
              {" "}
              <button type="button" className="btn ghost inline-btn" disabled={rerunDisabled} onClick={onRerun}>
                {state.note.action === "retry" ? "Retry" : "Re-run analysis"}
              </button>
            </>
          )}
        </span>
      )}
    </div>
  );
});

/** Drop lines through the master lane (visible drops only), under the playhead. */
export const DropLines = memo(function DropLines({ data, view, widthPx, dim }: { data: AnalysisData | null; view: View; widthPx: number; dim: boolean }) {
  if (!data || widthPx <= 0) return null;
  return (
    <>
      {data.drops.map((d) =>
        d.visible && inView(d.t, d.t, view) ? (
          <span key={d.t} className={`drop-line${dim ? " dim" : ""}`} style={{ left: `${timeToX(d.t, view, widthPx)}px` }} aria-hidden="true" />
        ) : null,
      )}
    </>
  );
});

interface HeadProps {
  state: MapState;
  /** POST /analysis; rejects with the error to show */
  onRerun: () => Promise<void>;
  /** disabled reason for Re-run (plain text), or null */
  rerunBlocked: string | null;
  /** line 3 after "{k} to check": the save state (Task 9) */
  saveState?: ReactNode;
  /** more ⋯ menu items (Task 9: Undo / Redo, Reset edits…, Free stem cache) */
  menuItems?: (close: () => void) => ReactNode;
}

/** Head cell beside the strip: title and ⋯ menu, analysis status, "{k} to check". */
export function SongMapHead({ state, onRerun, rerunBlocked, saveState, menuItems }: HeadProps) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        btn.current?.focus();
      }
    };
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onDown);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onDown);
    };
  }, [open]);

  const close = () => {
    setOpen(false);
    btn.current?.focus();
  };
  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onRerun();
      setConfirming(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="tl-head song-map-head" data-testid="song-map-head">
      <div className="song-map-title">
        <span className="strong grow">Song map</span>
        <div className="menu-wrap" ref={wrap}>
          <button
            ref={btn}
            type="button"
            className="btn ghost icon-btn"
            aria-label="Song map actions"
            aria-haspopup="menu"
            aria-expanded={open}
            onClick={() => setOpen((o) => !o)}
          >
            ⋯
          </button>
          {open && (
            <div className="menu" role="menu">
              {menuItems?.(close)}
              <button
                type="button"
                role="menuitem"
                className="btn ghost"
                autoFocus
                disabled={!!rerunBlocked}
                onClick={() => {
                  close();
                  setError(null);
                  setConfirming(true);
                }}
              >
                Re-run analysis…
              </button>
              {rerunBlocked && <p className="menu-note">{rerunBlocked}</p>}
            </div>
          )}
        </div>
      </div>
      <div className="lane-head-note clamp">
        {state.badge && <span className="badge review">{state.badge}</span>}
        {state.badge && state.head && " · "}
        {state.head}
      </div>
      <div className="lane-head-note clamp">
        {state.data && state.toCheck > 0 && `${state.toCheck} to check`}
        {saveState}
      </div>
      {confirming && (
        <ConfirmDialog
          title="Re-run music analysis?"
          confirmLabel="Re-run analysis"
          busyLabel="Starting…"
          tone="default"
          busy={busy}
          error={error}
          onConfirm={() => void confirm()}
          onCancel={() => setConfirming(false)}
        >
          Takes about 3 minutes. You can keep working. Your edits are kept and re-applied to the new result.
        </ConfirmDialog>
      )}
    </div>
  );
}
