import { useId } from "react";
import { Outlet, useLocation } from "react-router-dom";
import { desktop } from "../lib/desktop";
import { useEngineLost } from "../lib/engine";
import SettingsScreen from "../screens/SettingsScreen";
import AppFrame from "./AppFrame";
import { CrashBoundary } from "./Crash";
import HomeRail from "./HomeRail";

/** Layout for routes with no project: just the app bar. */
export default function HomeShell() {
  const { pathname } = useLocation();
  return (
    <AppFrame>
      <CrashBoundary where="Projects" resetKey={pathname}>
        <Outlet />
      </CrashBoundary>
    </AppFrame>
  );
}

/** Settings: beside the same rail as Projects in a browser; in the desktop app it has a window of its own, so it stands alone. */
export function SettingsPage() {
  const lost = useEngineLost();
  const lostId = useId();
  if (desktop())
    return (
      <CrashBoundary where="Settings" home={false}>
        <SettingsScreen />
      </CrashBoundary>
    );
  return (
    <AppFrame>
      <CrashBoundary where="Settings">
        <div className="screen home">
          <HomeRail current="settings" lost={lost} lostId={lostId} />
          <SettingsScreen />
        </div>
      </CrashBoundary>
    </AppFrame>
  );
}
