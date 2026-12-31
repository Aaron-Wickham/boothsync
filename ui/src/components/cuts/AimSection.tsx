/** Where a 360 angle looks in one cut, or in every cut of it in a clip: as the angle does, or its own way. */
import { useMemo, type ReactNode } from "react";
import type { Aim, Project, SphereView } from "../../api/types";
import { viewIn, type FollowStatus, type MoveEnd } from "../../lib/aim";
import { cameraColor } from "../../lib/edit";
import { leadId, widthOf, WIDTHS } from "../../lib/sphere";
import type { CutAim, CutAiming } from "../../lib/useCutAim";
import { Button, IconButton } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { Section, WarnValue } from "../../ui/Section";
import { Segmented } from "../../ui/Segmented";
import { SphereStrip, sphereSrc } from "../Sphere";
import { useAimHand } from "../useAimHand";
import { Refused } from "./controls";

export const AIM_MODES: { value: Aim["mode"]; label: string }[] = [
  { value: "hold", label: "Hold still" },
  { value: "follow", label: "Follow the DJ" },
  { value: "move", label: "Move" },
];
const SAYS: Record<Aim["mode"], string> = { hold: "Holds still", follow: "Follows the DJ", move: "Moves" };

/** How looking for the DJ goes; nothing once they are found. */
export function FollowNote({ status, onAgain }: { status: FollowStatus | null; onAgain: () => void }) {
  if (!status || status === "found" || status === "asking") return null;
  if (status === "failed")
    return (
      <div className="follow-note">
        <p className="t-label">Couldn't look for the DJ.</p>
        <Button size="sm" onClick={onAgain}>
          Try again
        </Button>
      </div>
    );
  const words = { finding: "Finding the DJ…", nobody: "Nobody found there, so it holds still.", no_preview: "It follows once the preview is ready." }[status];
  return (
    <p className="t-label" role="status">
      {words}
    </p>
  );
}

/** Someone else is followed: say who the DJ is, by a click on the picture. */
export function PickRow({ picking, picked, disabled, describedBy, onPicking, onUnpick, fail }: { picking: boolean; picked: boolean; disabled?: boolean; describedBy?: string; onPicking: (on: boolean) => void; onUnpick: () => void; fail?: string | null }) {
  return (
    <>
      <div className="btn-row">
        <Button aria-pressed={picking} disabled={disabled} aria-describedby={describedBy} onClick={() => onPicking(!picking)}>
          {picking ? "Cancel" : picked ? "Pick again" : "Wrong person? Pick the DJ"}
        </Button>
        {picked && !picking && (
          <Button variant="ghost" disabled={disabled} aria-describedby={describedBy} onClick={onUnpick}>
            <Icon name="reset" />
            Clear pick
          </Button>
        )}
      </div>
      {fail && (
        <p className="field-error" role="alert">
          {fail}
        </p>
      )}
    </>
  );
}

const Field = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="aim-field">
    <span className="t-label" aria-hidden="true">
      {label}
    </span>
    {children}
  </div>
);

export function AimSection({ aiming, a, project, disabled, describedBy, aspect = 16 / 9, refused }: { aiming: CutAiming; a: CutAim; project: Project; disabled?: boolean; describedBy?: string; aspect?: number; refused?: string | null }) {
  const own = !!a.own || a.mixed;
  const view = viewIn(a.aim, a.end);
  const hand = useAimHand({ off: !!disabled, aspect, grab: () => aiming.grab(a), show: aiming.show, commit: aiming.commit, cancel: aiming.cancel, step: (to) => aiming.step(a, to) });
  const lead = project.cameras.find((c) => c.id === leadId(a.camera)) ?? a.camera;
  const color = cameraColor(project.cameras, a.camera.id);
  const frames = useMemo(() => {
    const one = (id: string, v: SphereView, on: boolean) => ({ id, view: v, color: on ? "var(--text)" : color });
    if (a.aim.mode !== "move") return [one("start", view, true)];
    const both = [one("start", a.aim.view, a.end === "start"), one("end", a.aim.end ?? a.aim.view, a.end === "end")];
    return a.end === "start" ? both.reverse() : both;
  }, [a.aim, a.end, view, color]);
  const modes = a.all ? AIM_MODES.filter((m) => m.value !== "move") : AIM_MODES;
  const said = { disabled, describedBy };
  return (
    <Section
      title="Aim"
      className="aim-section"
      hold={!!refused}
      value={refused ? <WarnValue>Needs a look</WarnValue> : a.mixed ? "Mixed" : a.own ? SAYS[a.own.mode] : "Same as angle"}
      reset={own && <IconButton label="Reset aim" title="Same as the angle again" disabled={disabled} aria-describedby={describedBy} onClick={() => aiming.setOwn(a, false)}><Icon name="reset" /></IconButton>}
    >
      {a.all && <p className="t-label aim-who">Every cut of {a.camera.label}</p>}
      <Segmented<boolean | null>
        label="Aim"
        options={[{ value: false, label: "Same as angle" }, { value: true, label: "Own aim" }]}
        value={a.mixed ? null : !!a.own}
        onChange={(v) => aiming.setOwn(a, !!v)}
        {...said}
      />
      {own && (
        <>
          <Field label="Camera">
            <Segmented<Aim["mode"] | null> label="Camera" options={modes} value={a.mixed ? null : a.aim.mode} onChange={(m) => m && aiming.setMode(a, m)} {...said} />
          </Field>
          {!a.all && a.aim.mode === "move" && (
            <Field label="Move">
              <Segmented<MoveEnd> label="Move" options={[{ value: "start", label: "Start view" }, { value: "end", label: "End view" }]} value={a.end} onChange={(e) => aiming.setEnd(a, e)} {...said} />
            </Field>
          )}
          <Field label="Width">
            <Segmented label="Width" options={WIDTHS.map(({ value, label }) => ({ value, label }))} value={a.mixed ? null : widthOf(view)} onChange={(w) => w && aiming.setWidth(a, w)} {...said} />
          </Field>
        </>
      )}
      <FollowNote status={a.follow} onAgain={() => aiming.again(a)} />
      {(a.follow === "found" || a.pickFail || a.picks.length > 0) && !a.mixed && <PickRow picking={a.picking} picked={a.picks.length > 0} onPicking={(on) => aiming.setPicking(a, on)} onUnpick={() => aiming.unpick(a)} fail={a.pickFail} {...said} />}
      <SphereStrip src={sphereSrc(project.id, lead)} aspect={aspect} selected={a.aim.mode === "move" ? a.end : "start"} angles={frames} onLook={disabled ? undefined : hand.onLook} />
      <Refused reason={refused ?? null} />
    </Section>
  );
}
