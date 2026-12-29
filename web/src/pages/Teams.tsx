import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type AdminTeam, type AdminUser, type DiscordStatus } from "../api";
import { GODS, GodIcon, type God } from "../gods";

// Admins: teams (name, god, colour) and their Discord channels. Adding a team
// creates its channel. Players join a team by using /submit in its channel.
export function Teams() {
  const [teams, setTeams] = useState<AdminTeam[]>([]);
  const [users, setUsers] = useState<AdminUser[]>([]);
  const [discord, setDiscord] = useState<DiscordStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [god, setGod] = useState<God>("guthix");
  const [color, setColor] = useState(GODS[0]!.color);
  const [busy, setBusy] = useState(false);

  const reload = useCallback(async () => {
    const [t, u, d] = await Promise.all([
      api.get<AdminTeam[]>("/api/admin/teams"),
      api.get<AdminUser[]>("/api/admin/users"),
      api.get<DiscordStatus>("/api/admin/discord").catch(() => null),
    ]);
    setTeams(t);
    setUsers(u);
    setDiscord(d);
  }, []);
  useEffect(() => {
    reload().catch((e) => setError(String(e.message ?? e)));
  }, [reload]);

  const act = async (fn: () => Promise<unknown>, done?: string) => {
    setError(null);
    setInfo(null);
    try {
      const r = (await fn()) as { channelError?: string | null } | undefined;
      await reload();
      if (r?.channelError) setError(`Saved, but the Discord channel: ${r.channelError}`);
      else if (done) setInfo(done);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  };

  const channelName = (id: string | null) => discord?.channels.find((c) => c.id === id)?.name;
  const players = users.filter((u) => !u.isAdmin || u.teamId);

  return (
    <div className="page">
      <h1>Manage teams</h1>
      {error && <div className="notice">{error}</div>}
      {info && <div className="notice notice-ok">{info}</div>}

      <form
        className="panel form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          await act(async () => {
            const r = await api.post<AdminTeam>("/api/admin/teams", { name, god, color });
            setName("");
            return r;
          }, `Team created, with its Discord channel.`);
          setBusy(false);
        }}
      >
        <h3>New team</h3>
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} required maxLength={80} placeholder="e.g. Zammy's Finest" />
        </label>
        <div className="field">
          God
          <div className="god-picker" role="radiogroup" aria-label="God">
            {GODS.map((g) => (
              <button
                key={g.id}
                type="button"
                role="radio"
                aria-checked={god === g.id}
                className={`god-choice ${god === g.id ? "on" : ""}`}
                style={{ borderColor: god === g.id ? g.color : undefined }}
                onClick={() => {
                  setGod(g.id);
                  setColor(g.color);
                }}
              >
                <GodIcon god={g.id} size={36} />
                <span>{g.name}</span>
              </button>
            ))}
          </div>
        </div>
        <label className="color-field">
          Colour on the map
          <span>
            <input type="color" value={color} onChange={(e) => setColor(e.target.value)} /> <span className="muted">(starts as the god's colour)</span>
          </span>
        </label>
        <div className="actions">
          <button className="btn btn-primary" type="submit" disabled={busy}>
            {busy ? "Creating…" : "Create team and channel"}
          </button>
        </div>
        <p className="hint">The bot creates a channel for the team in the "NerdyKnights Risk" category and links it: /submit only works there, and the team's rolls and results are posted there. Set who can see it with the category's permissions in Discord.</p>
      </form>

      <div className="panel">
        <h3>Teams</h3>
        {teams.length === 0 ? (
          <p className="muted">No teams yet.</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>God</th>
                <th>Team</th>
                <th>Colour</th>
                <th>Discord channel</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {teams.map((t) => (
                <tr key={t.id}>
                  <td>
                    <span className="god-cell">
                      <GodIcon god={t.god} size={24} />
                      <select value={t.god} onChange={(e) => act(() => api.patch(`/api/admin/teams/${t.id}`, { god: e.target.value }))} aria-label={`${t.name} god`}>
                        {GODS.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                    </span>
                  </td>
                  <td>
                    <input
                      defaultValue={t.name}
                      key={t.name}
                      maxLength={80}
                      onBlur={(e) => e.target.value.trim() && e.target.value !== t.name && act(() => api.patch(`/api/admin/teams/${t.id}`, { name: e.target.value }), "Renamed (the channel too).")}
                      aria-label={`${t.name} name`}
                    />
                  </td>
                  <td>
                    <input type="color" value={t.color} onChange={(e) => act(() => api.patch(`/api/admin/teams/${t.id}`, { color: e.target.value }))} aria-label={`${t.name} colour`} />
                  </td>
                  <td>
                    {t.discordChannelId ? (
                      <span className="muted">#{channelName(t.discordChannelId) ?? t.discordChannelId}</span>
                    ) : (
                      <button className="btn btn-ghost btn-sm" onClick={() => act(() => api.post(`/api/admin/teams/${t.id}/channel`), "Channel created.")}>
                        Create channel
                      </button>
                    )}
                  </td>
                  <td>
                    <button
                      className="btn-icon"
                      onClick={() =>
                        confirm(`Delete team ${t.name}? Its players become teamless and its territories unclaimed. Its Discord channel stays (delete it in Discord if you want).`) &&
                        act(() => api.del(`/api/admin/teams/${t.id}`))
                      }
                      aria-label={`Delete ${t.name}`}
                    >
                      ×
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {discord?.error && <p className="warn">Discord: {discord.error}</p>}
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
