import { plural } from "../lib/editPanel";
import { HeadDot, TrackHead } from "./TrackHead";
import { useState, type ReactNode } from "react";
import type { MapState } from "../lib/songMap";
import { describeError } from "../lib/errors";
import ConfirmDialog from "./ConfirmDialog";
import { MenuButton, type MenuItem as UiMenuItem } from "../ui/Menu";

interface HeadProps {
  state: MapState;
  /** POST /analysis; rejects with the error to show */
  onRerun: () => Promise<void>;
  /** disabled reason for Re-run (plain text), or null */
  rerunBlocked: string | null;
  /** a change that was refused or not saved (SaveNote) */
  saveState?: ReactNode;
  /** more ⋯ menu items (Task 9: Undo / Redo, Reset edits…, Free stem cache), before Re-run */
  menuItems?: UiMenuItem[];
  /** the ⋯ menu opened */
  onMenuOpen?: () => void;
  /** "{k} to check" as a button: select and seek to the next one (⇧N) */
  onCheckNext?: () => void;
  /** Off on Drops: its panel and its step already say how many are left. */
  countShown?: boolean;
}

/** Two head cells beside the strip: Songs (how many, the ⋯) and Sections (how many need checking, the save state). */
export function SongMapHead({ state, onRerun, rerunBlocked, saveState, menuItems, onMenuOpen, onCheckNext, countShown = true }: HeadProps) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async () => {
    setBusy(true);
    setError(null);
    try {
      await onRerun();
      setConfirming(false);
    } catch (e) {
      setError(describeError(e, "Couldn't start the music analysis. Try again."));
    } finally {
      setBusy(false);
    }
  };
  const items: UiMenuItem[] = [
    ...(menuItems ?? []),
    {
      label: "Re-run analysis…",
      disabled: !!rerunBlocked,
      hint: rerunBlocked ?? undefined,
      onSelect: () => {
        setError(null);
        setConfirming(true);
      },
    },
  ];

  const ready = !!state.data && !state.dim;
  // anything but a finished, current map: a dot on Songs, its words in the tooltip (the row itself says it too)
  const idleHead = /^\d+ drops?$/.test(state.head ?? "");
  const words = [state.badge, idleHead ? null : state.head].filter(Boolean).join(" · ");
  const tone = state.phase === "failed" ? "failed" : state.badge ? "review" : state.live ? "running" : "offline";
  const checkWords = `${state.toCheck} to check`;

  return (
    <div className="song-map-head" data-testid="song-map-head">
      <TrackHead row="songs" icon="songMap" name="Songs" className="songs-head">
        {words && <HeadDot tone={tone} label={words} />}
        {ready && !words && state.data!.songs.length > 0 && (
          <span className="t-data" title={plural(state.data!.songs.length, "song")}>
            {state.data!.songs.length}
          </span>
        )}
        <MenuButton label="Song map actions" trigger="more" items={items} onOpen={onMenuOpen} />
      </TrackHead>
      <TrackHead row="sections" icon="drops" name="Sections" title={ready && idleHead ? state.head : undefined} className="sections-head">
        {ready && idleHead && <span className="sr-only">{state.head}</span>}
        {ready && countShown && state.toCheck > 0 &&
          (onCheckNext ? (
            <button type="button" className="check-next" aria-label={checkWords} title={`${state.toCheckWhat}. Go to the next one (⇧N).`} onClick={onCheckNext}>
              <span className="check-count">{state.toCheck}</span>
            </button>
          ) : (
            <span className="check-count" title={state.toCheckWhat}>
              {state.toCheck}
              <span className="sr-only"> to check</span>
            </span>
          ))}
        {saveState}
      </TrackHead>
      {confirming && (
        <ConfirmDialog
          title="Re-run music analysis?"
          confirmLabel="Re-run analysis"
          busyLabel="Starting…"
          tone="default"
          busy={busy}
          error={error}
          onConfirm={() => void confirm()}
          onCancel={() => setConfirming(false)}
        >
          Takes about 3 minutes. You can keep working. Your edits are kept and re-applied to the new result.
        </ConfirmDialog>
      )}
    </div>
  );
}
