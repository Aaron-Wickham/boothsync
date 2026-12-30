/**
 * The Export step's panel (spec §5): a line per setting, saying what it is set to and opening in place (ui/Rows),
 * Video first. Then Save MP4, the one white button, Add to queue, and the editors' files under More. It sits beside
 * the video like the Cuts and Motion panels. What was saved stands over them (RenderStatus, ExportHandoff). Every change goes through `useExport`, which waits for the engine's
 * answer (it clamps the numbers) and records the undo step.
 */
import { IssueList } from "./IssueList";
import ErrorDetails from "./ErrorDetails";
import { Note } from "./Note";
import { Icon } from "../ui/Icon";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, ApiError, exportFcpxml, exportPreviewUrl, getExportProgress, getLoudness, saveDescription, savePoster } from "../api/client";
import type { ColourSettings, Exists, ExportProgress, ExportResult, ExportSettings, ExportView, FcpxmlResult, Job, LoudnessInfo, PremiereInfo, Project, SoundFile } from "../api/types";
import { useEditorExport, waitForClips, type Editor } from "../lib/editorExport";
import { loweredTarget, savedFiles, soundSettings } from "../lib/exportExtras";
import { Progress } from "../ui/Progress";
import { useExportVideo } from "../lib/useExportVideo";
import { videoWord } from "../lib/videoRecipe";
import { FULL_SET, GRADED, queuedText, SOUND, useRenders } from "../lib/useRenders";
import { ChannelPick } from "./RoomCard";
import { useStopKeys } from "../lib/useStopKeys";
import { findRoom } from "../lib/roomSound";
import { CrowdShaping, LoudnessControl, MicDistance, RoomMicTiles } from "./ExportPanelSound";
import { ExportExtras, ExportWarnings, RenderDone, RenderStatus, SavedFiles } from "./ExportPanelOut";
import { createAuditionPlayer, type AuditionPlayer } from "../lib/audition";
import {
  analysisBlock,
  blockedText,
  latestExport,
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
import { describeError } from "../lib/errors";
import { runningPct } from "../lib/jobs";
import { COPY } from "../lib/songMap";
import { useAnalysis } from "../lib/useAnalysis";
import { useColour } from "../lib/colour";
import { SlowNote } from "../ui/SlowNote";
import { useExportSteps } from "../lib/exportSteps";
import { colourSummary } from "../lib/grading";
import { AllSettings } from "./AllSettings";
import { ExportSoundFile, FrameRate } from "./ExportVideoFile";
import { VideoSection } from "./VideoPresets";
import { WatermarkSection } from "./WatermarkSettings";
import { useEngineLost } from "../lib/engine";
import { ENGINE_WAIT } from "../lib/useEditActions";
import { ExportFile, NameTaken, type Taken } from "./ExportFile";
import { ExportDescription } from "./ExportDescription";
import { PosterSection } from "./PosterSection";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { MenuButton, type MenuItem } from "../ui/Menu";
import { Notice } from "../ui/Notice";
import { SavedLine } from "./SavedLine";
import { Segmented, type RadioOption } from "../ui/Segmented";
import { Panel } from "../ui/Panel";
import { Row } from "../ui/Row";
import { Rows } from "../ui/Rows";
import { Section } from "../ui/Section";
import { Skeleton } from "../ui/Skeleton";
import { useToast } from "../ui/Toast";
import { ExportChapters, useChaptersCopy } from "./ExportChapters";
import { EditorHandoff, ExportHandoff } from "./ExportHandoff";
import { CROWD_OPTIONS, CrowdLevelControl, crowdNote } from "./CrowdLevel";
import type { FadePreview } from "../lib/exportFades";

export type { FadePreview };

/** A failure: the plain line, and the engine's raw words under Details when the line doesn't say it all. */
export function ErrorLine({ words, className }: { words: ErrorWords; className: string }) {
  return (
    <div className={className} role="alert">
      <div className="grow stack-tight">
        <p>{words.text}</p>
        {words.raw && <ErrorDetails raw={words.raw} />}
      </div>
    </div>
  );
}

export interface ExportPanelProps {
  project: Project;
  exp: ExportHook;
  /** the playhead now (master s), for the poster */
  now?: () => number;
  /** the playhead to a moment (a row of "things to look at") */
  onJump?: (t: number) => void;
  /** Play the intro / outro: the screen plays the engine's mix and fades the picture with it (lib/useFadePreview). */
  onPlay?: (which: FadePreview) => void;
  /** the preview playing now, if any: its button reads "Stop" */
  playing?: FadePreview | null;
  /** the set itself is playing: Hear it stops (one sound at a time) */
  setPlays?: boolean;
  /** Hear it is starting: stop a playing intro / outro (one sound at a time) */
  onHear?: () => void;
  /** changes when what the sound is made from does: Hear never plays the mix from before */
  soundVersion?: string;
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
    { label: "Music starts at the start of the file", detail: "0:00", disabled: off || m0 <= 0.05, hint: off ? music.off ?? undefined : undefined, onSelect: () => music.set("start", 0) },
    { label: "Music ends at the end of the file", detail: fmtClock(music.duration), disabled: off || m1 >= music.duration - 0.05, onSelect: () => music.set("end", music.duration) },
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
    <>
      <Row label="Music" aligned>
        <span className="t-data" title={music.edited.start || music.edited.end ? "Set by you" : "Where BoothSync found the music"}>{`${fmtClock(m0)} – ${fmtClock(m1)}`}</span>
      </Row>
      <div className="btn-row">
        <Button disabled={!!off} aria-describedby={off ? `${id}-off` : undefined} title={`Music starts at the playhead (${fmtClock(music.now())})`} onClick={() => music.set("start", Math.max(0, music.now()))}>
          Start at playhead
        </Button>
        <Button disabled={!!off} aria-describedby={off ? `${id}-off` : undefined} title={`Music ends at the playhead (${fmtClock(music.now())})`} onClick={() => music.set("end", Math.min(music.duration, music.now()))}>
          End at playhead
        </Button>
      </div>
      {off && (
        <p id={`${id}-off`} className="t-caption disabled-reason">
          {off}
        </p>
      )}
    </>
  );
}

