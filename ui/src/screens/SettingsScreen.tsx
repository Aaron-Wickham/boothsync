/**
 * Settings (the desktop app's MultiCut › Settings…, its own window; /settings in a browser too):
 * what new projects start from, the SoundCloud connection, where projects live, the engine.
 */
import { useEffect, useId, useState } from "react";
import { api } from "../api/client";
import type { Health, ProjectDefaults, ShotPlan, SoundCloudStatus } from "../api/types";
import { SoundCloudKey } from "../components/TracklistPanel";
import { desktop } from "../lib/desktop";
import { describeError } from "../lib/errors";
import { ENERGIES, PLANS, type Energy } from "../lib/editPanel";
import { Segmented } from "../ui/Segmented";
import { Slider } from "../ui/Slider";
import { Switch } from "../ui/Switch";

export default function SettingsScreen() {
  const motionId = useId();
  const [d, setD] = useState<ProjectDefaults | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [sc, setSc] = useState<SoundCloudStatus | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [draft, setDraft] = useState<number | null>(null); // the strength while dragged
  const app = desktop();

  useEffect(() => {
    document.title = "Settings · MultiCut";
    api.getDefaults().then(setD, (e) => setError(describeError(e, "Couldn't read the settings.")));
    api.health().then(setHealth, () => {});
    api.soundcloudStatus().then(setSc, () => {});
    void app?.version().then(setVersion);
  }, [app]);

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
          <h2 id="set-new" className="grow">
            New projects start with
          </h2>
          <span className="muted" role="status" aria-live="polite">
            {saved ? "Saved" : ""}
          </span>
        </div>
        <p className="muted help">Each project keeps its own once made. A project's Cuts and Motion panels can also save theirs here.</p>
        {d && (
          <>
            <div className="settings-row">
              <span className="term">Energy</span>
              <Segmented label="Energy" options={ENERGIES.map((e) => ({ value: e.value as number, label: e.label }))} value={d.energy} onChange={(v) => void change({ energy: v as Energy })} />
            </div>
            <div className="settings-row">
              <span className="term">Shot plan</span>
              <Segmented label="Shot plan" options={PLANS.map((p) => ({ value: p.value as ShotPlan, label: p.label }))} value={d.plan ?? "club"} onChange={(v) => void change({ plan: v as ShotPlan })} />
            </div>
            <p className="muted help">{PLANS.find((p) => p.value === (d.plan ?? "club"))?.help}</p>
            <div className="settings-row">
              <span className="term" id={motionId} />
              <Switch label="Motion" checked={motion.on} onChange={() => void change({ motion: { ...motion, on: !motion.on } })} />
              <div className="grow">
                <Slider label="Motion strength" value={draft ?? motion.intensity} min={0} max={100} step={5} disabled={!motion.on} onChange={setDraft} onCommit={(v) => { setDraft(null); void change({ motion: { ...motion, intensity: v } }); }} valueText={`${draft ?? motion.intensity}`} withNumber />
              </div>
            </div>
          </>
        )}
      </section>

      <section className="panel panel-body stack settings-group" aria-labelledby="set-sc">
        <h2 id="set-sc">SoundCloud</h2>
        <p className="muted help">Your own API key reads whole playlists, Go+ tracks too, for a project's tracklist.</p>
        {sc && <SoundCloudKey status={sc} readOnly={false} onStatus={setSc} />}
      </section>

      <section className="panel panel-body stack settings-group" aria-labelledby="set-files">
        <h2 id="set-files">Projects</h2>
        {health && (
          <div className="settings-row">
            <span className="mono path grow" title={health.default_project_dir}>
              {health.default_project_dir}
            </span>
            {app?.reveal && (
              <button type="button" className="btn" onClick={() => void app.reveal?.(health.default_project_dir)}>
                Show in Finder
              </button>
            )}
          </div>
        )}
        <p className="muted help">New projects are made here unless you pick another folder. Each keeps its analysis, edits and exports inside.</p>
      </section>

      <section className="panel panel-body stack settings-group" aria-labelledby="set-engine">
        <h2 id="set-engine">Engine</h2>
        {health ? (
          <dl className="facts">
            <div className="fact">
              <dt>Music analysis</dt>
              <dd>{health.analysis.ready ? `Ready (${health.analysis.device === "mps" ? "Apple GPU" : "CPU"})` : health.analysis.detail}</dd>
            </div>
            <div className="fact">
              <dt>ffmpeg</dt>
              <dd className="mono">{health.ffmpeg.split(" ").slice(0, 3).join(" ")}</dd>
            </div>
            {version && (
              <div className="fact">
                <dt>MultiCut</dt>
                <dd className="mono">{version}</dd>
              </div>
            )}
          </dl>
        ) : (
          <p className="muted">Checking the engine…</p>
        )}
        {app?.showLogs && (
          <button type="button" className="btn ghost" onClick={() => void app.showLogs?.()}>
            Show logs
          </button>
        )}
      </section>
    </main>
  );
}
