/**
 * Settings (the desktop app's BoothSync › Settings…, its own window; /settings in a browser too):
 * what new projects start from, the SoundCloud connection, where projects live, the engine. One row per setting.
 */
import { useCallback, useEffect, useId, useState, type FormEvent } from "react";
import { api, music } from "../api/client";
import type { Health, MusicSettingsPatch, MusicSettingsView, ProjectDefaults, ShotPlan, SoundCloudStatus } from "../api/types";
import { normalizePath } from "../lib/path";
import { Switch } from "../ui/Switch";
import { SoundCloudKey } from "../components/TracklistPanel";
import { desktop } from "../lib/desktop";
import { describeError } from "../lib/errors";
import { ENERGIES, PLANS, type Energy } from "../lib/editPanel";
import { Segmented } from "../ui/Segmented";
import { motionChoice, motionPick } from "../lib/motionPresets";

export { motionChoice };

/** /Users/me/… → ~/… */
export const shortPath = (p: string) => p.replace(/^\/Users\/[^/]+(?=\/|$)/, "~");

export default function SettingsScreen() {
  const [d, setD] = useState<ProjectDefaults | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [sc, setSc] = useState<SoundCloudStatus | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // a check that failed says so on its row, with Try again (never a row left blank or "Checking…" for ever)
  const [healthFailed, setHealthFailed] = useState(false);
  const [scFailed, setScFailed] = useState(false);
  const app = desktop();

  const checkHealth = useCallback(() => {
    setHealthFailed(false);
    api.health().then(setHealth, () => setHealthFailed(true));
  }, []);
  const checkSc = useCallback(() => {
    setScFailed(false);
    api.soundcloudStatus().then(setSc, () => setScFailed(true));
  }, []);

  useEffect(() => {
    document.title = "Settings · BoothSync";
    api.getDefaults().then(setD, (e) => setError(describeError(e, "Couldn't read the settings.")));
    checkHealth();
    checkSc();
    void app?.version().then(setVersion);
  }, [app, checkHealth, checkSc]);

  async function change(patch: Parameters<typeof api.patchDefaults>[0]) {
    setError(null);
    try {
      setD(await api.patchDefaults(patch));
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1500);
    } catch (e) {
      setError(describeError(e, "Couldn't save that. Try again."));
    }
  }

  const motion = d?.effects.motion ?? { on: true, intensity: 50 };
  const mc = motionChoice(motion);
  const ready = health?.analysis.ready;
  const ffmpeg = health?.ffmpeg.match(/version (\S+)/)?.[1];
  return (
    <main className="settings-screen">
      <h1>Settings</h1>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}

      <section className="panel panel-body stack settings-group" aria-labelledby="set-new">
        <div className="row">
          <h2 id="set-new" className="grow" title="Each project keeps its own once made. A project's Cuts and Motion panels can also save theirs here.">
            New projects
          </h2>
          <span className="ok-text settings-saved" role="status" aria-live="polite">
            {saved ? "✓ Saved" : ""}
          </span>
        </div>
        {d && (
          <>
            <div className="settings-row">
              <span className="term">Energy</span>
              <Segmented label="Energy" options={ENERGIES.map((e) => ({ value: e.value as number, label: e.label }))} value={d.energy} onChange={(v) => void change({ energy: v as Energy })} />
            </div>
            <div className="settings-row">
              <span className="term">Shot plan</span>
              <Segmented label="Shot plan" options={PLANS.map((p) => ({ value: p.value as ShotPlan, label: p.label, title: p.help }))} value={d.plan ?? "club"} onChange={(v) => void change({ plan: v as ShotPlan })} />
            </div>
            <div className="settings-row">
              <span className="term">Motion</span>
              <Segmented label="Motion" options={mc.options} value={mc.value} onChange={(v) => void change({ motion: motionPick(motion, v) })} />
            </div>
          </>
        )}
      </section>

      <MusicCard />

      <section className="panel panel-body settings-group" aria-label="SoundCloud">
        <div className="settings-row">
          <span className="term">SoundCloud</span>
          {sc ? (
            <div className="grow">
              <SoundCloudKey status={sc} readOnly={false} onStatus={setSc} compact />
            </div>
          ) : scFailed ? (
            <CheckFailed what="SoundCloud" onRetry={checkSc} />
          ) : (
            <span className="grow muted">Checking…</span>
          )}
        </div>
      </section>

      <section className="panel panel-body settings-group" aria-label="Projects">
        <div className="settings-row">
          <span className="term">Projects</span>
          {!health && healthFailed && <span className="grow muted">Not known yet</span>}
          {health && (
            <span className="mono path path-tail grow" title={`${health.default_project_dir}\nNew projects are made here unless you pick another folder.`}>
              {/* a long path gives way at its start: the folder's own name stays in view */}
              <span dir="ltr">{shortPath(health.default_project_dir)}</span>
            </span>
          )}
          {health && app?.reveal && (
            <button type="button" className="btn ghost" onClick={() => void app.reveal?.(health.default_project_dir)}>
              Show in Finder
            </button>
          )}
        </div>
      </section>

      <section className="panel panel-body settings-group" aria-label="Engine">
        <div className="settings-row">
          <span className="term">Engine</span>
          {health ? (
            <span className={`grow settings-state ${ready ? "tone-ok" : "tone-review"}`}>
              <span className="dot" aria-hidden="true" />
              {ready ? `Ready · ${health.analysis.device === "mps" ? "Apple GPU" : "CPU"}` : health.analysis.detail}
            </span>
          ) : healthFailed ? (
            <CheckFailed what="the engine" onRetry={checkHealth} />
          ) : (
            <span className="grow muted">Checking…</span>
          )}
          {app?.showLogs && (
            <button type="button" className="btn ghost" onClick={() => void app.showLogs?.()}>
              Show logs
            </button>
          )}
        </div>
      </section>

      {(version || ffmpeg) && (
        <p className="muted settings-foot">{[version && `BoothSync ${version}`, ffmpeg && `ffmpeg ${ffmpeg}`].filter(Boolean).join(" · ")}</p>
      )}
    </main>
  );
}

