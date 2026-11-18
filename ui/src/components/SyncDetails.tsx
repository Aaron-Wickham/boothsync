import type { Project, SyncReason } from "../api/types";
import { reasonText } from "../lib/reasons";
import { Disclosure } from "../ui/Panel";

interface Props {
  project: Project;
  /** Warnings first. */
  reasons: SyncReason[];
  checked: boolean;
  /** A decided result keeps its warnings on file, quietly. */
  decided: boolean;
  rows: [string, string][];
}

/** The engine's own words and numbers, folded: reasons with their Why?, then the numbers as a two-column list. */
export default function SyncDetails({ project, reasons, checked, decided, rows }: Props) {
  return (
    <Disclosure title="Details">
      <div className="stack sync-details">
        {reasons.length > 0 && (
          <ul className="reasons plain" aria-label="Why this needs a look">
            {checked && (
              <li className="reason info">
                <span className="reason-short">Checked by you</span>
              </li>
            )}
            {reasons.map((r, i) => {
              const warn = r.level === "warn" && !checked && !decided;
              const text = reasonText(r, project);
              return (
                <li key={`${r.code}:${i}`} className={`reason ${warn ? "warn" : "info"}`}>
                  {warn ? (
                    <>
                      <span className="wi warn" aria-hidden="true">
                        ▲
                      </span>
                      <span className="sr-only">Warning: </span>
                    </>
                  ) : (
                    <span className="sr-only">Note: </span>
                  )}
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
        {rows.length > 0 && (
          <dl className="details-list" aria-label="The numbers">
            {rows.map(([k, v]) => (
              <div key={k} className="details-row">
                <dt className="muted">{k}</dt>
                <dd className="mono">{v}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </Disclosure>
  );
}
