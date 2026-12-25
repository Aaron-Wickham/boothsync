import type { Project, SyncReason } from "../api/types";
import { reasonText } from "../lib/reasons";
import { StatusDot } from "../ui/StatusDot";

interface Props {
  project: Project;
  /** Warnings first. */
  reasons: SyncReason[];
  checked: boolean;
  /** A decided result keeps its warnings on file, quietly. */
  decided: boolean;
  rows: [string, string][];
}

/**
 * The engine's words and numbers, quietly: a warning that still needs you shows with its Why?; the rest is
 * one footer line ("Slips about 1 frame by the end · 60 of 63 spots agree") with every number in its tooltip.
 */
export default function SyncDetails({ project, reasons, checked, decided, rows }: Props) {
  const get = (k: string) => rows.find(([key]) => key === k)?.[1];
  const drift = get("Slip");
  const spots = get("Spots checked");
  // two facts at most; every number is in the tooltip
  const line = [
    checked ? "Checked by you" : null,
    drift && (drift.startsWith("About") ? `Slips ${drift.replace(/^About/, "about").replace(/ over the whole recording$/, "")} by the end` : "Stays in time"),
    spots && `${spots} spots agree`,
  ]
    .filter((x): x is string => !!x)
    .slice(0, 2);
  const warns = reasons.filter((r) => r.level === "warn" && !checked && !decided);
  const notes = reasons.filter((r) => !warns.includes(r));
  // the one note with its own line: BoothSync moved this camera by itself, and a set already exported now reads as changed
  const closer = notes.find((r) => r.code === "lined_up_closer");
  const tip = [...rows.map(([k, v]) => `${k}: ${v}`), ...notes.map((r) => reasonText(r, project))].join("\n");
  return (
    <div className="stack-tight sync-details">
      {warns.length > 0 && (
        <ul className="reasons plain" aria-label="Why this needs a look">
          {warns.map((r, i) => {
            const text = reasonText(r, project);
            return (
              <li key={`${r.code}:${i}`} className="reason warn">
                <StatusDot kind="review" />
                <span className="sr-only">Warning: </span>
                <span className="reason-short">{text}</span>
                {r.detail && (
                  <details className="reason-why">
                    <summary aria-label={`Why: ${text}`}>Why?</summary>
                    <p>{r.detail}</p>
                  </details>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {closer && (
        <p className="t-caption" title={closer.detail ?? undefined}>
          {reasonText(closer, project)}
        </p>
      )}
      {(line.length > 0 || rows.length > 0) && (
        <p className="t-caption sync-foot" title={tip}>
          {line.length ? line.join(" · ") : rows[0] ? `${rows[0][0]}: ${rows[0][1]}` : null}
        </p>
      )}
      {/* every number and note, for screen readers (the line's tooltip for the mouse) */}
      <dl className="sr-only" aria-label="The numbers">
        {rows.map(([k, v]) => (
          <div key={k}>
            <dt>{k}</dt>
            <dd>{v}</dd>
          </div>
        ))}
        {notes.filter((r) => r !== closer).map((r, i) => (
          <div key={`n${i}`}>
            <dt>Note</dt>
            <dd>{reasonText(r, project)}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
