import { useEffect, useId, useImperativeHandle, useRef, useState, type RefObject } from "react";
import { api } from "../api/client";
import type { Fps, Project } from "../api/types";
import { describeError } from "../lib/errors";
import { fpsKnown, fpsLabel, lengthLabel } from "../lib/mediaWarnings";
import { useLocate } from "../lib/useLocate";
import { useSettingSteps } from "../lib/settingSteps";
import { isTyping } from "../lib/shortcuts";
import { topLayerOpen } from "../ui/layers";
import { MenuButton } from "../ui/Menu";
import { Button } from "../ui/Button";
import { Segmented } from "../ui/Segmented";
import { Icon } from "../ui/Icon";
import { Notice } from "../ui/Notice";
import { Row } from "../ui/Row";
import { StatusDot } from "../ui/StatusDot";
import ConfirmDialog from "./ConfirmDialog";
import { LocateLine } from "./LocateLine";
import PathInput from "./PathInput";
import SoundKind from "./SoundKind";
import { soundRows } from "../lib/roomSound";
import { realCameras } from "../lib/sphere";

const RESOLUTIONS: [number, number][] = [
  [3840, 2160],
  [1920, 1080],
  [5312, 2988],
];
const FPS: Fps[] = [
  { num: 24000, den: 1001 },
  { num: 24, den: 1 },
  { num: 25, den: 1 },
  { num: 30000, den: 1001 },
  { num: 30, den: 1 },
  { num: 50, den: 1 },
  { num: 60000, den: 1001 },
  { num: 60, den: 1 },
];
const resLabel = (w: number, h: number) => `${w}×${h}`;

interface Props {
  project: Project;
  readOnly: boolean;
  onChanged: () => Promise<unknown>;
  /** Lets the screen's next-step strip open the picker (it does nothing while the card is busy). */
  handle?: RefObject<{ choose(): void } | null>;
  /** The card's own Choose button is accent only when true; on Import the strip owns the one primary. */
  primary: boolean;
}

/** The most common camera frame rate (first chapter of each recording); ties go to the higher rate. */
function mostCommonFps(project: Project): Fps | null {
  const counts = new Map<string, { fps: Fps; n: number }>();
  for (const r of realCameras(project).flatMap((c) => c.recordings)) {
    const f = r.media[0]?.fps;
    if (!fpsKnown(f)) continue;
    const key = fpsLabel(f);
    counts.set(key, { fps: f, n: (counts.get(key)?.n ?? 0) + 1 });
  }
  const all = [...counts.values()].sort((a, b) => b.n - a.n || b.fps.num / b.fps.den - a.fps.num / a.fps.den);
  return all[0]?.fps ?? null;
}

function kHz(hz: number | null): string | null {
  return hz == null ? null : `${Number((hz / 1000).toFixed(1))} kHz`;
}

const recordings = (n: number) => `${n} ${n === 1 ? "recording" : "recordings"}`;

/** The engine resets every sync result when the master changes; offline recordings can't be re-synced yet. */
/** Every stored song map edit on the current master (the engine keeps them with that path on replace). */
function songMapEditCount(project: Project): number {
  return Object.values(project.analysis_overrides ?? {}).reduce((n, list) => n + (list?.length ?? 0), 0);
}

function editsCopy(n: number): string {
  if (n === 0) return "";
  return ` Your ${n} song map ${n === 1 ? "edit is" : "edits are"} kept with the old music and ${n === 1 ? "comes" : "come"} back if you switch back.`;
}

function replaceCopy(total: number, offline: number): string {
  const online = total - offline;
  const resync = offline === 0 ? `All ${recordings(total)} will be lined up with the new file.` : `${recordings(online)} will be lined up with the new file.`;
  const waiting =
    offline === 0
      ? ""
      : ` ${offline} offline ${offline === 1 ? "recording" : "recordings"} ${offline === 1 ? "waits" : "wait"} until you connect ${offline === 1 ? "its" : "their"} drive and sync ${offline === 1 ? "it" : "them"}.`;
  return `Every sync result is cleared, including moves and start times set by hand. ${resync}${waiting} Your footage files are not touched.`;
}

