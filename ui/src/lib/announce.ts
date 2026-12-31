import { desktop } from "./desktop";
import { useCallback, useEffect, useRef, useState } from "react";
import type { ExportItem, Job, JobKind, Project } from "../api/types";
import { jobErrorReason } from "./errors";
import { KIND_LABEL } from "./jobs";
import { statusLabel } from "./status";
import { allRows, soundRows } from "./roomSound";

/** Videos of a project that isn't open: the Mac notification when the last of them ends, with that project's name. The open one's come from its jobs. */
export function useSavedElsewhere(items: ExportItem[], openId: string | null): void {
  const seen = useRef(new Map<string, ExportItem["status"]>());
  useEffect(() => {
    const prev = seen.current;
    for (const i of items) {
      const before = prev.get(i.id);
      if (before === undefined || before === i.status || i.project_id === openId) continue;
      if (i.status === "failed") void desktop()?.notify("Couldn't save the video", i.project_name);
      else if (i.status === "done" && !items.some((o) => o.project_id === i.project_id && (o.status === "waiting" || o.status === "running")))
        void desktop()?.notify("Video saved", i.project_name);
    }
    seen.current = new Map(items.map((i) => [i.id, i.status]));
  }, [items, openId]);
}

function cameraLabel(project: Project | null, job: Job): string | null {
  if (!project || !job.target) return null;
  for (const cam of (job.kind === "video" || job.kind === "people" ? allRows : soundRows)(project)) {
    if (cam.id === job.target || cam.recordings.some((r) => r.id === job.target)) return cam.label;
  }
  return null;
}

/**
 * Text for the polite live region: job completions and failures only, never progress ticks.
 * A finished sync waits for the refetched project so the message can name the result
 * ("Sync done for Cam 2: Needs review.").
 */
/** `gapMs`: how long each message is up before the next. A test of what is said shortens it: three messages were two of its
 * five seconds gone, and the one Undo test that says three ran out of time on a busy Mac. */
export const speech = { gapMs: 1000 };

/**
 * Job kinds whose done / failed announcements a mounted screen speaks itself, with the result
 * (the Timeline's song map says "Music analysis done: 9 drops, 1 song."). Counted, so two claims
 * from the same screen across a remount never release each other.
 */
const claimed = new Map<JobKind, number>();

/** While mounted, the generic "{Kind} done." / "{Kind} failed" lines for `kind` are left to the caller. */
export function useClaimAnnouncements(kind: JobKind) {
  useEffect(() => {
    claimed.set(kind, (claimed.get(kind) ?? 0) + 1);
    return () => {
      const n = (claimed.get(kind) ?? 1) - 1;
      if (n > 0) claimed.set(kind, n);
      else claimed.delete(kind);
    };
  }, [kind]);
}

/** Messages are spoken one per second so none is overwritten; a zero-width toggle makes a repeat re-read. */
export function useSpeechQueue(): [string, (text: string) => void] {
  const [message, setMessage] = useState("");
  const queue = useRef<string[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flip = useRef(false);
  const pump = useRef<() => void>(() => {});
  pump.current = () => {
    if (timer.current) return;
    const next = queue.current.shift();
    if (next === undefined) return;
    flip.current = !flip.current;
    setMessage(next + (flip.current ? "\u200b" : ""));
    timer.current = setTimeout(() => {
      timer.current = null;
      pump.current();
    }, speech.gapMs);
  };
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  const say = useCallback((text: string) => {
    queue.current.push(text);
    pump.current();
  }, []);
  return [message, say];
}

/** Jobs long enough to look away from: the desktop app notifies when they end. */
const LONG = new Set<Job["kind"]>(["analyze", "tracks", "render"]);

/** The Mac notification for a job that ended, or null: a 10 second test is quick, and videos in line are told of once, when the last is saved. */
function notification(j: Job, jobs: Job[]): string | null {
  if (!LONG.has(j.kind) || (j.status !== "done" && j.status !== "failed")) return null;
  if (j.kind !== "render") return `${KIND_LABEL[j.kind]} ${j.status}`;
  if (j.target === "test") return null;
  if (j.status === "done" && jobs.some((o) => o.kind === "render" && (o.status === "queued" || o.status === "running"))) return null;
  const what = j.target === "audio" ? "sound" : j.target === "graded" ? (j.label ?? "graded clips") : "video";
  return j.status === "failed" ? `Couldn't save the ${what}` : `${what[0].toUpperCase()}${what.slice(1)} saved`;
}

export function useAnnouncements(jobs: Job[], project: Project | null): string {
  const [message, setMessage] = useSpeechQueue();
  const seen = useRef(new Map<string, Job["status"]>());
  const projectRef = useRef(project);
  projectRef.current = project;
  /** rec id -> the project object current when its sync finished */
  const waiting = useRef(new Map<string, { job: Job; at: Project | null }>());

  useEffect(() => {
    const prev = seen.current;
    for (const j of jobs) {
      const before = prev.get(j.id);
      if (before === undefined || before === j.status) continue;
      const note = notification(j, jobs);
      if (note) void desktop()?.notify(note, projectRef.current?.name ?? "BoothSync");
      if (claimed.has(j.kind)) continue; // a screen reads it out itself, with the result
      const cam = cameraLabel(projectRef.current, j);
      const what = cam ? ` for ${cam}` : "";
      if (j.status === "failed") {
        setMessage(`${KIND_LABEL[j.kind]} failed${what}. ${jobErrorReason(j)}`);
      }
      else if (j.status === "done" && j.kind === "sync" && j.target)
        waiting.current.set(j.target, { job: j, at: projectRef.current });
      else if (j.status === "done") setMessage(`${KIND_LABEL[j.kind]} done${what}.`);
    }
    seen.current = new Map(jobs.map((j) => [j.id, j.status]));
  }, [jobs, setMessage]);

  useEffect(() => {
    if (!project) return;
    for (const [rec, { job, at }] of waiting.current) {
      const status = project.sync[rec]?.status;
      if (project === at || !status) continue;
      waiting.current.delete(rec);
      const cam = cameraLabel(project, job);
      setMessage(`Sync done${cam ? ` for ${cam}` : ""}: ${statusLabel(status)}.`);
    }
  }, [project, setMessage]);

  return message;
}
