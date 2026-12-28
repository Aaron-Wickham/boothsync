/**
 * One finished frame of the video at a time: the last one stays up until the next has loaded, and only the newest asked
 * for is drawn. Plain addresses, not blobs: the page takes pictures only from the engine (its Content-Security-Policy).
 */
import { useCallback, useEffect, useState } from "react";
import { ApiError, videoApi } from "../api/client";
import type { VideoFor } from "../api/types";

const SETTLE_MS = 150;

export interface VideoFrame {
  /** the one that shows */
  shown: string | null;
  /** the one on its way, to be loaded unseen */
  next: string | null;
  /** why there is none, in words */
  failed: string | null;
  loaded: (url: string) => void;
  broken: (url: string) => void;
}

/** `key`: what the picture is made from besides the moment (the recipe); null: nothing to draw yet. */
export function useVideoFrame(projectId: string, q: { which: VideoFor; clipId?: string; t: number; w?: number; mark?: boolean; whole?: boolean }, key: string | null): VideoFrame {
  const [s, setS] = useState<Pick<VideoFrame, "shown" | "next" | "failed">>({ shown: null, next: null, failed: null });
  const { which, clipId, t, w, mark, whole } = q;
  const url = key === null ? null : videoApi.frameUrl(projectId, { which, clipId, t, w, mark, whole, v: key });
  useEffect(() => {
    if (url === null) return;
    const timer = window.setTimeout(() => setS((was) => (was.shown === url ? { ...was, next: null } : { ...was, next: url })), SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [url]);
  const loaded = useCallback((u: string) => setS((was) => (was.next === u ? { shown: u, next: null, failed: null } : was)), []);
  const broken = useCallback((u: string) => {
    // an <img> can't say why: the engine is asked again, for its words
    const say = (failed: string) => setS((was) => (was.next === u || was.shown === u ? { shown: null, next: null, failed } : was));
    void videoApi.frameWhy(u).then(
      () => say("Couldn't draw this frame."),
      (e: unknown) => {
        const code = e instanceof ApiError ? e.code : "";
        say(code === "no_picture" ? (e as ApiError).detail : code === "edit_stale" ? "Needs a re-cut first." : "Couldn't draw this frame.");
      },
    );
  }, []);
  return { ...s, loaded, broken };
}
