import { useCallback, useEffect, useState } from "react";
import { api, ApiError, fetchBoard, type BoardMap, type DiscordStatus, type GameSettings } from "../api";

// Admins: start/pause the game and set the rules.
export function Settings() {
  const [s, setS] = useState<GameSettings | null>(null);
  const [discord, setDiscord] = useState<DiscordStatus | null>(null);
  const [map, setMap] = useState<BoardMap | null>(null);
  const [credit, setCredit] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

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
          Team roles and channels are set up in Manage teams; region channels in the Map builder (each in its continent's category). Team chat and voice are seen
          only by that team and staff; region channels only by team roles and staff. Changing the staff role updates them all.
        </p>
        <div className="actions">
          <button
            type="button"
            className="btn btn-ghost"
            onClick={async () => {
              setError(null);
              setSaved(null);
              try {
                const r = await api.post<{ created: string[]; error: string | null }>("/api/admin/territories/channels");
                if (r.error) setError(`Created ${r.created.length}, then stopped at ${r.error}`);
                else setSaved(r.created.length ? `Created channels for ${r.created.join(", ")}.` : "Every region already has a channel.");
              } catch (e) {
                setError(e instanceof ApiError ? e.message : String(e));
              }
            }}
          >
            Create a channel for every map region
          </button>
          <button
            type="button"
            className="btn btn-ghost"
            onClick={async () => {
              setError(null);
              setSaved(null);
              try {
                const r = await api.post<{ problems: string[] }>("/api/admin/discord/push");
                if (r.problems.length) setError(`Pushed, with problems: ${r.problems.join("; ")}`);
                else setSaved("Discord is in step: every team's role and channels, every region channel in its continent, and who sees what.");
              } catch (e) {
                setError(e instanceof ApiError ? e.message : String(e));
              }
            }}
          >
            Push to Discord
          </button>
        </div>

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
