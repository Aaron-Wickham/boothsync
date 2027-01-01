import { useCallback, useEffect, useRef, useState } from "react";
import { api, ApiError } from "../api/client";
import type { CarryGroup, CarryResult, CarryView, Project } from "../api/types";
import ConfirmDialog from "../components/ConfirmDialog";
import { UseOnSets } from "../components/UseOnSets";
import { useToast } from "../ui/Toast";
import { plural } from "./editPanel";
import { describeError } from "./errors";

/** Long enough to read two lines and press Undo (ms). */
const SHOWN_MS = 12_000;
/** A message that stays until the work it names is done (ms). */
const WORKING_MS = 3_600_000;
const changedSince = (e: unknown) => e instanceof ApiError && e.code === "changed_since";

/** Use a set's settings on the other sets of its event, and take back what it was given itself. */
export function useCarry(project: Pick<Project, "id" | "name" | "from_event">) {
  const { id, name } = project;
  const isSet = !!project.from_event;
  const toast = useToast();
  const [view, setView] = useState<CarryView | null>(null);
  const [asking, setAsking] = useState<"apply" | "undo" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [used, setUsed] = useState(0);
  const missed = useRef<string | null>(null);
  const now = useRef(id);
  now.current = id;
  useEffect(() => {
    setView(null);
    setUsed(0);
    setAsking(null);
  }, [id]);

  /** What the menu and the Export step offer. Without an answer they offer nothing. */
  const load = useCallback(async () => {
    if (!isSet) return;
    const v = await api.getCarry(id).catch(() => null);
    if (now.current !== id) return;
    setView(v);
    if (!v && missed.current !== id) {
      missed.current = id; // said once
      toast("Couldn't look up this event's other sets.", { action: { label: "Try again", onClick: () => void again.current() } });
    }
  }, [id, isSet, toast]);
  const again = useRef(load);
  again.current = load;

  const open = useCallback(() => {
    setError(null);
    setAsking("apply");
  }, []);

  const takeBack = async (sets: CarryResult["done"]) => {
    const kept: string[] = [];
    const over = toast(`Undoing ${plural(sets.length, "set")}…`, { ms: WORKING_MS });
    for (const s of sets) await api.undoCarry(s.id).catch((e) => kept.push(changedSince(e) ? `${s.name} was changed since. Undo it from its own menu.` : `Couldn't undo it in ${s.name}. ${describeError(e, "Try again from its own menu.")}`));
    over();
    if (kept.length < sets.length) toast(`${name}'s settings are off ${plural(sets.length - kept.length, "set")}`);
    kept.forEach((k) => toast(k, { ms: SHOWN_MS }));
    if (now.current === id) setUsed(0);
  };
  const recut = async (sets: CarryResult["done"]) => {
    const failed: { name: string; gone: boolean }[] = []; // gone: undone before its turn
    const over = toast(`Re-cutting ${plural(sets.length, "set")}…`, { ms: WORKING_MS });
    for (const s of sets) await api.recutCarried(s.id).catch((e) => failed.push({ name: s.name, gone: e instanceof ApiError && e.code === "nothing_to_recut" }));
    over();
    if (failed.length < sets.length) toast(`${plural(sets.length - failed.length, "set")} re-cut`);
    failed.filter((f) => !f.gone).forEach((f) => toast(`Couldn't re-cut ${f.name}. Open it and try there.`, { ms: SHOWN_MS }));
  };

  const apply = async (to: string[], groups: CarryGroup[]) => {
    setError(null);
    let got: CarryResult;
    try {
      got = await api.carry(id, to, groups);
    } catch (e) {
      setError(describeError(e, "Couldn't use them. Try again."));
      return;
    }
    setAsking(null);
    setUsed(got.done.length);
    got.failed.forEach((f) => toast(`${f.name} wasn't changed. ${f.detail}`, { ms: SHOWN_MS }));
    const kept = got.done.filter((d) => d.kept_cuts);
    if (kept.length) toast(kept.length === 1 ? `${kept[0].name} kept its cuts` : `${plural(kept.length, "set")} kept their cuts`, { ms: SHOWN_MS, action: { label: "Re-cut", onClick: () => void recut(kept) } });
    if (got.done.length) toast(`${name}'s settings are on ${plural(got.done.length, "set")}`, { ms: SHOWN_MS, action: { label: "Undo", onClick: () => void takeBack(got.done) } });
  };

  /** Take back what this set was given; asks first when some of it was changed by now. */
  const undoHere = async (sure = false) => {
    setBusy(true);
    setError(null);
    try {
      await api.undoCarry(id, sure);
      setAsking(null);
      toast("Settings are back as they were");
      await load();
    } catch (e) {
      if (changedSince(e)) setAsking("undo");
      else if (sure) setError(describeError(e, "Couldn't undo it. Try again."));
      else toast(describeError(e, "Couldn't undo it. Try again."));
    } finally {
      setBusy(false);
    }
  };

  const dialog =
    asking === "apply" && view ? (
      <UseOnSets sets={view.sets} error={error} onApply={apply} onClose={() => setAsking(null)} />
    ) : asking === "undo" ? (
      <ConfirmDialog title="Undo the copied settings?" confirmLabel="Undo settings" busyLabel="Undoing…" tone="default" busy={busy} error={error} onConfirm={() => void undoHere(true)} onCancel={() => setAsking(null)}>
        You changed some of them since. Those changes go too.
      </ConfirmDialog>
    ) : null;

  return { view, load, open, undoHere: () => void undoHere(), /** how many sets got them just now */ used, dialog };
}
