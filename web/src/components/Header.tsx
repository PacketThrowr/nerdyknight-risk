import type { Me } from "../api";

export function Header({ me, onLogout }: { me: Me | null | undefined; onLogout: () => void }) {
  return (
    <header className="header">
      <div className="brand">
        <span className="brand-mark" aria-hidden>
          ⚔
        </span>
        <span className="brand-name">NerdyKnights Risk</span>
      </div>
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
