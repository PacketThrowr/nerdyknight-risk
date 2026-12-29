import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type AdminTeam, type AdminUser, type DiscordPending, type DiscordStatus } from "../api";
import { GODS, GodIcon, type God } from "../gods";

// Admins: teams (name, god, colour). Make and edit them all here, then
// "Push to Discord" sets them all up there at once: each team's role, chat
// and voice channel (team role and staff only). A player's team is the team
// role they have.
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
  const [pending, setPending] = useState<DiscordPending | null>(null);
  const [pushing, setPushing] = useState(false);

  const reload = useCallback(async () => {
    const [t, u, d] = await Promise.all([
      api.get<AdminTeam[]>("/api/admin/teams"),
      api.get<AdminUser[]>("/api/admin/users"),
      api.get<DiscordStatus>("/api/admin/discord").catch(() => null),
      api.get<DiscordPending>("/api/admin/discord/pending").then(setPending, () => setPending(null)),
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
      const r = (await fn()) as { discordError?: string | null } | undefined;
      await reload();
      if (r?.discordError) setError(`Saved, but in Discord: ${r.discordError}`);
      else if (done) setInfo(done);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  };

  const channelName = (id: string | null) => discord?.channels.find((c) => c.id === id)?.name;
  const voiceName = (id: string | null) => discord?.voiceChannels?.find((c) => c.id === id)?.name;
  const roles = discord?.roles ?? [];
  const players = users.filter((u) => !u.isAdmin || u.teamId);

  return (
    <div className="page">
      <h1>Manage teams</h1>
      {error && <div className="notice">{error}</div>}
      {info && <div className="notice notice-ok">{info}</div>}

      <PushPanel
        pending={pending}
        pushing={pushing}
        onPush={async () => {
          setPushing(true);
          setError(null);
          setInfo(null);
          try {
            const r = await api.post<{ problems: string[] }>("/api/admin/discord/push");
            await reload();
            if (r.problems.length) setError(`Pushed, with problems: ${r.problems.join("; ")}`);
            else setInfo("Pushed to Discord: every team's role, chat and voice channel, and every region channel, with who sees what.");
          } catch (e) {
            setError(e instanceof ApiError ? e.message : String(e));
          } finally {
            setPushing(false);
          }
        }}
      />

      <form
        className="panel form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          await act(async () => {
            const r = await api.post<AdminTeam>("/api/admin/teams", { name, god, color });
            setName("");
            return r;
          }, `Team created. Push to Discord when your teams are ready.`);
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
            {busy ? "Creating…" : "Create team"}
          </button>
        </div>
        <p className="hint">
          Nothing happens in Discord until you push. Then each team gets a role (give it to the team's players: that's how the bot knows their team), and a
          chat and a voice channel in the "NerdyKnights Risk — Teams" category that only the team and staff can see. Claims happen in the shared region channels.
        </p>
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
                <th>Discord role</th>
                <th>Team channels</th>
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
                    <TeamName team={t} onRename={(name) => act(() => api.patch(`/api/admin/teams/${t.id}`, { name }), `Renamed to ${name}. Push to Discord to rename its role and channels.`)} />
                  </td>
                  <td>
                    <input type="color" value={t.color} onChange={(e) => act(() => api.patch(`/api/admin/teams/${t.id}`, { color: e.target.value }))} aria-label={`${t.name} colour`} />
                  </td>
                  <td>
                    <div className="inline-form">
                      <select
                        value={t.discordRoleId ?? ""}
                        onChange={(e) => act(() => api.patch(`/api/admin/teams/${t.id}`, { discordRoleId: e.target.value || null }), "Role saved.")}
                        aria-label={`${t.name} role`}
                      >
                        <option value="">No role</option>
                        {t.discordRoleId && !roles.some((r) => r.id === t.discordRoleId) && <option value={t.discordRoleId}>@{t.discordRoleId}</option>}
                        {roles.map((r) => (
                          <option key={r.id} value={r.id}>
                            @{r.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </td>
                  <td>
                    <div className="muted small">
                      {t.discordChannelId ? `#${channelName(t.discordChannelId) ?? t.discordChannelId}` : "no chat channel"} ·{" "}
                      {t.discordVoiceChannelId ? `🔊 ${voiceName(t.discordVoiceChannelId) ?? t.name}` : "no voice channel"}
                    </div>
                    {t.discordDirty && <span className="badge badge-pending">{t.discordRoleId ? "changes not pushed" : "not in Discord yet"}</span>}
                  </td>
                  <td>
                    <button
                      className="btn-icon"
                      onClick={() =>
                        confirm(`Delete team ${t.name}? Its players become teamless and its territories unclaimed. Its Discord role and channels stay (delete them in Discord if you want).`) &&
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
        <p className="hint">Players appear after their first claim, on the team whose role they have. Their Discord role decides their team; change it here only to correct the website's list.</p>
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

// A team's name, with an explicit rename (its Discord role and channels follow).
function TeamName({ team, onRename }: { team: AdminTeam; onRename: (name: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(team.name);
  if (!editing)
    return (
      <span className="inline-form">
        <strong>{team.name}</strong>
        <button
          className="btn btn-ghost btn-sm"
          onClick={() => {
            setName(team.name);
            setEditing(true);
          }}
          aria-label={`Rename ${team.name}`}
        >
          Rename
        </button>
      </span>
    );
  return (
    <form
      className="inline-form"
      onSubmit={async (e) => {
        e.preventDefault();
        if (name.trim() && name.trim() !== team.name) await onRename(name.trim());
        setEditing(false);
      }}
    >
      <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus aria-label={`New name for ${team.name}`} />
      <button className="btn btn-primary btn-sm" type="submit">
        Save
      </button>
      <button className="btn btn-ghost btn-sm" type="button" onClick={() => setEditing(false)}>
        Cancel
      </button>
    </form>
  );
}

// What the next push will do, and the button.
function PushPanel({ pending, pushing, onPush }: { pending: DiscordPending | null; pushing: boolean; onPush: () => void }) {
  const fresh = pending?.teams.filter((t) => t.isNew) ?? [];
  const changed = pending?.teams.filter((t) => !t.isNew) ?? [];
  const nothing = !!pending && !pending.teams.length && !pending.regionsDirty;
  return (
    <div className={`panel push-panel${nothing ? "" : " push-waiting"}`}>
      <div className="panel-head">
        <h3>Discord</h3>
        <button className="btn btn-primary" onClick={onPush} disabled={pushing}>
          {pushing ? "Pushing…" : "Push to Discord"}
        </button>
      </div>
      {!pending ? null : nothing ? (
        <p className="muted small">Everything is in Discord{pending.lastPushAt ? ` (last push ${new Date(pending.lastPushAt).toLocaleString()})` : ""}. Pushing again repairs anything changed by hand in Discord.</p>
      ) : (
        <ul className="small push-list">
          {fresh.length > 0 && <li>New: {fresh.map((t) => t.name).join(", ")} (a role, chat and voice channel each)</li>}
          {changed.length > 0 && <li>Changed: {changed.map((t) => t.name).join(", ")} (renamed or recoloured in Discord)</li>}
          {pending.regionsDirty && <li>A deleted team's role loses the region channels</li>}
          <li>Every region channel is opened to the current team roles</li>
        </ul>
      )}
    </div>
  );
}
