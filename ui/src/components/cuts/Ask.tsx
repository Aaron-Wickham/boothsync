/**
 * No silent overwrites (spec §5.2): a change at a level with more specific settings beneath it is held
 * and asked about inline, under its control. Nothing is sent until it is answered; Esc or a click
 * anywhere else cancels. One answer sends one request (one undo step).
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import type { Question } from "../../lib/cutsEdit";
import { useLayer } from "../../ui/layers";

export interface Pending {
  /** the control it belongs to (data-ask): its value shows the pending one */
  id: string;
  value: unknown;
  /** the pending value in words: "every 4 beats" */
  preview: string;
  question: Question;
  send: (cover: boolean) => void;
}

export interface Asker {
  pending: Pending | null;
  /** the value `id` shows: the pending one while it is asked about */
  shown: <V>(id: string, current: V) => V;
  /** send at once when nothing is beneath (`question` null), else hold it and ask */
  ask: (p: Omit<Pending, "question"> & { question: Question | null }) => void;
  cancel: () => void;
}

export function useAsk(): Asker {
  const [pending, setPending] = useState<Pending | null>(null);
  const cancel = useCallback(() => setPending(null), []);
  useLayer(!!pending, cancel);
  // a click anywhere outside the control and its question cancels
  useEffect(() => {
    if (!pending) return;
    const down = (e: PointerEvent) => {
      const el = e.target instanceof Element ? e.target : null;
      if (!el?.closest(`[data-ask="${pending.id}"]`)) setPending(null);
    };
    document.addEventListener("pointerdown", down, true);
    return () => document.removeEventListener("pointerdown", down, true);
  }, [pending]);
  const ask = useCallback<Asker["ask"]>((p) => {
    if (!p.question) {
      setPending(null);
      p.send(false);
    } else setPending({ ...p, question: p.question });
  }, []);
  const shown = useCallback(<V,>(id: string, current: V): V => (pending?.id === id ? (pending.value as V) : current), [pending]);
  return { pending, shown, ask, cancel };
}

/** A control with its question under it while one is pending for it. */
export function Asked({ id, asker, children }: { id: string; asker: Asker; children: ReactNode }) {
  const p = asker.pending?.id === id ? asker.pending : null;
  const answer = (cover: boolean) => {
    if (!p) return;
    asker.cancel();
    p.send(cover);
  };
  return (
    <div className="stack-tight" data-ask={id}>
      {children}
      {p && (
        <div className="ask stack-tight" role="group" aria-label="Before this changes">
          <p className="muted">{`${p.preview} · not changed yet`}</p>
          <p aria-live="polite">{p.question.text}</p>
          <div className="row wrap">
            <button type="button" className="btn" onClick={() => answer(true)}>
              {p.question.change}
            </button>
            <button type="button" className="btn" onClick={() => answer(false)}>
              {p.question.keep}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
