/**
 * Room sound recorded beside the cameras (engine room.py): a recorder in the room, its own row under the cameras.
 * What reads recordings (sync, previews, jobs, offline files) goes through `soundRows`; what shows pictures reads
 * the cameras alone.
 */
import type { Camera, ExportView, Project, Recording, RoomSound } from "../api/types";
import { realCameras } from "./sphere";

/** The sound files BoothSync reads (engine room.AUDIO_EXTS). */
const AUDIO = /\.(wav|bwf|mp3|m4a|aac|aif|aiff|flac)$/i;
export const isAudioPath = (path: string) => AUDIO.test(path);

const rows = new WeakMap<RoomSound, Camera>();
/** A room sound in a camera's shape, for the screens that list recordings by row. The same object for the same room. */
function asRow(room: RoomSound): Camera {
  let row = rows.get(room);
  if (!row) {
    row = { id: room.id, label: room.label, role: "other", motion: "fixed", recordings: room.recordings };
    rows.set(room, row);
  }
  return row;
}

const named = new WeakMap<Camera, Camera>();
/** A 360 camera under its own name, not its first angle's. The same object for the same camera. */
function asFilmed(cam: Camera): Camera {
  if (!cam.source) return cam;
  let row = named.get(cam);
  if (!row) named.set(cam, (row = { ...cam, label: cam.source }));
  return row;
}

/** Every row with recordings: the cameras, then the room sounds. A 360 camera is there once: its angles share its files. */
export function soundRows(project: Pick<Project, "cameras" | "room_sounds">): Camera[] {
  const real = realCameras(project);
  const cams = real.some((c) => c.source) ? real.map(asFilmed) : real;
  return project.room_sounds?.length ? [...cams, ...project.room_sounds.map(asRow)] : cams;
}
/** The same with each angle of a 360 camera a row of its own, for what is done to every angle. */
export const allRows = (project: Pick<Project, "cameras" | "room_sounds">): Camera[] => [...project.cameras, ...(project.room_sounds ?? []).map(asRow)];
export const findRoom = (project: Pick<Project, "room_sounds">, id: string | null | undefined): RoomSound | null =>
  project.room_sounds?.find((r) => r.id === id) ?? null;

/** The room sound the timeline shows and plays: the export's own when it is one, else the first. */
export function shownRoom(project: Project, view: Pick<ExportView, "room_camera_id"> | null): RoomSound | null {
  return findRoom(project, view?.room_camera_id) ?? project.room_sounds?.[0] ?? null;
}

/** Changes when what a recording sounds like does: other channels, or other tracks of its take. */
export const soundKey = (r: Recording) =>
  [r.id, r.audio_pair ?? 0, ...(r.tracks ?? []).filter((t) => t.on).map((t) => t.name)].join(":");
/** How many files a recording is, a take's tracks that are off included. */
export const fileCount = (r: Recording) => (r.tracks?.length ? r.tracks.reduce((n, t) => n + t.files.length, 0) : r.files.length);

const SPEED_OF_SOUND = 343; // m/s
/** How much later the room plays for how far its recorder was from the speakers (seconds). */
export const roomDelay = (room: RoomSound) => (room.mic_distance_m ?? 0) / SPEED_OF_SOUND;
