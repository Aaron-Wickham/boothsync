import { useId } from "react";
import { Outlet } from "react-router-dom";
import { desktop } from "../lib/desktop";
import { useEngineLost } from "../lib/engine";
import SettingsScreen from "../screens/SettingsScreen";
import AppFrame from "./AppFrame";
import HomeRail from "./HomeRail";

/** Layout for routes with no project: just the app bar. */
export default function HomeShell() {
  return (
    <AppFrame>
      <Outlet />
    </AppFrame>
  );
}

/** Settings: beside the same rail as Projects in a browser; in the desktop app it has a window of its own, so it stands alone. */
export function SettingsPage() {
  const lost = useEngineLost();
  const lostId = useId();
  if (desktop()) return <SettingsScreen />;
  return (
    <AppFrame>
      <div className="screen home">
        <HomeRail current="settings" lost={lost} lostId={lostId} />
        <SettingsScreen />
      </div>
    </AppFrame>
  );
}
