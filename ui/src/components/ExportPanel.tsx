/**
 * The Export step's panel (spec §5): Start and end, Room sound (with Hear it), Check the fades (Play the intro /
 * outro and the Fade lengths fold), then the one amber Export to Premiere button and what it saved. It sits beside
 * the video like the Cuts and Motion panels. Once a file is written its foot is the hand-off to Premiere (ExportHandoff). Every change goes through `useExport`, which waits for the engine's
 * answer (it clamps the numbers) and records the undo step.
 */
import { Icon } from "../ui/Icon";
import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, ApiError, exportPreviewUrl } from "../api/client";
import type { ExportResult, ExportSettings, ExportView, PremiereInfo, Project } from "../api/types";
import { createAuditionPlayer, type AuditionPlayer } from "../lib/audition";
import {
  blockedText,
  changeErrorText,
  clock as fmtClock,
  endsNotes,
  type ErrorWords,
  exportErrorText,
  FADE_DEFAULTS,
  fadeMax,
  fileName,
  reachText,
  roomCamera,
  roomListen,
  secs,
} from "../lib/exportPanel";
import type { ExportHook } from "../lib/useExport";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { MenuButton, type MenuItem } from "../ui/Menu";
import { Notice } from "../ui/Notice";
import { Segmented, type RadioOption } from "../ui/Segmented";
import { Disclosure } from "../ui/Panel";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";
import { CameraTiles, type CameraTileOption } from "./CameraTiles";
import { ExportChapters, useChaptersCopy } from "./ExportChapters";
import { ExportHandoff } from "./ExportHandoff";
import { ColourMatchSection } from "./ColourMatch";
import { CrowdLevelControl, crowdNote } from "./CrowdLevel";
import type { FadePreview } from "../lib/exportFades";

export type { FadePreview };

/** A failure: the plain line, and the engine's raw words under Details when the line doesn't say it all. */
export function ErrorLine({ words, className }: { words: ErrorWords; className: string }) {
  return (
    <div className={className} role="alert">
      <div className="grow stack-tight">
        <p>{words.text}</p>
        {words.raw && (
          <details className="reason-why warn-more">
            <summary>Details</summary>
            <pre className="mono">{words.raw}</pre>
          </details>
        )}
      </div>
    </div>
  );
}

export interface ExportPanelProps {
  project: Project;
  exp: ExportHook;
  /** ▶ Play the intro / outro: the screen plays the engine's mix and fades the picture with it (lib/useFadePreview). */
  onPlay?: (which: FadePreview) => void;
  /** the preview playing now, if any: its button reads "■ Stop" */
  playing?: FadePreview | null;
  /** Hear it is starting: stop a playing intro / outro (one sound at a time) */
  onHear?: () => void;
  /** Hear it's player (tests pass a fake; jsdom has no Web Audio) */
  player?: AuditionPlayer;
  /** a name typed in the YouTube chapters: the song map's rename of the song at this index */
  onRenameSong?: (songIndex: number, name: string) => void;
  /** why chapter names can't be changed now (the song map's own reason); null = they can */
  renameOff?: string | null;
  /** where the music starts and ends, and how to move them (the song map's edit, with its Undo step) */
  music?: MusicEdges;
}

/** The music's edges as the Export step shows and moves them. */
export interface MusicEdges {
  /** the master's length (s) */
  duration: number;
  /** which edge the user set (else the analysis' own) */
  edited: { start: boolean; end: boolean };
  /** the playhead now (master s) */
  now: () => number;
  /** t null = back to what MultiCut found */
  set: (edge: "start" | "end", t: number | null) => void;
  /** why the edges can't move now; null = they can */
  off: string | null;
}

const noop = () => {};

/** Show an exported file in Finder; a failure is said in a toast. */
export function useRevealExport(projectId: string) {
  const toast = useToast();
  return useCallback(
    (path: string) => {
      api.revealExport(projectId, path).catch((e: unknown) => {
        const gone = e instanceof ApiError && e.code === "not_found";
        toast(gone ? "That file is gone. Export again to make a new one." : "Couldn't show the file in Finder. Try again.");
      });
    },
    [projectId, toast],
  );
}

/** Whether Premiere Pro is on this Mac, asked once per panel; a failed ask reads as not installed. */
function usePremiere() {
  const [info, setInfo] = useState<PremiereInfo | null>(null);
  useEffect(() => {
    let live = true;
    api.getPremiere().then(
      (p) => live && setInfo(p),
      () => live && setInfo({ installed: false, name: null }),
    );
    return () => {
      live = false;
    };
  }, []);
  return [info, setInfo] as const;
}

