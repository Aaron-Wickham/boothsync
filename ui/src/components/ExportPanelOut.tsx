/**
 * The Export panel's other outputs (engine api/export_features.py), shared with the clip panels: the Extras
 * switches, the files written beside an export, the engine's warnings in one short line each, and an MP4 render's
 * progress (with Cancel) and file (Play, Show in Finder).
 */
import "../styles/export-extras.css";
import { useState, type ReactNode } from "react";
import { api } from "../api/client";
import type { RenderCodec } from "../api/types";
import { peakLowerDb, warningLine, type SavedFile } from "../lib/exportExtras";
import { fileName } from "../lib/exportPanel";
import type { RenderState } from "../lib/useRenders";
import { Button } from "../ui/Button";
import { Notice } from "../ui/Notice";
import { Disclosure } from "../ui/Panel";
import { Segmented } from "../ui/Segmented";
import { Switch } from "../ui/Switch";
import JobProgress from "./JobProgress";


/** Extras: more in the same file (a sequence per song, every camera stacked), poster frames, and the MP4's picture. */
export function ExportExtras({ songs, multicam, posters, codec, onChange, disabled }: {
  songs: boolean;
  multicam: boolean;
  posters: boolean;
  codec: RenderCodec;
  onChange: (p: { song_sequences?: boolean; multicam_sequence?: boolean; posters?: boolean; render_codec?: RenderCodec }) => void;
  disabled?: boolean;
}) {
  return (
    <div className="export-section export-extras stack-tight">
      <Switch label="Sequence per song" title="One more sequence for each song, in the same file" checked={songs} disabled={disabled} onChange={() => onChange({ song_sequences: !songs })} />
      <Switch label="Multicam sequence" title="One more sequence with every camera on its own track, over the master" checked={multicam} disabled={disabled} onChange={() => onChange({ multicam_sequence: !multicam })} />
      <Switch label="Poster frames" title="A picture per song, just after its drop, beside the export" checked={posters} disabled={disabled} onChange={() => onChange({ posters: !posters })} />
      <div className="row">
        <span className="muted term" title="The picture of a rendered MP4. HEVC is smaller; H.264 plays everywhere.">
          MP4
        </span>
        <Segmented<RenderCodec>
          label="MP4 picture"
          size="sm"
          value={codec}
          disabled={disabled}
          options={[
            { value: "h264", label: "H.264", title: "Plays everywhere" },
            { value: "hevc", label: "HEVC", title: "Smaller files" },
          ]}
          onChange={(c) => c !== codec && onChange({ render_codec: c })}
        />
      </div>
    </div>
  );
}

/** The files written beside an export, folded to one line: "Also saved · 4 files · 12 posters ›", each with Show in Finder. */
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
            <button type="button" className="btn ghost sm" aria-label={`Show ${f.label} in Finder`} title={f.name} onClick={() => onReveal(f.path)}>
              Show in Finder
            </button>
          </li>
        ))}
      </ul>
    </Disclosure>
  );
}

/** The engine's warnings as warning Notices, each one short line; the full wording stays as its title and for screen readers. */
/** The export's warnings, one short line each. A clipping warning gets its fix as a button ("Lower 3 dB",
 * `onLower`); once the mix is lowered (`lowered`: Loudness is on) it says to export again instead. */
export function ExportWarnings({ warnings, onLower, lowered, lowering }: { warnings: string[]; onLower?: (db: number) => void; lowered?: boolean; lowering?: boolean }) {
  if (!warnings.length) return null;
  return (
    <ul className="export-warnings stack-tight" aria-label="Warnings">
      {warnings.map((w) => {
        const db = peakLowerDb(w);
        if (db !== null && lowered)
          return (
            <li key={w}>
              <Notice tone="info">Mix lowered. Export again.</Notice>
            </li>
          );
        const short = warningLine(w);
        const fix = db !== null && onLower ? (lowering ? { label: "Lowering…", onClick: () => {} } : { label: `Lower ${db} dB`, onClick: () => onLower(db) }) : undefined;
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

/** An MP4 render: its bar and Cancel while it runs; then "✓ Rendered {file}" with Play (it plays here, from the engine) and
 * Show in Finder; or what went wrong. */
export function RenderStatus({ projectId, state, onCancel, onReveal, label = "Rendering MP4" }: { projectId: string; state: RenderState; onCancel: () => void; onReveal: (path: string) => void; label?: string }) {
  const { job, result, error } = state;
  const [playing, setPlaying] = useState<string | null>(null); // the path whose player is open
  let body: ReactNode = null;
  if (error) {
    body = (
      <div className="notice error" role="alert">
        <div className="grow stack-tight">
          <p>{error.text}</p>
          {error.raw && (
            <details className="reason-why warn-more">
              <summary>Details</summary>
              <pre className="mono">{error.raw}</pre>
            </details>
          )}
        </div>
      </div>
    );
  } else if (!job) return null;
  else if (job.status === "queued" || job.status === "running") {
    body = (
      <div className="row">
        <JobProgress job={job} label={label} />
        <Button size="sm" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    );
  } else if (job.status === "done") {
    body = result ? (
      <>
        <p className="render-file" role="status">
          <span className="ok-text">✓ Rendered </span>
          <span className="mono">{fileName(result.path)}</span>
        </p>
        <div className="row">
          <Button size="sm" aria-pressed={playing === result.path} onClick={() => setPlaying(playing === result.path ? null : result.path)}>
            Play
          </Button>
          <Button size="sm" onClick={() => onReveal(result.path)}>
            Show in Finder
          </Button>
        </div>
        {playing === result.path && (
          <video className="render-player" src={api.renderUrl(projectId, result.path)} controls autoPlay playsInline aria-label={`Rendered ${fileName(result.path)}`} />
        )}
      </>
    ) : (
      <p className="muted render-file" role="status">
        ✓ Rendered
      </p>
    );
  } else if (job.status === "failed") {
    body = (
      <div className="notice error" role="alert">
        <div className="grow stack-tight">
          <p>Couldn't render. Try again.</p>
          {job.error && (
            <details className="reason-why warn-more">
              <summary>Details</summary>
              <pre className="mono">{job.error}</pre>
            </details>
          )}
        </div>
      </div>
    );
  } else {
    body = (
      <p className="muted render-file" role="status">
        Render stopped.
      </p>
    );
  }
  return (
    <div className="render-status stack-tight" role="group" aria-label="Render">
      {body}
    </div>
  );
}
