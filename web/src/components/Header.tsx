import type { Me } from "../api";
import type { Route } from "../App";

const PUBLIC_LINKS: [Route, string][] = [
  ["map", "Map"],
  ["teams", "Teams"],
  ["tasks", "Tasks"],
];
const ADMIN_LINKS: [Route, string][] = [
  ["submissions", "Submissions"],
  ["builder", "Map builder"],
  ["manage-teams", "Manage teams"],
  ["manage-tasks", "Manage tasks"],
  ["settings", "Settings"],
];

export function Header({ me, route, onLogout }: { me: Me | null | undefined; route: Route; onLogout: () => void }) {
  return (
    <header className="header">
      <a className="brand" href="#/">
        <span className="brand-mark" aria-hidden>
          ⚔
        </span>
        <span className="brand-name">NerdyKnights Risk</span>
      </a>
      <nav className="nav">
          {[...PUBLIC_LINKS, ...(me?.isAdmin ? ADMIN_LINKS : [])].map(([r, label]) => (
            <a key={r} href={`#/${r === "map" ? "" : r}`} className={route === r ? "active" : ""}>
              {label}
            </a>
          ))}
        </nav>
      <div className="account">
        {me === undefined ? null : me ? (
          <>
            {me.isAdmin && <span className="badge">Admin</span>}
            {me.avatar && <img className="avatar" src={me.avatar} alt="" />}
            <span className="who">{me.name}</span>
            <button className="btn btn-ghost" onClick={onLogout}>
              Log out
            </button>
          </>
        ) : (
          <a className="btn btn-ghost" href="/api/auth/login" title="For game admins. Players use Discord: /submit in a region's channel.">
            Admin login
          </a>
        )}
      </div>
    </header>
  );
}
