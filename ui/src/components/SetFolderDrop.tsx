import { useEffect, useId, useRef, useState, type DragEvent } from "react";
import { api } from "../api/client";
import type { FolderPlan, Project, Removed } from "../api/types";
import { desktop } from "../lib/desktop";
import { describeError } from "../lib/errors";
import { baseName } from "../lib/mediaWarnings";
import { isAudioPath } from "../lib/roomSound";
import { useSettingSteps } from "../lib/settingSteps";
import { outAndBack, takeRecordings } from "../lib/takeOut";
import { formatDuration } from "../lib/timecode";
import { Icon } from "../ui/Icon";

/** What a Start import has added already, by its place in the list. */
interface Added {
  master: boolean;
  tracks: boolean;
  cams: Record<number, true>;
  rooms: Record<number, true>;
}
const NONE_ADDED: Added = { master: false, tracks: false, cams: {}, rooms: {} };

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
  onOpen,
  onSounds,
}: {
  project: Project;
  readOnly: boolean;
  onChanged: () => Promise<unknown>;
  /** a set folder picked in New project: sorted straight away (never imported until Start import) */
  initialFolder?: string | null;
  /** the plan is the one way forward (shown, and no part of it failed): the screen hides its manual parts meanwhile */
  onPlanShown?: (shown: boolean) => void;
  /** a list is up (also after a part of it failed): the screen keeps this card mounted so Try again still has it */
  onOpen?: (open: boolean) => void;
  /** sound files were dropped, not a folder: the screen adds them */
  onSounds?: (paths: string[]) => void;
}) {
  const titleId = useId();
  const [plan, setPlan] = useState<FolderPlan | null>(null);
  const [include, setInclude] = useState<boolean[]>([]);
  const [useMaster, setUseMaster] = useState(true);
  const [useTracks, setUseTracks] = useState(true);
  const [useRooms, setUseRooms] = useState<boolean[]>([]);
  const [reading, setReading] = useState(false);
  const [starting, setStarting] = useState(false);
  const [over, setOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // a Start import that couldn't add everything: the rest is added by hand, so the manual parts come back
  const [partial, setPartial] = useState(false);
  // what a Start import already added: a finished row is never added twice, and a camera that was made but whose
  // files didn't start is reused (by its id) when Start import is pressed again
  const [added, setAdded] = useState<Added>(NONE_ADDED);
  const made = useRef<Record<number, string>>({});
  const shown = plan !== null && !partial;
  const report = useRef(onPlanShown);
  report.current = onPlanShown;
  const reportOpen = useRef(onOpen);
  reportOpen.current = onOpen;
  useEffect(() => {
    report.current?.(shown);
  }, [shown]);
  const isOpen = plan !== null;
  useEffect(() => {
    reportOpen.current?.(isOpen);
  }, [isOpen]);
  useEffect(
    () => () => {
      report.current?.(false);
      reportOpen.current?.(false);
    },
    [],
  );

  async function read(path: string, files?: string[]) {
    setError(null);
    setReading(true);
    try {
      const p = await (files ? api.sortFolder(project.id, path, files) : api.sortFolder(project.id, path));
      setPartial(false);
      setAdded(NONE_ADDED);
      made.current = {};
      setPlan(p);
      setInclude(p.cameras.map((c) => c.include));
      setUseRooms((p.rooms ?? []).map(() => true));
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
    // read() is new on every render, and this reads once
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
    if (readOnly || reading) return;
    const file = e.dataTransfer.files[0];
    const app = desktop();
    if (!file) return;
    if (!app) {
      setError("A browser can't tell where a dropped folder is. Choose the folder instead.");
      return;
    }
    const paths = [...e.dataTransfer.files].map((f) => app.pathForFile(f));
    if (onSounds && paths.every(isAudioPath)) onSounds(paths);
    else void read(paths[0], paths);
  }

  const steps = useSettingSteps();
  const rooms = plan?.rooms ?? [];
  /** no music in the project, and none ticked: room sound and track files can't come in */
  const needsMusic = !project.master_audio && !(useMaster && plan?.master);
  async function start() {
    if (!plan || starting) return;
    setStarting(true);
    setError(null);
    const failed: string[] = [];
    const done = { master: added.master, tracks: added.tracks, cams: { ...added.cams }, rooms: { ...added.rooms } };
    if (useMaster && plan.master && !done.master) {
      try {
        await (plan.master.parts ? api.setMaster(project.id, plan.master.path, plan.master.parts) : api.setMaster(project.id, plan.master.path));
        done.master = true;
      } catch (e) {
        failed.push(`the music (${describeError(e, "", { plainOnly: true })})`.replace(" ()", ""));
      }
    }
    const cams: { id: string; label: string; send: () => Promise<unknown> }[] = [];
    const addCameras = async () => {
      for (const [i, cam] of plan.cameras.entries()) {
        if (!include[i] || done.cams[i]) continue;
        try {
          // made on an earlier try whose files didn't start: the same camera, not a second one
          const id = made.current[i] ?? (made.current[i] = (await api.addCamera(project.id, cam.label)).id);
          const send = () => api.importFiles(project.id, id, cam.files);
          await send();
          cams.push({ id, label: cam.label, send });
          done.cams[i] = true;
        } catch {
          failed.push(cam.label);
        }
      }
    };
    if (plan.cameras.some((_, i) => include[i] && !done.cams[i])) {
      const picked = plan.cameras.filter((_, i) => include[i] && !done.cams[i]);
      await steps.change(picked.length === 1 ? `Add ${picked[0].label}` : `Add ${picked.length} cameras`, async () => {
        await addCameras();
        if (!cams.length) return null;
        // `back`: it is there again, but its files are still to be sent
        let held: { cam: (typeof cams)[number]; removed: Removed; back?: boolean }[] = [];
        const changed = () => onChanged().then(() => true, () => true);
        return {
          undo: async () => {
            held = held.filter((h) => !h.back);
            for (const cam of [...cams].reverse()) if (!held.some((h) => h.cam === cam)) held.push({ cam, removed: (await api.deleteCamera(project.id, cam.id)).removed });
            return changed();
          },
          redo: async () => {
            const out = held.filter((h) => !h.back);
            if (out.length) await api.putBack(project.id, out.map((h) => h.removed));
            // those taken back before their files were read: sent again, and still to do when that fails
            held = held.filter((h) => !h.removed.recs.length).map((h) => ({ ...h, back: true }));
            for (const h of [...held]) {
              await h.cam.send();
              held = held.filter((x) => x !== h);
            }
            return changed();
          },
        };
      });
    }
    // after the music: a sound file is the music while there is none, and the tracks are found in it
    const hasMusic = (useMaster && plan.master && done.master) || !!project.master_audio;
    if (hasMusic) {
      // all at once: the parts of one long recording become one
      const add = rooms.flatMap((_, i) => (useRooms[i] && !done.rooms[i] ? [i] : []));
      if (add.length) {
        try {
          await steps.change("Add room sound", async () => {
            const { added: recs } = await api.addSounds(project.id, add.flatMap((i) => rooms[i].files));
            if (!recs.length) return null;
            const { out, back } = outAndBack(project.id, takeRecordings(project.id, recs), onChanged);
            return { undo: out, redo: back };
          });
          for (const i of add) done.rooms[i] = true;
        } catch {
          failed.push("the room sound");
        }
      }
    } else if (!needsMusic && rooms.some((_, i) => useRooms[i] && !done.rooms[i])) failed.push("the room sound");
    if (!hasMusic) {
      if (!needsMusic && useTracks && plan.tracks.length && !done.tracks) failed.push("the track files");
    } else if (useTracks && plan.tracks.length && !done.tracks) {
      try {
        await api.addTrackFiles(project.id, plan.tracks);
        done.tracks = true;
      } catch {
        failed.push("the track files");
      }
    }
    setAdded(done);
    try {
      await onChanged();
    } catch {
      /* the jobs stream catches up */
    }
    setStarting(false);
    if (failed.length) {
      setPartial(true);
      setError(`Couldn't add ${failed.join(", ")}. Try again, or add ${failed.length === 1 ? "it" : "them"} by hand below.`);
    } else setPlan(null);
  }

  // what Start import would still add: ticked rows that are not in yet
  const chosen = plan ? include.filter((on, i) => on && !added.cams[i]).length : 0;
  const roomsLeft = !needsMusic && rooms.some((_, i) => useRooms[i] && !added.rooms[i]);
  const nothing = plan !== null && chosen === 0 && !roomsLeft && !(useMaster && plan.master && !added.master) && !(!needsMusic && useTracks && plan.tracks.length && !added.tracks);
  const addedMark = (
    <span className="row muted set-plan-added">
      <Icon name="check" />
      Added
    </span>
  );
  const what = project.event ? "event" : "set";
  const left = plan ? plan.left_out.long_audio + plan.left_out.unreadable + plan.left_out.over_limit : 0;

  return (
    <section className="set-drop" aria-labelledby={titleId}>
      {!plan ? (
        <div
          className={`set-drop-zone${over ? " over" : ""}`}
          onDragOver={(e) => {
            e.preventDefault();
            setOver(!readOnly && !reading);
          }}
          onDragLeave={() => setOver(false)}
          onDrop={onDrop}
          aria-busy={reading}
        >
          <Icon name="folderOpen" size={20} className="set-drop-icon" />
          <h2 id={titleId} title="BoothSync finds the music, each camera's footage and any track files, then syncs everything by itself.">
            {reading ? "Reading the folder…" : `Drop the whole ${what} folder`}
          </h2>
          <p className="sr-only">BoothSync finds the music, each camera's footage and any track files, then syncs everything by itself.</p>
          <div className="row">
            <button type="button" className="btn primary lg" disabled={readOnly || reading} onClick={() => void choose()}>
              {reading ? "Reading…" : `Choose ${what} folder…`}
            </button>
          </div>
          <p className="hint">Or add them one by one below.</p>
        </div>
      ) : (
        <div className="panel panel-body stack set-plan">
          <h2 id={titleId}>
            Found in “{baseName(plan.folder)}”
          </h2>
          <ul className="set-plan-list">
            {plan.master && (
              <li>
                <label className="check">
                  <input type="checkbox" checked={useMaster} disabled={added.master || starting} onChange={(e) => setUseMaster(e.target.checked)} />
                  <span className="set-plan-kind">Music</span>{" "}
                  <span title={plan.master.parts?.map(baseName).join(", ")}>{baseName(plan.master.path)}</span>{" "}
                  <span className="muted">
                    {plan.master.parts && `${plural(plan.master.parts.length, "file")} · `}
                    <span className="mono">{formatDuration(plan.master.duration_s)}</span>
                  </span>
                  {added.master && addedMark}
                </label>
              </li>
            )}
            {!plan.master && (
              <li className="muted" title="Choose the music below after the import.">No music found</li>
            )}
            {plan.cameras.map((c, i) => (
              <li key={`${c.label}-${i}`}>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={include[i] ?? false}
                    disabled={!!added.cams[i] || starting}
                    onChange={(e) => setInclude((cur) => cur.map((v, j) => (j === i ? e.target.checked : v)))}
                  />
                  <span className="set-plan-kind">Camera</span>{" "}
                  <span>{c.label}</span>{" "}
                  <span className="muted">
                    {c.device !== "Camera" ? `${c.device} · ` : ""}
                    {plural(c.clips, "clip")} · <span className="mono">{formatDuration(c.duration_s)}</span>
                    {!c.include && " · looks like finished videos"}
                  </span>
                  {added.cams[i] && addedMark}
                </label>
              </li>
            ))}
            {rooms.map((r, i) => (
              <li key={r.files[0]}>
                <label className="check">
                  <input type="checkbox" checked={!needsMusic && (useRooms[i] ?? false)} disabled={!!added.rooms[i] || starting || needsMusic} onChange={(e) => setUseRooms((cur) => cur.map((v, j) => (j === i ? e.target.checked : v)))} />
                  <span className="set-plan-kind">Room sound</span>{" "}
                  <span title={r.files.map(baseName).join(", ")}>{r.label}</span>{" "}
                  <span className="muted">
                    {r.files.length > 1 && `${plural(r.files.length, "file")} · `}
                    <span className="mono">{formatDuration(r.duration_s)}</span>
                  </span>
                  {added.rooms[i] ? addedMark : needsMusic && <span className="muted">Needs the music</span>}
                </label>
              </li>
            ))}
            {plan.tracks.length > 0 && (
              <li>
                <label className="check">
                  <input type="checkbox" checked={!needsMusic && useTracks} disabled={added.tracks || starting || needsMusic} onChange={(e) => setUseTracks(e.target.checked)} />
                  <span className="set-plan-kind">Tracks</span>{" "}
                  <span>{plural(plan.tracks.length, "track file")}</span>{" "}
                  {added.tracks ? addedMark : needsMusic && <span className="muted">Needs the music</span>}
                </label>
              </li>
            )}
          </ul>
          {(left > 0 || (plan.skipped && plan.skipped.length > 0)) && (
            <LeftOut plan={plan} />
          )}
          <div className="row wrap">
            <button type="button" className="btn ghost" disabled={starting} onClick={() => setPlan(null)}>
              {partial ? "Close the list" : "Choose another folder"}
            </button>
            <span className="grow" />
            <button type="button" className="btn primary" disabled={readOnly || starting || nothing} onClick={() => void start()}>
              {starting ? "Starting…" : partial ? "Try again" : "Start import"}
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

/** What the sort left out, as one quiet line: the count on screen, the list in its tooltip and for screen readers. */
function LeftOut({ plan }: { plan: FolderPlan }) {
  const parts = [
    plan.left_out.long_audio && `${plural(plan.left_out.long_audio, "long audio file")} left out`,
    plan.left_out.unreadable && `${plural(plan.left_out.unreadable, "file")} BoothSync can't read`,
    plan.left_out.over_limit && `${plural(plan.left_out.over_limit, "file")} past the first 400`,
  ].filter((x): x is string => !!x);
  const skipped = plan.skipped?.length ? `Skipped: ${plan.skipped.map((s) => `${s.folder} (${s.reason})`).join(", ")}` : null;
  const full = [parts.length ? `${parts.join(" · ")}.` : null, ...(plan.refused ?? []), skipped].filter(Boolean).join(" ");
  // one fact on screen: the first, and how many more are in the tooltip
  const facts = [...parts, ...(plan.skipped?.length ? [`${plural(plan.skipped.length, "folder")} skipped`] : [])];
  const short = facts.length > 1 ? `${facts[0]} · +${facts.length - 1} more` : facts[0];
  return (
    <p className="hint" title={full}>
      <span aria-hidden="true">{short}</span>
      <span className="sr-only">{full}</span>
    </p>
  );
}
