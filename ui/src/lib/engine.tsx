import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { api, subscribe } from "../api/client";
import type { EngineEvent } from "../api/types";
import "./storage"; // registers the clean-up of a removed project's stored keys, on every screen

type Listener = (e: EngineEvent) => void;
interface EngineCtx {
  /** True once the socket has been down for 3 s. Short blips never show. */
  lost: boolean;
  /** Ping the engine; on success behaves like a reconnect (clears the notice, listeners refetch). */
  check: () => Promise<boolean>;
  listen: (l: Listener) => () => void;
}

const LOST_DELAY_MS = 3000;
const Ctx = createContext<EngineCtx>({ lost: false, check: async () => false, listen: () => () => {} });

/** One /ws subscription for the whole app, fanned out to screens through useEngineEvents. */
export function EngineProvider({ children }: { children: ReactNode }) {
  const [listeners] = useState(() => new Set<Listener>());
  const [listen] = useState(() => (l: Listener) => {
    listeners.add(l);
    return () => void listeners.delete(l);
  });
  const [lost, setLost] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const dispatch = useCallback(
    (e: EngineEvent) => {
      if (e.type === "disconnected") {
        timer.current ??= setTimeout(() => setLost(true), LOST_DELAY_MS);
      } else if (e.type === "reconnected") {
        if (timer.current) clearTimeout(timer.current);
        timer.current = null;
        setLost(false);
      }
      listeners.forEach((l) => l(e));
    },
    [listeners],
  );

  useEffect(() => {
    const stop = subscribe(dispatch);
    return () => {
      stop();
      if (timer.current) clearTimeout(timer.current);
    };
  }, [dispatch]);

  const check = useCallback(
    () =>
      api.health().then(
        () => {
          dispatch({ type: "reconnected" });
          return true;
        },
        () => false,
      ),
    [dispatch],
  );

  return <Ctx.Provider value={{ listen, lost, check }}>{children}</Ctx.Provider>;
}

export const useEngineLost = () => useContext(Ctx).lost;
export const useEngineCheck = () => useContext(Ctx).check;

/** Call `handler` for every engine event (job, project_changed, reconnected, disconnected). */
export function useEngineEvents(handler: Listener) {
  const { listen } = useContext(Ctx);
  const latest = useRef(handler);
  latest.current = handler;
  useEffect(() => listen((e) => latest.current(e)), [listen]);
}
