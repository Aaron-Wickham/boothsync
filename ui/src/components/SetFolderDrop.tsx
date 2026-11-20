import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import { api } from "../api/client";
import type { FolderPlan, Project } from "../api/types";
import { desktop } from "../lib/desktop";
import { describeError } from "../lib/errors";
import { baseName } from "../lib/mediaWarnings";
import { formatDuration } from "../lib/timecode";

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/**
 * A new set's Import: drop (or choose) the whole set folder. The engine sorts it into the master,
 * a camera per device and the track files; the DJ checks the list, then Start import adds them
 * with the usual routes (master first, so every camera syncs to it).
 */
export default function SetFolderDrop({
  project,
  readOnly,
  onChanged,
  initialFolder,
  onPlanShown,
}: {
  project: Project;
  readOnly: boolean;
  onChanged: () => Promise<unknown>;
  /** a set folder picked in New project: sorted straight away (never imported until Start import) */
  initialFolder?: string | null;
  /** the plan is the one way forward (shown, and no part of it failed): the screen hides its manual parts meanwhile */
  onPlanShown?: (shown: boolean) => void;
}) {
  const titleId = useId();
  const [plan, setPlan] = useState<FolderPlan | null>(null);
  const [include, setInclude] = useState<boolean[]>([]);
  const [useMaster, setUseMaster] = useState(true);
  const [useTracks, setUseTracks] = useState(true);
  const [reading, setReading] = useState(false);
  const [starting, setStarting] = useState(false);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // a Start import that couldn't add everything: the rest is added by hand, so the manual parts come back
  const [partial, setPartial] = useState(false);
  const shown = plan !== null && !partial;
  const report = useRef(onPlanShown);
  report.current = onPlanShown;
  useEffect(() => {
    report.current?.(shown);
  }, [shown]);
  useEffect(() => () => report.current?.(false), []);

  async function read(path: string) {
    setError(null);
    setReading(true);
    try {
      const p = await api.sortFolder(project.id, path);
      setPartial(false);
      setPlan(p);
      setInclude(p.cameras.map((c) => c.include));
      setUseMaster(p.master !== null);
      setUseTracks(p.tracks.length > 0);
    } catch (e) {
      setError(describeError(e, "Couldn't read that folder. Try again."));
    } finally {
      setReading(false);
    }
  }

  // New project's set folder: read once, so the plan is there when Import opens
  const readInitial = useRef(false);
  useEffect(() => {
    if (!initialFolder || readInitial.current) return;
    readInitial.current = true;
    void read(initialFolder);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialFolder]);

  async function choose() {
    setError(null);
    try {
      const { paths } = await api.pick("folder");
      if (paths[0]) await read(paths[0]);
    } catch (e) {
      setError(describeError(e, "Couldn't open the picker. Try again."));
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setOver(false);
    const file = e.dataTransfer.files[0];
    const app = desktop();
    if (!file) return;
    if (!app) {
      setError("A browser can't tell where a dropped folder is. Choose the folder instead.");
      return;
    }
    void read(app.pathForFile(file));
  }

  async function start() {
    if (!plan || starting) return;
    setStarting(true);
    setError(null);
    const failed: string[] = [];
    try {
      if (useMaster && plan.master) await api.setMaster(project.id, plan.master.path);
    } catch (e) {
      failed.push(`the master (${describeError(e, "", { plainOnly: true })})`.replace(" ()", ""));
    }
    for (const [i, cam] of plan.cameras.entries()) {
      if (!include[i]) continue;
      try {
        const c = await api.addCamera(project.id, cam.label);
        await api.importFiles(project.id, c.id, cam.files);
      } catch {
        failed.push(cam.label);
      }
    }
    if (useTracks && plan.tracks.length && (useMaster ? plan.master : project.master_audio)) {
      try {
        await api.addTrackFiles(project.id, plan.tracks);
      } catch {
        failed.push("the track files");
      }
    }
    try {
      await onChanged();
    } catch {
      /* the jobs stream catches up */
    }
    setStarting(false);
    if (failed.length) {
      setPartial(true);
      setError(`Couldn't add ${failed.join(", ")}. Add ${failed.length === 1 ? "it" : "them"} by hand below.`);
    } else setPlan(null);
  }

  const chosen = plan ? include.filter(Boolean).length : 0;
  const nothing = plan !== null && chosen === 0 && !(useMaster && plan.master) && !(useTracks && plan.tracks.length);
  const left = plan ? plan.left_out.long_audio + plan.left_out.unreadable + plan.left_out.over_limit : 0;

  return (
    <section className="set-drop" aria-labelledby={titleId}>
      {!plan ? (
        <div
          className={`set-drop-zone${over ? " over" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(true);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={onDrop}
          aria-busy={reading}
        >
          <span className="set-drop-icon" aria-hidden="true">
            ⇣
          </span>
          <h2 id={titleId} title="MultiCut finds the master audio, each camera's footage and any track files, then syncs everything by itself.">
            {reading ? "Reading the folder…" : "Drop the whole set folder"}
          </h2>
          <p className="sr-only">MultiCut finds the master audio, each camera's footage and any track files, then syncs everything by itself.</p>
          <div className="row">
            <button type="button" className="btn primary lg" disabled={readOnly || reading} onClick={() => void choose()}>
              {reading ? "Reading…" : "Choose set folder…"}
            </button>
          </div>
          <p className="hint">Or add the master and each camera one by one below.</p>
        </div>
      ) : (
        <div className="panel panel-body stack set-plan">
          <h2 id={titleId}>
            Found in “{baseName(plan.folder)}” <span className="muted">· check, then start</span>
          </h2>
          <ul className="set-plan-list">
            {plan.master && (
              <li>
                <label className="check">
                  <input type="checkbox" checked={useMaster} onChange={(e) => setUseMaster(e.target.checked)} />
                  <span className="set-plan-kind">Master</span>{" "}
                  <span>{baseName(plan.master.path)}</span>{" "}
                  <span className="muted mono">{formatDuration(plan.master.duration_s)}</span>
                </label>
              </li>
            )}
            {!plan.master && (
              <li className="muted">No master audio found: choose it below after the import.</li>
            )}
            {plan.cameras.map((c, i) => (
              <li key={`${c.label}-${i}`}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={include[i] ?? false}
                    onChange={(e) => setInclude((cur) => cur.map((v, j) => (j === i ? e.target.checked : v)))}
                  />
                  <span className="set-plan-kind">Camera</span>{" "}
                  <span>{c.label}</span>{" "}
                  <span className="muted">
                    {c.device !== "Camera" ? `${c.device} · ` : ""}
                    {plural(c.clips, "clip")} · <span className="mono">{formatDuration(c.duration_s)}</span>
                    {!c.include && " · looks like finished videos"}
                  </span>
                </label>
              </li>
            ))}
            {plan.tracks.length > 0 && (
              <li>
                <label className="check">
                  <input type="checkbox" checked={useTracks} onChange={(e) => setUseTracks(e.target.checked)} />
                  <span className="set-plan-kind">Tracks</span>{" "}
                  <span>{plural(plan.tracks.length, "track file")}</span>{" "}
                  <span className="muted">name the songs where each plays</span>
                </label>
              </li>
            )}
          </ul>
          {left > 0 && (
            <p className="hint">
              {[
                plan.left_out.long_audio && `${plural(plan.left_out.long_audio, "long audio file")} left out`,
                plan.left_out.unreadable && `${plural(plan.left_out.unreadable, "file")} MultiCut can't read`,
                plan.left_out.over_limit && `${plural(plan.left_out.over_limit, "file")} past the first 400`,
              ]
                .filter(Boolean)
                .join(" · ")}
              .
            </p>
          )}
          {plan.skipped && plan.skipped.length > 0 && (
            <p className="hint">Skipped: {plan.skipped.map((s) => `${s.folder} (${s.reason})`).join(", ")}</p>
          )}
          <div className="row">
            <button type="button" className="btn ghost" disabled={starting} onClick={() => setPlan(null)}>
              Choose another folder
            </button>
            <span className="grow" />
            <button type="button" className="btn primary" disabled={readOnly || starting || nothing} onClick={() => void start()}>
              {starting ? "Starting…" : "Start import"}
            </button>
          </div>
        </div>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