/** The ⋯ menu's music edges: back to the master's own edges, or to what MultiCut found. */
function musicMenuItems(view: ExportView, music: MusicEdges | undefined): MenuItem[] {
  if (!music || !view.music) return [];
  const [m0, m1] = view.music;
  const off = !!music.off;
  const items: MenuItem[] = [
    { label: "Music starts at the master's start", detail: "0:00", disabled: off || m0 <= 0.05, hint: off ? music.off ?? undefined : undefined, onSelect: () => music.set("start", 0) },
    { label: "Music ends at the master's end", detail: fmtClock(music.duration), disabled: off || m1 >= music.duration - 0.05, onSelect: () => music.set("end", music.duration) },
  ];
  if (music.edited.start || music.edited.end)
    items.push({
      label: "Back to what MultiCut found",
      divider: true,
      disabled: off,
      onSelect: () => {
        if (music.edited.start) music.set("start", null);
        if (music.edited.end) music.set("end", null);
      },
    });
  return items;
}

/** "Music 0:12 – 33:34", then Start / End at the playhead: where MultiCut thinks the music starts and ends, which Before and After count from. */
function MusicLine({ view, music }: { view: ExportView; music: MusicEdges }) {
  const id = useId();
  if (!view.music) return null;
  const [m0, m1] = view.music;
  const off = music.off;
  return (
    <div className="stack-tight">
      <div className="row export-music-span">
        <span className="muted term">Music</span>
        <span className="mono grow">
          {`${fmtClock(m0)} – ${fmtClock(m1)}`}
          {(music.edited.start || music.edited.end) && <span className="muted"> · set by you</span>}
        </span>
      </div>
      <div className="row export-music-moves">
        <button type="button" className="btn ghost sm" disabled={!!off} aria-describedby={off ? `${id}-off` : undefined} title={`Music starts at the playhead (${fmtClock(music.now())})`} onClick={() => music.set("start", Math.max(0, music.now()))}>
          Start at playhead
        </button>
        <button type="button" className="btn ghost sm" disabled={!!off} aria-describedby={off ? `${id}-off` : undefined} title={`Music ends at the playhead (${fmtClock(music.now())})`} onClick={() => music.set("end", Math.min(music.duration, music.now()))}>
          End at playhead
        </button>
      </div>
      {off && (
        <span id={`${id}-off`} className="sr-only">
          {off}
        </span>
      )}
    </div>
  );
}

/** The start and end presets (whole seconds from the music; the engine takes 0–600). */
const ENDS_PRESETS = [0, 5, 10, 15, 30];

/** One end as a row of presets; the value in use is always a choice, and one the limits rule out says why in its tooltip. */
function EndRow({ view, edge, patch }: { view: ExportView; edge: "start" | "end"; patch: ExportHook["patch"] }) {
  const id = useId();
  const eff = view.effective!;
  const lim = view.limits!;
  const start = edge === "start";
  const key: keyof ExportSettings = start ? "lead_s" : "tail_s";
  const got = start ? eff.lead_s : eff.tail_s;
  const min = start ? lim.lead_min : lim.tail_min;
  const max = start ? lim.lead_max : lim.tail_max;
  const name = start ? "Before" : "After";
  const why = endsNotes(view, edge);
  const where = start ? "before the music" : "after the music";
  const values = [...new Set([...ENDS_PRESETS, got])].sort((x, y) => x - y);
  const options: RadioOption<number>[] = values.map((v) => {
    const low = v < min;
    const high = v > max;
    return {
      value: v,
      label: secs(v),
      disabled: low || high,
      title: low ? `The fades need at least ${secs(min)}.` : high ? (why.more ?? `${secs(max)} at most.`) : `${secs(v)} ${where}`,
    };
  });
  // the engine moved the value from the one asked for: say why (that one stays visible)
  const moved = view.settings[key] !== got ? (got < view.settings[key] ? why.more : why.less) : null;
  return (
    <div className="export-stepper stack-tight" role="group" aria-label={name}>
      <div className="row">
        <span className="muted term">{name}</span>
        <Segmented label={`${name}, seconds ${where}`} size="sm" options={options} value={got} onChange={(v) => void patch({ [key]: v })} describedBy={moved ? id : undefined} />
      </div>
      {moved && (
        <p id={id} className="muted disabled-reason">
          {moved}
        </p>
      )}
    </div>
  );
}

