import { useCallback, useEffect, useMemo, useState } from "react";
import { api, fetchBoard, type Board, type GameEvent, type PublicTask, type Team, type Territory } from "../api";
import { BoardMap } from "../components/BoardMap";
import { describeEvent, timeAgo, useLive } from "../live";
import { GodIcon, godName } from "../gods";
import { attackersOf, attackTasks, groupTasks, healTasks, landless, ownedBy, targetsOf } from "../rules";

type Selection = { kind: "territory"; id: string; fromTeam?: string } | { kind: "team"; id: string } | null;

// The board everyone sees: live map, team scores over it, and a side panel
// that explains whatever you click (a territory or a team), or shows what's
// happening.
export function PublicMap({ isAdmin }: { isAdmin: boolean }) {
  const [board, setBoard] = useState<Board | null>(null);
  const [tasks, setTasks] = useState<PublicTask[]>([]);
  const [feed, setFeed] = useState<GameEvent[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<Selection>(null);

  const refresh = useCallback(() => {
    fetchBoard().then(setBoard, (e) => setError(String(e.message ?? e)));
    api.get<PublicTask[]>("/api/tasks").then(setTasks, () => {});
  }, []);
  useEffect(() => {
    refresh();
    api.get<GameEvent[]>("/api/events?limit=40").then(setFeed, () => {});
  }, [refresh]);
  useLive({
    onBoard: refresh,
    onEvent: (e) => setFeed((f) => (f.some((x) => x.id === e.id) ? f : [e, ...f].slice(0, 60))),
  });
  // Keep "5m ago" fresh.
  const [, setNow] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setNow((n) => n + 1), 30_000);
    return () => clearInterval(t);
  }, []);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setSel(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // What the map highlights for the selection.
  const view = useMemo(() => {
    if (!board || !sel) return { highlightIds: null, threatIds: [] as string[], selectedId: null as string | null };
    if (sel.kind === "team") {
      return { highlightIds: ownedBy(board, sel.id).map((t) => t.id), threatIds: targetsOf(board, sel.id).map((t) => t.id), selectedId: null };
    }
    const t = board.territories.find((x) => x.id === sel.id);
    const from = t ? attackersOf(board, t).flatMap((a) => a.from.map((f) => f.id)) : [];
    return { highlightIds: [sel.id, ...from], threatIds: from, selectedId: sel.id };
  }, [board, sel]);

  if (!board) return <div className="page-msg">{error ?? "Loading…"}</div>;
  const ready = board.map?.status === "ready";
  const ranked = [...board.teams].sort((a, b) => b.points - a.points || b.held - a.held);
  const teamColor = (id: string | null) => board.teams.find((t) => t.id === id)?.color;
  const selTerritory = sel?.kind === "territory" ? board.territories.find((t) => t.id === sel.id) : undefined;
  const selTeam = sel?.kind === "team" ? board.teams.find((t) => t.id === sel.id) : undefined;
  const pickTerritory = (id: string | null) =>
    setSel((s) => (id ? { kind: "territory", id, fromTeam: s?.kind === "team" ? s.id : s?.kind === "territory" ? s.fromTeam : undefined } : null));

  return (
    <div className="public">
      <div className="map-wrap">
        {ready ? (
          <BoardMap board={board} selectedId={view.selectedId} highlightIds={view.highlightIds} threatIds={view.threatIds} onSelect={pickTerritory} />
        ) : (
          <div className="map-placeholder">
            <div>
              <h2>No map yet</h2>
              <p>{isAdmin ? "Upload the map in the Map builder." : "The board appears here once an admin uploads the map."}</p>
            </div>
          </div>
        )}
        {ranked.length > 0 && (
          <div className="score-overlay" aria-label="Team scores">
            <div className="score-head">
              <span>Scores</span>
              <span className={`badge ${board.game.running ? "badge-live" : ""}`}>{board.game.running ? "Live" : "Paused"}</span>
            </div>
            {ranked.map((t, i) => (
              <button
                key={t.id}
                className={`score-row${sel?.kind === "team" && sel.id === t.id ? " active" : ""}`}
                style={{ ["--team" as string]: t.color }}
                aria-pressed={sel?.kind === "team" && sel.id === t.id}
                onClick={() => setSel((s) => (s?.kind === "team" && s.id === t.id ? null : { kind: "team", id: t.id }))}
              >
                <span className="score-rank">{i + 1}</span>
                <GodIcon god={t.god} size={26} />
                <span className="score-name">{t.name}</span>
                <span className="score-held" title="Territories held">
                  {t.held}⚑
                </span>
                <strong className="score-points" title="Points">
                  {t.points}
                </strong>
              </button>
            ))}
          </div>
        )}
        {board.map?.credit && <div className="map-credit">{board.map.credit}</div>}
      </div>
      <aside className="side">
        {selTerritory ? (
          <TerritoryPanel
            board={board}
            t={selTerritory}
            tasks={tasks}
            onClose={() => setSel(null)}
            onBack={sel?.kind === "territory" && sel.fromTeam ? () => setSel({ kind: "team", id: sel.fromTeam! }) : undefined}
            onTeam={(id) => setSel({ kind: "team", id })}
            onTerritory={pickTerritory}
          />
        ) : selTeam ? (
          <TeamPanel board={board} team={selTeam} tasks={tasks} onClose={() => setSel(null)} onTerritory={pickTerritory} />
        ) : (
          <div className="panel feed-panel">
            <h3>Happening</h3>
            <p className="muted small">Click a territory to see who can attack it and which tasks count, or a team's score to see its land.</p>
            {feed.length === 0 ? (
              <p className="muted">Nothing yet.</p>
            ) : (
              <ul className="feed">
                {feed.map((e) => (
                  <li key={e.id} className={`feed-${e.type}`}>
                    <span className="feed-dot" style={{ background: teamColor(e.teamId) ?? "var(--border)" }} />
                    <span className="grow">{describeEvent(e)}</span>
                    <span className="muted feed-time">{timeAgo(e.createdAt)}</span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </aside>
    </div>
  );
}

function HpBar({ t }: { t: Territory }) {
  const pct = Math.round((t.currentHp / Math.max(1, t.maxHp)) * 100);
  return (
    <span className="hp" title={`${t.currentHp}/${t.maxHp} HP`}>
      <span className="hp-bar">
        <span style={{ width: `${pct}%` }} className={pct <= 25 ? "low" : pct <= 60 ? "mid" : ""} />
      </span>
      <span className="hp-num">
        {t.currentHp}/{t.maxHp}
      </span>
    </span>
  );
}

function TaskList({ tasks, empty }: { tasks: PublicTask[]; empty: string }) {
  if (!tasks.length) return <p className="muted small">{empty}</p>;
  return (
    <div className="task-groups">
      {groupTasks(tasks).map((g) => (
        <div key={g.key} className="task-group">
          <div className="task-group-name">
            {g.name}
            <span className="muted small">{g.region ? ` · ${g.region}` : g.key === "_none" ? " · any region" : ""}</span>
          </div>
          <ul>
            {g.tasks.map((k) => (
              <li key={k.id}>
                <span className="grow">{k.name}</span>
                <span className="dice-chip">🎲 {k.damage}</span>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}

function PanelHead(props: { title: React.ReactNode; sub?: React.ReactNode; onClose: () => void; onBack?: () => void; color?: string }) {
  return (
    <div className="detail-head" style={{ ["--team" as string]: props.color ?? "#8a8f9c" }}>
      {props.onBack && (
        <button className="btn btn-small" onClick={props.onBack} aria-label="Back to team">
          ←
        </button>
      )}
      <div className="grow">
        <h3>{props.title}</h3>
        {props.sub && <div className="muted small">{props.sub}</div>}
      </div>
      <button className="btn btn-small" onClick={props.onClose} aria-label="Close">
        ✕
      </button>
    </div>
  );
}

function TerritoryPanel(props: {
  board: Board;
  t: Territory;
  tasks: PublicTask[];
  onClose: () => void;
  onBack?: () => void;
  onTeam: (id: string) => void;
  onTerritory: (id: string) => void;
}) {
  const { board, t, tasks } = props;
  const owner = board.teams.find((x) => x.id === t.ownerTeamId);
  const region = board.regions.find((r) => r.id === t.regionId);
  const attackers = attackersOf(board, t);
  const comeback = landless(board).filter((x) => x.id !== t.ownerTeamId);
  const against = attackTasks(tasks, t);
  const heal = owner ? healTasks(tasks, t) : [];
  const discord = board.discordGuildId && t.discordChannelId ? `https://discord.com/channels/${board.discordGuildId}/${t.discordChannelId}` : null;
  return (
    <div className="panel detail">
      <PanelHead
        title={t.name}
        sub={
          <>
            {region?.name}
            {region && discord && " · "}
            {discord && (
              <a href={discord} target="_blank" rel="noreferrer">
                Claim items in Discord ↗
              </a>
            )}
          </>
        }
        color={owner?.color}
        onClose={props.onClose}
        onBack={props.onBack}
      />
      <div className="detail-owner">
        {owner ? (
          <button className="link-btn" onClick={() => props.onTeam(owner.id)}>
            <GodIcon god={owner.god} size={22} /> {owner.name}
          </button>
        ) : (
          <span className="muted">Unclaimed</span>
        )}
        <HpBar t={t} />
      </div>

      <h4>⚔️ Can be attacked by</h4>
      {attackers.length === 0 && comeback.length === 0 ? (
        <p className="muted small">Nobody yet: no other team holds a region next to it.</p>
      ) : (
        <ul className="attackers">
          {attackers.map((a) => (
            <li key={a.team.id} style={{ ["--team" as string]: a.team.color }}>
              <button className="link-btn" onClick={() => props.onTeam(a.team.id)}>
                <GodIcon god={a.team.god} size={20} /> <strong>{a.team.name}</strong>
              </button>
              <span className="muted small">
                {" "}
                from{" "}
                {a.from.map((f, i) => (
                  <span key={f.id}>
                    {i > 0 && ", "}
                    <button className="link-btn" onClick={() => props.onTerritory(f.id)}>
                      {f.name}
                    </button>
                  </span>
                ))}
              </span>
            </li>
          ))}
          {comeback.map((x) => (
            <li key={x.id} style={{ ["--team" as string]: x.color }}>
              <button className="link-btn" onClick={() => props.onTeam(x.id)}>
                <GodIcon god={x.god} size={20} /> <strong>{x.name}</strong>
              </button>
              <span className="muted small"> holds no land, so it can attack anywhere</span>
            </li>
          ))}
        </ul>
      )}

      <h4>🎯 Items that damage it</h4>
      <TaskList tasks={against} empty="No items count against it yet." />

      {owner && (
        <>
          <h4>💚 {owner.name} heals it with</h4>
          <TaskList tasks={heal} empty={`No items belong to ${t.name} yet, so nothing heals it.`} />
        </>
      )}
    </div>
  );
}

function TeamPanel(props: { board: Board; team: Team; tasks: PublicTask[]; onClose: () => void; onTerritory: (id: string) => void }) {
  const { board, team, tasks } = props;
  const mine = ownedBy(board, team.id).sort((a, b) => a.name.localeCompare(b.name));
  const targets = targetsOf(board, team.id);
  return (
    <div className="panel detail">
      <PanelHead
        title={
          <span className="team-title">
            <GodIcon god={team.god} size={28} /> {team.name}
          </span>
        }
        sub={`${godName(team.god)} · ${team.points} points · ${team.held} territories · ${team.members} players`}
        color={team.color}
        onClose={props.onClose}
      />

      <h4>🏰 Their territories</h4>
      {mine.length === 0 ? (
        <p className="muted small">None yet.</p>
      ) : (
        <ul className="terr-list">
          {mine.map((t) => (
            <TerritoryRow key={t.id} t={t} tasks={healTasks(tasks, t)} verb="heal" onOpen={props.onTerritory} />
          ))}
        </ul>
      )}

      <h4>⚔️ Can attack</h4>
      {mine.length === 0 && targets.length > 0 && <p className="muted small">It holds no land, so it can attack any region to get back in.</p>}
      {targets.length === 0 ? (
        <p className="muted small">Nothing: it needs land next to other territories.</p>
      ) : (
        <ul className="terr-list">
          {targets.map((t) => (
            <TerritoryRow key={t.id} t={t} tasks={attackTasks(tasks, t)} verb="attack" owner={board.teams.find((x) => x.id === t.ownerTeamId)} onOpen={props.onTerritory} />
          ))}
        </ul>
      )}
    </div>
  );
}

function TerritoryRow(props: { t: Territory; tasks: PublicTask[]; verb: "heal" | "attack"; owner?: Team; onOpen: (id: string) => void }) {
  const { t } = props;
  return (
    <li>
      <details>
        <summary>
          <button className="link-btn terr-name" onClick={(e) => (e.preventDefault(), props.onOpen(t.id))}>
            {props.owner && <GodIcon god={props.owner.god} size={16} />} {t.name}
          </button>
          <HpBar t={t} />
          <span className="muted small">
            {props.tasks.length} {props.verb === "heal" ? "heal" : ""} item{props.tasks.length === 1 ? "" : "s"}
          </span>
        </summary>
        <TaskList tasks={props.tasks} empty={props.verb === "heal" ? "No items belong to it, so nothing heals it." : "No items count against it."} />
      </details>
    </li>
  );
}
