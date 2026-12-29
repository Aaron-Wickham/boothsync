import { ApiError } from "../api/client";
import type { Job, JobErrorCode } from "../api/types";

export const ENGINE_LOST_COPY = "BoothSync isn't responding. Quit and reopen it, then try again.";
/** A change that ran out of time: it wasn't confirmed, so the screen shows what was there before it. */
export const CHANGE_TIMEOUT_COPY = "That took too long, so the change wasn't saved. Try again.";
export const READ_TIMEOUT_COPY = "That took too long to load. Try again.";

const KNOWN: Record<string, string> = {
  folder_exists: "That folder already has a BoothSync project. Choose another.",
  project_offline: "Project folder is offline. Connect its drive, then try again.",
  project_exists: "There's already a BoothSync project there. Choose another folder or name.",
  not_retryable: "That job can't be retried.",
};

/** The words for a request that ran out of time, or null when `e` is something else. */
export function timeoutText(e: unknown): string | null {
  if (!(e instanceof ApiError) || e.code !== "timeout") return null;
  return e.detail === "read" ? READ_TIMEOUT_COPY : CHANGE_TIMEOUT_COPY;
}

/**
 * The engine's own sentence for a refusal ("Add the music first."), or null when what it sent is raw: a status text,
 * a missing key, a path, ffmpeg's output. Its sentences for people are one line and end like one; the raw ones don't.
 */
export function plainDetail(e: unknown): string | null {
  if (!(e instanceof ApiError) || !e.detail) return null;
  const d = e.detail.trim();
  return /^[^\n]{1,240}[.!?]$/.test(d) && !/^\w*(Error|Exception)\b/.test(d) ? d : null;
}

/**
 * Plain-language message for an error: never a raw code or raw engine text. `fallback` names the failed action.
 * An unknown code shows the engine's sentence when it wrote one for people (`plainDetail`), else the fallback;
 * `plainOnly` always shows the fallback.
 */
export function describeError(e: unknown, fallback: string, opts: { plainOnly?: boolean } = {}): string {
  if (!(e instanceof ApiError)) return fallback;
  if (e.code === "aborted") return fallback;
  const slow = timeoutText(e);
  if (slow) return slow;
  if (e.status === 0) return ENGINE_LOST_COPY;
  if (KNOWN[e.code]) return KNOWN[e.code];
  return (!opts.plainOnly && plainDetail(e)) || fallback;
}

/** Why a job failed and the way out of it, by the engine's code (engine/src/boothsync/jobs/failure.py). */
const JOB_ERRORS: Record<Exclude<JobErrorCode, "said">, [why: string, fix: string]> = {
  file_missing: ["A file isn't where it was.", "Connect its drive, then Try again."],
  disk_full: ["The disk is full.", "Free some space, then Try again."],
  no_access: ["BoothSync isn't allowed to open a file or folder it needs.", "Check its permissions in Finder, then Try again."],
  cut_short: ["The file looks cut short. It may not have finished copying from the card.", "Copy it again, then Try again."],
  unreadable: ["BoothSync can't read this file.", "Remove it, or convert it and add it again."],
  ffmpeg_failed: ["Reading or making the video stopped partway.", "Try again."],
  no_ffmpeg: ["The part of BoothSync that reads video is missing.", "Install BoothSync again."],
  no_memory: ["This Mac ran out of memory.", "Close other apps, then Try again."],
  no_music: ["There's no music yet.", "Add it on Import, then Try again."],
  no_media: ["There are no video files there.", "Choose other files."],
  no_preview: ["The camera's preview wasn't ready.", "Once it is, Try again."],
  download_failed: ["A download BoothSync needs didn't finish.", "Check the internet and the free space, then Try again."],
  model_missing: ["A part of BoothSync didn't load.", "Reopen BoothSync, then Try again."],
  closing: ["BoothSync closed before this was done.", "Try again."],
  restarted: ["BoothSync restarted before this was done.", "Try again."],
};
const UNKNOWN: [string, string] = ["BoothSync couldn't finish this.", "Try again."];

/**
 * A failed proxy or sync job, short: "Couldn't sync GOPRO 2." / "Couldn't make GOPRO 2's proxy." (camera-less
 * when the caller has no camera). Why it failed and what to do is `jobErrorReason`, for the Details disclosure.
 */
export function plainJobError(kind: "proxy" | "sync", camera?: string | null): string {
  if (kind === "sync") return camera ? `Couldn't sync ${camera}.` : "Couldn't sync it.";
  return camera ? `Couldn't make ${camera}'s preview.` : "Couldn't make the preview.";
}

/**
 * Why a job failed, in plain words, and what to do ("The disk is full. Free some space, then Try again."). "Try again"
 * names the button beside it; a job the engine can't run again has none, so there it says to start it again.
 */
export function jobErrorReason(job: Pick<Job, "error" | "error_code" | "retryable">): string {
  // the engine wrote this one for the user: its words, without the name of the error in front
  if (job.error_code === "said" && job.error) return job.error.replace(/^\w+: /, "");
  const [why, fix] = (job.error_code && job.error_code !== "said" && JOB_ERRORS[job.error_code]) || UNKNOWN;
  if (job.retryable) return `${why} ${fix}`;
  return `${why} ${fix === "Try again." ? "Start it again." : fix.replace("Try again", "start it again")}`;
}

const IMPORT_ERRORS: Partial<Record<JobErrorCode, string>> = {
  no_media: "there are no video files there.",
  unreadable: "BoothSync can't read these files.",
  file_missing: "the files aren't where they were. Connect their drive.",
};

/**
 * One plain sentence for a failed import; the raw engine text belongs only in a Details disclosure.
 * An unmapped error says "Try again." only when `canRetry` (the card knows the paths to re-run).
 */
export function plainImportError(job: Pick<Job, "error_code">, canRetry = true): string {
  const known = job.error_code && IMPORT_ERRORS[job.error_code];
  if (known) return `Couldn't read the footage: ${known}`;
  return canRetry ? "Couldn't read the footage. Try again." : "Couldn't read the footage.";
}

/** The engine answered, and it went wrong: worth a word where the thing is missing. (No answer at all has the app's own bar, and an older engine has no such route.) */
export const refused = (e: unknown) => e instanceof ApiError && e.status !== 0 && e.status !== 404;
