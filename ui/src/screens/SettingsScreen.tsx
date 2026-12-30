/**
 * Settings (the desktop app's BoothSync › Settings…, its own window; /settings in a browser too):
 * what new projects start from and where they are saved, music, the SoundCloud connection, versions. One list of
 * sections with one label column; in a browser it stands in the home shell, in the app it is the whole window.
 */
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from "react";
import { api, music } from "../api/client";
import type { EffectSetting, EffectSettings, Health, LookSettings, MusicSettingsPatch, MusicSettingsView, ProjectDefaults, SavedLook, SoundCloudStatus } from "../api/types";
import { normalizePath } from "../lib/path";
import { Switch } from "../ui/Switch";
import { ConnectAi } from "../components/ConnectAi";
import ConfirmDialog from "../components/ConfirmDialog";
import { FolderPath, folderText, useFolderPick } from "../components/FolderPick";
import { LookStrip } from "../components/cuts/LookStrip";
import { MotionArt } from "../components/motion/MotionArt";
import { numbersOf } from "../components/motion/Presets";
import { SoundCloudKey } from "../components/TracklistPanel";
import { desktop } from "../lib/desktop";
import { describeError } from "../lib/errors";
import { presetOf } from "../lib/motionNumbers";
import { useMotionCatalogue } from "../lib/useMotionCatalogue";
import { LOOKS, lookLine, lookOf } from "../lib/looks";
import { useLooks } from "../lib/useLooks";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { useEngineLost } from "../lib/engine";
import { Notice } from "../ui/Notice";
import { Disclosure } from "../ui/Panel";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { Skeleton } from "../ui/Skeleton";
import { SlowNote } from "../ui/SlowNote";
import { StatusDot } from "../ui/StatusDot";
import { TileGrid } from "../ui/Tile";

/** /Users/me/… → ~/… */
export const shortPath = (p: string) => p.replace(/^\/Users\/[^/]+(?=\/|$)/, "~");

/** The Motion tiles' place while the presets load. */
function MotionTilesLoading() {
  return (
    <div className="grow settings-motion-wait" role="group" aria-busy="true" aria-label="Loading the Motion presets">
      {[0, 1, 2, 3, 4].map((i) => (
        <Skeleton key={i} height="100%" />
      ))}
    </div>
  );
}

/** The Motion new projects start on: the same presets as the Motion step, the user's own after the app's. */
function MotionDefault({ effects, onPick }: { effects: EffectSettings; onPick: (motion: EffectSetting) => Promise<unknown> }) {
  const cat = useMotionCatalogue();
  const presets = cat.data?.presets;
  if (!presets) return cat.failed ? <CheckFailed what="the Motion presets" onRetry={cat.retry} /> : <MotionTilesLoading />;
  const now = presetOf({ own: effects.motion, below: [], kind: null }, effects, presets);
  return (
    <div className="grow">
      <TileGrid
        label="Motion"
        className="motion-presets"
        min={112}
        value={now?.id ?? null}
        onChange={(id) => {
          const p = presets.find((x) => x.id === id);
          if (p) void onPick(p.setting);
        }}
        options={presets.map((p) => ({ value: p.id, name: p.name, title: p.detail || undefined, picture: <MotionArt numbers={numbersOf(p)} on={p.setting.on} /> }))}
      />
      {!now && <p className="t-caption tiles-custom">Now: Custom</p>}
    </div>
  );
}

/** The Look's tiles' place while the settings load: four, as the app has. */
function LookTilesLoading() {
  return (
    <div className="grow settings-look-wait" role="group" aria-busy="true" aria-label="Loading the Looks">
      {LOOKS.map((l) => (
        <Skeleton key={l.id} height="100%" />
      ))}
    </div>
  );
}

/** The Look new projects start with: the same tiles as Cuts, the user's own after the app's. */
function LookDefault({ defaults, onPick }: { defaults: ProjectDefaults; onPick: (look: LookSettings) => Promise<unknown> }) {
  const { own, again } = useLooks(); // a list that didn't load leaves the app's four, and is asked for again when the engine is back
  const lost = useEngineLost();
  useEffect(() => {
    if (!lost) again();
  }, [lost, again]);
  const looks: SavedLook[] = [...LOOKS, ...own];
  /** the pick being saved: its tile is lit at once, and what is stored lights again if it can't be */
  const [picked, setPicked] = useState<LookSettings | null>(null);
  const last = useRef<LookSettings | null>(null);
  const id = useId();
  const now = lookOf(picked ?? defaults, looks);
  const pick = async (look: LookSettings) => {
    last.current = look;
    setPicked(look);
    await onPick(look);
    if (last.current === look) setPicked(null);
  };
  return (
    <div className="grow">
      <TileGrid
        label="Look"
        className="looks"
        describedBy={now ? undefined : id}
        value={now?.id ?? null}
        onChange={(v) => {
          const l = looks.find((x) => x.id === v);
          if (l && l.id !== now?.id) void pick({ ...l.settings });
        }}
        options={looks.map((l) => ({ value: l.id, name: l.name, caption: lookLine(l), picture: <LookStrip settings={l.settings} /> }))}
      />
      {!now && (
        <p id={id} className="t-caption tiles-custom">
          Now: Custom
        </p>
      )}
    </div>
  );
}

