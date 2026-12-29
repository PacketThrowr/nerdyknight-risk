import { useEffect, useState } from "react";
import { fetchMe, logout, LOGIN_ERRORS, type Me } from "./api";
import { Header } from "./components/Header";
import { PublicMap } from "./pages/PublicMap";
import { Builder } from "./pages/Builder";
import { Teams } from "./pages/Teams";
import { Tasks } from "./pages/Tasks";
import { Submissions } from "./pages/Submissions";
import { Settings } from "./pages/Settings";
import { TeamsView } from "./pages/TeamsView";
import { TasksView } from "./pages/TasksView";

// Public: map, teams, tasks. Admin: the rest.
export type Route = "map" | "teams" | "tasks" | "builder" | "manage-teams" | "manage-tasks" | "submissions" | "settings";
const ROUTES: Route[] = ["map", "teams", "tasks", "builder", "manage-teams", "manage-tasks", "submissions", "settings"];
const ADMIN_ONLY: Route[] = ["builder", "manage-teams", "manage-tasks", "submissions", "settings"];

function currentRoute(): Route {
  const r = window.location.hash.replace(/^#\/?/, "") as Route;
  return ROUTES.includes(r) ? r : "map";
}

export function App() {
  const [me, setMe] = useState<Me | null | undefined>(undefined);
  const [route, setRoute] = useState<Route>(currentRoute);
  const [notice, setNotice] = useState<string | null>(() => {
    const code = new URLSearchParams(window.location.search).get("login_error");
    return code ? (LOGIN_ERRORS[code] ?? "Login failed.") : null;
  });

  useEffect(() => {
    if (new URLSearchParams(window.location.search).has("login_error")) {
      window.history.replaceState(null, "", window.location.pathname + window.location.hash);
    }
    fetchMe().then(setMe, () => setMe(null));
    const onHash = () => setRoute(currentRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, []);

  const isAdmin = !!me?.isAdmin;
  // Admin pages need an admin; otherwise the map.
  const page: Route = ADMIN_ONLY.includes(route) && !isAdmin ? "map" : route;

  return (
    <div className="app">
      <Header
        me={me}
        route={page}
        onLogout={async () => {
          await logout();
          setMe(null);
          window.location.hash = "";
        }}
      />
      {notice && (
        <div className="notice notice-top" role="alert">
          {notice}
          <button className="notice-close" onClick={() => setNotice(null)} aria-label="Dismiss">
            ×
          </button>
        </div>
      )}
      <main className="main">
        {me === undefined ? (
          <div className="page-msg">Loading…</div>
        ) : page === "builder" ? (
          <Builder />
        ) : page === "manage-teams" ? (
          <Teams />
        ) : page === "manage-tasks" ? (
          <Tasks />
        ) : page === "teams" ? (
          <TeamsView />
        ) : page === "tasks" ? (
          <TasksView />
        ) : page === "submissions" ? (
          <Submissions />
        ) : page === "settings" ? (
          <Settings />
        ) : (
          <PublicMap isAdmin={isAdmin} />
        )}
      </main>
    </div>
  );
}
