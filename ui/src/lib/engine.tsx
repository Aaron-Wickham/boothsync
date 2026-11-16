import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { subscribe } from "../api/client";
import type { EngineEvent } from "../api/types";

type Listener = (e: EngineEvent) => void;
interface EngineCtx {
  /** True once the socket has been down for 3 s. Short blips never show. */
  lost: boolean;
  listen: (l: Listener) => () => void;
}

const LOST_DELAY_MS = 3000;
const Ctx = createContext<EngineCtx>({ lost: false, listen: () => () => {} });

/** One /ws subscription for the whole app, fanned out to screens through useEngineEvents. */
export function EngineProvider({ children }: { children: ReactNode }) {
  const [listeners] = useState(() => new Set<Listener>());
  const [listen] = useState(() => (l: Listener) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  });
  const [lost, setLost] = useState(false);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const stop = subscribe((e) => {
      if (e.type === "disconnected") {
        timer ??= setTimeout(() => setLost(true), LOST_DELAY_MS);
      } else if (e.type === "reconnected") {
        if (timer) clearTimeout(timer);
        timer = null;
        setLost(false);
      }
      listeners.forEach((l) => l(e));
    });
    return () => {
      stop();
      if (timer) clearTimeout(timer);
    };
  }, [listeners]);

  return <Ctx.Provider value={{ listen, lost }}>{children}</Ctx.Provider>;
}

export const useEngineLost = () => useContext(Ctx).lost;

/** Call `handler` for every engine event (job, project_changed, reconnected, disconnected). */
export function useEngineEvents(handler: Listener) {
  const { listen } = useContext(Ctx);
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => listen((e) => latest.current(e)), [listen]);
}