function Ends({ view, patch, music }: { view: ExportView; patch: ExportHook["patch"]; music?: MusicEdges }) {
  return (
    <div className="export-section export-ends stack-tight">
      <h3 className="side-sub" title="How much of the room before and after the music. You can also drag the handles on the timeline.">
        Start and end
      </h3>
      {music && <MusicLine view={view} music={music} />}
      <EndRow view={view} edge="start" patch={patch} />
      <EndRow view={view} edge="end" patch={patch} />
    </div>
  );
}

interface RoomSoundProps {
  project: Project;
  view: ExportView;
  patch: ExportHook["patch"];
  player: AuditionPlayer;
  /** an intro / outro preview is playing: Hear it stops, one sound at a time */
  previewing: boolean;
  /** Hear it is starting: the screen stops a playing preview */
  onHear: () => void;
}

function RoomSound({ project, view, patch, player, previewing, onHear }: RoomSoundProps) {
  const why = useId();
  const room = roomCamera(view);
  // what Hear it is playing: the room camera before the music, or the crowd under it
  const [hearing, setHearingKind] = useState<"room" | "crowd" | null>(null);
  const [hearError, setHearError] = useState<string | null>(null);
  const listen = room && view.music ? roomListen(project, room.camera_id, view.music[0]) : null;
  const roomId = room?.camera_id ?? null;

  useEffect(() => {
    player.onEnded(() => setHearingKind(null));
  }, [player]);
  // another camera, or leaving the step: stop
  useEffect(() => {
    return () => {
      player.stop();
      setHearingKind(null);
    };
  }, [player, roomId]);
  // ▶ Play the intro / outro started: one sound at a time
  useEffect(() => {
    if (!previewing) return;
    player.stop();
    setHearingKind(null);
  }, [previewing, player]);

  const play = (kind: "room" | "crowd", url: string) => {
    const was = hearing;
    if (was) {
      player.stop();
      setHearingKind(null);
      if (was === kind) return;
    }
    player.prime();
    onHear();
    setHearError(null);
    setHearingKind(kind);
    player.start({ masterUrl: url, cameraUrl: null, loop: false }).catch(() => {
      setHearingKind(null);
      setHearError("Couldn't play this. Check that the camera's drive is connected, then try again.");
    });
  };
  const hear = () => {
    if (hearing === "room" || listen) play("room", listen ? api.audioUrl(project.id, listen.recId, listen.start, listen.end) : "");
  };
  const crowd = view.settings.crowd_level;
  const crowdWhere = view.crowd?.drop_name ? ` at ${view.crowd.drop_name}` : "";

  const options: CameraTileOption[] = view.cameras.map((c) => ({
    id: c.camera_id,
    title: c.has_sound ? reachText(c) : "No sound",
    disabled: !c.has_sound,
  }));
  const noSound = !view.cameras.some((c) => c.has_sound);
  const noListen = noSound ? "No camera has sound." : room && !listen ? `${room.label} has no sound before the music.` : null;

  return (
    <div className="export-section export-room stack-tight">
      <div className="row">
        <h3 className="side-sub grow" title="The camera mic you hear before the music starts and after it ends. Only the master plays during the music.">
          Room sound
        </h3>
        <button
          type="button"
          className="btn ghost sm"
          onClick={hear}
          disabled={!listen && hearing !== "room"}
          aria-label={hearing === "room" ? "Stop" : "Hear it"}
          aria-describedby={noListen ? why : undefined}
        >
          {hearing === "room" ? "■ Stop" : "▶ Hear"}
        </button>
      </div>
      <CameraTiles
        label="Room camera"
        projectId={project.id}
        cameras={project.cameras}
        options={options}
        value={roomId}
        onChange={(v) => {
          if (v !== roomId) void patch({ room_camera_id: v });
        }}
        disabled={noSound}
        describedBy={noSound ? why : undefined}
      />
      {noListen && (
        <p id={why} className="muted disabled-reason">
          {noListen}
        </p>
      )}
      <span className="muted term export-crowd-label" id={`${why}-crowd`} title="Keeps a little of the room under your master the whole way through, so the set sounds live.">
        Crowd
      </span>
      <div className="row export-crowd-row">
        <CrowdLevelControl
          label="Crowd under the music"
          level={crowd}
          customDb={view.settings.crowd_custom_db}
          onChange={(level, db) => void patch(db === undefined ? { crowd_level: level } : { crowd_level: level, crowd_custom_db: db })}
          disabled={noSound}
          describedBy={noSound ? why : `${why}-crowdnote`}
        />
        <button
          type="button"
          className="btn ghost sm"
          onClick={() => play("crowd", exportPreviewUrl(project.id, "crowd"))}
          disabled={(crowd === "off" || noSound) && hearing !== "crowd"}
          aria-label={hearing === "crowd" ? "Stop" : `Hear the crowd${crowdWhere}`}
          title={hearing === "crowd" ? "Stop" : `Hear the crowd${crowdWhere}`}
        >
          {hearing === "crowd" ? "■" : "▶"}
        </button>
        <span className="sr-only" id={`${why}-crowdnote`}>
          {crowdNote(crowd, view.settings.crowd_custom_db)}
        </span>
      </div>
      {hearError && (
        <p className="reason refused" role="alert">
          {hearError}
        </p>
      )}
    </div>
  );
}