/** The start and end presets (whole seconds from the music; the engine takes 0–600). */
const ENDS_PRESETS = [0, 5, 10, 15, 30];

/** One end as a row of presets; the value in use is always a choice, and one the limits rule out has its reason under them. */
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
  const reasons = [...new Set([moved, ...options.filter((o) => o.disabled).map((o) => o.title)].filter((x): x is string => !!x))];
  return (
    <div className="group" role="group" aria-label={name}>
      <Row label={name} aligned>
        <Segmented label={`${name}, seconds ${where}`} options={options} value={got} onChange={(v) => void patch({ [key]: v })} describedBy={reasons.length ? id : undefined} />
      </Row>
      {reasons.length > 0 && (
        <div id={id}>
          {reasons.map((r) => (
            <p key={r} className="t-caption disabled-reason">
              {r}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

function Ends({ view, patch, music }: { view: ExportView; patch: ExportHook["patch"]; music?: MusicEdges }) {
  return (
    <Section title="Start and end" value={`${fmtClock(view.effective!.start)} – ${fmtClock(view.effective!.end)}`} tip="How much of the room before and after the music. You can also drag the handles on the timeline.">
      {music && <MusicLine view={view} music={music} />}
      <EndRow view={view} edge="start" patch={patch} />
      <EndRow view={view} edge="end" patch={patch} />
    </Section>
  );
}

interface RoomSoundProps {
  project: Project;
  view: ExportView;
  patch: ExportHook["patch"];
  player: AuditionPlayer;
  /** an intro / outro preview, or the set, is playing: Hear it stops, one sound at a time */
  previewing: boolean;
  /** Hear it is starting: the screen stops a playing preview */
  onHear: () => void;
  soundVersion: string;
  /** a mic distance was saved: read the view again (the export is now out of date) */
  onMicSaved: () => void;
  onChannels: (room: NonNullable<Project["room_sounds"]>[number]) => Promise<void>;
}

function RoomSound({ project, view, patch, player, soundVersion, previewing, onHear, onMicSaved, onChannels }: RoomSoundProps) {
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
  // Play the intro / outro started: one sound at a time
  useEffect(() => {
    if (!previewing) return;
    player.stop();
    setHearingKind(null);
  }, [previewing, player]);
  const stopHearing = useCallback(() => {
    player.stop();
    setHearingKind(null);
  }, [player]);
  useStopKeys(!!hearing, stopHearing);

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
    player.start({ masterUrl: url, cameraUrl: null, loop: false, version: soundVersion }).catch(() => {
      setHearingKind(null);
      setHearError("Couldn't play this. Check that its drive is connected, then try again.");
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
  const recorder = findRoom(project, roomId);
  const roomCam = recorder ?? project.cameras.find((c) => c.id === roomId) ?? null;
  const noneHasSound = project.room_sounds?.length ? "No camera or room sound to use yet." : "No camera has sound.";
  const noSound = !view.cameras.some((c) => c.has_sound);
  const noListen = noSound ? noneHasSound : room && !listen ? `${room.label} has no sound before the music.` : null;

  // what is heard of the room, in the row's few words: the mic, then the crowd under the music
  const crowdWord = crowd === "off" ? "no crowd" : `${(CROWD_OPTIONS.find((o) => o.value === crowd)?.label as string | undefined)?.toLowerCase() ?? "custom"} crowd`;
  const mic = chosenId ? (view.cameras.find((c) => c.camera_id === chosenId)?.label ?? "Auto") : "Auto";
  return (
    <Section title="Sound" tip="The room before and after the music, and a little of the crowd under it" value={noSound ? "Only your music" : `${mic} · ${crowdWord}`}>
      <Section
        title="Room sound"
        tip="The room you hear before the music starts and after it ends. During the music you hear only the music."
        action={
          <Button variant="ghost" size="sm" onClick={hear} disabled={!listen && hearing !== "room"} aria-label={hearing === "room" ? "Stop" : "Hear it"} aria-describedby={noListen ? why : undefined}>
            <Icon name={hearing === "room" ? "stop" : "play"} />
            {hearing === "room" ? "Stop" : "Hear"}
          </Button>
        }
      >
        <RoomMicTiles
          projectId={project.id}
          cameras={project.cameras}
          rooms={project.room_sounds}
          view={view}
          value={chosenId}
          onChange={(v) => {
            if (v !== chosenId) void patch({ room_camera_id: v });
          }}
          disabled={noSound}
          describedBy={noSound ? why : undefined}
        />
        {recorder && recorder.channels.length > 0 && <ChannelPick projectId={project.id} room={recorder} onChanged={() => {
          onMicSaved();
          return onChannels(recorder);
        }} />}
        {roomCam && !noSound && <MicDistance projectId={project.id} camera={roomCam} room={!!recorder} onSaved={onMicSaved} />}
        {noListen && (
          <p id={why} className="t-caption disabled-reason">
            {noListen}
          </p>
        )}
      </Section>
      <Section
        title="Crowd under the music"
        tip="Keeps a little of the room under your music the whole way through, so the set sounds live."
        action={
          <Button
            variant="ghost"
            size="sm"
            onClick={() => play("crowd", exportPreviewUrl(project.id, "crowd"))}
            disabled={(crowd === "off" || noSound) && hearing !== "crowd"}
            aria-label={hearing === "crowd" ? "Stop" : `Hear the crowd${crowdWhere}`}
            title={hearing === "crowd" ? "Stop" : `Hear the crowd${crowdWhere}`}
          >
            <Icon name={hearing === "crowd" ? "stop" : "play"} />
            {hearing === "crowd" ? "Stop" : "Hear"}
          </Button>
        }
      >
        <CrowdLevelControl
          label="Crowd under the music"
          level={crowd}
          customDb={view.settings.crowd_custom_db}
          onChange={(level, db) => void patch(db === undefined ? { crowd_level: level } : { crowd_level: level, crowd_custom_db: db })}
          disabled={noSound}
          describedBy={noSound ? why : `${why}-crowdnote`}
        />
        <span className="sr-only" id={`${why}-crowdnote`}>
          {crowdNote(crowd, view.settings.crowd_custom_db)}
        </span>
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
          <Note level="warn" role="alert" className="refused">
            {hearError}
          </Note>
        )}
      </Section>
    </Section>
  );
}

/** fade lengths offered side by side (the engine takes 0.5 to 10 s in half seconds) */
const FADE_PRESETS = [0.5, 1, 2, 3, 5];

const FADES: { key: keyof typeof FADE_DEFAULTS; label: string; term: string }[] = [
  { key: "picture_fade_s", label: "Picture fade", term: "Picture" },
  { key: "room_fade_s", label: "Room fade", term: "Room" },
  { key: "crossfade_s", label: "Crossfade", term: "Crossfade" },
];

const fadesChanged = (s: ExportSettings) => FADES.some((f) => s[f.key] !== FADE_DEFAULTS[f.key]);

function Fades({ view, patch }: { view: ExportView; patch: ExportHook["patch"] }) {
  const s = view.settings;
  const changed = fadesChanged(s);
  return (
    <div className="group" role="group" aria-label="Fade lengths">
        {FADES.map((f) => {
          const v = s[f.key];
          const max = fadeMax(view, f.key);
          const tooLong = f.key === "crossfade_s" || max >= 10 ? `${secs(max)} at most.` : "No longer than the time before or after the music.";
          const values = FADE_PRESETS.includes(v) ? FADE_PRESETS : [...FADE_PRESETS, v].sort((x, y) => x - y);
          return (
            <Row key={f.key} label={f.term} aligned>
              <Segmented
                label={f.label}
                value={v}
                options={values.map((n) => ({ value: n, label: secs(n), disabled: n > max + 1e-9 && n !== v, title: n > max + 1e-9 ? tooLong : undefined }))}
                onChange={(to) => void patch({ [f.key]: to })}
              />
            </Row>
          );
        })}
        {changed && (
          <Button variant="ghost" size="sm" onClick={() => void patch({ ...FADE_DEFAULTS })}>
            <Icon name="reset" />
            Reset lengths
          </Button>
        )}
    </div>
  );
}

/** Waiting for the music analysis, or why it isn't coming, with the way to run it again. */
function NoAnalysis({ project }: { project: Project }) {
  const analysis = useAnalysis(project.id, { masterKey: `${project.master_audio?.path ?? ""}|${project.master_offline}` });
  const lost = useEngineLost();
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const over = analysisBlock(analysis.view, project);
  if (!over) return <EmptyState title={blockedText("no_analysis").title}>{blockedText("no_analysis").body}</EmptyState>;
  const again = async () => {
    setStarting(true);
    setError(null);
    try {
      await analysis.reanalyze();
    } catch (e) {
      setError(describeError(e, "Couldn't start the music analysis. Try again."));
    } finally {
      setStarting(false);
    }
  };
  return (
    <>
      <EmptyState
        title={over.title}
        action={
          <Button busy={starting} busyLabel="Starting…" disabled={lost || project.master_offline} onClick={() => void again()}>
            {over.action}
          </Button>
        }
      >
        {project.master_offline ? COPY.rerunOffline : over.body}
      </EmptyState>
      {error && (
        <p className="field-error" role="alert">
          {error}
        </p>
      )}
    </>
  );
}

export function ExportPanel({ project, exp, now = () => 0, onJump = noop, onPlay = noop, playing = null, setPlays = false, onHear = noop, soundVersion = "", player: given, onRenameSong = noop, renameOff = null, music }: ExportPanelProps) {
  const own = useMemo(() => (given ? null : createAuditionPlayer()), [given]);
  const player = given ?? own!;
  useEffect(() => () => own?.dispose(), [own]);
  const toast = useToast();
  const reveal = useRevealExport(project.id);
  const [premiere, setPremiere] = usePremiere();
  const copier = useChaptersCopy(exp.view?.chapters?.text ?? "");
  // the one open row; a refused Copy (from the hand-off too) opens the text to copy by hand
  const [row, setRow] = useState<string | null>("Video");
  const [refusals, setRefusals] = useState(0);
  if (refusals !== copier.refusals) {
    setRefusals(copier.refusals);
    setRow("YouTube text");
  }
  const [exporting, setExporting] = useState(false);
  const [lowering, setLowering] = useState(false);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [failed, setFailed] = useState<ErrorWords | null>(null);
  const [fcp, setFcp] = useState<{ busy: boolean; result: FcpxmlResult | null; failed: ErrorWords | null }>({ busy: false, result: null, failed: null });
  const renders = useRenders(project.id);
  const render = renders.state(FULL_SET);
  const [measure, setMeasure] = useState<{ info: LoudnessInfo | null; busy: boolean; failed: boolean; key: string }>({ info: null, busy: false, failed: false, key: "" });
  const { view, status, patch } = exp;
  const colour = useColour(project.id, view);
  // what the video comes to follows its settings, and how long the set is
  const setVideo = useExportVideo(project.id, "set", {
    from: view ? JSON.stringify([view.settings.video, view.settings.fps, view.effective?.start, view.effective?.end]) : undefined,
    save: (r) => patch({ video: r }),
  });
  const [all, setAll] = useState(false);
  const { channelsPicked } = useExportSteps(project, exp);
  // the measure stands while what makes the mix (all but the loudness target and the outputs) is unchanged
  const mixKey = view ? JSON.stringify({ ...view.settings, loudness: null, loudness_custom_lufs: null, graded_clips: null, song_sequences: null, multicam_sequence: null, posters: null, video: null, folder: null, file_name: null, poster_t: null, description_note: null, fps: null, mp3_quality: null, artist: null }) : "";
  const pictureKey = view ? JSON.stringify([view.colour, view.settings.fps, colour.view?.look, colour.view?.grade, colour.view?.files, setVideo.view?.shape, setVideo.view?.recipe.fit, setVideo.view?.framed]) : "";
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
  /** the engine isn't answering: nothing can be saved until it does */
  const lost = useEngineLost();
  const lostId = useId();
  // a file with the export's name is there: the question, and the save again with its answer
  const [taken, setTaken] = useState<Taken | null>(null);
  /** true when `e` is the engine asking (nothing was written): the foot asks, and `again` runs with the answer */
  const asks = (e: unknown, again: Taken["again"]): boolean => {
    if (!(e instanceof ApiError) || e.code !== "file_exists") return false;
    setTaken({ name: typeof e.data?.name === "string" ? e.data.name : "", original: e.data?.original === true, queued: e.data?.queued === true, again });
    return true;
  };
  // the question was about the old name or folder (not one asked before the panel had read them)
  const at = view ? `${view.saves.folder}/${view.saves.name}` : "";
  const askedAt = useRef(at);
  useEffect(() => {
    if (askedAt.current && askedAt.current !== at) setTaken(null);
    askedAt.current = at || askedAt.current;
  }, [at]);
  /** a small file on its own (the poster, the description) */
  const [side, setSide] = useState<"poster" | "description" | null>(null);
  const [sideDone, setSideDone] = useState<{ path?: string; failed?: ErrorWords } | null>(null);
  const saveSide = async (which: "poster" | "description", exists: Exists = "ask") => {
    setTaken(null);
    setSide(which);
    setSideDone(null);
    try {
      const { path } = await (which === "poster" ? savePoster(project.id, exists) : saveDescription(project.id, exists));
      setSideDone({ path });
      toast(`Saved: ${fileName(path)}`);
    } catch (e) {
      if (!asks(e, (x) => void saveSide(which, x))) setSideDone({ failed: exportErrorText(e) });
    } finally {
      setSide(null);
    }
  };
  const startRender = async (key: string, sound?: SoundFile, exists: Exists = "ask") => {
    setTaken(null);
    if (key === FULL_SET && !(await setVideo.settled())) return;
    const e = await renders.start(key, sound, exists);
    if (e) asks(e, (x) => void startRender(key, sound, x));
  };
  const addToQueue = async (exists: Exists = "ask") => {
    setTaken(null);
    if (!(await setVideo.settled())) return;
    const got = await renders.queue(FULL_SET, exists);
    if (typeof got === "string" || got === true) toast(queuedText(got));
    else if (got) asks(got, (x) => void addToQueue(x));
  };
  // an editors' file on graded clips waits for them to be made, then is written (lib/editorExport: also with this panel away)
  const editors = useEditorExport(project.id, (end) => {
    const to = end.to === "premiere" ? run : writeFcp;
    if (!end.result) {
      if (asks(end.error, (x) => void to(x))) return;
      const words = exportErrorText(end.error);
      if (end.to === "premiere") setFailed(words);
      else setFcp((f) => ({ ...f, failed: words }));
      return;
    }
    void exp.refetch(); // what was exported last, and the step's line
    if (end.to === "premiere") wrotePremiere(end.result);
    else setFcp({ busy: false, result: end.result, failed: null });
  });
  /** which file the clips are being made for */
  const [firstFor, setFirstFor] = useState<Editor | null>(null);
  const forWhich = editors.waiting?.to ?? firstFor;
  const makeFirst = (e: unknown, to: Editor, exists: Exists) => {
    if (!(e instanceof ApiError) || e.code !== "graded_first") return false;
    const wait = (job: Job) => waitForClips(project.id, { to, exists, job: job.id, name: project.name });
    const going = renders.active(GRADED) ? renders.state(GRADED).job : null;
    if (going) wait(going);
    else {
      setFirstFor(to);
      void renders.start(GRADED, undefined, undefined, wait).finally(() => setFirstFor(null));
    }
    return true;
  };
  const writeFcp = async (exists: Exists = "ask") => {
    setTaken(null);
    setFcp((f) => ({ ...f, busy: true, failed: null }));
    try {
      const r = await exportFcpxml(project.id, undefined, exists);
      await exp.refetch(); // what was exported last, and the step's line
      setFcp({ busy: false, result: r, failed: null });
      toast(`Exported: ${fileName(r.path)}`);
    } catch (e) {
      const failed = makeFirst(e, "fcp", exists) || asks(e, (x) => void writeFcp(x)) ? null : exportErrorText(e);
      setFcp((f) => ({ ...f, busy: false, failed }));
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

  const wrotePremiere = (r: ExportResult) => {
    setResult(r);
    setFcp((f) => ({ ...f, result: null, failed: null })); // the foot shows the file just written
    if (r.loudness) setMeasure({ info: r.loudness, busy: false, failed: false, key: mixKey });
  };
  const run = async (exists: Exists = "ask") => {
    setTaken(null);
    setExporting(true);
    setFailed(null);
    try {
      const r = await exp.exportNow(exists);
      wrotePremiere(r);
      toast(`Exported: ${fileName(r.path)}`);
    } catch (e) {
      if (!makeFirst(e, "premiere", exists) && !asks(e, (x) => void run(x))) setFailed(exportErrorText(e));
    } finally {
      setExporting(false);
    }
  };

  // "needs 566 GB free" is about the video as it was set then
  const { forget } = renders;
  const asSet = view ? JSON.stringify(view.settings.video ?? null) : "";
  useEffect(() => forget(FULL_SET), [forget, asSet]);
  const clips = renders.state(GRADED);
  const making = clips.starting || renders.active(GRADED);
  const clipsEnd = clips.error ? "failed" : (clips.job?.status ?? null);
  const writingP = exporting || editors.writing === "premiere";
  const progress = useExportProgress(project.id, writingP);
  const writingF = fcp.busy || editors.writing === "fcp";

  /** the set's sound on its own: with no camera in time with the music it is all there is to save */
  const soundFile = (v: ExportView) => (
    <ExportSoundFile mp3={soundSettings(v.settings).mp3} artist={v.artist} onSound={(kind) => void startRender(SOUND, kind)} onChange={(p) => void patch(p)} renders={renders} disabled={exp.saving || lost} />
  );
  const soundStatus = <RenderStatus projectId={project.id} state={renders.state(SOUND)} onCancel={() => renders.cancel(SOUND)} onReveal={reveal} label="Saving the sound" what="sound" />;
  const refused = exp.error && <ErrorLine className="export-error refused" words={changeErrorText(exp.error)} />;
  const lostLine = lost && (
    <p id={lostId} className="t-caption" role="status">
      {ENGINE_WAIT}
    </p>
  );
  const question = taken && !lost && <NameTaken taken={taken} onDone={() => setTaken(null)} />;

  let body: ReactNode;
  let foot: ReactNode;
  if (!view) {
    body =
      status === "failed" ? (
        <Notice tone="error" action={{ label: "Try again", onClick: () => void exp.refetch() }}>
          Couldn't load the export settings.
        </Notice>
      ) : (
        <div className="group">
          <div className="group" aria-hidden="true">
            <Skeleton height={32} />
            <Skeleton height={32} />
            <Skeleton height={36} />
          </div>
          <SlowNote />
        </div>
      );
  } else if (view.status === "blocked" && view.blocked_reason === "no_analysis") {
    body = <NoAnalysis project={project} />;
  } else if (view.blocked_reason === "no_synced_camera") {
    const none = project.cameras.length === 0;
    const b = blockedText("no_synced_camera");
    body = (
      <>
        <EmptyState
          icon={none ? "footage" : undefined}
          title={none ? "Add a camera first" : b.title}
          action={
            <Link className="btn primary" to={`/p/${project.id}/${none ? "import" : "sync"}`}>
              {none ? "Go to Import" : "Go to Sync"}
            </Link>
          }
        >
          {!none && b.body}
        </EmptyState>
        {soundFile(view)}
        {soundStatus}
        {refused}
      </>
    );
    foot = (lostLine || question) && (
      <>
        {lostLine}
        {question}
      </>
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
                Go to Cuts
              </Link>
            )
          }
        >
          {b.body}
        </EmptyState>
        {view.blocked_reason === "music_too_short" && (
          <Section title="Fade lengths">
            <Fades view={view} patch={patch} />
          </Section>
        )}
      </>
    );
  } else {
    // one card for an editor's file: the one written last (Premiere's, or Resolve / Final Cut's)
    const forEditor = latestExport(view, ["premiere", "editor"]);
    const editor = forEditor === "editor" ? view.last_editor! : null;
    const editorMine = editor && fcp.result?.path === editor.path ? fcp.result : null;
    const last = forEditor === "premiere" ? view.last_export : null;
    // the saved MP4 while nothing in it changed since
    const video = view.video_done ? view.last_video : null;
    // its line is on show (not a bar, not what went wrong): that line has the white button then
    const videoShown = !!video && (render.job ? render.job.status === "done" : !render.error);
    const mine = last && result?.path === last.path ? result : null;
    const warnings = mine ? mine.warnings : [];
    const sound = soundSettings(view.settings);
    const crowdOn = view.settings.crowd_level !== "off";
    const files = mine ? savedFiles(mine.files) : [];
    /** what an editor's file is waiting for or doing now; the menu it was started from is closed by then */
    const editorBusy = making && forWhich ? "Making clips…" : writingP ? (progress?.step ? `${progress.step}…` : crowdOn ? "Making the crowd sound…" : "Exporting…") : writingF ? "Exporting…" : null;
    body = (
      <>
        <Rows open={row} onOpen={setRow}>
          <VideoSection projectId={project.id} video={setVideo} onAll={() => setAll(true)} tip="The whole set as one video, ready to upload." disabled={lost} />
          <Ends view={view} patch={patch} music={music} />
          <RoomSound project={project} view={view} patch={patch} player={player} soundVersion={soundVersion} previewing={playing !== null || setPlays || row !== "Sound"} onHear={onHear} onMicSaved={() => void exp.refetch()} onChannels={channelsPicked} />
          <Section title="Fades" value={fadesChanged(view.settings) ? "Changed" : "Standard"} tip={`Picture fade ${secs(view.settings.picture_fade_s)} · room fade ${secs(view.settings.room_fade_s)} · crossfade ${secs(view.settings.crossfade_s)}`}>
            <div className="btn-row">
              <Button aria-label={playing === "intro" ? "Stop" : "Play the intro"} onClick={() => onPlay("intro")}>
                <Icon name={playing === "intro" ? "stop" : "play"} />
                {playing === "intro" ? "Stop" : "Intro"}
              </Button>
              <Button aria-label={playing === "outro" ? "Stop" : "Play the outro"} onClick={() => onPlay("outro")}>
                <Icon name={playing === "outro" ? "stop" : "play"} />
                {playing === "outro" ? "Stop" : "Outro"}
              </Button>
            </div>
            <Fades view={view} patch={patch} />
          </Section>
          <LoudnessControl
            mode={sound.loudness}
            custom={sound.customLufs}
            onChange={(p) => void patch({ ...(p.mode && { loudness: p.mode }), ...(p.custom !== undefined && { loudness_custom_lufs: p.custom }) })}
            measured={measured}
            onMeasure={measureNow}
            measuring={measure.busy}
            measureFailed={measure.failed && measure.key === mixKey}
          />
          <ColourLine project={project} colour={colour.view} matched={view.colour.on} failed={colour.failed} onRetry={colour.refetch} />
          {(view.chapters || view.description) && (
            <Section title="YouTube text" value={view.chapters ? chapterCount(view.chapters.lines.length) : "Description"} tip="The chapters and the description, ready to paste">
              {view.chapters && <ExportChapters videoTitle={project.name} chapters={view.chapters} onRename={onRenameSong} off={renameOff} copier={copier} />}
              {view.description && <ExportDescription description={view.description} onNote={(description_note) => void patch({ description_note })} onSave={() => void saveSide("description")} saving={side === "description"} disabled={lost} />}
            </Section>
          )}
          <PosterSection
            projectId={project.id}
            t={view.settings.poster_t ?? null}
            span={view.effective}
            now={now}
            onPick={(poster_t) => patch({ poster_t })}
            onSave={() => void saveSide("poster")}
            saving={side === "poster"}
            disabled={lost}
            from={pictureKey}
          />
          <WatermarkSection video={setVideo} onAll={() => setAll(true)} disabled={lost} />
          <ExportFile saves={view.saves} patch={patch} disabled={lost}>
            {soundFile(view)}
          </ExportFile>
          <Section title="Editor's files" value={editorValue(view, sound)} tip="What goes in your Premiere, Resolve or Final Cut file">
            {view.rate && <FrameRate rate={view.rate} value={sound.fps} disabled={exp.saving || lost} onChange={(fps) => void patch({ fps })} />}
            <Section title="Also make">
              <ExportExtras graded={sound.graded} toMake={view.graded} songs={sound.songSequences} multicam={sound.multicam} posters={sound.posters} onChange={(p) => void patch(p)} />
            </Section>
          </Section>
        </Rows>
        {refused}
      </>
    );
    foot = (
      <>
        {/* what the last export wrote and what needs a look scroll in their own box; the buttons under them never do */}
        <div className="export-foot-info group" hidden={!!taken && !lost}>
          {/* what is being made now comes first: the box is short in a short window */}
          {sound?.graded && clipsEnd !== "done" && <RenderStatus projectId={project.id} state={clips} onCancel={() => renders.cancel(GRADED)} onReveal={reveal} label="Making graded clips" what="graded clips" />}
          <RenderStatus projectId={project.id} state={render} onCancel={() => renders.cancel(FULL_SET)} onReveal={reveal} primary={videoShown} />
          {soundStatus}
          {editor && <EditorHandoff path={editor.path} onReveal={() => reveal(editor.path)} />}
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
            <p className="t-caption" title="The crowd sound is a file in the project's exports/crowd folder: Premiere plays it from there.">
              {view.saves.source !== "project" ? "Keep the project's folder: its crowd sound plays from there." : "Keep the crowd folder with this file."}
            </p>
          )}
          <IssueList issues={view.issues} onJump={onJump} />
          {view.not_carried?.map((x) => (
            <p key={x.effect} className="t-caption" title="Premiere, Resolve and Final Cut can't be handed it.">
              {`${x.name} shows only in the saved MP4.`}
            </p>
          ))}
          <ExportWarnings warnings={warnings} onLower={(db) => void lowerMix(db)} lowered={sound.loudness !== "off"} lowering={lowering} />
          {failed && <ErrorLine className="notice error" words={failed} />}
          {editorMine && <ExportWarnings warnings={editorMine.warnings} />}
          {fcp.failed && <ErrorLine className="notice error" words={fcp.failed} />}
          {/* saved before the app was last opened: its job is gone, the file isn't */}
          {videoShown && !render.job && (
            <div className="render-status group" role="group" aria-label="Video">
              <RenderDone projectId={project.id} path={video!.path} primary onReveal={reveal} />
            </div>
          )}
          {sideDone?.path && <SavedLine name={fileName(sideDone.path)} onReveal={() => reveal(sideDone.path!)} />}
          {sideDone?.failed && <ErrorLine className="notice error" words={sideDone.failed} />}
          {editorBusy && (
            <p className="t-label" role="status">
              {editorBusy}
            </p>
          )}
          {writingP && progress && <Progress label="Export" value={runningPct(progress.progress) / 100} />}
        </div>
        {lostLine}
        {question}
        {/* the finished video first: white until it is saved, then its Show in Finder is, until something changes */}
        <Button
          className="export-go"
          variant={videoShown ? "secondary" : "primary"}
          size="lg"
          busy={render.starting || renders.active(FULL_SET)}
          busyLabel="Saving…"
          disabled={exp.saving || lost}
          aria-describedby={lost ? lostId : undefined}
          title="The whole set as one finished video, from your original files"
          onClick={() => void startRender(FULL_SET)}
        >
          {`Save ${setVideo.recipe ? videoWord(setVideo.recipe) : "MP4"}${video ? " again" : ""}`}
        </Button>
        <div className="btn-row">
          <Button busy={render.adding} busyLabel="Adding…" disabled={exp.saving || lost} aria-describedby={lost ? lostId : undefined} title="Saves the set as it is now, after the videos already in line" onClick={() => void addToQueue()}>
            Add to queue
          </Button>
          <MenuButton
            label="More"
            triggerTitle="Files for an editor"
            className="foot-menu"
            disabled={exp.saving || lost}
            describedBy={lost ? lostId : undefined}
            items={[
              { label: "Export to Premiere", hint: editorBusy ?? "Every cut stays changeable", disabled: !!editorBusy, onSelect: () => void run() },
              { label: "Resolve / Final Cut", hint: editorBusy ? undefined : "A file for DaVinci Resolve or Final Cut Pro", disabled: !!editorBusy, onSelect: () => void writeFcp() },
            ]}
          />
        </div>
      </>
    );
  }

  return (
    <Panel
      className="edit-panel export-panel"
      title="Export"
      icon="export"
      actions={
        menu.length > 0 && (
          <MenuButton label="Export actions" trigger="more" items={menu} />
        )
      }
      foot={foot}
    >
      {body}
      {all && view?.effective && (
        <AllSettings
          projectId={project.id}
          which="set"
          name={project.name}
          length={Math.max(0, view.effective.end - view.effective.start)}
          start={now() - view.effective.start}
          video={setVideo}
          renders={renders}
          onReveal={reveal}
          onClose={() => setAll(false)}
          disabled={lost}
          file={<ExportFile saves={view.saves} patch={patch} disabled={lost} />}
          saves={{ now: { file_name: view.settings.file_name ?? null, folder: view.settings.folder ?? null }, put: patch }}
        />
      )}
    </Panel>
  );
}

const chapterCount = (n: number) => `${n} ${n === 1 ? "chapter" : "chapters"}`;

/** The editors' files in a few words: their frame rate, and what is made beside them. */
function editorValue(view: ExportView, s: ReturnType<typeof soundSettings>): string {
  const more = [s.graded && "graded clips", s.songSequences && "songs", s.multicam && "multicam", s.posters && "posters"].filter(Boolean);
  return [view.rate && `${view.rate.value} fps`, view.rate?.mixed && "cameras differ", ...more].filter(Boolean).join(" · ") || "Standard";
}

/** Where the colour stands, in one line, and the way to change it. */
function ColourLine({ project, colour, matched, failed, onRetry }: { project: Project; colour: ColourSettings | null; matched: boolean; failed: boolean; onRetry: () => void }) {
  return (
    <Section title="Color" value={failed ? "Couldn't load" : colourSummary(colour, matched, project)}>
      {failed && (
        <Notice tone="error" role="alert" action={{ label: "Try again", onClick: onRetry }}>
          Couldn't load the color.
        </Notice>
      )}
      <Link className="btn" to={`/p/${project.id}/colour`}>
        Go to Color
      </Link>
    </Section>
  );
}
