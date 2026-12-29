import { useCallback, useEffect, useState } from "react";
import { PushPanel } from "../components/PushPanel";
import { api, ApiError, fetchBoard, type AdminTeam, type BoardMap, type DiscordStatus, type GameSettings } from "../api";

// Admins: start/pause the game and set the rules.
export function Settings() {
  const [s, setS] = useState<GameSettings | null>(null);
  const [discord, setDiscord] = useState<DiscordStatus | null>(null);
  const [map, setMap] = useState<BoardMap | null>(null);
  const [credit, setCredit] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [teamList, setTeamList] = useState<AdminTeam[]>([]);
  useEffect(() => {
    api.get<AdminTeam[]>("/api/admin/teams").then(setTeamList, () => {});
  }, []);
  const [dealt, setDealt] = useState<{ team: string; regions: number; touching: number }[] | null>(null);

  const reload = useCallback(async () => {
    const [settings, board, d] = await Promise.all([api.get<GameSettings>("/api/admin/settings"), fetchBoard(), api.get<DiscordStatus>("/api/admin/discord")]);
    setS(settings);
    setDiscord(d);
    setMap(board.map);
    setCredit(board.map?.credit ?? "");
  }, []);
  useEffect(() => {
    reload().catch((e) => setError(String(e.message ?? e)));
  }, [reload]);

  const act = async (fn: () => Promise<unknown>, done: string) => {
    setError(null);
    setSaved(null);
    try {
      const r = (await fn()) as { discordError?: string | null } | undefined;
      await reload();
      if (r?.discordError) setError(`Saved, but in Discord: ${r.discordError}`);
      else setSaved(done);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  };

  if (!s) return <div className="page-msg">{error ?? "Loading…"}</div>;
  const num = (v: string) => Math.max(0, Math.floor(Number(v) || 0));

  return (
    <div className="page">
      <h1>Settings</h1>
      {error && <div className="notice">{error}</div>}
      <PushPanel />
      {saved && <div className="notice notice-ok">{saved}</div>}

      <div className="panel">
        <div className="panel-head">
          <h3>Game</h3>
          <span className={`badge ${s.running ? "badge-live" : ""}`}>{s.running ? "Running" : "Paused"}</span>
        </div>
        <p className="muted">
          While paused, players can't submit and held territories don't regenerate or earn points. Resuming doesn't pay out the paused time.
        </p>
        <button className={`btn ${s.running ? "btn-danger" : "btn-primary"}`} onClick={() => act(() => api.post("/api/admin/game", { running: !s.running }), s.running ? "Game paused." : "Game started.")}>
          {s.running ? "Pause the game" : "Start the game"}
        </button>

        <h4>Event dates</h4>
        <p className="muted small">The game starts itself at the start time and stops at the end time (you can still start or pause it by hand). The map shows a countdown.</p>
        <div className="dt-row">
          <label>
            Starts
            <input type="datetime-local" value={toLocalInput(s.event.startAt)} onChange={(e) => setS({ ...s, event: { ...s.event, startAt: fromLocalInput(e.target.value) } })} aria-label="Event start" />
          </label>
          <label>
            Ends
            <input type="datetime-local" value={toLocalInput(s.event.endAt)} onChange={(e) => setS({ ...s, event: { ...s.event, endAt: fromLocalInput(e.target.value) } })} aria-label="Event end" />
          </label>
          <span className="muted small">Your time zone ({Intl.DateTimeFormat().resolvedOptions().timeZone})</span>
        </div>

        <h4>Scoreboard</h4>
        <label className="check">
          <input type="checkbox" checked={s.display.hidePoints} onChange={(e) => setS({ ...s, display: { hidePoints: e.target.checked } })} />
          Hide team points from players (the map, Teams page and /standings show ???; you still see them, marked 🔒)
        </label>

        <h4>Time notices in team chats</h4>
        <div className="check-grid" aria-label="Which notices">
          {(
            [
              ["start", "When it starts"],
              ["h48", "48 hours left"],
              ["h24", "24 hours left"],
              ["end", "When it ends"],
            ] as const
          ).map(([k, label]) => (
            <label key={k}>
              <input type="checkbox" checked={s.notify[k]} onChange={(e) => setS({ ...s, notify: { ...s.notify, [k]: e.target.checked } })} />
              {label}
            </label>
          ))}
        </div>
        <p className="muted small">Sent to these teams' chats (each team's own channel, made by Push to Discord):</p>
        <div className="check-grid" aria-label="Which team chats">
          {teamList.length === 0 && <span className="muted small">No teams yet.</span>}
          {teamList.map((t) => (
            <label key={t.id}>
              <input
                type="checkbox"
                checked={s.notify.teamIds.includes(t.id)}
                onChange={(e) =>
                  setS({ ...s, notify: { ...s.notify, teamIds: e.target.checked ? [...s.notify.teamIds, t.id] : s.notify.teamIds.filter((x) => x !== t.id) } })
                }
              />
              {t.name}
              {!t.discordChannelId && <span className="muted small">(no chat yet)</span>}
            </label>
          ))}
          {teamList.length > 1 && (
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => setS({ ...s, notify: { ...s.notify, teamIds: teamList.map((t) => t.id) } })}>
              All teams
            </button>
          )}
        </div>
        <div className="actions">
          <button
            className="btn btn-primary"
            onClick={() => {
              const { running: _running, ...rules } = s;
              void act(() => api.put("/api/admin/settings", rules), "Event settings saved.");
            }}
          >
            Save event settings
          </button>
        </div>

        <h4>Starting regions</h4>
        <p className="muted small">
          Deal every region on the map out to the teams at random, as evenly as possible. Each team gets at least the number below of regions that touch each other
          (linked in the Map builder); the rest can be anywhere. Every region starts at its base HP. Regions with no items of their own aren't needed by the gods: they
          aren't dealt and stay unclaimed. This replaces who holds what, so it only works while paused.
        </p>
        <div className="inline-form">
          <label className="inline-label">
            Touching regions per team (at least)
            <input
              type="number"
              min={1}
              max={50}
              value={s.setup.minConnected}
              onChange={(e) => setS({ ...s, setup: { minConnected: Math.max(1, Math.min(50, num(e.target.value) || 1)) } })}
              style={{ width: 70 }}
            />
          </label>
          <button
            className="btn btn-ghost"
            disabled={s.running}
            onClick={() =>
              confirm("Deal all the regions out to the teams at random? This replaces who holds every region.") &&
              act(async () => {
                const { running: _running, ...rules } = s;
                await api.put("/api/admin/settings", rules);
                const r = await api.post<{ teams: { team: string; regions: number; touching: number }[] }>("/api/admin/game/randomize");
                setDealt(r.teams);
              }, "Regions dealt out. Check the map, deal again if you like, then start the game.")
            }
          >
            🎲 Randomize starting regions
          </button>
        </div>
        {dealt && (
          <ul className="small push-list">
            {dealt.map((d) => (
              <li key={d.team}>
                <strong>{d.team}</strong>: {d.regions} regions, {d.touching} touching
              </li>
            ))}
          </ul>
        )}
      </div>

      <form
        className="panel form"
        onSubmit={(e) => {
          e.preventDefault();
          const { running: _running, ...rules } = s;
          act(() => api.put("/api/admin/settings", rules), "Rules saved.");
        }}
      >
        <h3>HP regeneration</h3>
        <label className="check">
          <input type="checkbox" checked={s.regen.enabled} onChange={(e) => setS({ ...s, regen: { ...s.regen, enabled: e.target.checked } })} />
          Held territories regenerate
        </label>
        <div className="row">
          <label>
            HP gained
            <input type="number" min={1} max={1000} value={s.regen.amount} onChange={(e) => setS({ ...s, regen: { ...s.regen, amount: num(e.target.value) } })} />
          </label>
          <label>
            Every (minutes)
            <input type="number" min={1} max={10080} value={s.regen.everyMinutes} onChange={(e) => setS({ ...s, regen: { ...s.regen, everyMinutes: num(e.target.value) } })} />
          </label>
        </div>
        <p className="hint">Never above a territory's max HP. Unclaimed territories don't regenerate.</p>

        <h3>Points</h3>
        <div className="row">
          <label>
            Per capture
            <input type="number" min={0} value={s.points.perCapture} onChange={(e) => setS({ ...s, points: { ...s.points, perCapture: num(e.target.value) } })} />
          </label>
          <label>
            Per damage dealt
            <input type="number" min={0} value={s.points.perDamage} onChange={(e) => setS({ ...s, points: { ...s.points, perDamage: num(e.target.value) } })} />
          </label>
          <label>
            Per territory per hour held
            <input type="number" min={0} value={s.points.perTerritoryPerHour} onChange={(e) => setS({ ...s, points: { ...s.points, perTerritoryPerHour: num(e.target.value) } })} />
          </label>
        </div>
        <p className="hint">Damage points count only the HP actually taken (overkill doesn't count).</p>

        <h3>Discord channels</h3>
        <div className="row">
          <label>
            Announcements (captures, start/pause)
            <ChannelSelect value={s.discord.announceChannelId} channels={discord?.channels ?? []} onChange={(v) => setS({ ...s, discord: { ...s.discord, announceChannelId: v } })} />
          </label>
          <label>
            Review (a link to each new claim's thread, for staff)
            <ChannelSelect value={s.discord.reviewChannelId} channels={discord?.channels ?? []} onChange={(v) => setS({ ...s, discord: { ...s.discord, reviewChannelId: v } })} />
          </label>
        </div>
        <div className="row">
          <label>
            Staff role (approves and denies claims in Discord)
            <select value={s.discord.staffRoleId ?? ""} onChange={(e) => setS({ ...s, discord: { ...s.discord, staffRoleId: e.target.value || null } })}>
              <option value="">A role named “staff”</option>
              {(discord?.roles ?? []).map((r) => (
                <option key={r.id} value={r.id}>
                  @{r.name}
                </option>
              ))}
            </select>
          </label>
        </div>
        <p className="hint">
          Teams, map regions and continents go to Discord with Push to Discord: each team's role, chat and voice (seen by that team and staff), each region's channel
          in its continent's category (seen by team roles and staff). Changing the staff role applies at once when you save.
        </p>


        <h3>Captures</h3>
        <label>
          HP right after a capture
          <select value={s.capture.hpAfterCapture} onChange={(e) => setS({ ...s, capture: { hpAfterCapture: e.target.value as "half" | "base" | "max" } })}>
            <option value="half">Half the territory's base HP</option>
            <option value="base">The territory's base HP</option>
            <option value="max">The territory's max HP</option>
          </select>
        </label>
        <div className="actions">
          <button className="btn btn-primary" type="submit">
            Save rules
          </button>
        </div>
      </form>

      {discord && <DiscordPanel d={discord} act={act} />}

      {map && (
        <form
          className="panel form"
          onSubmit={(e) => {
            e.preventDefault();
            act(() => api.patch(`/api/admin/maps/${map.id}`, { credit: credit || null }), "Map credit saved.");
          }}
        >
          <h3>Map credit</h3>
          <label>
            Shown in the corner of the map
            <input value={credit} onChange={(e) => setCredit(e.target.value)} maxLength={200} placeholder="Map: OSRS Wiki (CC BY-NC-SA 3.0) · © Jagex" />
          </label>
          <div className="actions">
            <button className="btn btn-ghost" type="submit">
              Save credit
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

function ChannelSelect({ value, channels, onChange }: { value: string | null; channels: DiscordStatus["channels"]; onChange: (v: string | null) => void }) {
  return (
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value || null)}>
      <option value="">None</option>
      {value && !channels.some((c) => c.id === value) && <option value={value}>#{value}</option>}
      {channels.map((c) => (
        <option key={c.id} value={c.id}>
          #{c.name}
          {c.category ? ` (${c.category})` : ""}
        </option>
      ))}
    </select>
  );
}

// Setting up the bot: what's done, and the next step.
function DiscordPanel({ d, act }: { d: DiscordStatus; act: (fn: () => Promise<unknown>, done: string) => Promise<void> }) {
  const ok = (b: boolean) => <span className={b ? "ok" : "bad"}>{b ? "✓" : "✗"}</span>;
  const [registered, setRegistered] = useState<string[] | null>(null);
  return (
    <div className="panel form">
      <h3>Discord bot</h3>
      <ul className="checklist">
        <li>{ok(d.tokenSet)} Bot token on the server {!d.tokenSet && <span className="muted">(DISCORD_BOT_TOKEN in .env)</span>}</li>
        <li>{ok(d.publicKeySet)} App public key on the server {!d.publicKeySet && <span className="muted">(DISCORD_PUBLIC_KEY in .env)</span>}</li>
        <li>
          {ok(!!d.guild)} Bot is in the server {d.guild ? <strong>{d.guild.name}</strong> : <a href={d.inviteUrl} target="_blank" rel="noreferrer">Invite the bot</a>}
          {d.bot && <span className="muted"> as {d.bot.username}</span>}
        </li>
        <li>
          Interactions endpoint URL (Developer Portal → General Information):
          <div className="copy-row">
            <code>{d.interactionsUrl}</code>
            <button type="button" className="btn btn-ghost btn-sm" onClick={() => navigator.clipboard?.writeText(d.interactionsUrl)}>
              Copy
            </button>
          </div>
        </li>
      </ul>
      {d.error && <p className="warn">{d.error}</p>}
      <div className="actions">
        <button
          type="button"
          className="btn btn-primary"
          disabled={!d.guild}
          onClick={() =>
            act(async () => {
              const r = await api.post<{ registered: string[] }>("/api/admin/discord/commands");
              setRegistered(r.registered);
            }, "Slash commands registered.")
          }
        >
          Register slash commands
        </button>
        <a className="btn btn-ghost" href={d.inviteUrl} target="_blank" rel="noreferrer">
          Invite link
        </a>
      </div>
      {registered && <p className="hint">Registered: {registered.map((c) => `/${c}`).join(", ")}. They appear in Discord within a few seconds.</p>}
    </div>
  );
}

// <input type="datetime-local"> works in local time without a zone.
function toLocalInput(iso: string | null) {
  if (!iso) return "";
  const d = new Date(iso);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
function fromLocalInput(v: string) {
  return v ? new Date(v).toISOString() : null;
}
