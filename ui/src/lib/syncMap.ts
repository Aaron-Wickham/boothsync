import type { SyncResult } from "../api/types";

// master_t = offset_s + rec_t * (1 + drift_ppm * 1e-6); the nudge is part of the offset.
// Same formula as engine/src/boothsync/sync/service.py.
function effective(sync: SyncResult): [offset: number, k: number] {
  return [sync.offset_s + sync.nudge_s, 1 + sync.drift_ppm * 1e-6];
}

export function toMaster(sync: SyncResult, recT: number): number {
  const [off, k] = effective(sync);
  return off + recT * k;
}

export function toRecording(sync: SyncResult, masterT: number): number {
  const [off, k] = effective(sync);
  return (masterT - off) / k;
}
