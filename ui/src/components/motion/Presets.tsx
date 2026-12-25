/**
 * Motion's presets as tiles: the app's eight and the user's own, each with a picture of what it does. Numbers changed
 * by hand leave no tile lit ("Custom") and offer to be kept under a name.
 */
import "../../styles/motion.css";
import { useState } from "react";
import type { EffectSetting, MotionPreset } from "../../api/types";
import { describeError } from "../../lib/errors";
import { presetNumbers } from "../../lib/motionNumbers";
import type { useMotionCatalogue } from "../../lib/useMotionCatalogue";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { MenuButton } from "../../ui/Menu";
import { TileGrid } from "../../ui/Tile";
import { showQuestion } from "../cuts/Ask";
import { NameForm } from "../NameForm";
import { MotionArt } from "./MotionArt";

type Catalogue = ReturnType<typeof useMotionCatalogue>;
/** each preset's numbers, worked out once: the pictures are drawn from them */
const drawn = new WeakMap<MotionPreset, ReturnType<typeof presetNumbers>>();
export const numbersOf = (p: MotionPreset) => {
  const have = drawn.get(p) ?? presetNumbers(p);
  drawn.set(p, have);
  return have;
};
const why = (e: unknown) => describeError(e, "") || "Try again.";

export function PresetTiles({ cat, value, onPick, say, disabled, describedBy }: { cat: Catalogue; value: string | null; onPick: (p: MotionPreset) => void; say: (t: string) => void; disabled: boolean; describedBy?: string }) {
  /** one of the user's own being renamed or deleted */
  const [open, setOpen] = useState<{ what: "rename" | "delete"; id: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [fail, setFail] = useState<string | null>(null);
  const presets = cat.data?.presets ?? [];
  const target = presets.find((p) => p.id === open?.id);
  const going = open?.what === "delete" ? target : undefined;
  const ask = (what: "rename" | "delete", id: string) => {
    setFail(null);
    setOpen({ what, id });
  };
  const remove = async (p: MotionPreset) => {
    setBusy(true);
    setFail(null);
    try {
      await cat.remove(p.id);
      setOpen(null);
      say(`${p.name} deleted.`);
    } catch (e) {
      setFail(`Not deleted. ${why(e)}`);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <TileGrid
        label="Motion"
        className="motion-presets"
        min={100}
        value={value}
        disabled={disabled}
        describedBy={disabled ? describedBy : undefined}
        onChange={(id) => {
          const p = presets.find((x) => x.id === id);
          if (p) onPick(p);
        }}
        options={presets.map((p) => ({
          value: p.id,
          name: p.name,
          caption: p.builtin ? p.detail : "Your own",
          picture: <MotionArt numbers={numbersOf(p)} on={p.setting.on} />,
          tools: p.builtin ? undefined : (
            <MenuButton
              label={`Actions for ${p.name}`}
              trigger="more"
              align="end"
              items={[
                { label: "Rename", onSelect: () => ask("rename", p.id) },
                { label: "Delete", danger: true, onSelect: () => ask("delete", p.id) },
              ]}
            />
          ),
        }))}
      />
      {target && open?.what === "rename" && (
        <NameForm key={target.id} label="Preset name" initial={target.name} onSave={async (name) => say(`Renamed to ${(await cat.rename(target.id, name)).name}.`)} onClose={() => setOpen(null)} />
      )}
      {going && (
        <div ref={showQuestion} className="ask group" role="group" aria-label="Before this is deleted">
          <p aria-live="polite">{`Delete ${going.name}? Your cuts keep their Motion.`}</p>
          <div className="btn-row">
            <Button variant="danger" disabled={busy} onClick={() => void remove(going)}>
              Delete
            </Button>
            <Button disabled={busy} onClick={() => setOpen(null)}>
              Keep
            </Button>
          </div>
          {fail && (
            <p className="field-error" role="alert">
              {fail}
            </p>
          )}
        </div>
      )}
    </>
  );
}

/** "Save as my preset": one button, then a name. */
export function SavePreset({ cat, setting, say, disabled }: { cat: Catalogue; setting: () => EffectSetting; say: (t: string) => void; disabled: boolean }) {
  const [open, setOpen] = useState(false);
  if (!open)
    return (
      <Button size="sm" disabled={disabled} onClick={() => setOpen(true)}>
        <Icon name="add" />
        Save as my preset
      </Button>
    );
  return (
    <NameForm
      label="Preset name"
      note={(name) => {
        const old = cat.data?.presets.find((p) => !p.builtin && p.name.toLowerCase() === name.toLowerCase());
        return old ? `Replaces your ${old.name}.` : null;
      }}
      onSave={async (name) => say(`Saved as ${(await cat.save(name, setting())).name}.`)}
      onClose={() => setOpen(false)}
    />
  );
}
