import { useCallback, useEffect, useState } from "react";
import { api, ApiError, fetchBoard, type AdminUser, type Team } from "../api";

// Teams and who's on them. Players appear here after their first login.
export function Teams() {
  const [teams, setTeams] = useState<Team[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [color, setColor] = useState("#c0392b");

  const reload = useCallback(async () => {
    const [b, u] = await Promise.all([fetchBoard(), api.get<AdminUser[]>("/api/admin/users")]);
    setTeams(b.teams);
    setUsers(u);
  }, []);
  useEffect(() => {
    reload().catch((e) => setError(String(e.message ?? e)));
  }, [reload]);

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  };

  const setTeam = (u: AdminUser, teamId: string) =>
    act(() =>
      teamId ? api.put(`/api/admin/teams/${teamId}/members/${u.id}`) : api.del(`/api/admin/teams/${u.teamId}/members/${u.id}`),
    );

  return (
    <div className="page">
      <h1>Teams</h1>
      {error && <div className="notice">{error}</div>}
      <div className="grid-2">
        <div className="panel">
          <h3>Teams</h3>
          <ul className="list">
            {teams.map((t) => (
              <li key={t.id}>
                <input type="color" value={t.color} onChange={(e) => act(() => api.patch(`/api/admin/teams/${t.id}`, { color: e.target.value }))} aria-label={`${t.name} colour`} />
                <span className="grow">{t.name}</span>
                <span className="muted">{t.members} players</span>
                <button
                  className="btn-icon"
                  onClick={() => confirm(`Delete team ${t.name}? Its players become teamless and its territories unclaimed.`) && act(() => api.del(`/api/admin/teams/${t.id}`))}
                  aria-label={`Delete ${t.name}`}
                >
                  ×
                </button>
              </li>
            ))}
          </ul>
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              act(async () => {
                await api.post("/api/admin/teams", { name, color });
                setName("");
              });
            }}
          >
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} aria-label="New team colour" />
            <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New team" required maxLength={80} />
            <button className="btn btn-ghost" type="submit">
              Add
            </button>
          </form>
        </div>

        <div className="panel">
          <h3>Players</h3>
          <p className="hint">Everyone who has logged in with Discord. Choose each player's team.</p>
          <table className="table">
            <tbody>
              {users.map((u) => (
                <tr key={u.id}>
                  <td className="who-cell">
                    {u.avatar && <img className="avatar" src={u.avatar} alt="" />}
                    {u.name}
                    {u.isAdmin && <span className="badge">Admin</span>}
                  </td>
                  <td>
                    <select value={u.teamId ?? ""} onChange={(e) => setTeam(u, e.target.value)} aria-label={`${u.name}'s team`}>
                      <option value="">No team</option>
                      {teams.map((t) => (
                        <option key={t.id} value={t.id}>
                          {t.name}
                        </option>
                      ))}
                    </select>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
