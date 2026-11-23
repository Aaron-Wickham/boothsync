/**
 * Crowd sound in the clip panel (spec 2026-11-18-multicut-crowd-and-colour §2.4–2.5): one camera and level for
 * every clip, and Hear it, which plays this clip's first 30 s as the engine mixes it (master plus crowd).
 */
import { useEffect, useId, useMemo, useState } from "react";
import { clipCrowdPreviewUrl } from "../../api/client";
import type { Camera, Clip } from "../../api/types";
import { createAuditionPlayer, type AuditionPlayer } from "../../lib/audition";
import type { ClipsHook } from "../../lib/useClips";
import { CameraTiles, type CameraTileOption } from "../CameraTiles";
import { camerasWithFootage } from "../../lib/timeline";
import { CrowdLevelControl, crowdNote } from "../CrowdLevel";
import { CrowdShaping, LoudnessControl } from "../ExportPanelSound";
import { YOUTUBE_LUFS } from "../../lib/exportExtras";

const hasSound = (c: Camera) => c.recordings.some((r) => r.media.some((m) => m.has_audio));

export function ClipCrowdSection({ projectId, clip, cameras: allCameras, hook, roomCameraId, off, blockedId, player: given }: {
  projectId: string;
  clip: Clip;
  cameras: Camera[];
  hook: ClipsHook;
  /** the full set's room camera: the crowd camera when none is chosen */
  roomCameraId: string | null;
  off: boolean;
  blockedId?: string;
  player?: AuditionPlayer;
}) {
  const id = useId();
  // a camera with no footage (its only import failed) is no crowd choice
  const cameras = useMemo(() => camerasWithFootage({ cameras: allCameras }), [allCameras]);
  const own = useMemo(() => (given ? null : createAuditionPlayer()), [given]);
  const player = given ?? own!;
  useEffect(() => () => own?.dispose(), [own]);
  const [hearing, setHearing] = useState(false);
  const [hearError, setHearError] = useState<string | null>(null);
  useEffect(() => player.onEnded(() => setHearing(false)), [player]);
  useEffect(() => () => player.stop(), [player, clip.id]);

  const crowd = hook.crowd;
  const camId = crowd.camera_id ?? roomCameraId ?? cameras.find(hasSound)?.id ?? null;
  const noSound = !cameras.some(hasSound);
  const options: CameraTileOption[] = cameras.map((c) => ({ id: c.id, disabled: !hasSound(c), title: hasSound(c) ? undefined : "No sound" }));
  const hear = () => {
    if (hearing) {
      player.stop();
      setHearing(false);
      return;
    }
    player.prime();
    setHearError(null);
    setHearing(true);
    player.start({ masterUrl: clipCrowdPreviewUrl(projectId, clip.id), cameraUrl: null, loop: false }).catch(() => {
      setHearing(false);
      setHearError("Couldn't play this. Check that the drives are connected, then try again.");
    });
  };
  const describedBy = [noSound ? `${id}-none` : null, blockedId].filter(Boolean).join(" ") || undefined;

  return (
    <div className="stack-tight clip-section clip-crowd">
      <h3 className="side-sub" title="A little of a camera's room sound under the master, in every clip.">
        Crowd sound
      </h3>
      {noSound && (
        <p id={`${id}-none`} className="muted disabled-reason">
          No camera has sound.
        </p>
      )}
      <CameraTiles
        label="Crowd camera"
        projectId={projectId}
        cameras={allCameras}
        options={options}
        value={camId}
        onChange={(v) => {
          if (v !== camId) void hook.setCrowd({ camera_id: v });
        }}
        disabled={off || noSound}
        describedBy={describedBy}
      />
      <span className="muted term" title="Same in every clip.">
        Level
      </span>
      <div className="row clip-crowd-level">
        <CrowdLevelControl
          label="Crowd sound"
          level={crowd.level}
          customDb={crowd.custom_db}
          onChange={(level, db) => void hook.setCrowd(db === undefined ? { level } : { level, custom_db: db })}
          disabled={off || noSound}
          describedBy={[describedBy, `${id}-note`].filter(Boolean).join(" ")}
        />
        <button
          type="button"
          className="btn ghost sm"
          onClick={hear}
          disabled={(crowd.level === "off" || noSound) && !hearing}
          aria-label={hearing ? "Stop" : "Hear the crowd"}
          title={hearing ? "Stop" : "Hear the crowd"}
          aria-describedby={`${id}-note`}
        >
          {hearing ? "■" : "▶"}
        </button>
      </div>
      {crowd.level !== "off" && (
        <p className="muted help clip-crowd-note" id={`${id}-note`}>
          {crowdNote(crowd.level, crowd.custom_db).replace(/^Custom · /, "").replace(/\.$/, "")}
        </p>
      )}
      {crowd.level === "off" && (
        <span className="sr-only" id={`${id}-note`}>
          {crowdNote("off", crowd.custom_db)}
        </span>
      )}
      {crowd.level !== "off" && !noSound && (
        <CrowdShaping
          removePa={crowd.remove_pa ?? true}
          method="subtract"
          ride={crowd.ride ?? true}
          showMethod={false}
          disabled={off}
          onChange={(p) => void hook.setCrowd({ ...(p.removePa !== undefined && { remove_pa: p.removePa }), ...(p.ride !== undefined && { ride: p.ride }) })}
        />
      )}
      {hearError && (
        <p className="reason refused" role="alert">
          {hearError}
        </p>
      )}
      <LoudnessControl
        mode={crowd.loudness ?? "off"}
        custom={crowd.loudness_custom_lufs ?? YOUTUBE_LUFS}
        disabled={off}
        onChange={(p) => void hook.setCrowd({ ...(p.mode && { loudness: p.mode }), ...(p.custom !== undefined && { loudness_custom_lufs: p.custom }) })}
      />
    </div>
  );
}
