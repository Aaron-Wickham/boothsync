/** What the picture shows at a time, in forms cheap to compare on every playhead move. */
import type { ProgramState } from "../components/ProgramMonitor";
import { activeBlock, type LaneInfo } from "./timeline";

type Caption = ProgramState["caption"];
const sameCaption = (a: Caption, b: Caption) =>
  a === b ||
  (!!a && !!b && a.number === b.number && a.color === b.color && a.reuse === b.reuse && a.label === b.label && a.role === b.role && a.suffix === b.suffix && a.locked === b.locked);
/** field by field (it was a JSON.stringify of the caption per frame) */
export const sameProgram = (a: ProgramState | null, b: ProgramState | null) =>
  a === b ||
  (!!a && !!b && a.shot === b.shot && a.cameraId === b.cameraId && a.slate === b.slate && a.still?.recId === b.still?.recId && a.still?.t === b.still?.t && sameCaption(a.caption, b.caption));

/** camera id -> the recording under the playhead, as one string: it changes only where a recording starts or ends */
export function activeKeyAt(lanes: LaneInfo[], t: number): string {
  let k = "";
  for (const l of lanes) k += `${l.camera.id}=${activeBlock(l.blocks, t)?.recId ?? ""}|`;
  return k;
}
export function parseActive(key: string): Record<string, string | null> {
  const out: Record<string, string | null> = {};
  for (const part of key.split("|")) {
    const [cam, rec] = part.split("=");
    if (cam) out[cam] = rec || null;
  }
  return out;
}