export default function MasterPanel({ project, readOnly, onChanged, handle, primary }: Props) {
  const titleId = useId();
  const master = project.master_audio;
  const [picking, setPicking] = useState(false);
  const [applying, setApplying] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [replacePath, setReplacePath] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [replaceError, setReplaceError] = useState<string | null>(null);
  /** Settles the paste-a-path submit that opened the replace dialog. */
  const settle = useRef<((v: void | "keep") => void) | null>(null);
  const [fmt, setFmt] = useState<{ width?: number; height?: number; fps?: Fps }>({});
  const [fmtError, setFmtError] = useState<string | null>(null);
  const [fmtOpen, setFmtOpen] = useState(false);
  /** With a master set, the replacement path field is folded behind ⋯ → Paste a path… (like the camera cards). */
  const [pathOpen, setPathOpen] = useState(false);
  const cardRef = useRef<HTMLElement>(null);
  const refocusPaste = useRef(false);
  const hasMaster = master !== null;
  const focusMenu = () => cardRef.current?.querySelector<HTMLButtonElement>('button[aria-label="Music actions"]')?.focus();
  const find = useLocate(project.id, "master", !!master && project.master_offline, onChanged, () => {
    if (document.activeElement === document.body) focusMenu();
  });
  // Also after a first master set from the always-open field: it folds away, so focus lands on the ⋯ menu, not the page.
  useEffect(() => {
    if (!pathOpen && hasMaster && refocusPaste.current) {
      refocusPaste.current = false;
      // the field opened from the ⋯ menu (or was the only way in): focus goes to that menu
      focusMenu();
    }
  }, [pathOpen, hasMaster]);
  const foldPath = () => {
    refocusPaste.current = true;
    setPathOpen(false);
  };

  /**
   * Set the master; then queue sync for recordings that have a proxy and no sync (and no sync job already).
   * The master is replaced on the engine once setMaster succeeds, so the project is refetched whatever happens next.
   */
  async function applyMaster(path: string) {
    const p = await api.setMaster(project.id, path);
    try {
      const active = await api.projectJobs(project.id).then(
        (js) => new Set(js.filter((j) => j.kind === "sync" && (j.status === "queued" || j.status === "running")).map((j) => j.target)),
        () => new Set<string | null>(),
      );
      const needs = soundRows(p).flatMap((c) => c.recordings).some(
        (r) => !r.offline && r.proxy_path && (p.sync[r.id]?.status ?? "pending") === "pending" && !active.has(r.id),
      );
      if (needs) await api.resync(project.id);
      setSyncError(null);
    } catch (e) {
      setSyncError(`Music added, but sync didn't start. ${describeError(e, "Try again.")}`.trim());
    } finally {
      await onChanged();
    }
  }

  async function retrySync() {
    setApplying(true);
    try {
      await api.resync(project.id);
      setSyncError(null);
      await onChanged();
    } catch (e) {
      setSyncError(`Sync still didn't start. ${describeError(e, "Try again.")}`.trim());
    } finally {
      setApplying(false);
    }
  }

  /** Replacing asks first (the returned promise settles when the dialog does); setting the first master does not. */
  function requestMaster(path: string): Promise<void | "keep"> {
    // the file already in use (picked again, or re-exported in place): no replacement to warn about;
    // the engine keeps every sync result when it is unchanged and re-syncs only when it changed
    if (master && path !== master.path) {
      setReplaceError(null);
      setReplacePath(path);
      return new Promise((resolve) => {
        settle.current = resolve;
      });
    }
    setApplying(true);
    return applyMaster(path).finally(() => setApplying(false));
  }

  async function choose() {
    setPickError(null);
    setPicking(true);
    let path: string | undefined;
    try {
      path = (await api.pick("audio")).paths[0];
    } catch (e) {
      setPickError(describeError(e, "Couldn't open the picker. Try again."));
    } finally {
      setPicking(false);
    }
    if (!path) return;
    try {
      await requestMaster(path);
    } catch (e) {
      setPickError(describeError(e, "Couldn't add the music. Try again."));
    }
  }

  function cancelReplace() {
    setReplacePath(null);
    settle.current?.("keep");
    settle.current = null;
  }

  const chooseRef = useRef(choose);
  chooseRef.current = choose;
  const idle = !readOnly && !picking && !applying && !find.busy;
  const idleRef = useRef(idle);
  idleRef.current = idle;
  useImperativeHandle(
    handle,
    () => ({
      choose: () => {
        if (idleRef.current) void chooseRef.current();
      },
    }),
    [],
  );
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.shiftKey || e.code !== "KeyM" || e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target) || topLayerOpen() || !idleRef.current) return;
      e.preventDefault();
      void chooseRef.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  async function confirmReplace() {
    if (!replacePath) return;
    setBusy(true);
    setReplaceError(null);
    try {
      await applyMaster(replacePath);
      setReplacePath(null);
      settle.current?.();
      settle.current = null;
    } catch (e) {
      setReplaceError(describeError(e, "Couldn't replace the music. Try again."));
    } finally {
      setBusy(false);
    }
  }

  const steps = useSettingSteps();
  async function saveFormat(patch: { width?: number; height?: number; fps?: Fps }) {
    setFmtError(null);
    setFmt((f) => ({ ...f, ...patch }));
    try {
      const was = Object.fromEntries((Object.keys(patch) as (keyof typeof patch)[]).map((k) => [k, project.settings[k]])) as typeof patch;
      const put = async (p: typeof patch) => {
        await api.patchSettings(project.id, p);
        await onChanged();
        return true;
      };
      await steps.save(patch.fps ? "Change the frame rate" : "Change the resolution", () => put(patch), () => put(was));
    } catch (e) {
      setFmtError(`Couldn't save the project format. ${describeError(e, "Try again.")}`.trim());
    } finally {
      setFmt({});
    }
  }

  const s = project.settings;
  const width = fmt.width ?? s.width;
  const height = fmt.height ?? s.height;
  const fps = fmt.fps ?? s.fps;
  const resOptions = RESOLUTIONS.some(([w, h]) => w === width && h === height) ? RESOLUTIONS : [...RESOLUTIONS, [width, height] as [number, number]];
  const fpsOptions = fps && !FPS.some((f) => fpsLabel(f) === fpsLabel(fps)) ? [...FPS, fps] : FPS;
  const recCount = soundRows(project).reduce((n, c) => n + c.recordings.length, 0);
  const offlineCount = soundRows(project).reduce((n, c) => n + c.recordings.filter((r) => r.offline).length, 0);
  const commonFps = mostCommonFps(project);
  const name = master ? master.path.slice(master.path.lastIndexOf("/") + 1) : "";

  const shortRes = (w: number, h: number) => (w === 3840 && h === 2160 ? "4K" : w === 1920 && h === 1080 ? "1080p" : w === 5312 && h === 2988 ? "5.3K" : resLabel(w, h));
  const formatEditor = (
    <div className="master-format" role="group" aria-label="Project format">
      <Row aligned label="Resolution">
        <Segmented
          label="Resolution"
          size="sm"
          value={resLabel(width, height)}
          disabled={readOnly}
          options={resOptions.map(([w, h]) => ({ value: resLabel(w, h), label: shortRes(w, h), title: resLabel(w, h) }))}
          onChange={(v) => {
            const [w, h] = v.split("×").map(Number);
            void saveFormat({ width: w, height: h });
          }}
        />
      </Row>
      <Row aligned label="Frame rate">
        <Segmented
          label="Frame rate"
          size="sm"
          value={fps ? fpsLabel(fps) : ""}
          disabled={readOnly}
          options={fpsOptions.map((f) => ({ value: fpsLabel(f), label: fpsLabel(f), title: commonFps && fpsLabel(f) === fpsLabel(commonFps) ? "Most of your cameras" : undefined }))}
          onChange={(v) => void saveFormat({ fps: fpsOptions.find((f) => fpsLabel(f) === v)! })}
        />
      </Row>
    </div>
  );

  return (
    <section ref={cardRef} className={`panel import-master${master ? " slim" : " panel-body stack"}`} aria-labelledby={titleId}>
      {master ? (
        <div className="master-line">
          <span className="master-pic" aria-hidden="true">
            <Icon name="music" size={20} />
          </span>
          <h2 id={titleId} className="sr-only">
            Music
          </h2>
          <span className="t-title master-name" title={[master.path, kHz(master.audio_sample_rate), master.bit_depth != null ? `${master.bit_depth}-bit` : null].filter(Boolean).join(" · ")}>
            {name}
          </span>
          <SoundKind project={project} id="music" name={name} disabled={!idle} onChanged={onChanged} />
          <span className="t-label muted cam-spec">{lengthLabel(master.duration_s)}</span>
          <span className="cam-status">
            {picking || applying ? (
              <>
                <StatusDot kind="running" />
                {picking ? "Waiting for Finder…" : "Adding the music…"}
              </>
            ) : (
              <>
                <StatusDot kind={project.master_offline ? "failed" : "ok"} />
                {project.master_offline ? "File missing" : "Ready"}
              </>
            )}
          </span>
          {project.master_offline && !picking && !applying && (
            <Button size="sm" busy={find.looking} busyLabel="Looking…" disabled={readOnly || find.busy} aria-label={find.looking ? undefined : `Locate ${name}`} onClick={() => void find.locate()}>
              Locate…
            </Button>
          )}
          <MenuButton
            label="Music actions"
            trigger="more"
            triggerClass="btn ghost"
            disabled={readOnly}
            items={[
              { label: "Replace…", disabled: !idle, onSelect: () => void choose() },
              { label: "Paste a path…", onSelect: () => setPathOpen(true) },
              { label: fmtOpen ? "Hide project format" : "Project format…", onSelect: () => setFmtOpen((o) => !o) },
            ]}
          />
        </div>
      ) : (
        <>
          <h2 id={titleId}>Music</h2>
          <p className="hint">The full-set recording from your mixer. WAV, AIFF, FLAC or MP3.</p>
          <div>
            <button type="button" className={`btn${primary ? " primary" : ""}`} disabled={!idle} onClick={() => void choose()}>
              {picking ? "Waiting for Finder…" : applying ? "Adding the music…" : "Choose music…"}
            </button>
          </div>
        </>
      )}
      {(find.line || picking || syncError || pickError || pathOpen || !master || fmtOpen || fmtError) && (
        <div className={master ? "panel-body stack master-extra" : "stack"}>
          <LocateLine line={find.line} />
          {picking && <p className="hint">The Finder picker may be behind this window.</p>}
          {syncError && (
            <Notice tone="error" role="alert" action={{ label: "Try again", disabled: readOnly || applying, onClick: () => void retrySync() }}>
              {syncError}
            </Notice>
          )}
          {pickError && (
            <p className="field-error" role="alert">
              {pickError}
            </p>
          )}
          {(!master || pathOpen) && (
            <PathInput
              label={master ? "Path to the new music" : "Path to the music"}
              placeholder="/Volumes/… paste a path to the music"
              disabled={readOnly || applying}
              autoFocus={pathOpen}
              onCancel={master ? foldPath : undefined}
              onSubmit={async (p) => {
                const hadMaster = master !== null;
                const res = await requestMaster(p);
                if (hadMaster && res !== "keep") foldPath();
                else if (!hadMaster && res !== "keep") refocusPaste.current = true;
                return res;
              }}
            />
          )}
          {master && fmtOpen && formatEditor}
          {fmtError && (
            <p className="field-error" role="alert">
              {fmtError}
            </p>
          )}
        </div>
      )}
      {replacePath && (
        <ConfirmDialog
          title={`Replace the music with ${replacePath.slice(replacePath.lastIndexOf("/") + 1)}?`}
          confirmLabel="Replace and re-sync"
          busyLabel="Replacing…"
          busy={busy}
          error={replaceError}
          onConfirm={() => void confirmReplace()}
          onCancel={cancelReplace}
        >
          {replaceCopy(recCount, offlineCount)}
          {replacePath === master?.path ? "" : editsCopy(songMapEditCount(project))}
        </ConfirmDialog>
      )}
    </section>
  );
}
