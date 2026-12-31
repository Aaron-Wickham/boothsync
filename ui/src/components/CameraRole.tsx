/** What a camera (or an angle of a 360 one) shows, and saving what is changed about it as one step of Undo. */
import { useEffect, useId, useRef, useState } from "react";
import { api } from "../api/client";
import type { Camera, CameraPatch, Project, Role } from "../api/types";
import { roleOptions } from "../lib/cameraOptions";
import { describeError } from "../lib/errors";
import { useSettingSteps } from "../lib/settingSteps";
import { cameraName } from "../lib/sphere";
import { ChoiceTiles } from "../ui/ChoiceTiles";
import { Icon, type IconName } from "../ui/Icon";

const ROLE_ICONS: Record<string, IconName> = {
  wide: "roleWide",
  decks: "roleDecks",
  dj_face: "roleFace",
  crowd: "roleCrowd",
  booth: "roleBooth",
  behind_dj: "roleBehind",
  other: "roleOther",
};

/** Cameras whose role was picked by hand, per project, kept on this Mac: "Other" is only a role once chosen. */
const roleKey = (projectId: string) => `boothsync:roles-chosen:${projectId}`;
function chosenRoles(projectId: string): string[] {
  try {
    const v: unknown = JSON.parse(window.localStorage.getItem(roleKey(projectId)) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return []; // storage blocked or unreadable: an "Other" camera just asks again
  }
}
function markRoleChosen(projectId: string, cameraId: string, chosen = true) {
  try {
    const others = chosenRoles(projectId).filter((x) => x !== cameraId);
    window.localStorage.setItem(roleKey(projectId), JSON.stringify(chosen ? [...others, cameraId] : others));
  } catch {
    /* storage blocked */
  }
}
/** A camera still on the engine's default "Other" that nobody picked a role for: its role is not set yet. */
export const roleUnset = (projectId: string, camera: Pick<Camera, "id" | "role">): boolean => camera.role === "other" && !chosenRoles(projectId).includes(camera.id);

export const ROLE_PROMPT = "Choose what this camera shows";

/**
 * What the camera shows, as chips on its row, always in view (the shot plans weight cameras by it).
 * Nothing is lit until a role is picked: the default "Other" is not a choice.
 */
function RoleTiles({ prompt, value, unset, roles, disabled, onPick, onNew }: { prompt: string; value: string; unset: boolean; roles: [string, string][]; disabled: boolean; onPick: (v: string) => void; onNew: () => void }) {
  const promptId = useId();
  return (
    <div className="cam-role">
      {unset && (
        <p id={promptId} className="muted cam-role-prompt">
          {prompt}
        </p>
      )}
      <ChoiceTiles
        label="Camera role"
        className="chips"
        columns={1}
        value={unset ? null : value}
        onChange={onPick}
        disabled={disabled}
        describedBy={unset ? promptId : undefined}
        options={roles.map(([v, l]) => ({ value: v, label: l, icon: <Icon name={ROLE_ICONS[v] ?? "roleCustom"} /> }))}
      />
      <button type="button" className="btn ghost sm cam-role-add" disabled={disabled} onClick={onNew}>
        <Icon name="add" />
        New role
      </button>
    </div>
  );
}

export type SaveCamera = (patch: CameraPatch, what: string, step?: string) => Promise<void>;

/** The camera with what is being saved about it, and the saving. */
export function useCameraSave(projectId: string, camera: Camera, onChanged: () => Promise<unknown>) {
  const [pending, setPending] = useState<CameraPatch>({});
  const [saveError, setSaveError] = useState<string | null>(null);
  const steps = useSettingSteps();
  const live = useRef(camera);
  live.current = camera;
  /** `step`: its name in Undo; without one it can't be taken back (a name the footage gave, not a person). */
  const save: SaveCamera = async (patch, what, step) => {
    const keys = Object.keys(patch) as (keyof CameraPatch)[];
    const known = patch.role === camera.role; // "Other" picked: the engine has it, only the choosing is new
    const send = async (to: CameraPatch, chosen = true) => {
      setPending((p) => ({ ...p, ...to }));
      if (to.role) markRoleChosen(projectId, camera.id, chosen);
      try {
        if (!known) await api.patchCamera(projectId, camera.id, to);
        await onChanged().catch(() => undefined); // saved: the next refetch catches up
        return true;
      } finally {
        setPending((p) => {
          const next = { ...p };
          for (const k of keys) delete next[k];
          return next;
        });
      }
    };
    setSaveError(null);
    setPending((p) => ({ ...p, ...patch }));
    const wasChosen = !roleUnset(projectId, live.current);
    try {
      if (!step) await send(patch);
      else
        await steps.change(step, async () => {
          const now = { ...live.current, source: cameraName(live.current) }; // now: an undo pressed just before has landed
          const was = Object.fromEntries(keys.map((k) => [k, now[k] ?? null])) as CameraPatch;
          await send(patch);
          return { undo: () => send(was, wasChosen), redo: () => send(patch) };
        });
    } catch (e) {
      if (patch.role && !wasChosen) markRoleChosen(projectId, camera.id, false);
      setSaveError(`Couldn't save the ${what}. ${describeError(e, "Try again.")}`.trim());
    }
  };
  return { view: { ...camera, ...pending } as Camera, save, saveError, setSaveError };
}

/** The role chips, and the field for a role of one's own. `camera`: with what is being saved about it. */
export function CameraRole({ project, camera, disabled, save, prompt = ROLE_PROMPT }: { prompt?: string; project: Project; camera: Camera; disabled: boolean; save: SaveCamera }) {
  const [newRole, setNewRole] = useState<string | null>(null);
  const done = useRef(false);
  /** focus comes back to the role tiles when the New role input closes */
  const refocus = useRef(false);
  const box = useRef<HTMLDivElement>(null);
  // "Other" counts as a role only once it was picked here (the engine starts every camera on it)
  const unset = roleUnset(project.id, camera);
  const choose = (v: string) => {
    if (v !== camera.role || unset) void save({ role: v as Role }, "role", `${camera.label} role`);
  };
  useEffect(() => {
    if (newRole !== null || !refocus.current) return;
    refocus.current = false;
    (box.current?.querySelector<HTMLElement>('[role="radio"][tabindex="0"]') ?? box.current?.querySelector<HTMLElement>(".cam-role-add"))?.focus();
  }, [newRole]);
  const commit = (keep: boolean, back = true) => {
    done.current = true;
    refocus.current = back;
    const v = (newRole ?? "").trim();
    setNewRole(null);
    if (keep && v) choose(v);
  };
  return (
    <div ref={box} className="cam-role-body">
      {newRole === null ? (
        <RoleTiles
          prompt={prompt}
          value={camera.role}
          unset={unset}
          roles={roleOptions(project)}
          disabled={disabled}
          onPick={choose}
          onNew={() => {
            done.current = false;
            setNewRole("");
          }}
        />
      ) : (
        <input
          className="input cam-role-input"
          aria-label="Role name"
          placeholder="Balcony, Stage left…"
          maxLength={40}
          autoFocus
          value={newRole}
          onChange={(e) => setNewRole(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              commit(true);
            } else if (e.key === "Escape") {
              e.stopPropagation();
              commit(false);
            }
          }}
          onBlur={() => !done.current && commit(true, false)}
        />
      )}
    </div>
  );
}
