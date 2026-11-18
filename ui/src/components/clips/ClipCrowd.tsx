/**
 * Crowd sound in the clip panel (spec 2026-11-18-multicut-crowd-and-colour §2.4–2.5): one camera and level for
 * every clip, and Hear it, which plays this clip's first 30 s as the engine mixes it (master plus crowd).
 */
import { useEffect, useId, useMemo, useState } from "react";
import { clipCrowdPreviewUrl } from "../../api/client";
import type { Camera, Clip } from "../../api/types";
import { createAuditionPlayer, type AuditionPlayer } from "../../lib/audition";
import { cameraColor, cameraNumber, cameraReuses } from "../../lib/edit";
import type { ClipsHook } from "../../lib/useClips";
import { Button } from "../../ui/Button";
import { MenuButton, type MenuItem } from "../../ui/Menu";
import CamChip from "../CamChip";
import { CrowdLevelControl, crowdNote } from "../CrowdLevel";

const hasSound = (c: Camera) => c.recordings.some((r) => r.media.some((m) => m.has_audio));

export function ClipCrowdSection({ projectId, clip, cameras, hook, roomCameraId, off, blockedId, player: given }: {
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
  const own = useMemo(() => (given ? null : createAuditionPlayer()), [given]);
  const player = given ?? own!;
  useEffect(() => () => own?.dispose(), [own]);
  const [hearing, setHearing] = useState(false);
  const [hearError, setHearError] = useState<string | null>(null);
  useEffect(() => player.onEnded(() => setHearing(false)), [player]);
  useEffect(() => () => player.stop(), [player, clip.id]);

  const crowd = hook.crowd;
  const camId = crowd.camera_id ?? roomCameraId ?? cameras.find(hasSound)?.id ?? null;
  const cam = cameras.find((c) => c.id === camId) ?? null;
  const noSound = !cameras.some(hasSound);
  const chip = (cid: string) => <CamChip n={cameraNumber(cameras, cid)} color={cameraColor(cameras, cid)} reuse={cameraReuses(cameras, cid)} />;
  const items: MenuItem[] = cameras.map((c) => ({
    label: c.label,
    icon: chip(c.id),
    disabled: !hasSound(c),
    hint: hasSound(c) ? undefined : "No sound",
    checked: c.id === camId,
    onSelect: () => void hook.setCrowd({ camera_id: c.id }),
  }));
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
      <h3 className="side-sub">Crowd sound</h3>
      <p className="muted help">A little of a camera's room sound under the master, in every clip.</p>
      {noSound && (
        <p id={`${id}-none`} className="muted disabled-reason">
          No camera has sound.
        </p>
      )}
      <div className="row">
        <MenuButton
          label="Crowd camera"
          items={items}
          align="start"
          className="export-room-menu"
          triggerClass="btn export-room-btn"
          triggerLabel={`Crowd camera: ${cam?.label ?? "none"}`}
          disabled={off || noSound}
          describedBy={describedBy}
          trigger={
            <>
              {cam && chip(cam.id)}
              <span className="grow">{cam?.label ?? "No camera with sound"}</span>
              <span className="muted" aria-hidden="true">
                ▾
              </span>
            </>
          }
        />
      </div>
      <CrowdLevelControl
        label="Crowd sound"
        level={crowd.level}
        customDb={crowd.custom_db}
        onChange={(level, db) => void hook.setCrowd(db === undefined ? { level } : { level, custom_db: db })}
        disabled={off || noSound}
        describedBy={describedBy}
      />
      <div className="row">
        <Button size="sm" onClick={hear} disabled={(crowd.level === "off" || noSound) && !hearing} aria-describedby={`${id}-note`}>
          {hearing ? "■ Stop" : "▶ Hear the crowd"}
        </Button>
        <span className="muted help" id={`${id}-note`}>
          {crowd.level === "off" ? crowdNote("off", crowd.custom_db) : `${crowdNote(crowd.level, crowd.custom_db)} Same in every clip.`}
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
