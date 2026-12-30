/** The presets a video can be made as: the platforms', then the user's own, with what the pick comes to under them. */
import { useState } from "react";
import { videoApi } from "../api/client";
import type { VideoPreset, VideoShape } from "../api/types";
import { describeError } from "../lib/errors";
import { sameRecipe, type ExportVideo } from "../lib/useExportVideo";
import { asPicked, comesTo, madeOf, panelPresets, toKeep, videoValue } from "../lib/videoRecipe";
import { Button, IconButton } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { MenuButton } from "../ui/Menu";
import { Notice } from "../ui/Notice";
import { Section } from "../ui/Section";
import { Skeleton } from "../ui/Skeleton";
import { TileGrid, type TileChoice } from "../ui/Tile";
import { useToast } from "../ui/Toast";
import { NameForm } from "./NameForm";
import { VideoShapeRows } from "./VideoShape";

const tile = (p: VideoPreset): TileChoice<string> => ({ value: p.id, name: p.name, caption: p.what });
/** In the panel a preset for another shape says so: picking it turns the video to it. */
const panelTile = (p: VideoPreset, now: VideoShape | undefined): TileChoice<string> => (p.mine || !now || p.shapes.includes(now) ? tile(p) : { ...tile(p), caption: `${p.shapes[0]} · ${p.what.split(" · ")[0]}`, title: `Turns the video to ${p.shapes[0]}` });

/** Picks one; with something changed since, none is lit. */
function Tiles({ video, options, label, min, disabled }: { video: ExportVideo; options: TileChoice<string>[]; label: string; min?: number; disabled?: boolean }) {
  const { view, recipe, change } = video;
  const from = view?.presets.find((p) => p.id === recipe?.preset);
  const as = from && sameRecipe(asPicked(from, recipe), recipe) ? from.id : null;
  return <TileGrid<string> label={label} min={min} disabled={disabled} options={options} value={as} onChange={(id) => change((r) => ((p) => (p ? asPicked(p, r) : r))(view?.presets.find((p) => p.id === id)))} />;
}

/** The preset the settings came from, once something in them was changed. */
const changedFrom = ({ view, recipe }: ExportVideo) => {
  const from = view?.presets.find((p) => p.id === recipe?.preset);
  return from && !sameRecipe(asPicked(from, recipe), recipe) ? from : null;
};

/** "YouTube 4K, changed" and the way back. */
function Changed({ video, disabled }: { video: ExportVideo; disabled?: boolean }) {
  const { change } = video;
  const from = changedFrom(video);
  if (!from) return null;
  return (
    <div className="row video-changed">
      <span className="t-label grow">{`${from.name}, changed`}</span>
      <Button variant="ghost" size="sm" disabled={disabled} title={`Back to ${from.name}`} onClick={() => change((r) => asPicked(from, r))}>
        Reset
      </Button>
    </div>
  );
}

/** `length`: how long the one shown is, where the settings are for several. What it is made as and comes to, and anything wrong with that: this Mac can't, the platform won't take it. */
export function VideoSummary({ video, length }: { video: ExportVideo; length?: number }) {
  const { view, waiting, error } = video;
  if (!view) return null;
  const share = length !== undefined && view.seconds > 0 ? length / view.seconds : 1;
  return (
    <div className="video-summary" aria-busy={waiting || undefined}>
      {view.seconds > 0 && (
        <p className="t-heading" title="An estimate: how long it takes depends on this Mac">
          {comesTo({ bytes: view.bytes * share, render_s: view.render_s * share })}
        </p>
      )}
      <p className="t-caption">{madeOf(view.made)}</p>
      {view.off && (
        <p className="field-error" role="alert">
          {view.off}
        </p>
      )}
      {[...view.warnings, ...view.notes].map((x) => (
        <p key={x} className="t-caption video-note" role="status">
          <Icon name="warning" />
          <span>{x}</span>
        </p>
      ))}
      {error && (
        <p className="field-error" role="alert" title={error.raw ?? undefined}>
          {error.text}
        </p>
      )}
    </div>
  );
}

export const VideoLoadFailed = ({ video }: { video: ExportVideo }) => (
  <Notice tone="error" action={{ label: "Try again", onClick: () => void video.refetch() }}>
    Couldn't load the video settings.
  </Notice>
);