/** A settings row whose check failed: one line and Try again. */
function CheckFailed({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <>
      <span className="grow settings-state tone-failed" role="alert">
        <span className="dot" aria-hidden="true" />
        {`Couldn't reach ${what}`}
      </span>
      <button type="button" className="btn" onClick={onRetry}>
        Try again
      </button>
    </>
  );
}

/**
 * Settings › Music (app-wide): the music folder BoothSync looks in for the tracks a set played, learning from
 * your drop answers, and the online song lookup (AcoustID: off until you enter your own key).
 */
export function MusicCard() {
  const app = desktop();
  const folderField = useId();
  const keyField = useId();
  const noteId = useId();
  const [m, setM] = useState<MusicSettingsView | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [folderText, setFolderText] = useState("");
  const [editFolder, setEditFolder] = useState(false);
  const [key, setKey] = useState("");

  const read = useCallback(() => {
    setFailed(false);
    music.settings().then(setM, () => setFailed(true));
  }, []);
  useEffect(read, [read]);
  // learning again in the background (an answer just changed): look again once it has had time
  const updating = !!m?.learning.updating;
  useEffect(() => {
    if (!updating) return;
    const timer = setTimeout(() => {
      music.learning().then((learning) => setM((v) => (v ? { ...v, learning } : v)), () => {});
    }, 5000);
    return () => clearTimeout(timer);
  }, [updating, m?.learning]);

  async function run(work: () => Promise<MusicSettingsView | null>, fallback: string) {
    setBusy(true);
    setError(null);
    try {
      const v = await work();
      if (v) setM(v);
      return true;
    } catch (e) {
      setError(describeError(e, fallback));
      return false;
    } finally {
      setBusy(false);
    }
  }
  const patch = (p: MusicSettingsPatch, fallback = "Couldn't save that. Try again.") => run(() => music.patchSettings(p), fallback);

  async function chooseFolder() {
    const picked = await app?.pick("folder").catch(() => null);
    const path = picked?.paths[0];
    if (path) await patch({ library_folder: path }, "Couldn't use that folder. Try again.");
  }
  async function typedFolder(e: FormEvent) {
    e.preventDefault();
    const path = normalizePath(folderText);
    if (!path || busy) return;
    if (await patch({ library_folder: path }, "Couldn't use that folder. Try again.")) {
      setFolderText("");
      setEditFolder(false);
    }
  }
  async function saveKey(e: FormEvent) {
    e.preventDefault();
    if (!key.trim() || busy) return;
    if (await patch({ acoustid_key: key.trim() }, "Couldn't save the key. Try again.")) setKey("");
  }
  // learning changed (forgotten): its view comes back on its own, the rest of the settings stay
  const forget = () => run(async () => {
    const learning = await music.forget();
    return m ? { ...m, learning } : null;
  }, "Couldn't forget the answers. Try again.");

  if (!m)
    return (
      <section className="panel panel-body settings-group" aria-label="Music">
        <div className="settings-row">
          <span className="term">Music</span>
          {failed ? <CheckFailed what="the music settings" onRetry={read} /> : <span className="grow muted">Checking…</span>}
        </div>
      </section>
    );

  const n = m.learning.answers;
  const status = !m.learn_from_answers ? "" : m.learning.in_use ? " · in use" : n < m.learning.needed ? ` · needs ${m.learning.needed}` : m.learning.updating ? " · learning…" : "";
  const answersLine = n ? `Based on ${n} ${n === 1 ? "answer" : "answers"}${status}` : "No answers yet";
  const answersTitle = m.learning.in_use
    ? "Your Keep and Not a drop answers tune which possible drops are offered first."
    : `Used once there are ${m.learning.needed} answers. Your Keep and Not a drop answers tune which possible drops are offered first.`;
  const typing = !app && (!m.library_folder || editFolder);
  return (
    <section className="panel panel-body settings-group music-settings" aria-label="Music">
      <div className="settings-row">
        <span className="term">Music folder</span>
        {typing ? (
          <form className="row grow" onSubmit={typedFolder}>
            <label htmlFor={folderField} className="sr-only">
              Music folder
            </label>
            <input id={folderField} className="input mono grow" placeholder="~/Music" value={folderText} disabled={busy} spellCheck={false} autoComplete="off" onChange={(e) => setFolderText(e.target.value)} />
            <button type="submit" className="btn" disabled={busy || !folderText.trim()}>
              Use
            </button>
            {editFolder && (
              <button type="button" className="btn ghost" disabled={busy} onClick={() => setEditFolder(false)}>
                Cancel
              </button>
            )}
          </form>
        ) : (
          <>
            {m.library_folder ? (
              <span className="mono path path-tail grow" title={`${m.library_folder}\n${m.library.indexed} tracks read so far`}>
                <span dir="ltr">{shortPath(m.library_folder)}</span>
              </span>
            ) : (
              <span className="grow muted">None yet</span>
            )}
            <button type="button" className="btn" disabled={busy} title="Where your tracks are: BoothSync finds the ones a set played. Files are only read." onClick={() => (app ? void chooseFolder() : setEditFolder(true))}>
              {app ? "Choose…" : "Change…"}
            </button>
          </>
        )}
      </div>

      <div className="settings-row">
        <span className="term">Drop answers</span>
        <span className="grow">
          <Switch label="Learn from my answers" title={answersTitle} checked={m.learn_from_answers} disabled={busy} onChange={() => void patch({ learn_from_answers: !m.learn_from_answers })} />
        </span>
        <span className="muted" title={answersTitle}>
          {answersLine}
        </span>
        {n > 0 && (
          <button type="button" className="btn ghost" disabled={busy} title="Forget what was learned and the answers so far. Each project keeps its answers." onClick={() => void forget()}>
            Forget
          </button>
        )}
      </div>

      <div className="settings-row">
        <span className="term">Song lookup</span>
        {m.acoustid_key_set ? (
          <>
            <span className={`grow settings-state ${m.lookup.ready ? "tone-ok" : "tone-review"}`}>
              <span className="dot" aria-hidden="true" />
              {m.lookup.ready ? "On" : "Needs the fingerprint tool"}
            </span>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => void patch({ acoustid_key: "" })}>
              Remove key
            </button>
          </>
        ) : (
          <form className="music-key" onSubmit={saveKey}>
            <label htmlFor={keyField} className="sr-only">
              AcoustID key
            </label>
            <input id={keyField} className="input mono" type="password" placeholder="AcoustID key" value={key} disabled={busy} autoComplete="off" spellCheck={false} aria-describedby={noteId} onChange={(e) => setKey(e.target.value)} />
            <button type="submit" className="btn" disabled={busy || !key.trim()}>
              Turn on
            </button>
          </form>
        )}
      </div>
      <p id={noteId} className="muted music-note" title="AcoustID names a song from its fingerprint. The key is yours and stays on this Mac.">
        Only fingerprints are sent, never audio.
      </p>
      {!m.lookup.fpcalc && (
        <p className="muted music-note" title={m.lookup.detail ?? undefined}>
          The fingerprint tool isn't installed: brew install chromaprint
        </p>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
