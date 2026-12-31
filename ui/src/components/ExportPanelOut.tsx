/**
 * The Export panel's other outputs (engine api/export_features.py), shared with the clip panels: the Extras
 * switches, the files written beside an export, the engine's warnings in one short line each, and an MP4 render's
 * progress (with Cancel) and file (Play, Show in Finder).
 */
import "../styles/export-extras.css";
import { useRef, useState, type ReactNode } from "react";
import { api } from "../api/client";
import type { GradedInfo } from "../api/types";
import { peakLowerDb, warningLine, type SavedFile } from "../lib/exportExtras";
import { jobErrorReason } from "../lib/errors";
import { fileName } from "../lib/exportPanel";
import { fileSize, saveTime } from "../lib/exportVideo";
import { useJobMinutes } from "../lib/jobs";
import { usePlayKey } from "../lib/playKey";
import type { RenderState } from "../lib/useRenders";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Notice } from "../ui/Notice";
import { Disclosure } from "../ui/Panel";
import { Switch } from "../ui/Switch";
import ErrorDetails from "./ErrorDetails";
import JobProgress from "./JobProgress";

/** For an editor: more in the same file (a sequence per song, every camera stacked) and poster frames. */
export function ExportExtras({ graded, toMake, songs, multicam, posters, onChange, disabled }: {
  graded: boolean;
  /** what turning graded clips on still has to make */
  toMake?: GradedInfo | null;
  songs: boolean;
  multicam: boolean;
  posters: boolean;
  onChange: (p: { graded_clips?: boolean; song_sequences?: boolean; multicam_sequence?: boolean; posters?: boolean }) => void;
  disabled?: boolean;
}) {
  return (
    <>
      <Switch label="Graded clips" title="Your editor opens the clips with their color done, as ProRes files. They take a lot of space." checked={graded} disabled={disabled} onChange={() => onChange({ graded_clips: !graded })} />
      {graded && toMake && <p className="t-caption">{toMake.away ? "Some footage isn't connected" : toMake.clips ? `About ${fileSize(toMake.bytes)}, ${saveTime(toMake.render_s)} to make` : "Made and up to date"}</p>}
      <Switch label="Sequence per song" title="One more sequence for each song, in the same file" checked={songs} disabled={disabled} onChange={() => onChange({ song_sequences: !songs })} />
      <Switch label="Multicam sequence" title="One more sequence with every camera on its own track, over the music" checked={multicam} disabled={disabled} onChange={() => onChange({ multicam_sequence: !multicam })} />
      <Switch label="Poster frames" title="A picture per song, just after its drop, beside the export" checked={posters} disabled={disabled} onChange={() => onChange({ posters: !posters })} />
    </>
  );
}

