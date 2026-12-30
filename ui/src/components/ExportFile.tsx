/**
 * What the export's files are called and the folder they go in, both kept with the project (engine
 * api/export_saving.py), and the question when a file with that name is there already.
 */
import type { ReactNode } from "react";
import type { ExportSaves, ExportSettings } from "../api/types";
import { truncateMiddle } from "../lib/path";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Row } from "../ui/Row";
import { Section } from "../ui/Section";
import { FolderPath, folderText, useFolderPick } from "./FolderPick";
import { NameField } from "./NameField";

/** The engine cuts a longer name to what a file system takes. */
const FILE_NAME_MAX = 150;

export function ExportFile({ saves, patch, disabled, folder = true, children }: { saves: ExportSaves; /** false: the folder is shown elsewhere on the screen */ folder?: boolean; disabled?: boolean; /** more of what is saved, under it */ children?: ReactNode; patch: (p: Partial<ExportSettings>) => Promise<boolean> }) {
  const pick = useFolderPick((folder) => patch({ folder }));
  return (
    <Section title={folder ? "File" : "File name"} className="export-file" value={folder && saves.missing ? "Folder not there" : saves.name || saves.default_name}>
      <NameField name={saves.name} placeholder={saves.default_name} maxLength={FILE_NAME_MAX} disabled={disabled} onSave={(v) => void patch({ file_name: v.trim() || null })} />
      {folder && <div className="group">
        <Row label="Saves to">
          {saves.source === "picked" && (
            <Button variant="ghost" size="sm" disabled={disabled} aria-label="Back to the usual folder" title="Back to the usual folder" onClick={() => void patch({ folder: null })}>
              <Icon name="reset" />
            </Button>
          )}
          <Button size="sm" disabled={disabled} aria-label="Change the folder" busy={pick.busy} busyLabel="Change…" onClick={() => void pick.choose()}>
            Change…
          </Button>
        </Row>
        <p className="t-caption folder-line" title={saves.folder}>
          {folderText(saves.folder)}
        </p>
        {saves.missing && (
          <p className="field-error" role="status">
            This folder isn't there. Is its drive connected?
          </p>
        )}
        {pick.typing && <FolderPath label="Folder" onPick={(folder) => patch({ folder })} onCancel={() => pick.setTyping(false)} />}
      </div>}
      {children}
    </Section>
  );
}

/** A save the engine asked about: the file's name, and the same save again with the answer. */
export interface Taken {
  name: string;
  /** one of the project's own recordings (or a folder): it can't be replaced */
  original: boolean;
  /** a video in the queue has the name */
  queued?: boolean;
  again: (exists: "replace" | "both") => void;
}

export function NameTaken({ taken, onDone }: { taken: Taken; onDone: () => void }) {
  const answer = (exists: "replace" | "both") => {
    onDone();
    taken.again(exists);
  };
  return (
    <div className="notice warning name-taken" role="alert">
      <div className="grow group">
        <p>{taken.queued ? "A video in the queue has this name." : taken.original ? "One of your recordings has this name." : "A file with this name is already there."}</p>
        <p className="t-caption file-name" title={taken.name}>
          {truncateMiddle(taken.name, 60)}
        </p>
        <div className="btn-row">
          {!taken.original && <Button variant="danger" onClick={() => answer("replace")}>Replace it</Button>}
          <Button onClick={() => answer("both")}>Keep both</Button>
          <Button variant="ghost" onClick={onDone}>
            Cancel
          </Button>
        </div>
      </div>
    </div>
  );
}
