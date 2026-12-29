/**
 * Looks: ready-made ways to cut the set, at the top of the Cuts panel: the app's four, then the user's own. A look
 * sets Energy, the shot plan and the Style switches in one step (one undo), and the rows under it show exactly what
 * it set. Changing any of those by hand leaves no look lit ("Custom") and offers to keep them under a name.
 * Per-section and per-song settings and the camera mix are left alone.
 * The pointer resting on a tile, or its play button, tries that look on the picture (LookPreview); nothing is changed.
 */
import { useEffect, useRef, useState } from "react";
import type { EditSettings, SavedLook } from "../../api/types";
import { describeError } from "../../lib/errors";
import { lookPreview, useLookPreview } from "../../lib/lookPreview";
import { LOOKS, lookOf, lookPattern, lookSettings } from "../../lib/looks";
import type { EditActions } from "../../lib/useEditActions";
import { useLooks } from "../../lib/useLooks";
import { Button, IconButton } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { MenuButton } from "../../ui/Menu";
import { Notice } from "../../ui/Notice";
import { Section } from "../../ui/Section";
import { TileGrid } from "../../ui/Tile";
import { NameForm } from "../NameForm";
import { showQuestion } from "./Ask";
import "../../styles/cutfeatures.css";

/** the pointer rests this long on a tile before it plays, so crossing the panel starts nothing (as the clip cards) */
export const LOOK_HOVER_MS = 250;
const still = () => !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const byKeyboard = (el: Element) => {
  try {
    return el.matches(":focus-visible");
  } catch {
    return false;
  }
};

function LookStrip({ look }: { look: SavedLook }) {
  return (
    <span className="look-strip" aria-hidden="true">
      {lookPattern(look.settings).map((s, k) => (
        <span key={k} style={{ flexGrow: s.beats, background: `var(--cam-${s.cam})` }} />
      ))}
    </span>
  );
}

