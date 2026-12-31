/**
 * Crowd sound in the clip panel (spec 2026-11-18-multicut-crowd-and-colour §2.4–2.5): one camera and level for
 * every clip, and Hear it, which plays this clip's first 30 s as the engine mixes it (master plus crowd).
 */
import { useCallback, useEffect, useId, useMemo, useState } from "react";
import { clipCrowdPreviewUrl } from "../../api/client";
import type { Camera, Clip, ClipCrowd, RoomSound } from "../../api/types";
import { createAuditionPlayer, type AuditionPlayer } from "../../lib/audition";
import { useSettingSteps } from "../../lib/settingSteps";
import { useStopKeys } from "../../lib/useStopKeys";
import type { ClipsHook } from "../../lib/useClips";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { Section, WarnValue } from "../../ui/Section";
import { Note } from "../Note";
import { CameraTiles, type CameraTileOption } from "../CameraTiles";
import { soundRows } from "../../lib/roomSound";
import { camerasWithFootage } from "../../lib/timeline";
import { CrowdLevelControl, crowdNote, crowdWord } from "../CrowdLevel";
import { CrowdShaping, LoudnessControl } from "../ExportPanelSound";
import { cameraName, realCameras } from "../../lib/sphere";
import { YOUTUBE_LUFS } from "../../lib/exportExtras";

const hasSound = (c: Camera) => c.recordings.some((r) => r.media.some((m) => m.has_audio));

