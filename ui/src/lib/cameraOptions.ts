import type { Motion, Project } from "../api/types";

/** Preset camera roles as [key, label]. Any other role string is a custom role. */
export const PRESET_ROLES: [string, string][] = [
  ["wide", "Wide"],
  ["decks", "Decks"],
  ["dj_face", "DJ face"],
  ["crowd", "Crowd"],
  ["booth", "Booth side"],
  ["behind_dj", "Behind the DJ"],
  ["other", "Other"],
];

export const MOTIONS: [Motion, string][] = [
  ["fixed", "Fixed (tripod or stand)"],
  ["mobile", "Handheld or moving"],
  ["gimbal", "Gimbal or stabilized"],
];

export const roleLabel = (role: string): string => PRESET_ROLES.find(([v]) => v === role)?.[1] ?? role;

/** Presets, then custom roles used by any camera in the project (de-duplicated, first-use order). */
export function roleOptions(project: Project): [string, string][] {
  const presetKeys = new Set(PRESET_ROLES.map(([v]) => v));
  const seen = new Set<string>();
  const custom: [string, string][] = [];
  for (const cam of project.cameras) {
    if (presetKeys.has(cam.role) || seen.has(cam.role)) continue;
    seen.add(cam.role);
    custom.push([cam.role, cam.role]);
  }
  return [...PRESET_ROLES, ...custom];
}
