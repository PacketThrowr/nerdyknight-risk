import { useCallback, useEffect, useMemo, useState } from "react";
import { api, fetchBoard, type Board, type PublicTask, type Team, type Territory } from "../api";
import { BoardMap, DEFAULT_FILL_OPACITY } from "../components/BoardMap";
import { InfoTip } from "../components/InfoTip";
import { useLive } from "../live";
import { eventLabel, pointsText, rankTeams } from "../score";
import { GodIcon, godName } from "../gods";
import { attackersOf, attackTasks, groupTasks, healTasks, inPlay, landless, ownedBy, targetsOf } from "../rules";

type Selection = { kind: "territory"; id: string; fromTeam?: string } | { kind: "team"; id: string } | null;

// The board everyone sees: live map, team scores over it, and a side panel
// that explains whatever you click (a territory or a team), or shows what's
// happening.
export function PublicMap({ isAdmin }: { isAdmin: boolean }) {
  const [board, setBoard] = useState<Board | null>(null);
  const [tasks, setTasks] = useState<PublicTask[]>([]);
  // Until the items load, every region counts as in play (no flash of "not needed").
  const [tasksReady, setTasksReady] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sel, setSel] = useState<Selection>(null);
  const [opacity, setOpacity] = useStoredOpacity();

  const refresh = useCallback(() => {
    fetchBoard().then(setBoard, (e) => setError(String(e.message ?? e)));
    api.get<PublicTask[]>("/api/tasks").then((t) => {
      setTasks(t);
      setTasksReady(true);
    }, () => {});
  }, []);
  useEffect(() => {
    refresh();
  }, [refresh]);
  useLive({
    onBoard: refresh,
  });
  // Keep the countdown fresh.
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
      return { highlightIds: ownedBy(board, sel.id).map((t) => t.id), threatIds: targetsOf(board, sel.id, tasksReady ? tasks : undefined).map((t) => t.id), selectedId: null };
    }
    const t = board.territories.find((x) => x.id === sel.id);
    const needed = !t || !tasksReady || inPlay(tasks, t);
    const from = t && needed ? attackersOf(board, t).flatMap((a) => a.from.map((f) => f.id)) : [];
    return { highlightIds: [sel.id, ...from], threatIds: from, selectedId: sel.id };
  }, [board, sel, tasks, tasksReady]);

  if (!board) return <div className="page-msg">{error ?? "Loading…"}</div>;
  const ready = board.map?.status === "ready";
  const ranked = rankTeams(board);
  const when = eventLabel(board);
  const selTerritory = sel?.kind === "territory" ? board.territories.find((t) => t.id === sel.id) : undefined;
  const selTeam = sel?.kind === "team" ? board.teams.find((t) => t.id === sel.id) : undefined;
  const pickTerritory = (id: string | null) =>
    setSel((s) => (id ? { kind: "territory", id, fromTeam: s?.kind === "team" ? s.id : s?.kind === "territory" ? s.fromTeam : undefined } : null));

  return (
    <div className="public">
      <div className="map-wrap">
        {ready ? (
          <BoardMap
            board={board}
            selectedId={view.selectedId}
            highlightIds={view.highlightIds}
            threatIds={view.threatIds}
            onSelect={pickTerritory}
            fillOpacity={opacity}
            zoomToSelected
          />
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
            {when && <div className="score-when">⏳ {when}</div>}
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
                  {pointsText(board, t)}
                </strong>
              </button>
            ))}
          </div>
        )}
        {ready && <MapSettings opacity={opacity} onOpacity={setOpacity} />}
        {board.map?.credit && <div className="map-credit">{board.map.credit}</div>}
      </div>
      {/* The side panel only shows for something clicked: a region, or a team's score. */}
      {(selTerritory || selTeam) && (
        <aside className="side">
          {selTerritory ? (
            <TerritoryPanel
              board={board}
              t={selTerritory}
              tasks={tasks}
              needed={!tasksReady || inPlay(tasks, selTerritory)}
              onClose={() => setSel(null)}
              onBack={sel?.kind === "territory" && sel.fromTeam ? () => setSel({ kind: "team", id: sel.fromTeam! }) : undefined}
              onTeam={(id) => setSel({ kind: "team", id })}
              onTerritory={pickTerritory}
            />
          ) : (
            <TeamPanel board={board} team={selTeam!} tasks={tasks} tasksReady={tasksReady} onClose={() => setSel(null)} onTerritory={pickTerritory} />
          )}
        </aside>
      )}
    </div>
  );
}

function HpBar({ t }: { t: Territory }) {
  if (t.maxHp === 0) return null;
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
            {g.name} <InfoTip text={g.notes} />
            <span className="muted small">{g.region ? ` · ${g.region}` : g.key === "_none" ? " · any region" : ""}</span>
          </div>
          <ul>
            {g.tasks.map((k) => (
              <li key={k.id}>
                <span className="grow">
                  {k.name} <InfoTip text={k.notes} />
                </span>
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
  needed: boolean;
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
      {!props.needed ? (
        <div className="gods-note">
          <div className="gods-note-title">⚜️ Not needed by the gods</div>
          <p>
            The gods have no need of <strong>{t.name}</strong>. {t.maxHp === 0 ? "It has no health" : "No items belong to it"}, so no team can hold it, attack it or be dealt it. Its lands lie quiet while
            the war is fought elsewhere.
          </p>
        </div>
      ) : (
        <>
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
        </>
      )}
    </div>
  );
}

function TeamPanel(props: { board: Board; team: Team; tasks: PublicTask[]; tasksReady: boolean; onClose: () => void; onTerritory: (id: string) => void }) {
  const { board, team, tasks } = props;
  const mine = ownedBy(board, team.id).sort((a, b) => a.name.localeCompare(b.name));
  const targets = targetsOf(board, team.id, props.tasksReady ? tasks : undefined);
  return (
    <div className="panel detail">
      <PanelHead
        title={
          <span className="team-title">
            <GodIcon god={team.god} size={28} /> {team.name}
          </span>
        }
        sub={`${godName(team.god)} · ${pointsText(board, team)} points · ${team.held} territories · ${team.members} players`}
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

// The map's shading, remembered in this browser.
function useStoredOpacity(): [number, (v: number) => void] {
  const KEY = "nkr-map-opacity";
  const [value, setValue] = useState(() => {
    const saved = Number(localStorage.getItem(KEY));
    return Number.isFinite(saved) && saved > 0 && saved <= 1 ? saved : DEFAULT_FILL_OPACITY;
  });
  const set = (v: number) => {
    setValue(v);
    localStorage.setItem(KEY, String(v));
  };
  return [value, set];
}

// A cog over the map: how strongly regions are shaded.
function MapSettings({ opacity, onOpacity }: { opacity: number; onOpacity: (v: number) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="map-settings">
      <button className={`map-cog${open ? " active" : ""}`} onClick={() => setOpen((o) => !o)} aria-label="Map settings" aria-expanded={open} title="Map settings">
        ⚙
      </button>
      {open && (
        <div className="map-settings-pop" role="dialog" aria-label="Map settings">
          <label>
            Region shading <strong>{Math.round(opacity * 100)}%</strong>
            <input type="range" min={0.05} max={0.9} step={0.01} value={opacity} onChange={(e) => onOpacity(Number(e.target.value))} aria-label="Region shading" />
          </label>
          <div className="map-settings-row">
            <span className="muted small">Held regions in the team's colour</span>
            <button className="btn btn-ghost btn-sm" onClick={() => onOpacity(DEFAULT_FILL_OPACITY)}>
              Reset
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
