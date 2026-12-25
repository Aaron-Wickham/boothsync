/**
 * "Change…" beside a folder's path: the Mac's own folder picker (the app's, or the one the engine opens for a
 * browser). Where neither opens, a line to paste the folder's path.
 */
import { useId, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { normalizePath, truncateMiddle } from "../lib/path";
import { Button } from "../ui/Button";

/** /Users/me/… as ~/…; a long one keeps its start (the drive) and the folder itself: "~/Movies/…/Full sets". */
export function folderText(path: string, max = 56): string {
  const short = path.replace(/^\/Users\/[^/]+(?=\/|$)/, "~");
  if (short.length <= max) return short;
  const parts = short.split("/");
  const last = parts[parts.length - 1];
  const head = parts.slice(0, short.startsWith("/Volumes/") ? 3 : 2).join("/");
  return `${truncateMiddle(head, 28)}/…/${truncateMiddle(last, 48)}`;
}

export function useFolderPick(onPick: (path: string) => Promise<unknown>) {
  const [typing, setTyping] = useState(false);
  const [busy, setBusy] = useState(false);
  const choose = async () => {
    setBusy(true);
    try {
      const path = (await api.pick("folder")).paths[0];
      if (path) await onPick(path);
    } catch {
      setTyping(true);
    } finally {
      setBusy(false);
    }
  };
  return { typing, setTyping, busy, choose };
}

export function FolderPath({ label, onPick, onCancel }: { label: string; onPick: (path: string) => Promise<unknown>; onCancel: () => void }) {
  const id = useId();
  const [text, setText] = useState("");
  const use = async (e: FormEvent) => {
    e.preventDefault();
    const path = normalizePath(text);
    if (path && (await onPick(path)) !== false) onCancel();
  };
  return (
    <form className="folder-path" onSubmit={(e) => void use(e)}>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <input id={id} className="input" placeholder="Paste a folder’s path" value={text} autoFocus spellCheck={false} autoComplete="off" onChange={(e) => setText(e.target.value)} />
      <div className="btn-row">
        <Button type="submit" disabled={!text.trim()}>
          Use
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
