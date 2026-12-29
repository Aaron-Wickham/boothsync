/**
 * The Jobs list's Exports: the video being saved, those that wait (dragged, or moved with the arrow keys, into another
 * order), one that failed with its reason, and the last ones saved.
 */
import { useRef, useState, type KeyboardEvent, type PointerEvent } from "react";
import { exportsApi } from "../api/client";
import type { ExportItem } from "../api/types";
import { ProgressBar } from "../components/JobProgress";
import ErrorDetails from "../components/ErrorDetails";
import { runningPct } from "../lib/jobs";
import { jobErrorReason } from "../lib/errors";
import type { Exports } from "../lib/useExports";
import { minutesText } from "../lib/timeLeft";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Disclosure } from "../ui/Panel";
import { useBlurCancel } from "../components/useWindowDrag";

const CODEC = { h264: "H.264", hevc: "HEVC", prores: "ProRes" } as const;

/** "Friday set · YouTube 4K", or its size and format when its settings were changed. */
export function exportDetail(i: ExportItem): string {
  const as = i.preset ?? (i.made.w ? `${i.made.w} × ${i.made.h} ${CODEC[i.made.codec ?? "h264"]}` : null);
  return [i.project_name, i.label, as].filter(Boolean).join(" · ");
}

/** `ids` with `id` moved to place `to`. */
export function moved(ids: string[], id: string, to: number): string[] {
  const rest = ids.filter((x) => x !== id);
  rest.splice(Math.max(0, Math.min(rest.length, to)), 0, id);
  return rest;
}

interface Props {
  exports: Exports;
  /** whole minutes left, by job */
  eta: Record<string, number>;
  /** run a change; a refusal is said under the list */
  act: (change: () => Promise<void>) => void;
  readOnly: boolean;
}

export function ExportsList({ exports, eta, act, readOnly }: Props) {
  const { items, paused, apply } = exports;
  const waiting = items.filter((i) => i.status === "waiting");
  const ids = waiting.map((i) => i.id);
  /** the order while one is dragged */
  const [drag, setDrag] = useState<{ id: string; order: string[] } | null>(null);
  const list = useRef<HTMLUListElement>(null);
  useBlurCancel(drag !== null, () => setDrag(null));
  if (!items.length) return null;

  const order = (next: string[]) => next.join() !== ids.join() && act(() => apply(exportsApi.order(next)));
  const onKey = (e: KeyboardEvent, id: string) => {
    const by = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
    if (!by || readOnly) return;
    e.preventDefault();
    order(moved(ids, id, ids.indexOf(id) + by));
  };
  const onMove = (e: PointerEvent, id: string) => {
    if (drag?.id !== id || !list.current) return;
    // past the middle of how many of the others
    const others = [...list.current.querySelectorAll<HTMLElement>("[data-export]")].filter((x) => x.dataset.export !== id);
    const to = others.filter((x) => e.clientY > x.getBoundingClientRect().top + x.offsetHeight / 2).length;
    setDrag({ id, order: moved(drag.order, id, to) });
  };
  const drop = () => {
    if (drag) order(drag.order);
    setDrag(null);
  };

  const remove = (i: ExportItem, word: string, icon?: boolean) => (
    <Button variant="ghost" size="sm" disabled={readOnly} aria-label={`${word} ${i.file}`} title={icon ? word : undefined} onClick={() => act(() => apply(exportsApi.remove(i.id)))}>
      {word}
    </Button>
  );
  const row = (i: ExportItem) => {
    const left = i.job ? eta[i.job.id] : undefined;
    const pct = runningPct(i.job?.progress ?? 0);
    return (
      <li key={i.id} className={drag?.id === i.id ? "job-row export-row dragged" : "job-row export-row"} data-export={i.status === "waiting" ? i.id : undefined}>
        <div className="export-line">
          {i.status === "waiting" && waiting.length > 1 && (
            <button
              type="button"
              className="export-grip"
              disabled={readOnly}
              aria-label={`Move ${i.file}`}
              title="Drag to change the order"
              onKeyDown={(e) => onKey(e, i.id)}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture?.(e.pointerId);
                setDrag({ id: i.id, order: ids });
              }}
              onPointerMove={(e) => onMove(e, i.id)}
              onPointerUp={drop}
              onPointerCancel={() => setDrag(null)}
            >
              <Icon name="grip" />
            </button>
          )}
          <div className="export-words">
            <span className="job-title">{i.file}</span>
            <span className="t-caption">{exportDetail(i)}</span>
          </div>
          {(i.status === "running" || i.status === "waiting") && remove(i, "Cancel")}
          {i.status === "failed" && (
            <>
              <Button variant="ghost" size="sm" disabled={readOnly} aria-label={`Try again ${i.file}`} onClick={() => act(() => apply(exportsApi.retry(i.id)))}>
                Try again
              </Button>
              {remove(i, "Dismiss")}
            </>
          )}
          {i.status === "done" && (
            <Button variant="ghost" size="sm" aria-label={`Show ${i.file} in Finder`} onClick={() => act(() => exportsApi.reveal(i.id))}>
              Show in Finder
            </Button>
          )}
        </div>
        {i.status === "running" && (
          <div className="export-line">
            <ProgressBar pct={pct} label={`Saving ${i.file}`} />
            <span className="mono muted job-amount">
              {pct}%{left != null && <span className="job-eta"> · {minutesText(left)} left</span>}
            </span>
          </div>
        )}
        {i.status === "failed" && (
          <>
            <p className="job-why">{jobErrorReason({ error: i.error, error_code: i.error_code, retryable: true })}</p>
            {i.error && i.error_code !== "said" && <ErrorDetails raw={i.error} />}
          </>
        )}
      </li>
    );
  };

  const shown = drag ? drag.order.flatMap((id) => waiting.find((i) => i.id === id) ?? []) : waiting;
  const saved = items.filter((i) => i.status === "done");
  return (
    <section className="job-group" aria-label="Exports">
      <h3>Exports</h3>
      {paused && waiting.length > 0 && (
        <div className="export-line export-paused">
          <p className="t-label">{waiting.length === 1 ? "1 left from last time" : `${waiting.length} left from last time`}</p>
          <Button size="sm" disabled={readOnly} onClick={() => act(() => apply(exportsApi.goOn()))}>
            Continue
          </Button>
        </div>
      )}
      <ul className="plain" ref={list}>
        {items.filter((i) => i.status === "running").map(row)}
        {shown.map(row)}
        {items.filter((i) => i.status === "failed").map(row)}
      </ul>
      {saved.length > 0 && (
        <Disclosure title={`Saved (${saved.length})`}>
          <ul className="plain">{saved.map(row)}</ul>
        </Disclosure>
      )}
    </section>
  );
}
