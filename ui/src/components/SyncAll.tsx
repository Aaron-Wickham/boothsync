import { useCallback, useContext, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { api } from "../api/client";
import type { Fps, Project } from "../api/types";
import { createAuditionPlayer, type AuditionSpec } from "../lib/audition";
import { LiveColourContext } from "../lib/liveColour";
import { playsOriginal } from "../lib/originalPlayer";
import { findRoom, soundKey } from "../lib/roomSound";
import { isTyping } from "../lib/shortcuts";
import { PLAY_FROM, playFromT, recordingAt, sharedSpan, type PlayFrom } from "../lib/syncAll";
import { toRecording } from "../lib/syncMap";
import { auditionRanges, cameraCheck, frameS as frameOf } from "../lib/syncReview";
import { CHECK_S } from "../lib/useSyncView";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { topLayerOpen } from "../ui/layers";
import { Panel } from "../ui/Panel";
import { Segmented } from "../ui/Segmented";
import ProxyFrame from "./ProxyFrame";
import RoomWave from "./RoomWave";
import type { SyncRow } from "./SyncTable";

interface Props {
  project: Project;
  /** Each camera's and room sound's recordings, in the list's order. */
  groups: SyncRow[][];
  /** Recordings that need a look: their camera's picture is outlined. */
  attention: ReadonlySet<string>;
  /** The screen is put away (the project's drive is gone): nothing plays. */
  away: boolean;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** A camera's name on its picture: open that camera alone. */
  onOpen: (recId: string) => void;
}

/**
 * Every camera at once, playing with the music: one look says whether they are all in time. The room sound
 * plays with the music too, so an echo is heard. A camera that looks off is opened from its name.
 */
export default function SyncAll({ project, groups, attention, away, headingRef, onOpen }: Props) {
  const fps: Fps = useMemo(() => project.settings.fps ?? { num: 30, den: 1 }, [project.settings.fps]);
  const frame = frameOf(fps);
  const colours = useContext(LiveColourContext);
  const [from, setFrom] = useState<PlayFrom>("middle");
  const masterAvailable = !!project.master_audio && !project.master_offline;
  const span = useMemo(() => sharedSpan(groups, project.master_audio?.duration_s ?? 0), [groups, project.master_audio?.duration_s]);
  const masterT = span ? playFromT(span, from) : 0;
  const ranges = auditionRanges(null, masterT, CHECK_S);

  const tiles = groups.map((rs) => {
    const { camera } = rs[0];
    const at = recordingAt(rs, masterT);
    return { camera, rows: rs, at, room: !!findRoom(project, camera.id), flag: rs.some((r) => attention.has(r.recording.id)) };
  });
  // the first room sound that was recording here plays with the music: off, it is heard as an echo
  const room = tiles.find((t) => t.room && t.at?.sync && t.at.recording.proxy_path && toRecording(t.at.sync, ranges.master.start) >= 0 && toRecording(t.at.sync, ranges.master.end) <= t.at.recording.duration_s);
  const roomStart = room?.at?.sync ? toRecording(room.at.sync, ranges.master.start) : 0;

  const player = useMemo(() => createAuditionPlayer(), []);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const spec: AuditionSpec = {
    masterUrl: masterAvailable ? api.audioUrl(project.id, "master", ranges.master.start, ranges.master.end) : null,
    cameraUrl: room?.at ? api.audioUrl(project.id, room.at.recording.id, roomStart, roomStart + (ranges.master.end - ranges.master.start)) : null,
    loop: true,
    mix: true,
    version: `${project.master_audio?.path ?? ""}|${room?.at ? soundKey(room.at.recording) : ""}`,
  };
  const specKey = `${spec.version}|${spec.masterUrl}|${spec.cameraUrl}`;
  const specRef = useRef(spec);
  specRef.current = spec;
  const anyPicture = tiles.some((t) => !t.room && t.at && (t.at.recording.proxy_path || playsOriginal(t.at.recording)));
  const canPlay = !!spec.masterUrl && !!span && anyPicture && !away;
  const reason = !project.master_audio ? "No music yet" : project.master_offline ? "The music is offline" : !anyPicture ? "No preview yet" : null;

  useEffect(() => () => player.dispose(), [player]);
  useEffect(() => {
    if (away) setPlaying(false);
  }, [away]);
  useEffect(() => {
    if (!playing) return;
    let live = true;
    player.start(specRef.current).catch(() => {
      if (!live) return;
      setPlaying(false);
      setError("Couldn't play this. Check that the music's drive is connected.");
    });
    return () => {
      live = false;
      player.stop();
    };
  }, [playing, specKey, player]);

  const toggle = useCallback(() => {
    if (!canPlay) return;
    // inside the click or keydown: WebKit leaves a context created later suspended
    if (!playing) player.prime();
    setError(null);
    setPlaying((p) => !p);
  }, [canPlay, playing, player]);

  // Space plays, from the page or the list (a focused button keeps its own Space)
  const live = useRef(toggle);
  live.current = toggle;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.metaKey || e.ctrlKey || e.altKey || topLayerOpen() || isTyping(e.target)) return;
      const t = e.target;
      if (t instanceof Element && t !== document.body && t !== document.documentElement && (t.closest("button, summary, [role='radio']") || !t.closest(".sync-table, .sync-all"))) return;
      e.preventDefault();
      live.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const now = useRef<() => number | null>(() => null);
  now.current = () => {
    const p = player.position();
    return p === null ? null : ranges.master.start + p;
  };

  return (
    <div className="inspector sync-all">
      <Panel title="All cameras" label="Check all cameras" titleRef={headingRef}>
        <div className="sync-body">
          <div className="sync-pic sync-all-stage">
            <div className={`sync-all-grid${tiles.length === 1 ? " one" : ""}`} style={{ ["--n" as string]: tiles.length > 4 ? 3 : 2 }}>
              {tiles.map((t) => {
                const rec = t.at?.recording;
                const original = !!rec && !rec.proxy_path && playsOriginal(rec);
                return (
                  <div key={t.camera.id} className={`sync-all-tile${t.room ? " room" : ""}${t.flag ? " flag" : ""}`}>
                    {t.room ? (
                      <RoomWave projectId={project.id} recordings={t.camera.recordings} />
                    ) : rec && t.at?.sync ? (
                      <ProxyFrame
                        src={rec.proxy_path ? api.proxyUrl(project.id, rec.id) : null}
                        original={original ? { projectId: project.id, recording: rec } : null}
                        cube={original ? colours[rec.id]?.original : colours[rec.id]?.preview}
                        recT={toRecording(t.at.sync, masterT)}
                        durationS={rec.duration_s}
                        frameS={frame}
                        label={`${t.camera.label} picture`}
                        follow={playing ? { now: () => now.current(), latency: () => player.latency?.() ?? 0, sync: t.at.sync } : null}
                      />
                    ) : (
                      <div className="frame-box">
                        <div className="slate">{cameraCheck(t.rows).text}</div>
                      </div>
                    )}
                    <button type="button" className="sync-all-cap" aria-label={t.flag ? `${t.camera.label} needs a look` : undefined} title={`Check ${t.camera.label} alone`} onClick={() => onOpen((t.rows.find((r) => attention.has(r.recording.id)) ?? t.at ?? t.rows[0]).recording.id)}>
                      {t.flag && <span className="status-dot review" aria-hidden="true" />}
                      <span>{t.camera.label}</span>
                    </button>
                  </div>
                );
              })}
            </div>
          </div>
          <div className="row wrap sync-check">
            <Button size="lg" className="sync-listen" data-space="audition" aria-pressed={playing} title="Space" disabled={!canPlay} onClick={toggle}>
              <Icon name={playing ? "stop" : "play"} /> {playing ? "Stop" : "Play to check"}
            </Button>
            {error ? (
              <p className="field-error" role="alert">
                {error}
              </p>
            ) : (
              <span className="muted">{reason ?? "The hands should match the music."}</span>
            )}
            <span className="sync-all-from">
              <span className="muted" aria-hidden="true">
                Play from
              </span>
              <Segmented label="Play from" options={PLAY_FROM} value={from} onChange={setFrom} dataSpace="audition" />
            </span>
          </div>
        </div>
      </Panel>
    </div>
  );
}