export function ClipCrowdSection({ projectId, clip, cameras: allCameras, rooms = [], hook, roomCameraId, off, blockedId, setPlays = false, onHear, soundVersion = "", player: given }: {
  projectId: string;
  clip: Clip;
  cameras: Camera[];
  /** room sounds: the crowd choices before the cameras */
  rooms?: RoomSound[];
  hook: ClipsHook;
  /** the full set's room camera: the crowd camera when none is chosen */
  roomCameraId: string | null;
  off: boolean;
  blockedId?: string;
  /** the clip itself is playing: Hear stops, one sound at a time */
  setPlays?: boolean;
  /** Hear is starting: the screen stops the clip */
  onHear?: () => void;
  /** changes when what the mix is made from does, beside the clip and its crowd */
  soundVersion?: string;
  player?: AuditionPlayer;
}) {
  const id = useId();
  // a camera with no footage (its only import failed) is no crowd choice
  const cameras = useMemo(() => [...soundRows({ cameras: [], room_sounds: rooms }), ...camerasWithFootage({ cameras: realCameras({ cameras: allCameras }) })], [allCameras, rooms]);
  const own = useMemo(() => (given ? null : createAuditionPlayer()), [given]);
  const player = given ?? own!;
  useEffect(() => () => own?.dispose(), [own]);
  const [hearing, setHearing] = useState(false);
  const [hearError, setHearError] = useState<string | null>(null);
  useEffect(() => player.onEnded(() => setHearing(false)), [player]);
  useEffect(() => () => player.stop(), [player, clip.id]);

  const crowd = hook.crowd;
  const stopHearing = useCallback(() => {
    player.stop();
    setHearing(false);
  }, [player]);
  useStopKeys(hearing, stopHearing);
  useEffect(() => {
    if (setPlays) stopHearing();
  }, [setPlays, stopHearing]);
  // what plays is the mix as it was: another camera or level stops it
  const mix = JSON.stringify(crowd);
  useEffect(() => stopHearing(), [mix, stopHearing]);
  const steps = useSettingSteps();
  /** one step of the undo history: an undo sends the same keys as they were */
  const set = (label: string, patch: Partial<ClipCrowd>) => {
    const was: ClipCrowd = { remove_pa: true, ride: true, loudness: "off", loudness_custom_lufs: YOUTUBE_LUFS, ...crowd };
    const before = Object.fromEntries(Object.keys(patch).map((k) => [k, was[k as keyof ClipCrowd]])) as Partial<ClipCrowd>;
    return steps.save(label, () => hook.setCrowd(patch), () => hook.setCrowd(before));
  };
  const camId = crowd.camera_id ?? roomCameraId ?? cameras.find(hasSound)?.id ?? null;
  const noSound = !cameras.some(hasSound);
  const options: CameraTileOption[] = cameras.map((c) => ({ id: c.id, name: cameraName(c), disabled: !hasSound(c), title: hasSound(c) ? undefined : "No sound" }));
  const hear = () => {
    if (hearing) {
      stopHearing();
      return;
    }
    onHear?.();
    player.prime();
    setHearError(null);
    setHearing(true);
    player.start({ masterUrl: clipCrowdPreviewUrl(projectId, clip.id), cameraUrl: null, loop: false, version: JSON.stringify([crowd, clip.start, clip.end, soundVersion]) }).catch(() => {
      setHearing(false);
      setHearError("Couldn't play this. Check that the drives are connected, then try again.");
    });
  };
  const describedBy = [noSound ? `${id}-none` : null, blockedId].filter(Boolean).join(" ") || undefined;

  return (
    <>
      <Section
        title="Crowd sound"
        value={hearError ? <WarnValue>Couldn't play</WarnValue> : crowdWord(crowd.level)}
        tip="A little of the room's sound under the music, in every clip."
        action={
          <Button
            variant="ghost"
            size="sm"
            onClick={hear}
            disabled={(crowd.level === "off" || noSound) && !hearing}
            aria-label={hearing ? "Stop" : "Hear the crowd"}
            title={hearing ? "Stop" : "Hear the crowd"}
            aria-describedby={`${id}-note`}
          >
            <Icon name={hearing ? "stop" : "play"} />
            {hearing ? "Stop" : "Hear"}
          </Button>
        }
      >
        {noSound && (
          <p id={`${id}-none`} className="t-caption disabled-reason">
            {rooms.length ? "No camera or room sound to use yet." : "No camera has sound."}
          </p>
        )}
        <CameraTiles
          label={rooms.length ? "Crowd sound from" : "Crowd camera"}
          projectId={projectId}
          cameras={allCameras}
          rooms={rooms}
          options={options}
          value={camId}
          onChange={(v) => {
            if (v !== camId) void set("Crowd sound from", { camera_id: v });
          }}
          disabled={off || noSound}
          describedBy={describedBy}
        />
        <CrowdLevelControl
          label="Crowd sound"
          level={crowd.level}
          customDb={crowd.custom_db}
          onChange={(level, db) => void set("Crowd sound", db === undefined ? { level } : { level, custom_db: db })}
          disabled={off || noSound}
          describedBy={[describedBy, `${id}-note`].filter(Boolean).join(" ")}
        />
        <span className="sr-only" id={`${id}-note`}>
          {crowdNote(crowd.level, crowd.custom_db)}
        </span>
        <p className="t-caption">Same in every clip</p>
        {crowd.level !== "off" && !noSound && (
          <CrowdShaping
            removePa={crowd.remove_pa ?? true}
            method="subtract"
            ride={crowd.ride ?? true}
            showMethod={false}
            disabled={off}
            onChange={(p) => void set(p.removePa !== undefined ? "Remove the PA" : "Ride the music", { ...(p.removePa !== undefined && { remove_pa: p.removePa }), ...(p.ride !== undefined && { ride: p.ride }) })}
          />
        )}
        {hearError && (
          <Note level="warn" role="alert" className="refused">
            {hearError}
          </Note>
        )}
      </Section>
      <LoudnessControl
        mode={crowd.loudness ?? "off"}
        custom={crowd.loudness_custom_lufs ?? YOUTUBE_LUFS}
        disabled={off}
        onChange={(p) => void set("Clip loudness", { ...(p.mode && { loudness: p.mode }), ...(p.custom !== undefined && { loudness_custom_lufs: p.custom }) })}
      />
    </>
  );
}
