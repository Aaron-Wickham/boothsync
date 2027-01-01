import { useState, type DragEvent } from "react";
import { desktop } from "./desktop";
import { droppedFolder } from "./droppedFolder";

/** A place that takes one dropped folder: what to spread on it, and whether something is held over it. */
export function useFolderDrop({ off, onFolder, onError }: { off: boolean; onFolder: (path: string) => void; onError: (words: string) => void }) {
  const [over, setOver] = useState(false);
  return {
    over,
    zone: {
      onDragOver: (e: DragEvent) => {
        e.preventDefault();
        setOver(!off);
      },
      onDragLeave: () => setOver(false),
      onDrop: (e: DragEvent) => {
        e.preventDefault();
        setOver(false);
        const got = droppedFolder(e.dataTransfer);
        if (!got || off) return;
        const app = desktop();
        if (!app) return onError("A browser can't tell where a dropped folder is. Choose it instead.");
        if ("error" in got) return onError(got.error);
        onFolder(app.pathForFile(got.file));
      },
    },
  };
}
