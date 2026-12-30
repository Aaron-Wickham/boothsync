/** The full video's settings on the Export screen: a row each (ui/Rows), and the small hooks its files need. */
import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { api, ApiError, exportPreviewUrl, getExportProgress } from "../api/client";
import type { ColourSettings, ExportProgress, ExportSettings, ExportView, PremiereInfo, Project } from "../api/types";
import type { AuditionPlayer } from "../lib/audition";
import { useEngineLost } from "../lib/engine";
import { describeError } from "../lib/errors";
import { soundSettings } from "../lib/exportExtras";
import { analysisBlock, blockedText, clock as fmtClock, endsNotes, type ErrorWords, FADE_DEFAULTS, fadeMax, roomCamera, roomListen, secs } from "../lib/exportPanel";
import { colourSummary } from "../lib/grading";
import { findRoom } from "../lib/roomSound";
import { COPY } from "../lib/songMap";
import { useAnalysis } from "../lib/useAnalysis";
import type { ExportHook } from "../lib/useExport";
import { useStopKeys } from "../lib/useStopKeys";
import { Button } from "../ui/Button";
import { EmptyState } from "../ui/EmptyState";
import { Icon } from "../ui/Icon";
import type { MenuItem } from "../ui/Menu";
import { Notice } from "../ui/Notice";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { Segmented, type RadioOption } from "../ui/Segmented";
import { useToast } from "../ui/Toast";
import { CROWD_OPTIONS, CrowdLevelControl, crowdNote } from "./CrowdLevel";
import ErrorDetails from "./ErrorDetails";
import { CrowdShaping, MicDistance, RoomMicTiles } from "./ExportPanelSound";
import { Note } from "./Note";
import { ChannelPick } from "./RoomCard";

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

/** How often the panel asks what an export under way is doing. */
export const EXPORT_POLL_MS = 400;

/** While `on`, what the full-set export is doing (GET /export/progress), asked every EXPORT_POLL_MS; null before the first answer and when off. */
export function useExportProgress(projectId: string, on: boolean): ExportProgress | null {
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
export function usePremiere() {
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
export function musicMenuItems(view: ExportView, music: MusicEdges | undefined): MenuItem[] {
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

/** Where the video starts and ends: each end's stretch of music with its handle, and the presets under it. */
export function Ends({ view, patch, music, picture, wave, watch }: {
  view: ExportView;
  patch: ExportHook["patch"];
  music?: MusicEdges;
  /** the set's picture, to watch an end in */
  picture?: ReactNode;
  wave?: (edge: "start" | "end") => ReactNode;
  watch: ReactNode;
}) {
  return (
    <Section title="Start and end" lazy value={`${fmtClock(view.effective!.start)} – ${fmtClock(view.effective!.end)}`} tip="How much of the room before and after the music.">
      {picture}
      {watch}
      <div className="group">
        {wave?.("start")}
        <EndRow view={view} edge="start" patch={patch} />
      </div>
      <div className="group">
        {wave?.("end")}
        <EndRow view={view} edge="end" patch={patch} />
      </div>
      {music && <MusicLine view={view} music={music} />}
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

export function RoomSound({ project, view, patch, player, soundVersion, previewing, onHear, onMicSaved, onChannels }: RoomSoundProps) {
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

export const fadesChanged = (s: ExportSettings) => FADES.some((f) => s[f.key] !== FADE_DEFAULTS[f.key]);

export function Fades({ view, patch }: { view: ExportView; patch: ExportHook["patch"] }) {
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
export function NoAnalysis({ project }: { project: Project }) {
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

export const chapterCount = (n: number) => `${n} ${n === 1 ? "chapter" : "chapters"}`;

/** The editors' files in a few words: their frame rate, and what is made beside them. */
export function editorValue(view: ExportView, s: ReturnType<typeof soundSettings>): string {
  const more = [s.graded && "graded clips", s.songSequences && "songs", s.multicam && "multicam", s.posters && "posters"].filter(Boolean);
  return [view.rate && `${view.rate.value} fps`, view.rate?.mixed && "cameras differ", ...more].filter(Boolean).join(" · ") || "Standard";
}

/** Where the colour stands, in one line, and the way to change it. */
export function ColourLine({ project, colour, matched, failed, onRetry }: { project: Project; colour: ColourSettings | null; matched: boolean; failed: boolean; onRetry: () => void }) {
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
