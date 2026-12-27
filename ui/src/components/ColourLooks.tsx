/** The look over the whole set: tiles showing it on the set's own picture, and how strong it is. */
import { useId, useState } from "react";
import { colourApi, lookFrameUrl } from "../api/client";
import type { LookInfo, LookName } from "../api/types";
import { isPlain, lookCurve, lookMatrix, type ColourHook } from "../lib/colour";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { Slider } from "../ui/Slider";
import { TileGrid } from "../ui/Tile";
import { useToast } from "../ui/Toast";

const table = (v: number[]) => v.map((x) => x.toFixed(4)).join(" ");

/** A look as an SVG filter, for its tile. */
function LookSteps({ look, strength }: { look: LookInfo; strength: number }) {
  return (
    <>
      <feColorMatrix type="matrix" values={lookMatrix(look, strength).map((x) => x.toFixed(5)).join(" ")} />
      <feComponentTransfer>
        <feFuncR type="table" tableValues={table(lookCurve(look, strength, 0))} />
        <feFuncG type="table" tableValues={table(lookCurve(look, strength, 1))} />
        <feFuncB type="table" tableValues={table(lookCurve(look, strength, 2))} />
      </feComponentTransfer>
    </>
  );
}

/** The set's frame with a look drawn on it; the word stays when there is no frame yet. */
function LookPicture({ projectId, look, strength, version }: { projectId: string; look: LookInfo; strength: number; version: string }) {
  const id = `look-${useId().replace(/[^\w-]/g, "")}`;
  const [broken, setBroken] = useState<string | null>(null);
  if (broken === version) return <span className="look-none" />;
  return (
    <>
      <svg className="colour-filters" width="0" height="0" aria-hidden="true">
        <filter id={id} x="0" y="0" width="1" height="1" colorInterpolationFilters="sRGB">
          <LookSteps look={look} strength={strength} />
        </filter>
      </svg>
      <img src={lookFrameUrl(projectId, version)} alt="" decoding="async" style={isPlain(look.name, strength) ? undefined : { filter: `url("#${id}")` }} onError={() => setBroken(version)} />
    </>
  );
}

export function ColourLooks({ projectId, colour }: { projectId: string; colour: ColourHook }) {
  const toast = useToast();
  const { view, run } = colour;
  if (!view) return null;
  const { look } = view;
  const save = async (p: { name?: LookName; strength?: number }) => {
    if (!(await run((pid) => colourApi.setLook(pid, p)))) toast("Couldn't change the look. Try again.");
  };
  // the picture changes with how the cameras are filmed and matched, not with the look
  const version = JSON.stringify([view.cameras.map((c) => [c.profile, c.own_file, c.stale]), Object.values(view.match.curves).map((c) => c.map((x) => x[32]))]);
  return (
    <Section title="Look" tip="One colour look over the whole set. It is in the MP4 and the clips; for your editor it is saved as a colour file beside the export.">
      <TileGrid<LookName>
        label="Look"
        min={104}
        options={view.looks.map((l) => ({
          value: l.name,
          name: l.label,
          picture: <LookPicture projectId={projectId} look={l} strength={l.name === look.name ? look.strength : 100} version={version} />,
        }))}
        value={look.name}
        onChange={(name) => void save({ name, strength: 100 })}
      />
      {look.name !== "natural" && (
        <Row label="Strength" aligned>
          <Slider label="Look strength" value={look.strength} max={100} step={5} text={`${look.strength}%`} fill onCommit={(v) => void save({ strength: v })} />
          <span className="t-data colour-amount">{`${look.strength}%`}</span>
        </Row>
      )}
    </Section>
  );
}