export function Looks({ settings: s, actions: a, disabled, describedBy }: { settings: EditSettings; actions: EditActions; disabled: boolean; describedBy?: string }) {
  const lib = useLooks();
  const looks: SavedLook[] = [...LOOKS, ...lib.own];
  const cur = lookOf(s, looks);
  const preview = useLookPreview();
  /** what is open under the tiles: a name for the settings, or one of the user's own being renamed or deleted */
  const [open, setOpen] = useState<{ what: "save" } | { what: "rename" | "delete"; id: string } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const stop = (id?: string) => {
    clearTimeout(timer.current);
    lookPreview.stop(id);
  };
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      lookPreview.stop();
    },
    [],
  );
  useEffect(() => {
    if (disabled) {
      clearTimeout(timer.current);
      lookPreview.stop();
    }
  }, [disabled]);

  const pick = (id: string) => {
    const l = looks.find((x) => x.id === id);
    stop();
    if (disabled || !l || cur?.id === id) return;
    a.setCutFeature({ ...l.settings }, `Look: ${l.name}.`, `Change look to ${l.name}`);
  };
  // the lit look is what the picture already plays; without the engine's list there is no preview to ask for
  const canTry = (l: SavedLook) => !!lib.data && preview.stage && !disabled && cur?.id !== l.id;
  const start = (l: SavedLook, pressed: boolean) => lookPreview.start({ id: l.id, name: l.name, settings: l.settings, pressed });
  const rest = (l: SavedLook) => {
    clearTimeout(timer.current);
    if (!canTry(l) || still() || preview.ask?.id === l.id) return;
    timer.current = setTimeout(() => start(l, false), LOOK_HOVER_MS);
  };

  const target = open && open.what !== "save" ? lib.own.find((l) => l.id === open.id) : undefined;
  const failed = looks.find((l) => l.id === preview.failed);
  const custom = !cur;
  return (
    <Section title="Look" tour="looks" action={custom ? <span className="t-caption">Custom</span> : undefined}>
      {lib.failed && !lib.data && (
        <Notice tone="error" action={{ label: "Try again", onClick: lib.again }}>
          Couldn't load your own looks.
        </Notice>
      )}
      <TileGrid
        label="Look"
        className="looks"
        options={looks.map((l) => {
          const on = preview.ask?.id === l.id;
          const playing = on && !!preview.ask?.pressed;
          return {
            value: l.id,
            name: l.name,
            caption: LOOKS.find((x) => x.id === l.id)?.line ?? "Your own",
            className: on ? "trying" : undefined,
            picture: <LookStrip look={l} />,
            box: {
              onPointerEnter: (e) => e.pointerType === "mouse" && rest(l),
              onPointerLeave: (e) => e.pointerType === "mouse" && stop(l.id),
              onFocus: (e) => e.target.getAttribute("role") === "radio" && byKeyboard(e.target) && rest(l),
              onBlur: (e) => !e.currentTarget.contains(e.relatedTarget) && stop(l.id),
            },
            tools: (canTry(l) || !l.builtin) && (
              <>
                {canTry(l) && (
                  <IconButton
                    label={playing ? `Stop previewing ${l.name}` : `Preview ${l.name}`}
                    title={playing ? "Stop" : "Preview on your set"}
                    onClick={() => {
                      stop();
                      if (!playing) start(l, true);
                    }}
                  >
                    <Icon name={playing ? "stop" : "play"} />
                  </IconButton>
                )}
                {!l.builtin && (
                  <MenuButton
                    label={`Actions for ${l.name}`}
                    trigger="more"
                    align="end"
                    items={[
                      { label: "Rename", onSelect: () => setOpen({ what: "rename", id: l.id }) },
                      { label: "Delete", danger: true, onSelect: () => setOpen({ what: "delete", id: l.id }) },
                    ]}
                  />
                )}
              </>
            ),
          };
        })}
        value={cur?.id ?? null}
        onChange={pick}
        disabled={disabled}
        describedBy={disabled ? describedBy : undefined}
      />
      {failed && (
        <p className="field-error" role="alert">
          {`Couldn't preview ${failed.name}. Try again.`}
        </p>
      )}
      {target && open?.what === "rename" && (
        <NameForm key={target.id} label="Look name" initial={target.name} onSave={async (name) => a.say(`Renamed to ${(await lib.rename(target.id, name)).name}.`)} onClose={() => setOpen(null)} />
      )}
      {target && open?.what === "delete" && <DeleteLook key={target.id} look={target} remove={lib.remove} say={a.say} onClose={() => setOpen(null)} />}
      {custom && lib.data && !target && open?.what !== "save" && (
        <Button size="sm" disabled={disabled} onClick={() => setOpen({ what: "save" })}>
          <Icon name="add" />
          Save as my Look
        </Button>
      )}
      {custom && open?.what === "save" && (
        <NameForm
          label="Look name"
          note={(name) => {
            const old = lib.own.find((l) => l.name.toLowerCase() === name.toLowerCase());
            return old ? `Replaces your ${old.name}.` : null;
          }}
          onSave={async (name) => a.say(`Saved as ${(await lib.save(name, lookSettings(s))).name}.`)}
          onClose={() => setOpen(null)}
        />
      )}
    </Section>
  );
}

function DeleteLook({ look, remove, say, onClose }: { look: SavedLook; remove: (id: string) => Promise<void>; say: (t: string) => void; onClose: () => void }) {
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState<string | null>(null);
  const go = async () => {
    setBusy(true);
    setFail(null);
    try {
      await remove(look.id);
      say(`${look.name} deleted.`);
      onClose();
    } catch (e) {
      setFail(`Not deleted. ${describeError(e, "") || "Try again."}`);
      setBusy(false);
    }
  };
  return (
    <div ref={showQuestion} className="ask group" role="group" aria-label="Before this is deleted">
      <p aria-live="polite">{`Delete ${look.name}? Your cuts stay as they are.`}</p>
      <div className="btn-row">
        <Button variant="danger" disabled={busy} onClick={() => void go()}>
          Delete
        </Button>
        <Button disabled={busy} onClick={onClose}>
          Keep
        </Button>
      </div>
      {fail && (
        <p className="field-error" role="alert">
          {fail}
        </p>
      )}
    </div>
  );
}