export default function SettingsScreen() {
  const lost = useEngineLost();
  const [d, setD] = useState<ProjectDefaults | null>(null);
  const [health, setHealth] = useState<Health | null>(null);
  const [sc, setSc] = useState<SoundCloudStatus | null>(null);
  const [version, setVersion] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // a check that failed says so on its row, with Try again (never a row left blank or "Checking…" for ever)
  const [loadFailed, setLoadFailed] = useState(false);
  const [healthFailed, setHealthFailed] = useState(false);
  const [scFailed, setScFailed] = useState(false);
  const app = desktop();

  /** the requests asked for, and the last whose answer is on screen: an older answer that comes after it is left out */
  const asked = useRef(0);
  const answered = useRef(0);
  const take = useCallback((mine: number, v: ProjectDefaults) => {
    if (mine < answered.current) return;
    answered.current = mine;
    setD(v);
  }, []);
  const loadDefaults = useCallback(() => {
    const mine = ++asked.current;
    setError(null);
    setLoadFailed(false);
    api.getDefaults().then((v) => take(mine, v), (e) => {
      setError(describeError(e, "Couldn't read the settings.", { plainOnly: true }));
      setLoadFailed(true);
    });
  }, [take]);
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
    loadDefaults();
    checkHealth();
    checkSc();
    void app?.version().then(setVersion);
  }, [app, loadDefaults, checkHealth, checkSc]);
  // the engine is back: what couldn't be read is read now
  const was = useRef(lost);
  useEffect(() => {
    const back = was.current && !lost;
    was.current = lost;
    if (!back) return;
    if (loadFailed) loadDefaults();
    checkHealth();
    checkSc();
  }, [lost, loadFailed, loadDefaults, checkHealth, checkSc]);

  async function change(patch: Parameters<typeof api.patchDefaults>[0]) {
    const mine = ++asked.current;
    setError(null);
    try {
      take(mine, await api.patchDefaults(patch));
      setSaved(true);
      window.setTimeout(() => setSaved(false), 1500);
    } catch (e) {
      setError(describeError(e, "Couldn't save that. Try again."));
    }
  }

  const ready = health?.analysis.ready;
  const ffmpeg = health?.ffmpeg.match(/version (\S+)/)?.[1];
  return (
    <main className="home-main settings-screen">
      <div className="home-head">
        <h1>Settings</h1>
      </div>
      {/* in a browser the bar above says the engine is gone; the desktop Settings window has no bar */}
      {error && !(lost && loadFailed && !app) && (
        <Notice tone="error" role="alert" action={loadFailed ? { label: "Try again", onClick: loadDefaults } : undefined}>
          {error}
        </Notice>
      )}

      <Section
        title="New projects"
        action={
          <span className="t-caption settings-saved" role="status" aria-live="polite">
            {saved && (
              <>
                <Icon name="check" size={14} /> Saved
              </>
            )}
          </span>
        }
      >
        {!d &&
          (["Look", "Motion"] as const).map((label) => (
            <Row key={label} label={label} aligned className={loadFailed ? undefined : "settings-tiles"}>
              {loadFailed ? <span className="grow muted">Not known yet</span> : label === "Look" ? <LookTilesLoading /> : <MotionTilesLoading />}
            </Row>
          ))}
        {!d && !loadFailed && <SlowNote />}
        {d && (
          <>
            <Row label="Look" aligned className="settings-tiles">
              <LookDefault defaults={d} onPick={(look) => change({ look })} />
            </Row>
            <Row label="Motion" aligned className="settings-tiles">
              <MotionDefault effects={d.effects} onPick={(motion) => change({ motion })} />
            </Row>
          </>
        )}
        <Row label="Saved in" aligned className="settings-row">
          {health ? (
            <span className="path path-tail grow" title={`${health.default_project_dir}\nNew projects are made here unless you pick another folder.`}>
              {/* a long path gives way at its start: the folder's own name stays in view */}
              <span dir="ltr">{shortPath(health.default_project_dir)}</span>
            </span>
          ) : (
            <span className="grow muted">{healthFailed ? "Not known yet" : "Checking…"}</span>
          )}
          {health && app?.reveal && <Button onClick={() => void app.reveal?.(health.default_project_dir)}>Show in Finder</Button>}
        </Row>
      </Section>

      {d ? (
        d.export_folder !== undefined && <ExportsCard folder={d.export_folder} onChange={(export_folder) => change({ export_folder })} />
      ) : (
        <Section title="Exports">
          <Row label="Saves to" aligned className="settings-row">
            <span className="grow muted">{loadFailed ? "Not known yet" : "Checking…"}</span>
          </Row>
        </Section>
      )}

      <MusicCard />

      <Section title="SoundCloud">
        <Row label="Account" aligned className="settings-row">
          {sc ? (
            <SoundCloudKey status={sc} readOnly={false} onStatus={setSc} compact />
          ) : scFailed ? (
            <CheckFailed what="SoundCloud" onRetry={checkSc} />
          ) : (
            <span className="grow muted">Checking…</span>
          )}
        </Row>
      </Section>

      <ConnectAi />

      <Section title="About">
        <Row label="Analysis" aligned className="settings-row">
          {health ? (
            <span className="grow settings-state">
              <StatusDot kind={ready ? "ok" : "review"} />
              {ready ? "Ready" : health.analysis.detail}
            </span>
          ) : healthFailed ? (
            <CheckFailed what="the music analysis" onRetry={checkHealth} />
          ) : (
            <span className="grow muted">Checking…</span>
          )}
          {app?.showLogs && <Button onClick={() => void app.showLogs?.()}>Show logs</Button>}
        </Row>
        {version && (
          <ul className="plain settings-versions t-caption" aria-label="Versions">
            <li title={ffmpeg ? `ffmpeg ${ffmpeg}` : undefined}>BoothSync {version}</li>
          </ul>
        )}
      </Section>
    </main>
  );
}

