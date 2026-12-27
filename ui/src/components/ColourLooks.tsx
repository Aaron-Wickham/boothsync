/** The look: the built-in ones and the user's own colour files as tiles on the picture, and how strong it is. */
import { useMemo, useState } from "react";
import { lookFrameUrl } from "../api/client";
import type { ColourLook } from "../api/types";
import { isLog, type ColourHook } from "../lib/colour";
import { useColourFiles } from "../lib/colourFiles";
import { levelOf, savedOf, targetKey } from "../lib/colourLevel";
import { shortHash } from "../lib/hash";
import type { Grading } from "../lib/useGrading";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Notice } from "../ui/Notice";
import { Section } from "../ui/Section";
import { Segmented } from "../ui/Segmented";
import { TileGrid } from "../ui/Tile";
import { LogChoice } from "./LogChoice";
import { AmountRow } from "./motion/Numbers";

const STRENGTH = { min: 0, max: 100, step: 1 };
const FILE = "file:";

function LookPicture({ src }: { src: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  return broken === src ? <span className="look-none" /> : <img src={src} alt="" decoding="async" onError={() => setBroken(src)} />;
}

export function ColourLooks({ projectId, colour, grading, disabled }: { projectId: string; colour: ColourHook; grading: Grading; disabled: boolean }) {
  const { view } = colour;
  const files = useColourFiles(colour);
  const { look, target, ownLook } = grading;
  const key = targetKey(target);
  // the tiles' picture changes with everything but the look
  const version = useMemo(
    () => view && shortHash([view.cameras.map((c) => [c.profile, c.own_file, c.stale]), view.match, view.grade?.all, target.kind === "set" ? null : [view.grade?.cameras, savedOf(view, target).grade, target.kind === "cut" && view.grade?.sections?.map((s) => [s.start, s.grade])], view.files]),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- by its key: the same cut is a new object each time
    [view, key],
  );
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
      <Section
        title="Look"
        action={target.kind !== "set" && ownLook && (
          <Button variant="ghost" size="sm" disabled={disabled} onClick={() => grading.saveLook(`Same look as the ${target.kind === "cut" ? "section" : "set"}`, null)}>
            {target.kind === "cut" ? "Same as the section" : "Same as the set"}
          </Button>
        )}
      >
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
      </Section>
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
              { value: "normal", label: "Normal colour", title: "It goes on after the normal colour is back" },
              { value: "log", label: "Log footage", title: "It brings the normal colour back itself" },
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