/** fade lengths offered side by side (the engine takes 0.5 to 10 s in half seconds) */
const FADE_PRESETS = [0.5, 1, 2, 3, 5];

const FADES: { key: keyof typeof FADE_DEFAULTS; label: string; term: string }[] = [
  { key: "picture_fade_s", label: "Picture fade", term: "Picture" },
  { key: "room_fade_s", label: "Room fade", term: "Room" },
  { key: "crossfade_s", label: "Crossfade", term: "Crossfade" },
];

function Fades({ view, patch }: { view: ExportView; patch: ExportHook["patch"] }) {
  const s = view.settings;
  const summary = `${secs(s.picture_fade_s)} · ${secs(s.room_fade_s)} · ${secs(s.crossfade_s)}`;
  const changed = FADES.some((f) => s[f.key] !== FADE_DEFAULTS[f.key]);
  return (
    <div className="export-fade-lengths" title={`Picture fade ${secs(s.picture_fade_s)} · room fade ${secs(s.room_fade_s)} · crossfade ${secs(s.crossfade_s)}`}>
    <Disclosure title="Lengths" summary={summary}>
      <div className="stack-tight export-fades">
        {FADES.map((f) => {
          const v = s[f.key];
          const max = fadeMax(view, f.key);
          const tooLong = f.key === "crossfade_s" || max >= 10 ? `${secs(max)} at most.` : "No longer than the time before or after the music.";
          const values = FADE_PRESETS.includes(v) ? FADE_PRESETS : [...FADE_PRESETS, v].sort((x, y) => x - y);
          return (
            <div key={f.key} className="row export-fade-row">
              <span className="muted term">{f.term}</span>
              <Segmented
                label={f.label}
                size="sm"
                value={v}
                options={values.map((n) => ({ value: n, label: secs(n), disabled: n > max + 1e-9 && n !== v, title: n > max + 1e-9 ? tooLong : undefined }))}
                onChange={(to) => void patch({ [f.key]: to })}
              />
            </div>
          );
        })}
        {changed && (
          <button type="button" className="btn ghost sm export-reset" onClick={() => void patch({ ...FADE_DEFAULTS })}>
            ↺ Defaults
          </button>
        )}
      </div>
    </Disclosure>
    </div>
  );
}

