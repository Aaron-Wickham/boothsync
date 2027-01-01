/** Export while the videos picked are saved, and once they are: each one's state, the one being saved, and what is left. */
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { exportsApi } from "../api/client";
import type { Clip, ExportItem, Job, Project } from "../api/types";
import { tileName } from "../lib/clipsStep";
import { plural } from "../lib/editPanel";
import { fileSize } from "../lib/exportVideo";
import { jobErrorReason } from "../lib/errors";
import { runningPct, useJobStats } from "../lib/jobs";
import { leftText } from "../lib/timeLeft";
import type { Exports } from "../lib/useExports";
import { useCarry } from "../lib/useCarry";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Panel } from "../ui/Panel";
import { ProgressBar } from "./JobProgress";

interface Props {
  project: Project;
  exports: Exports;
  /** the videos saved in one go, in the order they are saved */
  items: ExportItem[];
  clips: Clip[];
  /** a video's picture: a clip's, or the set's (null) */
  picture: (clip: Clip | null) => ReactNode;
  onLeave: () => void;
  disabled: boolean;
}

const nameOf = (i: ExportItem) => (i.clip_id === null ? { song: "Full video", part: "" } : tileName(i.label ?? i.file));
const videos = (n: number) => plural(n, "video");

export function ExportSaving({ project, exports, items, clips, picture, onLeave, disabled }: Props) {
  const [failed, setFailed] = useState<string | null>(null);
  const jobs = useMemo(() => items.flatMap((i): Job[] => (i.job && (i.job.status === "queued" || i.job.status === "running") ? [i.job] : [])), [items]);
  const { etaMin, jobEta } = useJobStats(jobs);
  const open = items.filter((i) => i.status === "waiting" || i.status === "running");
  const done = items.filter((i) => i.status === "done");
  const wrong = items.filter((i) => i.status === "failed");
  const now = items.find((i) => i.status === "running") ?? null;
  const total = items.reduce((n, i) => n + i.bytes, 0) || 1;
  const pct = runningPct((done.reduce((n, i) => n + i.bytes, 0) + (now ? now.bytes * (now.job?.progress ?? 0) : 0)) / total);
  const at = Math.min(items.length, done.length + wrong.length + 1);
  const paused = exports.paused && open.length > 0;

  const act = (change: () => Promise<unknown>, words: string) => {
    setFailed(null);
    change().catch(() => setFailed(words));
  };
  const cancelAll = async () => {
    // the last first, so none of them starts in between
    for (const i of [...open].reverse()) await exports.apply(exportsApi.remove(i.id));
  };
  const show = done.at(-1);
  const clipOf = (i: ExportItem) => clips.find((c) => c.id === i.clip_id) ?? null;
  const picOf = (i: ExportItem) => (i.clip_id === null ? picture(null) : clipOf(i) ? picture(clipOf(i)) : <span className="clip-thumb" />);

  const tile = (i: ExportItem) => {
    const { song, part } = nameOf(i);
    return (
      <li key={i.id} className={i.clip_id === null ? "save-tile full" : "save-tile clip"}>
        {picOf(i)}
        <span className="save-tile-text">
          <span className="save-tile-name">{song}</span>
          {(part || i.status === "failed") && <span className="t-caption">{i.status === "failed" ? jobErrorReason({ error: i.error, error_code: i.error_code, retryable: true }) : part}</span>}
          {i.notes?.map((n) => (
            <span key={n} className="t-caption">
              {n}
            </span>
          ))}
        </span>
        {i.status === "done" ? (
          <span className="save-state ok">
            <Icon name="check" />
            Saved
          </span>
        ) : i.status === "running" ? (
          <span className="save-state t-data">{`${runningPct(i.job?.progress ?? 0)}%`}</span>
        ) : i.status === "failed" ? (
          <Button size="sm" disabled={disabled} aria-label={`Try again: ${nameOf(i).song}`} onClick={() => act(() => exports.apply(exportsApi.retry(i.id)), "Couldn't start it again. Try once more.")}>
            Try again
          </Button>
        ) : (
          <span className="save-state t-caption">Waiting</span>
        )}
      </li>
    );
  };
  const full = items.filter((i) => i.clip_id === null);
  const cut = items.filter((i) => i.clip_id !== null);
  const over = open.length === 0;
  // a set of an event, saved: the others can start with what it has
  const carry = useCarry(project);
  const fullSaved = over && done.some((i) => i.clip_id === null);
  const { load } = carry;
  useEffect(() => {
    if (fullSaved) void load();
  }, [fullSaved, load]);
  const more = fullSaved && carry.used === 0 ? (carry.view?.sets.filter((s) => !s.exported).length ?? 0) : 0;
  const size = fileSize(done.reduce((n, i) => n + i.bytes, 0));

  return (
    <>
      <div className="export-cols" data-cols="saving">
        <Panel title={over ? "Saved" : "Saving"} className="export-picks">
          {full.length > 0 && <ul className="plain">{full.map(tile)}</ul>}
          {cut.length > 0 && (
            <section className="group" aria-label="Clips">
              <div className="save-clips-head">
                <h3 className="t-heading">Clips</h3>
                <span className="t-label">{`${cut.filter((i) => i.status === "done").length} of ${cut.length}`}</span>
              </div>
              <ul className="plain save-clips">{cut.map(tile)}</ul>
            </section>
          )}
        </Panel>
        <Panel title={over ? (wrong.length ? "Not all saved" : "All done") : paused ? "Waiting" : "Now saving"} className="edit-panel export-now">
          {over ? (
            <div className="export-over">
              <div className="set-screen">{picture(null)}</div>
              <div className="group">
                <p className="t-title">{`${videos(done.length)} saved`}</p>
                {wrong.length > 0 && <p className="danger-text">{`${videos(wrong.length)} couldn't be saved`}</p>}
                {done.length > 0 && <p className="t-label">{size}</p>}
              </div>
              {show && (
                <Button onClick={() => act(() => exportsApi.reveal(show.id), "Couldn't show it in Finder. Try again.")}>
                  <Icon name="folder" />
                  Show in Finder
                </Button>
              )}
              {carry.used > 0 && (
                <p className="save-state ok" role="status">
                  <Icon name="check" />
                  {`Settings are on ${plural(carry.used, "set")}`}
                </p>
              )}
            </div>
          ) : (
            <div className={now?.clip_id ? "export-one clip" : "export-one"}>
              {now && <div className="export-one-picture">{picOf(now)}</div>}
              <div className="group export-one-words">
                <p className="t-title">{now ? nameOf(now).song : paused ? `${open.length} left from last time` : "Starting…"}</p>
                {now && <p className="t-label">{nameOf(now).part || project.name}</p>}
                {now && <ProgressBar pct={runningPct(now.job?.progress ?? 0)} label={`Saving ${nameOf(now).song}`} />}
                {now && (
                  <p className="export-one-left">
                    <span className="t-data">{`${runningPct(now.job?.progress ?? 0)}%`}</span>
                    {now.job && jobEta[now.job.id] !== undefined && <span className="t-label">{leftText(jobEta[now.job.id])}</span>}
                  </p>
                )}
                {!paused && full.length > 0 && cut.length > 0 && <p className="t-label">Clips are saved first, the full video last.</p>}
                {!paused && <p className="t-label">You can keep working. This goes on in Jobs.</p>}
              </div>
            </div>
          )}
        </Panel>
      </div>
      {more > 0 && (
        <section className="export-bar" aria-label="Other sets">
          <div className="export-bar-row">
            <div className="grow group">
              <p className="t-heading">{`${plural(more, "more set")} from this event`}</p>
              <p className="t-label">{`Start ${more === 1 ? "it" : "them"} with this set's settings`}</p>
            </div>
            <Button variant="primary" size="lg" disabled={disabled} onClick={carry.open}>
              Use on other sets…
            </Button>
          </div>
        </section>
      )}
      <div className="export-bar" role="region" aria-label="Save">
        {failed && (
          <p className="field-error export-bar-note" role="alert">
            {failed}
          </p>
        )}
        <div className="export-bar-row">
          {over ? (
            <p className="grow save-state ok" role="status">
              {done.length > 0 && <Icon name="check" />}
              {`${videos(done.length)} saved`}
            </p>
          ) : (
            <>
              <div className="grow group">
                <p className="t-heading">{paused ? `${videos(open.length)} left` : `Saving ${at} of ${items.length}`}</p>
                <ProgressBar pct={pct} label="Saving everything" />
              </div>
              {etaMin !== null && !paused && <span className="t-data">{leftText(etaMin)}</span>}
            </>
          )}
          {!over && (
            <Button disabled={disabled} onClick={() => act(cancelAll, "Couldn't cancel them all. Try again.")}>
              Cancel all
            </Button>
          )}
          {paused && (
            <Button variant="primary" size="lg" disabled={disabled} onClick={() => act(() => exports.apply(exportsApi.goOn()), "Couldn't go on. Try again.")}>
              Continue
            </Button>
          )}
          <Button size={over ? "lg" : "md"} variant={over && more === 0 ? "primary" : "secondary"} onClick={onLeave}>
            Save something else
          </Button>
        </div>
      </div>
      {carry.dialog}
    </>
  );
}
