/**
 * The Export step's panel (spec §5): Start and end, Room sound (with Hear it), Check the fades (Play the intro /
 * outro and the Fade lengths fold), then the one amber Export to Premiere button and what it saved. It sits beside
 * the video like the Cuts and Motion panels. Every change goes through `useExport`, which waits for the engine's
 * answer (it clamps the numbers) and records the undo step.
 */
import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, ApiError, exportPreviewUrl } from "../api/client";
import type { ExportResult, ExportSettings, ExportView, Project } from "../api/types";
import { createAuditionPlayer, type AuditionPlayer } from "../lib/audition";
import { cameraColor, cameraNumber, cameraReuses } from "../lib/edit";
import {
  blockedText,
  changeErrorText,
  chaptersPath,
  endsNotes,
  type ErrorWords,
  ENDS_DEFAULT_S,
  exportErrorText,
  FADE_DEFAULTS,
  FADE_MIN_S,
  FADE_STEP_S,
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
import { Disclosure } from "../ui/Panel";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";
import CamChip from "./CamChip";
import { ExportChapters } from "./ExportChapters";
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

/** − value + in one named group, with the line that says why a button stopped. */
function Stepper({
  label,
  term,
  value,
  more,
  less,
  stepWords,
  unit,
  onStep,
  lessWhy,
  moreWhy,
  lessOff,
  moreOff,
  extra,
}: {
  label: string;
  term: string;
  value: number;
  more: number;
  less: number;
  stepWords: string;
  unit?: string;
  onStep: (to: number) => void;
  /** why − stopped (shown while it is disabled) */
  lessWhy: string | null;
  /** why + stopped, or why the value moved */
  moreWhy: string | null;
  lessOff: boolean;
  moreOff: boolean;
  extra?: ReactNode;
}) {
  const id = useId();
  const lessNote = lessOff ? lessWhy : null;
  const lessId = lessNote ? `${id}-less` : undefined;
  const moreId = moreWhy ? `${id}-more` : undefined;
  return (
    <div className="export-stepper stack-tight" role="group" aria-label={label}>
      <div className="row">
        <span className="muted term">{term}</span>
        <button type="button" className="btn icon-btn export-step" aria-label={`${stepWords} less`} title={`${stepWords} less`} disabled={lessOff} aria-describedby={lessId} onClick={() => onStep(less)}>
          −
        </button>
        <span className="mono export-value">{secs(value)}</span>
        <button type="button" className="btn icon-btn export-step" aria-label={`${stepWords} more`} title={`${stepWords} more`} disabled={moreOff} aria-describedby={moreOff ? moreId : undefined} onClick={() => onStep(more)}>
          +
        </button>
        {unit && <span className="muted help">{unit}</span>}
        {extra}
      </div>
      {lessNote && (
        <p id={lessId} className="muted disabled-reason">
          {lessNote}
        </p>
      )}
      {moreWhy && (
        <p id={moreId} className="muted disabled-reason">
          {moreWhy}
        </p>
      )}
    </div>
  );
}

/** "The music 0:12 – 33:34 · Change ▾": where MultiCut thinks the music starts and ends, which the start and end
 * count from; the menu moves either edge to the master's own edge or the playhead, or back. */
function MusicLine({ view, music }: { view: ExportView; music: MusicEdges }) {
  const id = useId();
  if (!view.music) return null;
  const [m0, m1] = view.music;
  const at = (t: number) => fmtClock(t);
  const items: MenuItem[] = [
    { label: "Starts at the master's start", detail: "0:00", disabled: m0 <= 0.05, onSelect: () => music.set("start", 0) },
    { label: "Starts at the playhead", detail: at(music.now()), onSelect: () => music.set("start", Math.max(0, music.now())) },
    { label: "Ends at the playhead", detail: at(music.now()), divider: true, onSelect: () => music.set("end", Math.min(music.duration, music.now())) },
    { label: "Ends at the master's end", detail: at(music.duration), disabled: m1 >= music.duration - 0.05, onSelect: () => music.set("end", music.duration) },
  ];
  if (music.edited.start || music.edited.end)
    items.push({
      label: "Back to what MultiCut found",
      divider: true,
      onSelect: () => {
        if (music.edited.start) music.set("start", null);
        if (music.edited.end) music.set("end", null);
      },
    });
  return (
    <div className="row export-music-span">
      <span className="muted term">Music</span>
      <span className="mono grow">
        {`${at(m0)} – ${at(m1)}`}
        {(music.edited.start || music.edited.end) && <span className="muted"> · set by you</span>}
      </span>
      <MenuButton
        label="Where the music starts and ends"
        items={items}
        triggerClass="btn sm"
        trigger="Change ▾"
        triggerLabel="Change where the music starts or ends"
        disabled={!!music.off}
        describedBy={music.off ? `${id}-off` : undefined}
      />
      {music.off && (
        <span id={`${id}-off`} className="sr-only">
          {music.off}
        </span>
      )}
    </div>
  );
}

/** 0:12 or 1:02:05, to the second (the music's edges). */
function fmtClock(t: number): string {
  const s = Math.max(0, Math.round(t));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const ss = String(s % 60).padStart(2, "0");
  return h ? `${h}:${String(m).padStart(2, "0")}:${ss}` : `${m}:${ss}`;
}

function Ends({ view, patch, music }: { view: ExportView; patch: ExportHook["patch"]; music?: MusicEdges }) {
  const eff = view.effective!;
  const lim = view.limits!;
  const end = (edge: "start" | "end") => {
    const start = edge === "start";
    const key: keyof ExportSettings = start ? "lead_s" : "tail_s";
    const got = start ? eff.lead_s : eff.tail_s;
    const min = start ? lim.lead_min : lim.tail_min;
    const max = start ? lim.lead_max : lim.tail_max;
    const name = start ? "Start" : "End";
    const why = endsNotes(view, edge);
    return (
      <Stepper
        label={name}
        term={name}
        value={got}
        less={got - 1}
        more={got + 1}
        stepWords="One second"
        unit={start ? "before the music" : "after the music"}
        onStep={(to) => void patch({ [key]: Math.round(to) })}
        lessWhy={why.less}
        moreWhy={why.more}
        lessOff={got <= min}
        moreOff={got >= max}
        extra={
          view.settings[key] !== ENDS_DEFAULT_S ? (
            <button type="button" className="btn ghost sm export-reset" aria-label={`${name} back to ${secs(ENDS_DEFAULT_S)}`} onClick={() => void patch({ [key]: ENDS_DEFAULT_S })}>
              {`↺ ${secs(ENDS_DEFAULT_S)}`}
            </button>
          ) : undefined
        }
      />
    );
  };
  return (
    <div className="export-section export-ends stack-tight">
      <h3 className="side-sub">Start and end</h3>
      {music && <MusicLine view={view} music={music} />}
      {end("start")}
      {end("end")}
      <p className="muted help">Or drag the handles on the timeline.</p>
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

  const chip = (id: string) => <CamChip n={cameraNumber(project.cameras, id)} color={cameraColor(project.cameras, id)} reuse={cameraReuses(project.cameras, id)} />;
  const items: MenuItem[] = view.cameras.map((c) => ({
    label: c.label,
    icon: chip(c.camera_id),
    detail: c.has_sound ? reachText(c) : undefined,
    disabled: !c.has_sound,
    hint: c.has_sound ? undefined : "No sound",
    checked: c.camera_id === roomId,
    onSelect: () => void patch({ room_camera_id: c.camera_id }),
  }));
  const noSound = !view.cameras.some((c) => c.has_sound);
  const noListen = noSound ? "No camera has sound." : room && !listen ? `${room.label} has no sound before the music.` : null;

  return (
    <div className="export-section export-room stack-tight">
      <h3 className="side-sub">Room sound</h3>
      <p className="muted help">The camera mic you hear before the music starts and after it ends.</p>
      <div className="row">
        <MenuButton
          label="Room sound"
          items={items}
          align="start"
          className="export-room-menu"
          triggerClass="btn export-room-btn"
          triggerLabel={`Room sound: ${room?.label ?? "none"}`}
          trigger={
            <>
              {room && chip(room.camera_id)}
              <span className="grow">{room?.label ?? "No camera with sound"}</span>
              <span className="muted" aria-hidden="true">
                ▾
              </span>
            </>
          }
          disabled={noSound}
          describedBy={noSound ? why : undefined}
        />
        <Button onClick={hear} disabled={!listen && hearing !== "room"} aria-describedby={noListen ? why : undefined}>
          {hearing === "room" ? "■ Stop" : "▶ Hear it"}
        </Button>
      </div>
      {noListen && (
        <p id={why} className="muted disabled-reason">
          {noListen}
        </p>
      )}
      <h4 className="export-crowd-title" id={`${why}-crowd`}>
        Crowd under the music
      </h4>
      <p className="muted help">Keeps a little of the room under your master the whole way through, so the set sounds live.</p>
      <CrowdLevelControl
        label="Crowd under the music"
        level={crowd}
        customDb={view.settings.crowd_custom_db}
        onChange={(level, db) => void patch(db === undefined ? { crowd_level: level } : { crowd_level: level, crowd_custom_db: db })}
        disabled={noSound}
        describedBy={noSound ? why : undefined}
      />
      <div className="row">
        <Button
          size="sm"
          onClick={() => play("crowd", exportPreviewUrl(project.id, "crowd"))}
          disabled={(crowd === "off" || noSound) && hearing !== "crowd"}
          aria-describedby={crowd === "off" ? `${why}-crowdnote` : undefined}
        >
          {hearing === "crowd" ? "■ Stop" : `▶ Hear the crowd${crowdWhere}`}
        </Button>
        <span className="muted help" id={`${why}-crowdnote`}>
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

const FADES: { key: keyof typeof FADE_DEFAULTS; label: string; term: string }[] = [
  { key: "picture_fade_s", label: "Picture fade", term: "Picture" },
  { key: "room_fade_s", label: "Room fade", term: "Room" },
  { key: "crossfade_s", label: "Crossfade", term: "Crossfade" },
];

function Fades({ view, patch }: { view: ExportView; patch: ExportHook["patch"] }) {
  const s = view.settings;
  const summary = `picture ${secs(s.picture_fade_s)} · room ${secs(s.room_fade_s)} · crossfade ${secs(s.crossfade_s)}`;
  const changed = FADES.some((f) => s[f.key] !== FADE_DEFAULTS[f.key]);
  return (
    <Disclosure title="Fade lengths" summary={summary}>
      <div className="stack-tight export-fades">
        {FADES.map((f) => {
          const v = s[f.key];
          const max = fadeMax(view, f.key);
          const lessOff = v <= FADE_MIN_S;
          const moreOff = v + FADE_STEP_S > max + 1e-9;
          const moreWhy = moreOff ? (f.key === "crossfade_s" || max >= 10 ? `${secs(max)} at most.` : "No longer than the time before or after the music.") : null;
          const lessWhy = lessOff ? `${secs(FADE_MIN_S)} at least.` : null;
          return (
            <Stepper
              key={f.key}
              label={f.label}
              term={f.term}
              value={v}
              less={v - FADE_STEP_S}
              more={v + FADE_STEP_S}
              stepWords="Half a second"
              onStep={(to) => void patch({ [f.key]: Math.round(to * 2) / 2 })}
              lessWhy={lessWhy}
              moreWhy={moreWhy}
              lessOff={lessOff}
              moreOff={moreOff}
            />
          );
        })}
        {changed && (
          <button type="button" className="btn ghost sm export-reset" onClick={() => void patch({ ...FADE_DEFAULTS })}>
            ↺ Defaults
          </button>
        )}
      </div>
    </Disclosure>
  );
}

export function ExportPanel({ project, exp, onPlay = noop, playing = null, onHear = noop, player: given, onRenameSong = noop, renameOff = null, music }: ExportPanelProps) {
  const own = useMemo(() => (given ? null : createAuditionPlayer()), [given]);
  const player = given ?? own!;
  useEffect(() => () => own?.dispose(), [own]);
  const toast = useToast();
  const reveal = useRevealExport(project.id);
  const [exporting, setExporting] = useState(false);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [failed, setFailed] = useState<ErrorWords | null>(null);
  const { view, status, patch } = exp;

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
    // the .txt's name comes from the XML's, so it shows after a reload too; this session's answer can say it wasn't written
    const txt = last && view.chapters && mine?.chapters_path !== null ? fileName(chaptersPath(last.path)) : null;
    body = (
      <>
        <Ends view={view} patch={patch} music={music} />
        {/* grouped by what they shape: the sound, the picture, then YouTube; Export stays in view at the foot */}
        <h3 className="export-group-title">Sound</h3>
        <RoomSound project={project} view={view} patch={patch} player={player} previewing={playing !== null} onHear={onHear} />
        <div className="export-section export-check stack-tight">
          <h3 className="side-sub">Check the fades</h3>
          <div className="row export-plays">
            <Button className="grow" onClick={() => onPlay("intro")}>
              {playing === "intro" ? "■ Stop" : "▶ Play the intro"}
            </Button>
            <Button className="grow" onClick={() => onPlay("outro")}>
              {playing === "outro" ? "■ Stop" : "▶ Play the outro"}
            </Button>
          </div>
          <Fades view={view} patch={patch} />
        </div>
        <h3 className="export-group-title">Picture</h3>
        <ColourMatchSection project={project} view={view} onChange={exp.patchColour} />
        {view.chapters && <h3 className="export-group-title">YouTube</h3>}
        {view.chapters && <ExportChapters chapters={view.chapters} onRename={onRenameSong} off={renameOff} />}
        {exp.error && <ErrorLine className="export-error refused" words={changeErrorText(exp.error)} />}
        <div className="export-foot stack-tight">
          {last && (
            <div className="export-result stack-tight" role="status" aria-label="Export result">
              <p className="row">
                <span className="ok-text" aria-hidden="true">
                  ✓
                </span>
                <span>
                  Saved <span className="mono">{fileName(last.path)}</span>
                </span>
              </p>
              {txt && (
                <p>
                  and its YouTube chapters beside it (<span className="mono">{txt}</span>)
                </p>
              )}
              <p className="muted">In Premiere: File › Import, then pick this file.</p>
              <div className="row">
                <Button size="sm" onClick={() => reveal(last.path)}>
                  Show in Finder
                </Button>
              </div>
            </div>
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
          <Button variant="primary" size="lg" className="export-go" busy={exporting} busyLabel="Exporting…" disabled={exp.saving} onClick={() => void run()}>
            {view.last_export ? "Export again" : "Export to Premiere"}
          </Button>
        </div>
      </>
    );
  }

  return (
    <section className="panel edit-panel export-panel" aria-label="Export">
      <div className="panel-head">
        <h2 className="grow side-title" tabIndex={-1}>
          Export to Premiere
        </h2>
      </div>
      <div className="panel-body export-body">
        <p className="muted help">The whole set as one sequence, with your cuts, Motion and fades. Your original 4K files stay where they are.</p>
        {body}
      </div>
    </section>
  );
}
