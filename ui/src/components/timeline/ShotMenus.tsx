/** A cut's right-click menu, and its "Camera…" popover. */
import { useCallback, useState } from "react";
import { ContextMenu, type MenuItem } from "../SongMapActions";
import { shotSelection, type EditSelection } from "../../lib/editSelection";
import { CutCameraPopover } from "./CutCameraPopover";
import type { ComponentProps, RefObject } from "react";
import type { Project, Shot } from "../../api/types";
import type { EditActions } from "../../lib/useEditActions";
import type { SongMapEditing } from "../../lib/useSongMapEditing";

export function useShotMenu(selectShots: (sel: EditSelection | null) => void, shotsNow: RefObject<Shot[]>, actions: EditActions, map: SongMapEditing) {
  const [shotMenu, setShotMenu] = useState<{ x: number; y: number; shot: Shot } | null>(null);
  const openShotMenu = useCallback(
    (shot: Shot, x: number, y: number) => {
      selectShots(shotSelection(shot, shotsNow.current));
      setShotMenu({ x, y, shot });
    },
    [selectShots, shotsNow],
  );
  /** the cut's camera, as picture tiles in a small popover at the pointer (never a pick-one submenu) */
  const [camPop, setCamPop] = useState<{ x: number; y: number; shot: Shot } | null>(null);
  const shotMenuItems = (m: NonNullable<typeof shotMenu>): MenuItem[] => {
    const s = m.shot;
    return [
      { label: s.locked ? "Unlock cut" : "Lock cut", edit: true, run: () => actions.toggleLock({ start: s.start, end: s.end }) },
      { label: "Try another", edit: true, disabled: s.locked, hint: "Unlock it to re-cut.", run: () => actions.rerollRange({ start: s.start, end: s.end }) },
      { label: "Camera…", edit: true, run: () => setCamPop({ x: m.x, y: m.y, shot: s }) },
      { label: "Play from 2 bars before", run: () => map.playFrom(s.start) },
    ];
  };
  return { openShotMenu, shotMenu, setShotMenu, shotMenuItems, camPop, setCamPop };
}

interface Props {
  menu: ReturnType<typeof useShotMenu>;
  actions: EditActions;
  project: Project;
  blocksByCamera: ComponentProps<typeof CutCameraPopover>["blocks"];
}

export function ShotMenus({ menu, actions, project, blocksByCamera }: Props) {
  const { shotMenu, setShotMenu, shotMenuItems, camPop, setCamPop } = menu;
  return (
    <>
      {shotMenu && (
        <ContextMenu x={shotMenu.x} y={shotMenu.y} label="Cut actions" items={shotMenuItems(shotMenu)} readOnly={!!actions.blocked} reason={actions.blocked ?? ""} onClose={() => setShotMenu(null)} />
      )}
      {camPop && (
        <CutCameraPopover
          x={camPop.x}
          y={camPop.y}
          shot={camPop.shot}
          project={project}
          blocks={blocksByCamera}
          blocked={actions.blocked}
          onPick={(id) => actions.setCamera(camPop.shot, id)}
          onClose={() => setCamPop(null)}
        />
      )}
    </>
  );
}
