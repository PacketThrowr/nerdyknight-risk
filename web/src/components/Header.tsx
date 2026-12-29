import type { Me } from "../api";
import type { Route } from "../App";

const ADMIN_LINKS: [Route, string][] = [
  ["map", "Map"],
  ["builder", "Map builder"],
  ["teams", "Teams"],
  ["tasks", "Tasks"],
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
      {me?.isAdmin && (
        <nav className="nav">
          {ADMIN_LINKS.map(([r, label]) => (
            <a key={r} href={`#/${r === "map" ? "" : r}`} className={route === r ? "active" : ""}>
              {label}
            </a>
          ))}
        </nav>
      )}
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
          <a className="btn btn-discord" href="/api/auth/login">
            Log in with Discord
          </a>
        )}
      </div>
    </header>
  );
}
