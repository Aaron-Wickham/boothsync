/** The top of one clip's page: back to all the clips, its name (renamed here), and the clip before and after it. */
import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import type { Clip } from "../../api/types";
import { bestFirst, clipAutoName } from "../../lib/clipsStep";
import type { ClipsHook } from "../../lib/useClips";
import { IconButton } from "../../ui/Button";
import { Icon } from "../../ui/Icon";
import { RenameField } from "./RenameField";

interface Props {
  projectId: string;
  /** null while the clips load, or when this one is gone */
  clip: Clip | null;
  hook: ClipsHook;
  blocked: string | null;
  say: (text: string) => void;
  onOpen: (c: Clip) => void;
}

export function ClipHead({ projectId, clip, hook, blocked, say, onOpen }: Props) {
  // the same order as the cards
  const order = [...hook.clips].sort(bestFirst);
  const at = clip ? order.findIndex((c) => c.id === clip.id) : -1;
  const before = at > 0 ? order[at - 1] : null;
  const after = at >= 0 ? (order[at + 1] ?? null) : null;

  // which clip's name is open: another clip's page starts closed. (Closing it in an effect undid a click that came first.)
  const [renamed, setRenamed] = useState<string | null>(null);
  const renaming = !!clip && renamed === clip.id;
  const pencil = useRef<HTMLButtonElement>(null);
  const refocus = useRef(false);
  useEffect(() => {
    if (renaming || !refocus.current) return;
    refocus.current = false;
    pencil.current?.focus();
  }, [renaming]);

  return (
    <div className="clip-head">
      <Link className="btn ghost clip-back" to={`/p/${projectId}/clips`} aria-keyshortcuts="Escape">
        <Icon name="chevronLeft" />
        Back to clips
      </Link>
      <div className="clip-head-name">
        {clip && renaming ? (
          <RenameField
            clip={clip}
            autoName={clipAutoName(clip)}
            hook={hook}
            say={say}
            onDone={() => {
              setRenamed(null);
              refocus.current = true;
            }}
          />
        ) : (
          clip && (
            <>
              <h2 className="t-title" title={clip.name}>
                {clip.name}
              </h2>
              <IconButton ref={pencil} label="Rename this clip" disabled={!!blocked} onClick={() => clip && setRenamed(clip.id)}>
                <Icon name="rename" />
              </IconButton>
            </>
          )
        )}
      </div>
      {at >= 0 && order.length > 1 && (
        <div className="clip-step">
          <span className="t-data">{`${at + 1} of ${order.length}`}</span>
          <IconButton label="Previous clip" title={before ? before.name : "This is the first clip"} disabled={!before} onClick={() => before && onOpen(before)}>
            <Icon name="chevronLeft" />
          </IconButton>
          <IconButton label="Next clip" title={after ? after.name : "This is the last clip"} disabled={!after} onClick={() => after && onOpen(after)}>
            <Icon name="chevronRight" />
          </IconButton>
        </div>
      )}
    </div>
  );
}
