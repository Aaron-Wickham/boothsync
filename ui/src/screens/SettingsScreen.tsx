/**
 * Settings (the desktop app's MultiCut › Settings…, its own window; /settings in a browser too):
 * what new projects start from, the SoundCloud connection, where projects live, the engine. One row per setting.
 */
import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { EffectSetting, Health, ProjectDefaults, ShotPlan, SoundCloudStatus } from "../api/types";
import { SoundCloudKey } from "../components/TracklistPanel";
import { desktop } from "../lib/desktop";
import { describeError } from "../lib/errors";
import { ENERGIES, PLANS, type Energy } from "../lib/editPanel";
import { Segmented } from "../ui/Segmented";

/** Motion strength presets; a saved strength that is none of them shows as its own option. */
export const MOTION_PRESETS = [
  { value: 25, label: "Low" },
  { value: 50, label: "Medium" },
  { value: 75, label: "High" },
];

/** The Motion row's options and value: 0 is Off. */
export function motionChoice(m: EffectSetting): { value: number; options: { value: number; label: string; title?: string }[] } {
  const value = m.on && m.intensity > 0 ? m.intensity : 0;
  const options: { value: number; label: string; title?: string }[] = [{ value: 0, label: "Off" }, ...MOTION_PRESETS];
  if (value && !MOTION_PRESETS.some((p) => p.value === value)) {
    options.push({ value, label: String(value), title: `Strength ${value}, saved from a project` });
    options.sort((x, y) => x.value - y.value);
  }
  return { value, options };
}

/** /Users/me/… → ~/… */
export const shortPath = (p: string) => p.replace(/^\/Users\/[^/]+(?=\/|$)/, "~");

export default function SettingsScreen() {
  const [d, setD] = useState<ProjectDefaults | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [sc, setSc] = useState<SoundCloudStatus | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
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
              <Segmented label="Motion" options={mc.options} value={mc.value} onChange={(v) => void change({ motion: v === 0 ? { ...motion, on: false } : { on: true, intensity: v } })} />
            </div>
          </>
        )}
      </section>

      <section className="panel panel-body settings-group" aria-label="SoundCloud">
        <div className="settings-row">
          <span className="term">SoundCloud</span>
          <div className="grow">{sc && <SoundCloudKey status={sc} readOnly={false} onStatus={setSc} compact />}</div>
        </div>
      </section>

      <section className="panel panel-body settings-group" aria-label="Projects">
        <div className="settings-row">
          <span className="term">Projects</span>
          {health && (
            <span className="mono path grow" title={`${health.default_project_dir}\nNew projects are made here unless you pick another folder.`}>
              {shortPath(health.default_project_dir)}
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
        <p className="muted settings-foot">{[version && `MultiCut ${version}`, ffmpeg && `ffmpeg ${ffmpeg}`].filter(Boolean).join(" · ")}</p>
      )}
    </main>
  );
}