export function ExportPanel({ project, exp, onPlay = noop, playing = null, onHear = noop, player: given, onRenameSong = noop, renameOff = null, music }: ExportPanelProps) {
  const own = useMemo(() => (given ? null : createAuditionPlayer()), [given]);
  const player = given ?? own!;
  useEffect(() => () => own?.dispose(), [own]);
  const toast = useToast();
  const reveal = useRevealExport(project.id);
  const [premiere, setPremiere] = usePremiere();
  const copier = useChaptersCopy(exp.view?.chapters?.text ?? "");
  const [exporting, setExporting] = useState(false);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [failed, setFailed] = useState<ErrorWords | null>(null);
  const { view, status, patch } = exp;
  const menu = view && view.effective ? musicMenuItems(view, music) : [];

  const openInPremiere = (path: string) => {
    api.openInPremiere(project.id, path).catch((e: unknown) => {
      const code = e instanceof ApiError ? e.code : null;
      if (code === "premiere_not_found") {
        // gone since the panel asked: the hand-off falls back to Show in Finder
        setPremiere({ installed: false, name: null });
        toast("Premiere isn't on this Mac now. Show the file in Finder instead.");
      } else toast(code === "not_found" ? "That file is gone. Export again to make a new one." : "Couldn't open Premiere. Try again.");
    });
  };

  const run = async () => {
    setExporting(true);
    setFailed(null);
    try {
      const r = await exp.exportNow();
      setResult(r);
      toast(`Exported: ${fileName(r.path)}`);
    } catch (e) {
      setFailed(exportErrorText(e));
    } finally {
      setExporting(false);
    }
  };

  let body: ReactNode;
  if (!view) {
    body =
      status === "failed" ? (
        <Notice tone="error" action={{ label: "Try again", onClick: () => void exp.refetch() }}>
          Couldn't load the export settings.
        </Notice>
      ) : (
        <div className="stack-tight" aria-hidden="true">
          <Skeleton height={32} />
          <Skeleton height={32} />
          <Skeleton height={36} />
        </div>
      );
  } else if (view.status === "blocked" || !view.effective || !view.limits) {
    const b = blockedText(view.blocked_reason);
    body = (
      <>
        <EmptyState
          title={b.title}
          action={
            b.link && (
              <Link className="next-step-link" to={`/p/${project.id}/${b.link}`}>
                {b.link === "cuts" ? "Go to Cuts" : "Go to Sync"}
              </Link>
            )
          }
        >
          {b.body}
        </EmptyState>
        {view.blocked_reason === "music_too_short" && <Fades view={view} patch={patch} />}
      </>
    );
  } else {
    const last = view.done ? view.last_export : null;
    const mine = last && result?.path === last.path ? result : null;
    const warnings = mine ? mine.warnings : [];
    body = (
      <>
        <Ends view={view} patch={patch} music={music} />
        {/* grouped by what they shape: the sound, the picture, then YouTube; Export stays in view at the foot */}
        <h3 className="export-group-title">Sound</h3>
        <RoomSound project={project} view={view} patch={patch} player={player} previewing={playing !== null} onHear={onHear} />
        <div className="export-section export-check stack-tight">
          <div className="row export-plays" title="Check the fades: play the start and the end as Premiere will.">
            <span className="muted term">Fades</span>
            <Button size="sm" aria-label={playing === "intro" ? "Stop" : "Play the intro"} onClick={() => onPlay("intro")}>
              {playing === "intro" ? "■ Stop" : "▶ Intro"}
            </Button>
            <Button size="sm" aria-label={playing === "outro" ? "Stop" : "Play the outro"} onClick={() => onPlay("outro")}>
              {playing === "outro" ? "■ Stop" : "▶ Outro"}
            </Button>
          </div>
          <Fades view={view} patch={patch} />
        </div>
        <h3 className="export-group-title">Picture</h3>
        <ColourMatchSection project={project} view={view} onChange={exp.patchColour} />
        {view.chapters && <ExportChapters chapters={view.chapters} onRename={onRenameSong} off={renameOff} copier={copier} />}
        {exp.error && <ErrorLine className="export-error refused" words={changeErrorText(exp.error)} />}
        <div className="export-foot stack-tight">
          {last && (
            <ExportHandoff
              path={last.path}
              result={mine}
              premiere={premiere}
              onCopyChapters={view.chapters ? copier.copy : undefined}
              onOpen={() => openInPremiere(last.path)}
              onReveal={() => reveal(last.path)}
            />
          )}
          {warnings.length > 0 && (
            <ul className="export-warnings stack-tight" aria-label="Warnings">
              {warnings.map((w) => (
                <li key={w}>
                  <Notice tone="warning">{w}</Notice>
                </li>
              ))}
            </ul>
          )}
          {failed && <ErrorLine className="notice error" words={failed} />}
          {/* after an export the hand-off has the amber button: Export again goes plain until something changes */}
          <Button variant={last ? "secondary" : "primary"} size="lg" className="export-go" busy={exporting} busyLabel="Exporting…" disabled={exp.saving} onClick={() => void run()}>
            {view.last_export ? "Export again" : "Export to Premiere"}
          </Button>
        </div>
      </>
    );
  }

  return (
    <section className="panel edit-panel export-panel" aria-label="Export">
      <div className="panel-head">
        <Icon name="export" className="panel-icon" />
        <h2 className="grow side-title" tabIndex={-1} title="The whole set as one sequence, with your cuts, Motion and fades. Your original 4K files stay where they are.">
          Export to Premiere
        </h2>
        {menu.length > 0 && <MenuButton label="Export actions" trigger={<span aria-hidden="true">⋯</span>} triggerClass="btn ghost" items={menu} />}
      </div>
      <div className="panel-body export-body">
        {body}
      </div>
    </section>
  );
}
