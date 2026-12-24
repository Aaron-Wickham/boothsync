/**
 * The match and the look over the previews, live: one SVG filter per camera, put on that camera's videos
 * and held frames (`[data-camera]`) by a style sheet made here, so choosing a look shows at once and re-makes nothing.
 */
import { useEffect, useId, useMemo } from "react";
import type { ColourSettings, LookInfo } from "../api/types";
import { isPlain, lookCurve, lookMatrix } from "../lib/colour";

const table = (v: number[]) => v.map((x) => x.toFixed(4)).join(" ");

/** A look's own steps (after a match's, when there is one). */
export function LookSteps({ look, strength }: { look: LookInfo; strength: number }) {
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

/** The sheet's rules: which cameras get which filter. */
export function filterRules(prefix: string, cameraIds: string[]): string {
  return cameraIds.map((c) => `[data-camera="${c}"] { filter: url("#${prefix}-${c}"); }`).join("\n");
}

export function ColourFilters({ view }: { view: ColourSettings | null }) {
  const prefix = `colour-${useId().replace(/[^\w-]/g, "")}`;
  const look = view && !isPlain(view.look.name, view.look.strength) ? (view.looks.find((l) => l.name === view.look.name) ?? null) : null;
  const ids = useMemo(() => (view?.cameras ?? []).map((c) => c.camera_id).filter((c) => look || view?.match.curves[c]), [view, look]);
  const rules = filterRules(prefix, ids);
  useEffect(() => {
    // a sheet made in script: the page's security policy allows no <style> of its own
    if (!rules || !("adoptedStyleSheets" in document)) return;
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(rules);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    return () => {
      document.adoptedStyleSheets = document.adoptedStyleSheets.filter((s) => s !== sheet);
    };
  }, [rules]);
  if (!ids.length || !view) return null;
  return (
    <svg className="colour-filters" width="0" height="0" aria-hidden="true">
      {ids.map((c) => {
        const m = view.match.curves[c];
        return (
          <filter key={c} id={`${prefix}-${c}`} x="0" y="0" width="1" height="1" colorInterpolationFilters="sRGB">
            {m && (
              <feComponentTransfer>
                <feFuncR type="table" tableValues={table(m[0])} />
                <feFuncG type="table" tableValues={table(m[1])} />
                <feFuncB type="table" tableValues={table(m[2])} />
              </feComponentTransfer>
            )}
            {look && <LookSteps look={look} strength={view.look.strength} />}
          </filter>
        );
      })}
    </svg>
  );
}