/** The panel's Video section: every preset, what it comes to, and the way into All settings. */
export function VideoSection({ projectId, video, length, onAll, tip, disabled }: { projectId: string; video: ExportVideo; length?: number; onAll: () => void; tip: string; disabled?: boolean }) {
  const { view, recipe, change } = video;
  const from = changedFrom(video);
  return (
    <Section
      title="Video"
      className="export-video"
      tip={tip}
      value={
        view && (view.off || view.warnings.length > 0 || video.error) ? (
          <span className="value-warn">
            <Icon name="warning" />
            {view.off || video.error ? "Can't be saved like this" : videoValue(view, recipe, !!from)}
          </span>
        ) : view ? (
          videoValue(view, recipe, !!from)
        ) : undefined
      }
      reset={
        from && (
          <IconButton label={`Back to ${from.name}`} disabled={disabled} onClick={() => change((r) => asPicked(from, r))}>
            <Icon name="reset" />
          </IconButton>
        )
      }
    >
      {video.failed ? (
        <VideoLoadFailed video={video} />
      ) : !view ? (
        <Skeleton height={120} />
      ) : (
        <>
          <VideoShapeRows projectId={projectId} video={video} disabled={disabled} />
          <Tiles video={video} label="Video preset" options={panelPresets(view, recipe).map((p) => panelTile(p, recipe?.shape))} disabled={disabled} />
          <VideoSummary video={video} length={length} />
          <Button className="all-settings-open" disabled={disabled} onClick={onAll}>
            All settings
          </Button>
        </>
      )}
    </Section>
  );
}

/** All settings' left side: the platforms, then the user's own with Save, Rename, Update and Remove. */
export function PresetLibrary({ video, disabled }: { video: ExportVideo; disabled?: boolean }) {
  const toast = useToast();
  const { view, recipe, change } = video;
  const [open, setOpen] = useState<{ what: "save" } | { what: "rename" | "remove"; id: string } | null>(null);
  if (!view || !recipe) return null;
  const mine = view.presets.filter((p) => p.mine);
  const chosen = open && open.what !== "save" ? mine.find((p) => p.id === open.id) : undefined;
  const said = async (run: () => Promise<unknown>, done: string, failed: string) => {
    try {
      await run();
      toast(done);
    } catch (e) {
      toast(describeError(e, failed));
    }
    setOpen(null);
    await video.refetch();
  };
  return (
    <>
      <Section title="Presets">
        <Tiles video={video} label="Preset" min={180} options={view.presets.filter((p) => !p.mine && (view.for === "set" || p.shapes.includes(recipe.shape))).map(tile)} disabled={disabled} />
        <Changed video={video} disabled={disabled} />
      </Section>
      <Section title="Your presets">
        {mine.length > 0 && (
          <Tiles
            video={video}
            label="Your presets"
            min={180}
            disabled={disabled}
            options={mine.map((p) => ({
              ...tile(p),
              className: "with-menu",
              tools: (
                <MenuButton
                  label={`Actions for ${p.name}`}
                  trigger="more"
                  align="end"
                  disabled={disabled}
                  items={[
                    { label: "Use these settings for it", disabled: JSON.stringify({ ...p.recipe, preset: null }) === JSON.stringify({ ...recipe, preset: null }), onSelect: () => void said(async () => {
                      const kept = await videoApi.changePreset(p.id, { recipe: toKeep(recipe, view) });
                      change((r) => ({ ...kept.recipe, shape: r.shape, fit: r.fit }));
                    }, `${p.name} updated`, "Couldn't update it. Try again.") },
                    { label: "Rename", onSelect: () => setOpen({ what: "rename", id: p.id }) },
                    { label: "Remove", danger: true, onSelect: () => setOpen({ what: "remove", id: p.id }) },
                  ]}
                />
              ),
            }))}
          />
        )}
        {chosen && open?.what === "rename" && (
          <NameForm
            key={chosen.id}
            label="Preset name"
            initial={chosen.name}
            onSave={async (name) => {
              await videoApi.changePreset(chosen.id, { name });
              await video.refetch();
            }}
            onClose={() => setOpen(null)}
          />
        )}
        {chosen && open?.what === "remove" && (
          <div className="ask group" role="group" aria-label="Before this is removed">
            <p aria-live="polite">{`Remove ${chosen.name}? Your videos keep their settings.`}</p>
            <div className="btn-row">
              <Button variant="danger" onClick={() => void said(() => videoApi.removePreset(chosen.id), `${chosen.name} removed`, "Couldn't remove it. Try again.")}>
                Remove
              </Button>
              <Button onClick={() => setOpen(null)}>Keep</Button>
            </div>
          </div>
        )}
        {open?.what === "save" ? (
          <NameForm
            label="Preset name"
            onSave={async (name) => {
              const kept = await videoApi.addPreset(name, toKeep(recipe, view));
              await video.refetch();
              change((r) => ({ ...kept.recipe, shape: r.shape, fit: r.fit }));
              toast(`Saved as ${kept.name}`);
            }}
            onClose={() => setOpen(null)}
          />
        ) : (
          !chosen && (
            <Button size="sm" disabled={disabled} title="These settings under a name, for any project" onClick={() => setOpen({ what: "save" })}>
              <Icon name="add" />
              Save as a preset
            </Button>
          )
        )}
      </Section>
    </>
  );
}