/** The files written beside an export, folded to one line: "Also saved  4 files · 12 posters", each with Show in Finder. */
export function SavedFiles({ files, onReveal }: { files: SavedFile[]; onReveal: (path: string) => void }) {
  if (!files.length) return null;
  const posters = files.find((f) => f.key === "posters");
  const others = files.length - (posters ? 1 : 0);
  const summary = [others ? `${others} ${others === 1 ? "file" : "files"}` : null, posters?.label].filter(Boolean).join(" · ");
  return (
    <Disclosure title="Also saved" summary={summary}>
      <ul className="saved-files" aria-label="Also saved">
        {files.map((f) => (
          <li key={f.key}>
            <span className="saved-files-name" title={f.name}>
              {f.label}
            </span>
            <Button variant="ghost" size="sm" aria-label={`Show ${f.label} in Finder`} title={f.name} onClick={() => onReveal(f.path)}>
              Show in Finder
            </Button>
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

/** The export's warnings, one short line each. A clipping warning gets its fix as a button ("Lower 3 dB",
 * `onLower`); once the mix is lowered (`lowered`: Loudness is on) it says to export again instead. */
export function ExportWarnings({ warnings, onLower, lowered, lowering }: { warnings: string[]; onLower?: (db: number) => void; lowered?: boolean; lowering?: boolean }) {
  if (!warnings.length) return null;
  return (
    <ul className="export-warnings group" aria-label="Warnings">
      {warnings.map((w) => {
        const db = peakLowerDb(w);
        if (db !== null && lowered)
          return (
            <li key={w}>
              <Notice tone="info">Mix lowered. Export again.</Notice>
            </li>
          );
        const short = warningLine(w);
        const fix = db !== null && onLower ? (lowering ? { label: "Lowering…", onClick: () => {} } : { label: "Lower the mix", onClick: () => onLower(db) }) : undefined;
        return (
          <li key={w}>
            <Notice tone="warning" action={fix}>
              {short === w ? (
                w
              ) : (
                <>
                  <span aria-hidden="true" title={w}>
                    {short}
                  </span>
                  <span className="sr-only">{w}</span>
                </>
              )}
            </Notice>
          </li>
        );
      })}
    </ul>
  );
}

/** A finished file: "Saved {file}", with Play for a video (it plays here, from the engine) and Show in Finder. */
export function RenderDone({ projectId, path, what = "video", primary, onReveal }: { projectId: string; path: string; what?: "video" | "sound"; primary?: boolean; onReveal: (path: string) => void }) {
  const [playing, setPlaying] = useState<string | null>(null); // the path whose player is open
  const open = playing === path;
  const playable = what === "video" && !path.toLowerCase().endsWith(".mov"); // the app's player can't read ProRes
  const [lost, setLost] = useState(false); // it wouldn't play
  const video = useRef<HTMLVideoElement>(null);
  usePlayKey(open && !lost ? () => void (video.current?.paused ? video.current.play().catch(() => setLost(true)) : video.current?.pause()) : null);
  return (
    <>
      <p className="done-line render-file" role="status">
        <span className="ok-text">
          <Icon name="check" />
        </span>
        <span>
          Saved <span className="file-name">{fileName(path)}</span>
        </span>
      </p>
      <div className="btn-row">
        {playable && (
          <Button aria-pressed={open} onClick={() => {
              setLost(false);
              setPlaying(open ? null : path);
            }}>
            <Icon name="play" />
            Play
          </Button>
        )}
        <Button variant={primary ? "primary" : "secondary"} onClick={() => onReveal(path)}>
          Show in Finder
        </Button>
      </div>
      {open && !lost && <video ref={video} className="render-player" src={api.renderUrl(projectId, path)} controls autoPlay playsInline aria-label={`Saved ${fileName(path)}`} onError={() => setLost(true)} />}
      {open && lost && (
        <Notice tone="error" role="alert" action={{ label: "Try again", onClick: () => setLost(false) }}>
          Couldn't play it here.
        </Notice>
      )}
    </>
  );
}

/** A render (`what`: a video, or the sound on its own): its bar and Cancel while it runs; then "Saved {file}" with Play (it plays here, from the engine) and
 * Show in Finder; or what went wrong. */
export function RenderStatus({ projectId, state, onCancel, onReveal, label = "Saving the video", what = "video", primary }: { projectId: string; state: RenderState; onCancel: () => void; onReveal: (path: string) => void; label?: string; what?: "video" | "sound" | "graded clips" | "360 clips"; /** the file is the panel's answer: Show in Finder is its white button */ primary?: boolean }) {
  const { job, result, error } = state;
  const minutes = useJobMinutes(job);
  let body: ReactNode = null;
  if (error) {
    body = (
      <div className="notice error" role="alert">
        <div className="grow stack-tight">
          <p>{error.text}</p>
          {error.raw && <ErrorDetails raw={error.raw} />}
        </div>
      </div>
    );
  } else if (!job) return null;
  else if (job.status === "queued" || job.status === "running") {
    body = (
      <div className="row">
        <JobProgress job={job} label={label} minutes={minutes} />
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    );
  } else if (job.status === "done") {
    body = result ? (
      <>
        <RenderDone projectId={projectId} path={result.path} what={what === "sound" ? "sound" : "video"} primary={primary} onReveal={onReveal} />
        <ExportWarnings warnings={result.notes} />
      </>
    ) : (
      <p className="done-line render-file" role="status">
        <span className="ok-text">
          <Icon name="check" />
        </span>
        Saved
      </p>
    );
  } else if (job.status === "failed") {
    body = (
      <div className="notice error" role="alert">
        <div className="grow stack-tight">
          <p>{`Couldn't save the ${what}. ${job.error_code ? jobErrorReason(job) : "Try again."}`}</p>
          {job.error && <ErrorDetails raw={job.error} />}
        </div>
      </div>
    );
  } else {
    body = (
      <p className="t-caption render-file" role="status">
        {what === "video" ? "Video stopped" : "Stopped"}
      </p>
    );
  }
  return (
    <div className="render-status group" role="group" aria-label={what === "video" ? "Video" : what === "sound" ? "Sound file" : "Graded clips"}>
      {body}
    </div>
  );
}
