import { Outlet } from "react-router-dom";
import AppFrame from "./AppFrame";

/** Layout for routes with no project: just the app bar. */
export default function HomeShell() {
  return (
    <AppFrame>
      <Outlet />
    </AppFrame>
  );
}
