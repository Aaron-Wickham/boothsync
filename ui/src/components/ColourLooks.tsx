/** The look: the built-in ones and the user's own colour files as tiles on the picture, and how strong it is. */
import type { ReactNode } from "react";
import { lookFrameUrl } from "../api/client";
import type { ColourLook } from "../api/types";
import { isLog, type ColourHook } from "../lib/colour";
import { useColourFiles } from "../lib/colourFiles";
import { levelOf } from "../lib/colourLevel";
import { useLookVersion } from "../lib/lookVersion";
import type { Grading } from "../lib/useGrading";
import { Button, IconButton } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Notice } from "../ui/Notice";
import { Section, WarnValue } from "../ui/Section";
import { Segmented } from "../ui/Segmented";
import { TileGrid } from "../ui/Tile";
import { LogChoice } from "./LogChoice";
import { LookPicture } from "./LookPicture";
import { AmountRow } from "./motion/Numbers";

const STRENGTH = { min: 0, max: 100, step: 1 };
const FILE = "file:";

/** The Look row: what is on at this level, and the way back to none of its own. */
export function LookRow({ colour, grading, disabled, unavailable, children }: { colour: ColourHook; grading: Grading; disabled: boolean; unavailable: string | null; children: ReactNode }) {
  const { look, target, ownLook } = grading;
  const { view } = colour;
  const around = target.kind === "set" ? null : target.kind === "cut" ? "section" : "set";
  const file = look.name === "file" ? view?.files?.find((f) => f.id === look.file) : null;
  const name = look.name === "file" ? (file?.name ?? "Your file") : (view?.looks.find((l) => l.name === look.name)?.label ?? "Natural");
  const says = around && !ownLook ? `Same as the ${around}` : look.name !== "natural" && look.strength < 100 ? `${name} · ${look.strength}%` : name;
  const back = around ? `Same as the ${around}` : "Back to Natural";
  return (
    <Section
      title="Look"
      id="look"
      lazy
      unavailable={unavailable}
      value={file?.missing ? <WarnValue>File gone</WarnValue> : says}
      reset={
        ownLook && (around || look.name !== "natural") && (
          <IconButton label={back} disabled={disabled} onClick={() => grading.saveLook(back, around ? null : { name: "natural", strength: 100, file: null })}>
            <Icon name="reset" />
          </IconButton>
        )
      }
    >
      {children}
    </Section>
  );
}

export function ColourLooks({ projectId, colour, grading, disabled }: { projectId: string; colour: ColourHook; grading: Grading; disabled: boolean }) {
  const { view } = colour;
  const files = useColourFiles(colour);
  const { look, target } = grading;
  const version = useLookVersion(view, target);
  if (!view || version === null) return null;
  const value = look.name === "file" ? `${FILE}${look.file}` : look.name;
  const file = look.name === "file" ? (view.files?.find((f) => f.id === look.file) ?? null) : null;
  const pic = (l: Pick<ColourLook, "name" | "file">) => <LookPicture src={lookFrameUrl(projectId, version, l, levelOf(target))} />;
  const choose = (v: string) => grading.saveLook("Look", v.startsWith(FILE) ? { name: "file", file: v.slice(FILE.length), strength: 100 } : { name: v as ColourLook["name"], strength: 100, file: null });
  // what the cameras filmed in is the likeliest log a file is made for
  const log = view.cameras.find(isLog)?.profile;
  const known = view.profiles.find((p) => p.id === log)?.id ?? "log";
  return (
    <>
      <TileGrid<string>
        label="Look"
        min={84}
        disabled={disabled}
        options={[
          ...view.looks.map((l) => ({ value: l.name as string, name: l.label, picture: pic({ name: l.name }) })),
          ...(view.files ?? []).map((f) => ({ value: `${FILE}${f.id}`, name: <span className="look-file">{f.name}</span>, title: f.name, caption: f.missing ? "File gone" : undefined, picture: pic({ name: "file", file: f.id }) })),
        ]}
        value={value}
        onChange={choose}
      />
      <Button size="sm" className="look-add" disabled={disabled} title="A .cube, .3dl, .csp, .clf, .look or .png file, or a folder of them" onClick={() => void files.add(target)}>
        <Icon name="add" />
        Add a LUT
      </Button>
      {look.name !== "natural" && (
        <AmountRow label="Strength" name="Look strength" field={STRENGTH} unit="%" value={look.strength} disabled={disabled} onDrag={(strength) => grading.dragLook({ ...look, strength })} onCommit={(strength) => grading.saveLook("Look strength", { ...look, strength })} />
      )}
      {file && (
        <Section
          title={file.name}
          action={
            <Button variant="ghost" size="sm" aria-label={`Remove ${file.name}`} disabled={disabled} onClick={() => void files.remove(file)}>
              Remove
            </Button>
          }
        >
          {file.missing && <Notice tone="warning">Its copy is gone from the project. Add it again.</Notice>}
          <p className="t-label">Made for</p>
          <Segmented<"normal" | "log">
            label="Made for"
            value={file.made_for ? "log" : "normal"}
            disabled={disabled}
            options={[
              { value: "normal", label: "Normal color", title: "It goes on after the normal color is back" },
              { value: "log", label: "Log footage", title: "It brings the normal color back itself" },
            ]}
            onChange={(v) => void files.madeFor(file, v === "log" ? known : null)}
          />
          {!file.sure && <p className="t-caption">The file doesn't say, so this is a guess</p>}
          {file.made_for && <LogChoice name={file.name} profiles={view.profiles} value={file.made_for} disabled={disabled} onChange={(p) => void files.madeFor(file, p)} />}
        </Section>
      )}
    </>
  );
}

