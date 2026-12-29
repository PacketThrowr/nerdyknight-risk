import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type AdminTeam, type AdminUser, type DiscordStatus } from "../api";

// Admins: teams, their Discord channels, and who's on them. Players join a
// team by using /submit in its channel; this page can correct that.
export function Teams() {
  const [teams, setTeams] = useState<AdminTeam[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [discord, setDiscord] = useState<DiscordStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [color, setColor] = useState("#c0392b");

  const reload = useCallback(async () => {
    const [t, u] = await Promise.all([api.get<AdminTeam[]>("/api/admin/teams"), api.get<AdminUser[]>("/api/admin/users")]);
    setTeams(t);
    setUsers(u);
  }, []);
  useEffect(() => {
    reload().catch((e) => setError(String(e.message ?? e)));
    api.get<DiscordStatus>("/api/admin/discord").then(setDiscord, () => {});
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

  const players = users.filter((u) => !u.isAdmin || u.teamId);
  const channelName = (id: string | null) => discord?.channels.find((c) => c.id === id)?.name;

  return (
    <div className="page">
      <h1>Manage teams</h1>
      {error && <div className="notice">{error}</div>}
      {discord && (discord.error || !discord.channels.length) && (
        <p className="warn">{discord.error ?? "No Discord channels found."} Set the bot up in Settings → Discord to pick team channels.</p>
      )}
      <div className="panel">
        <h3>Teams</h3>
        <table className="table">
          <thead>
            <tr>
              <th>Colour</th>
              <th>Team</th>
              <th>Discord channel</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {teams.map((t) => (
              <tr key={t.id}>
                <td>
                  <input type="color" value={t.color} onChange={(e) => act(() => api.patch(`/api/admin/teams/${t.id}`, { color: e.target.value }))} aria-label={`${t.name} colour`} />
                </td>
                <td>{t.name}</td>
                <td>
                  <select
                    value={t.discordChannelId ?? ""}
                    onChange={(e) => act(() => api.patch(`/api/admin/teams/${t.id}`, { discordChannelId: e.target.value || null }))}
                    aria-label={`${t.name} Discord channel`}
                  >
                    <option value="">No channel</option>
                    {t.discordChannelId && !channelName(t.discordChannelId) && <option value={t.discordChannelId}>#{t.discordChannelId}</option>}
                    {(discord?.channels ?? []).map((c) => (
                      <option key={c.id} value={c.id} disabled={teams.some((o) => o.id !== t.id && o.discordChannelId === c.id)}>
                        #{c.name}
                        {c.category ? ` (${c.category})` : ""}
                      </option>
                    ))}
                  </select>
                </td>
                <td>
                  <button
                    className="btn-icon"
                    onClick={() => confirm(`Delete team ${t.name}? Its players become teamless and its territories unclaimed.`) && act(() => api.del(`/api/admin/teams/${t.id}`))}
                    aria-label={`Delete ${t.name}`}
                  >
                    ×
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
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
        <p className="hint">The bot only accepts /submit in a team's channel, and posts that team's rolls and results there. Give each team's role access to its channel in Discord.</p>
      </div>

      <div className="panel">
        <h3>Players</h3>
        <p className="hint">Players appear after their first /submit, on the team whose channel they used. Change a team here only to correct a mistake.</p>
        {players.length === 0 ? (
          <p className="muted">Nobody yet.</p>
        ) : (
          <table className="table">
            <tbody>
              {players.map((u) => (
                <tr key={u.id}>
                  <td className="who-cell">
                    {u.avatar && <img className="avatar" src={u.avatar} alt="" />}
                    {u.name}
                    {u.isAdmin && <span className="badge">Admin</span>}
                  </td>
                  <td>
                    <select
                      value={u.teamId ?? ""}
                      onChange={(e) =>
                        act(() => (e.target.value ? api.put(`/api/admin/teams/${e.target.value}/members/${u.id}`) : api.del(`/api/admin/teams/${u.teamId}/members/${u.id}`)))
                      }
                      aria-label={`${u.name}'s team`}
                    >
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
        )}
      </div>
    </div>
  );
}
