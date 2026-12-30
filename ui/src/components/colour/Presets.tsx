/** Saved grades: a level's grade and look kept under a name, for any project. Using one is one step of the undo history. */
import { useState, type Ref } from "react";
import { colourApi, presetFrameUrl } from "../../api/client";
import type { ColourSettings, GradePreset } from "../../api/types";
import type { ColourHook } from "../../lib/colour";
import { levelOf, savedOf, targetKey } from "../../lib/colourLevel";
import { describeError } from "../../lib/errors";
import { plainGrade, sameGrade } from "../../lib/grading";
import { useGradePresets } from "../../lib/gradePresets";
import { shortHash } from "../../lib/hash";
import { useLookVersion } from "../../lib/lookVersion";
import { useSettingSteps } from "../../lib/settingSteps";
import type { Grading } from "../../lib/useGrading";
import { Button } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { MenuButton } from "../../ui/Menu";
import { Section, WarnValue } from "../../ui/Section";
import { TileGrid } from "../../ui/Tile";
import { Notice } from "../../ui/Notice";
import { useToast } from "../../ui/Toast";
import { LookPicture } from "../LookPicture";
import { NameForm } from "../NameForm";

export function GradePresets({ projectId, colour, grading, disabled, titleRef }: { projectId: string; colour: ColourHook; grading: Grading; disabled: boolean; titleRef: Ref<HTMLHeadingElement> }) {
  const lib = useGradePresets();
  const steps = useSettingSteps();
  const toast = useToast();
  const [open, setOpen] = useState<{ what: "save" } | { what: "rename" | "remove"; id: string } | null>(null);
  const { view, run } = colour;
  const { grade, look, ownLook, target } = grading;
  const level = levelOf(target);
  const version = useLookVersion(view, target);
  if (lib.failed && !lib.data)
    return (
      <Section title="Presets" id="presets" titleRef={titleRef} value={<WarnValue>Not loaded</WarnValue>}>
        <Notice tone="error" action={{ label: "Try again", onClick: lib.again }}>
          Couldn't load your presets.
        </Notice>
      </Section>
    );
  if (!lib.data || !view) return null;
  const presets = lib.data;
  const own = ownLook && look.name !== "natural" ? look : null;
  const nothing = plainGrade(grade) && !own;
  const on = nothing ? null : (presets.find((p) => sameGrade(p.grade, grade) && (!p.look || sameGrade(p.look, look))) ?? null);

  const put = async (p: GradePreset) => {
    const was = savedOf(view, target);
    let why: unknown = null;
    const go = async (): Promise<string[] | null> => {
      let got: (ColourSettings & { added: string[] }) | null = null;
      const ok = await run(async (id) => {
        try {
          return (got = await colourApi.usePreset(id, level, p.id));
        } catch (e) {
          why = e;
          throw e;
        }
      });
      return ok && got ? (got as { added: string[] }).added : null;
    };
    await steps.change(`Preset ${p.name}`, async () => {
      let added = await go();
      if (!added) return null;
      return {
        undo: () => run(async (id) => {
          let v = await (p.look ? colourApi.setGradeAndLook(id, level, was.grade, was.look, was.back) : colourApi.setGrade(id, level, was.grade, was.back));
          for (const f of added ?? []) v = await colourApi.removeFile(id, f);
          return v;
        }),
        redo: async () => (added = await go()) !== null,
      };
    });
    if (why) toast(describeError(why, "Couldn't use that preset. Try again."));
  };
  const drop = async (p: GradePreset) => {
    try {
      await lib.remove(p.id);
      toast(`${p.name} removed`);
    } catch (e) {
      toast(describeError(e, "Couldn't remove it. Try again."));
    }
    setOpen(null);
  };
  const chosen = open && open.what !== "save" ? presets.find((p) => p.id === open.id) : undefined;

  return (
    <Section title="Presets" id="presets" key={targetKey(target)} titleRef={titleRef} value={on?.name ?? (presets.length ? `${presets.length} saved` : "None yet")}>
      {presets.length > 0 && (
        <TileGrid<string>
          label="Preset"
          min={84}
          disabled={disabled}
          value={on?.id ?? null}
          onChange={(id) => {
            const p = presets.find((x) => x.id === id);
            if (p && p !== on) void put(p);
          }}
          options={presets.map((p) => ({
            value: p.id,
            name: <span className="look-file">{p.name}</span>,
            title: p.name,
            picture: <LookPicture src={presetFrameUrl(projectId, `${version}-${shortHash([p.grade, p.look])}`, p.id, level)} />,
            tools: (
              <MenuButton
                label={`Actions for ${p.name}`}
                trigger="more"
                align="end"
                items={[
                  { label: "Rename", onSelect: () => setOpen({ what: "rename", id: p.id }) },
                  { label: "Remove", danger: true, onSelect: () => setOpen({ what: "remove", id: p.id }) },
                ]}
              />
            ),
          }))}
        />
      )}
      {chosen && open?.what === "rename" && <NameForm key={chosen.id} label="Preset name" initial={chosen.name} onSave={async (name) => void (await lib.rename(chosen.id, name))} onClose={() => setOpen(null)} />}
      {chosen && open?.what === "remove" && (
        <div className="ask group" role="group" aria-label="Before this is removed">
          <p aria-live="polite">{`Remove ${chosen.name}? Your videos keep their color.`}</p>
          <div className="btn-row">
            <Button variant="danger" onClick={() => void drop(chosen)}>
              Remove
            </Button>
            <Button onClick={() => setOpen(null)}>Keep</Button>
          </div>
        </div>
      )}
      {open?.what === "save" ? (
        <NameForm
          label="Preset name"
          note={(name) => {
            const old = presets.find((p) => p.name.toLowerCase() === name.toLowerCase());
            return old ? `Replaces your ${old.name}.` : null;
          }}
          onSave={async (name) => void toast(`Saved as ${(await lib.save(projectId, level, name)).name}`)}
          onClose={() => setOpen(null)}
        />
      ) : (
        !on && !chosen && (
          <Button size="sm" className="look-add" disabled={disabled || nothing} title={nothing ? "Change something first" : "This grade and its look, for any project"} onClick={() => setOpen({ what: "save" })}>
            <Icon name="add" />
            Save as a preset
          </Button>
        )
      )}
    </Section>
  );
}
