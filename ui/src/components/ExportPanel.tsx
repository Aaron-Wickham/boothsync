/**
 * The Export step's panel (spec §5): Start and end, Room sound (with Hear it), Check the fades (Play the intro /
 * outro and the Fade lengths fold), then the one accent Export to Premiere button and what it saved. It sits beside
 * the video like the Cuts and Motion panels. Once a file is written its foot is the hand-off to Premiere (ExportHandoff). Every change goes through `useExport`, which waits for the engine's
 * answer (it clamps the numbers) and records the undo step.
 */
import { IssueList } from "./IssueList";
import { Icon } from "../ui/Icon";
import { useCallback, useEffect, useId, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, ApiError, exportFcpxml, exportPreviewUrl, getExportProgress, getLoudness } from "../api/client";
import type { ExportProgress, ExportResult, ExportSettings, ExportView, FcpxmlResult, LoudnessInfo, PremiereInfo, Project } from "../api/types";
import { loweredTarget, savedFiles, soundSettings } from "../lib/exportExtras";
import { Progress } from "../ui/Progress";
import { FULL_SET, useRenders } from "../lib/useRenders";
import { CrowdShaping, LoudnessControl, MicDistance, RoomMicTiles } from "./ExportPanelSound";
import { ExportExtras, ExportWarnings, RenderStatus, SavedFiles } from "./ExportPanelOut";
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
  roomCamera,
  roomListen,
  secs,
} from "../lib/exportPanel";
import type { ExportHook } from "../lib/useExport";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { MenuButton, type MenuItem } from "../ui/Menu";
import { Notice } from "../ui/Notice";
import { SavedLine } from "./SavedLine";
import { Segmented, type RadioOption } from "../ui/Segmented";
import { Disclosure } from "../ui/Panel";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";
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
  /** the playhead to a moment (a row of "things to look at") */
  onJump?: (t: number) => void;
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
  /** t null = back to what BoothSync found */
  set: (edge: "start" | "end", t: number | null) => void;
  /** why the edges can't move now; null = they can */
  off: string | null;
}

const noop = () => {};

/** How often the panel asks what an export under way is doing. */
export const EXPORT_POLL_MS = 400;

/** While `on`, what the full-set export is doing (GET /export/progress), asked every EXPORT_POLL_MS; null before the first answer and when off. */
function useExportProgress(projectId: string, on: boolean): ExportProgress | null {
  const [prog, setProg] = useState<ExportProgress | null>(null);
  useEffect(() => {
    if (!on) {
      setProg(null);
      return;
    }
    let live = true;
    const ask = () =>
      Promise.resolve()
        .then(() => getExportProgress(projectId))
        .then(
        (p) => live && p?.running && setProg(p),
        () => {},
      );
    const t = window.setInterval(ask, EXPORT_POLL_MS);
    void ask();
    return () => {
      live = false;
      window.clearInterval(t);
    };
  }, [projectId, on]);
  return prog;
}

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

/** The ⋯ menu's music edges: back to the master's own edges, or to what BoothSync found. */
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
      label: "Back to what BoothSync found",
      divider: true,
      disabled: off,
      onSelect: () => {
        if (music.edited.start) music.set("start", null);
        if (music.edited.end) music.set("end", null);
      },
    });
  return items;
}

/** "Music 0:12 – 33:34", then Start / End at the playhead: where BoothSync thinks the music starts and ends, which Before and After count from. */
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
  /** a mic distance was saved: read the view again (the export is now out of date) */
  onMicSaved: () => void;
}

