/**
 * One clip on the Clips page: its 9:16 picture (its first cut; it plays muted under the pointer, or from its play
 * button), its name, length and place in the order, and what state it is in. The whole card opens it.
 */
import { useEffect, useRef, useState, type CSSProperties } from "react";
import { api } from "../../api/client";
import type { AnalysisData, Clip, Project } from "../../api/types";
import { clipLabel } from "../../lib/clipBank";
import { cardState, clipAutoName, clipSource, clipTime, pickWord, tileName, type CardWork } from "../../lib/clipsStep";
import type { ClipsHook } from "../../lib/useClips";
import { Badge } from "../../ui/Badge";
import { Button, IconButton } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { StatusDot } from "../../ui/StatusDot";
import { Tile } from "../../ui/Tile";
import { PanelMenu, type MenuItem } from "../SongMapActions";
import { ClipPreview, type PreviewCuts } from "./ClipPreview";
import { RenameField } from "./RenameField";

/** the pointer rests this long on a card before it plays, so crossing the page starts nothing */
export const HOVER_PLAY_MS = 250;

/** The clip's first cut; the camera's colour while there is no picture or it fails to load. */
export function ClipThumb({ projectId, clip, color }: { projectId: string; clip: Clip; color: string }) {
  const key = clip.thumb_key ?? null;
  const [failed, setFailed] = useState<string | null>(null); // the key that failed: a new key tries again
  return (
    <span className="clip-thumb" data-testid="clip-thumb" style={{ "--thumb-cam": color } as CSSProperties}>
      {key !== null && failed !== key && <img src={api.clipThumbUrl(projectId, clip.id, key)} alt="" decoding="async" onError={() => setFailed(key)} />}
      {key !== null && failed === key && <span className="clip-thumb-none">No picture</span>}
    </span>
  );
}

export interface ClipCardProps {
  project: Pick<Project, "id" | "cameras" | "sync" | "settings">;
  clip: Clip;
  /** every clip: whether this one is a pick */
  clips: Clip[];
  data: AnalysisData | null;
  hook: ClipsHook;
  work: CardWork;
  color: string;
  /** choosing several: a click ticks the card. Null outside that */
  picked: boolean | null;
  onOpen: () => void;
  onPick: () => void;
  menu: MenuItem[];
  blocked: string | null;
  renaming: boolean;
  onRenamed: () => void;
  say: (text: string) => void;
  onRecut: () => void;
  onSave: () => void;
  onCancelSave: () => void;
  /** it is the one playing (one at a time), and its cuts once they are read */
  playing: boolean;
  cuts: PreviewCuts | null;
  onPlay: (on: boolean) => void;
}

export function ClipCard(p: ClipCardProps) {
  const { clip, playing } = p;
  const state = cardState(clip, p.work);
  /** said once, over the clips, for all of them: a card has the dot */
  const changed = state.kind === "changed";
  const pick = pickWord(clip, p.clips);
  const name = tileName(clip.name);
  const source = clipSource(clip);
  const choosing = p.picked !== null;
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!playing) setShown(false);
  }, [playing]);

  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  /** started by the pointer, so it stops when the pointer leaves; a press of Play stays on */
  const hovered = useRef(false);
  useEffect(() => () => clearTimeout(timer.current), []);
  const enter = (e: React.PointerEvent) => {
    if (e.pointerType !== "mouse" || choosing || playing || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    timer.current = setTimeout(() => {
      hovered.current = true;
      p.onPlay(true);
    }, HOVER_PLAY_MS);
  };
  const leave = () => {
    clearTimeout(timer.current);
    if (!hovered.current) return;
    hovered.current = false;
    p.onPlay(false);
  };

  return (
    <div
      role="listitem"
      aria-label={clip.name}
      className={["clip-card", p.picked && "picked", choosing && "choosing"].filter(Boolean).join(" ")}
      data-clip-id={clip.id}
      onPointerEnter={enter}
      onPointerLeave={leave}
    >
      <div className="clip-card-tile">
        <Tile
          className="clip-main"
          shape="tall"
          label={`${choosing ? "Select" : "Open"} ${clipLabel(clip, p.data)}${pick ? `, ${pick}` : ""}, ${state.text}`}
          selected={p.picked ?? undefined}
          picture={
            <>
              <ClipThumb projectId={p.project.id} clip={clip} color={p.color} />
              {playing && p.cuts && (
                <span className={shown ? "clip-playing shown" : "clip-playing"}>
                  <ClipPreview project={p.project} clip={clip} cuts={p.cuts} onShown={() => setShown(true)} onFail={() => p.onPlay(false)} />
                </span>
              )}
              <span className="clip-length t-data">{clipTime(clip)}</span>
            </>
          }
          badge={pick ? <Badge tone="quiet">{pick}</Badge> : undefined}
          name={
            <>
              <span className="clip-name clamp" title={clip.name}>
                {name.song}
              </span>
              {(name.part || source || changed) && (
                <span className="clip-part t-caption">
                  {name.part || source}
                  {changed && <span className="clip-changed" title={state.text}><StatusDot kind={state.dot} /></span>}
                </span>
              )}
            </>
          }
          onClick={choosing ? p.onPick : p.onOpen}
        />
        {choosing ? (
          <span className="clip-tick" aria-hidden="true">
            {p.picked && <Icon name="check" size={14} />}
          </span>
        ) : (
          <>
            <span className="ui-tile-tools">
              <PanelMenu items={p.menu} readOnly={!!p.blocked} reason={p.blocked ?? ""} label={`Actions for ${clip.name}`} />
            </span>
            <span className="clip-play">
              <IconButton
                label={`${playing ? "Stop" : "Play"} ${clip.name}`}
                title={playing ? "Stop" : "Play without sound"}
                aria-pressed={playing}
                onClick={() => {
                  clearTimeout(timer.current);
                  hovered.current = false;
                  p.onPlay(!playing);
                }}
              >
                <Icon name={playing ? "pause" : "play"} />
              </IconButton>
            </span>
          </>
        )}
      </div>
      {p.renaming && <RenameField clip={clip} autoName={clipAutoName(clip)} hook={p.hook} say={p.say} onDone={p.onRenamed} />}
      <div className="clip-status">
        {!changed && (
          <p className="t-caption clip-state" data-kind={state.kind}>
            <StatusDot kind={state.dot} />
            <span>{state.text}</span>
          </p>
        )}
        {!choosing && state.kind === "recut" && (
          <Button size="sm" disabled={!!p.blocked} onClick={p.onRecut}>
            Re-cut
          </Button>
        )}
        {!choosing && state.kind === "failed" && (
          <Button size="sm" disabled={!!p.blocked} onClick={p.work.recutFailed ? p.onRecut : p.onSave}>
            Try again
          </Button>
        )}
        {!choosing && (state.kind === "saving" || state.kind === "waiting") && !p.work.render?.starting && (
          <Button size="sm" variant="ghost" onClick={p.onCancelSave}>
            Cancel
          </Button>
        )}
      </div>
    </div>
  );
}