/** Settings › Exports: the folder every project saves in unless it has its own. */
function ExportsCard({ folder, onChange }: { folder: string | null; onChange: (folder: string | null) => Promise<void> }) {
  const pick = useFolderPick(onChange);
  return (
    <Section title="Exports">
      <Row label="Saves to" aligned className="settings-row">
        {pick.typing ? (
          <FolderPath label="Exports folder" onPick={onChange} onCancel={() => pick.setTyping(false)} />
        ) : (
          <>
            <span className="grow folder-line" title={folder ? `${folder}\nA project can pick another folder on Export.` : "A project can pick another folder on Export."}>
              {folder ? folderText(folder) : "Each project's own folder"}
            </span>
            {folder && (
              <Button variant="ghost" title="Each project's own folder" onClick={() => void onChange(null)}>
                Reset
              </Button>
            )}
            <Button busy={pick.busy} busyLabel="Change…" aria-label="Change the exports folder" onClick={() => void pick.choose()}>
              Change…
            </Button>
          </>
        )}
      </Row>
    </Section>
  );
}

/** A settings row whose check failed: one line and Try again. */
function CheckFailed({ what, onRetry }: { what: string; onRetry: () => void }) {
  return (
    <>
      <span className="grow settings-state" role="alert">
        <StatusDot kind="failed" />
        {`Couldn't reach ${what}`}
      </span>
      <Button onClick={onRetry}>Try again</Button>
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
    let path: string | undefined;
    try {
      path = (await app?.pick("folder"))?.paths[0];
    } catch {
      return setError("Couldn't open the picker. Try again.");
    }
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
  const [askForget, setAskForget] = useState(false);
  const forget = async () => {
    await run(async () => {
      const learning = await music.forget();
      return m ? { ...m, learning } : null;
    }, "Couldn't forget the answers. Try again.");
    setAskForget(false);
  };

  if (!m)
    return (
      <Section title="Music">
        <Row label="Music folder" aligned className="settings-row">
          {failed ? <CheckFailed what="the music settings" onRetry={read} /> : <span className="grow muted">Checking…</span>}
        </Row>
      </Section>
    );

  const n = m.learning.answers;
  const status = !m.learn_from_answers ? "" : m.learning.in_use ? " · in use" : n < m.learning.needed ? ` · needs ${m.learning.needed}` : m.learning.updating ? " · learning…" : "";
  const answersLine = n ? `Based on ${n} ${n === 1 ? "answer" : "answers"}${status}` : "No answers yet";
  const answersTitle = m.learning.in_use
    ? "Your Yes and No answers tune which possible drops are offered first."
    : `Used once there are ${m.learning.needed} answers. Your Yes and No answers tune which possible drops are offered first.`;
  const typing = !app && (!m.library_folder || editFolder);
  return (
    <Section title="Music">
      <Row label="Music folder" aligned className="settings-row">
        {typing ? (
          <form className="row grow" onSubmit={typedFolder}>
            <label htmlFor={folderField} className="sr-only">
              Music folder
            </label>
            <input id={folderField} className="input grow" placeholder="~/Music" value={folderText} disabled={busy} spellCheck={false} autoComplete="off" onChange={(e) => setFolderText(e.target.value)} />
            <Button type="submit" disabled={busy || !folderText.trim()}>
              Use
            </Button>
            {editFolder && (
              <Button variant="ghost" disabled={busy} onClick={() => setEditFolder(false)}>
                Cancel
              </Button>
            )}
          </form>
        ) : (
          <>
            {m.library_folder ? (
              <span className="path path-tail grow" title={`${m.library_folder}\n${m.library.indexed} tracks read so far`}>
                <span dir="ltr">{shortPath(m.library_folder)}</span>
              </span>
            ) : (
              <span className="grow muted">None yet</span>
            )}
            {m.library_folder && (
              <Button variant="ghost" disabled={busy} title="Stop looking there. Your files stay as they are." onClick={() => void patch({ library_folder: null }, "Couldn't remove the folder. Try again.")}>
                Remove
              </Button>
            )}
            <Button disabled={busy} title="Where your tracks are: BoothSync finds the ones a set played. Files are only read." onClick={() => (app ? void chooseFolder() : setEditFolder(true))}>
              {app ? "Choose…" : "Change…"}
            </Button>
          </>
        )}
      </Row>

      <Row label="Drop answers" aligned className="settings-row">
        <span className="grow">
          <Switch label="Learn from my answers" title={answersTitle} checked={m.learn_from_answers} disabled={busy} onChange={() => void patch({ learn_from_answers: !m.learn_from_answers })} />
        </span>
        <span className="t-label" title={answersTitle}>
          {answersLine}
        </span>
        {n > 0 && (
          <Button variant="ghost" disabled={busy} title="Forget what was learned and the answers so far. Each project keeps its answers." onClick={() => setAskForget(true)}>
            Forget
          </Button>
        )}
      </Row>
      {askForget && (
        // it can't be taken back, so it asks
        <ConfirmDialog title={n === 1 ? "Forget your answer?" : `Forget your ${n} answers?`} confirmLabel="Forget" busyLabel="Forgetting…" busy={busy} onConfirm={() => void forget()} onCancel={() => setAskForget(false)}>
          BoothSync starts learning again from your next one. Each project keeps its answers.
        </ConfirmDialog>
      )}

      <Row label="Song sections" aligned className="settings-row">
        <span className="grow">
          <Switch
            label="Use my rekordbox phrases"
            title="For songs in your rekordbox, sections follow the phrases it found. Add your track files to a set first. rekordbox is only read."
            checked={!!m.rekordbox_phrases}
            disabled={busy || (!m.rekordbox_found && !m.rekordbox_phrases)}
            onChange={() => void patch({ rekordbox_phrases: !m.rekordbox_phrases })}
          />
        </span>
        {m.rekordbox_found === false && <span className="t-label">rekordbox isn't on this Mac</span>}
      </Row>

      <Row label="Song lookup" aligned className="settings-row">
        {m.acoustid_key_set ? (
          <>
            <span className="grow settings-state">
              <StatusDot kind={m.lookup.ready ? "ok" : "review"} />
              {m.lookup.ready ? "On" : "Not ready yet"}
            </span>
            <Button variant="ghost" disabled={busy} onClick={() => void patch({ acoustid_key: "" })}>
              Remove key
            </Button>
          </>
        ) : (
          <form className="music-key" onSubmit={saveKey}>
            <label htmlFor={keyField} className="sr-only">
              Song lookup key
            </label>
            <input id={keyField} className="input" type="password" placeholder="Paste your key" value={key} disabled={busy} autoComplete="off" spellCheck={false} aria-describedby={noteId} onChange={(e) => setKey(e.target.value)} />
            <Button type="submit" disabled={busy || !key.trim()}>
              Turn on
            </Button>
          </form>
        )}
      </Row>
      <p id={noteId} className="t-caption music-note" title="AcoustID names a song from a short code made from its sound. The key is yours and stays on this Mac.">
        {m.acoustid_key_set ? "Finds song names online. Your music never leaves this Mac." : "Finds song names online, with a free key from acoustid.org. Your music never leaves this Mac."}
      </p>
      {!m.lookup.fpcalc && (
        <div className="music-note">
          <Disclosure title="How to set this up">
            <p className="t-label">Song lookup needs one free tool. Open Terminal, paste this line and press Return:</p>
            <pre className="t-data setup-line">brew install chromaprint</pre>
          </Disclosure>
        </div>
      )}
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </Section>
  );
}