function RoomSound({ project, view, patch, player, previewing, onHear, onMicSaved }: RoomSoundProps) {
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

  const sound = soundSettings(view.settings);
  // the chosen camera (null: Auto); one that has lost its sound reads as Auto, as the engine uses it
  const chosenId = view.settings.room_camera_id && view.cameras.some((c) => c.camera_id === view.settings.room_camera_id && c.has_sound) ? view.settings.room_camera_id : null;
  const roomCam = project.cameras.find((c) => c.id === roomId) ?? null;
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
      <RoomMicTiles
        projectId={project.id}
        cameras={project.cameras}
        view={view}
        value={chosenId}
        onChange={(v) => {
          if (v !== chosenId) void patch({ room_camera_id: v });
        }}
        disabled={noSound}
        describedBy={noSound ? why : undefined}
      />
      {roomCam && !noSound && <MicDistance projectId={project.id} camera={roomCam} onSaved={onMicSaved} />}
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
      {crowd !== "off" && !noSound && (
        <CrowdShaping
          removePa={sound.removePa}
          method={sound.paMethod}
          ride={sound.ride}
          onChange={(p) =>
            void patch({
              ...(p.removePa !== undefined && { crowd_remove_pa: p.removePa }),
              ...(p.method !== undefined && { crowd_pa_method: p.method }),
              ...(p.ride !== undefined && { crowd_ride: p.ride }),
            })
          }
        />
      )}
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

export function ExportPanel({ project, exp, onJump = noop, onPlay = noop, playing = null, onHear = noop, player: given, onRenameSong = noop, renameOff = null, music }: ExportPanelProps) {
  const own = useMemo(() => (given ? null : createAuditionPlayer()), [given]);
  const player = given ?? own!;
  useEffect(() => () => own?.dispose(), [own]);
  const toast = useToast();
  const reveal = useRevealExport(project.id);
  const [premiere, setPremiere] = usePremiere();
  const copier = useChaptersCopy(exp.view?.chapters?.text ?? "");
  const [exporting, setExporting] = useState(false);
  const progress = useExportProgress(project.id, exporting);
  const [lowering, setLowering] = useState(false);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [failed, setFailed] = useState<ErrorWords | null>(null);
  const [fcp, setFcp] = useState<{ busy: boolean; result: FcpxmlResult | null; failed: ErrorWords | null }>({ busy: false, result: null, failed: null });
  const renders = useRenders(project.id);
  const render = renders.state(FULL_SET);
  const [measure, setMeasure] = useState<{ info: LoudnessInfo | null; busy: boolean; failed: boolean; key: string }>({ info: null, busy: false, failed: false, key: "" });
  const { view, status, patch } = exp;
  // the measure stands while what makes the mix (all but the loudness target and the outputs) is unchanged
  const mixKey = view ? JSON.stringify({ ...view.settings, loudness: null, loudness_custom_lufs: null, song_sequences: null, multicam_sequence: null, posters: null, render_codec: null }) : "";
  const measured = measure.key === mixKey ? measure.info : null;
  const measureNow = () => {
    const key = mixKey;
    setMeasure({ info: null, busy: true, failed: false, key });
    getLoudness(project.id).then(
      (info) => setMeasure({ info, busy: false, failed: false, key }),
      () => setMeasure({ info: null, busy: false, failed: true, key }),
    );
  };
  // the clipping warning's fix: a Loudness target `db` under the mix as measured (the master trim), then measured again
  const lowerMix = async (db: number) => {
    setLowering(true);
    try {
      const info = measured ?? (await getLoudness(project.id));
      if (info.measured_lufs === null) {
        toast("Couldn't measure the mix. Try again.");
        return;
      }
      if (await patch({ loudness: "custom", loudness_custom_lufs: loweredTarget(info.measured_lufs, db) })) measureNow();
    } catch {
      toast("Couldn't measure the mix. Try again.");
    } finally {
      setLowering(false);
    }
  };
  const writeFcp = async () => {
    setFcp({ busy: true, result: null, failed: null });
    try {
      const r = await exportFcpxml(project.id);
      setFcp({ busy: false, result: r, failed: null });
      toast(`Exported: ${fileName(r.path)}`);
    } catch (e) {
      setFcp({ busy: false, result: null, failed: exportErrorText(e) });
    }
  };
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
      if (r.loudness) setMeasure({ info: r.loudness, busy: false, failed: false, key: mixKey });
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
    const sound = soundSettings(view.settings);
    const crowdOn = view.settings.crowd_level !== "off";
    const files = mine ? savedFiles(mine.files) : [];
    body = (
      <>
        <Ends view={view} patch={patch} music={music} />
        {/* grouped by what they shape: the sound, the picture, then YouTube; Export stays in view at the foot */}
        <h3 className="export-group-title">Sound</h3>
        <RoomSound project={project} view={view} patch={patch} player={player} previewing={playing !== null} onHear={onHear} onMicSaved={() => void exp.refetch()} />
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
        <div className="export-section export-loudness stack-tight">
          <LoudnessControl
            mode={sound.loudness}
            custom={sound.customLufs}
            onChange={(p) => void patch({ ...(p.mode && { loudness: p.mode }), ...(p.custom !== undefined && { loudness_custom_lufs: p.custom }) })}
            measured={measured}
            onMeasure={measureNow}
            measuring={measure.busy}
            measureFailed={measure.failed && measure.key === mixKey}
          />
        </div>
        <h3 className="export-group-title">Picture</h3>
        <ColourMatchSection project={project} view={view} onChange={exp.patchColour} />
        {view.chapters && <ExportChapters chapters={view.chapters} onRename={onRenameSong} off={renameOff} copier={copier} />}
        <h3 className="export-group-title">Extras</h3>
        <ExportExtras songs={sound.songSequences} multicam={sound.multicam} posters={sound.posters} codec={sound.codec} onChange={(p) => void patch(p)} />
        {exp.error && <ErrorLine className="export-error refused" words={changeErrorText(exp.error)} />}
        <div className="export-foot stack-tight">
          {/* what the last export wrote and what needs a look scroll in their own box; the buttons under them never do */}
          <div className="export-foot-info stack-tight">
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
            {mine && <SavedFiles files={files} onReveal={reveal} />}
            {mine && crowdOn && (
              <p className="muted crowd-keep" title="The crowd sound is a file in exports/crowd: Premiere finds it beside the XML.">
                Keep the crowd folder with this file.
              </p>
            )}
            <IssueList issues={view.issues} onJump={onJump} />
            <ExportWarnings warnings={warnings} onLower={(db) => void lowerMix(db)} lowered={sound.loudness !== "off"} lowering={lowering} />
            {failed && <ErrorLine className="notice error" words={failed} />}
            {fcp.result && <SavedLine name={fileName(fcp.result.path)} onReveal={() => reveal(fcp.result!.path)} />}
            {fcp.result && <ExportWarnings warnings={fcp.result.warnings.filter((w) => !warnings.includes(w))} />}
            {fcp.failed && <ErrorLine className="notice error" words={fcp.failed} />}
            <RenderStatus projectId={project.id} state={render} onCancel={() => renders.cancel(FULL_SET)} onReveal={reveal} />
            {/* after an export the hand-off has the accent button: Export again goes plain until something changes */}
            {exporting && progress && <Progress label="Export" value={progress.progress} />}
          </div>
          <Button
            variant={last ? "secondary" : "primary"}
            size="lg"
            className="export-go"
            busy={exporting}
            busyLabel={progress?.step ? `${progress.step}…` : crowdOn ? "Rendering the crowd sound…" : "Exporting…"}
            disabled={exp.saving}
            title={view.last_export ? "Each export is a new file." : undefined}
            onClick={() => void run()}
          >
            {view.last_export ? "Export again" : "Export to Premiere"}
          </Button>
          <div className="row export-others">
            <Button busy={fcp.busy} busyLabel="Exporting…" disabled={exp.saving || exporting} title="An FCPXML for DaVinci Resolve or Final Cut Pro, beside the Premiere files" onClick={() => void writeFcp()}>
              Resolve / Final Cut
            </Button>
            <Button
              busy={render.starting || renders.active(FULL_SET)}
              busyLabel="Rendering…"
              disabled={exp.saving}
              title={`The whole set as one ${sound.codec === "hevc" ? "HEVC" : "H.264"} MP4, from your original files`}
              onClick={() => void renders.start(FULL_SET)}
            >
              Render MP4
            </Button>
          </div>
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
