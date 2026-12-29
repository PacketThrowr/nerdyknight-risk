import { useCallback, useEffect, useMemo, useState } from "react";
import { api, fetchBoard, type Board, type PublicTask, type Territory } from "../api";
import { inPlay } from "../rules";
import { useLive } from "../live";
import { pointsText, rankTeams } from "../score";
import { GodIcon, godName } from "../gods";

// Public: each team's land by region, with HP, and what it can attack next.
export function TeamsView() {
  const [board, setBoard] = useState<Board | null>(null);
  const [tasks, setTasks] = useState<PublicTask[] | null>(null);
  const refresh = useCallback(() => {
    void fetchBoard().then(setBoard, () => {});
    void api.get<PublicTask[]>("/api/tasks").then(setTasks, () => {});
  }, []);
  useEffect(refresh, [refresh]);
  useLive({ onBoard: refresh });

  const byId = useMemo(() => new Map((board?.territories ?? []).map((t) => [t.id, t])), [board]);
  if (!board) return <div className="page-msg">Loading…</div>;

  const regionName = (id: string | null) => board.regions.find((r) => r.id === id)?.name ?? "No continent";
  const neighbours = (id: string) =>
    board.links.filter(([a, b]) => a === id || b === id).map(([a, b]) => (a === id ? b : a));
  const ranked = rankTeams(board);

  return (
    <div className="page">
      <h1>Teams</h1>
      <p className="muted">
        Players: claim items with <code>/submit</code> in a region's Discord channel. <code>/targets</code> and <code>/territories</code> show this in Discord too.
      </p>
      {ranked.length === 0 && <div className="panel muted">No teams yet.</div>}
      <div className="team-grid">
        {ranked.map((team) => {
          const held = board.territories.filter((t) => t.ownerTeamId === team.id);
          // A team with no land may attack any region, to get back in.
          const targets = (held.length ? [...new Set(held.flatMap((t) => neighbours(t.id)))].map((id) => byId.get(id)!) : board.territories)
            // Regions the gods have no need of (no items of their own) can't be attacked.
            .filter((t) => t && t.ownerTeamId !== team.id && (!tasks || inPlay(tasks, t)))
            .sort((a, b) => a.currentHp - b.currentHp);
          const regions = new Map<string, Territory[]>();
          for (const t of held) regions.set(regionName(t.regionId), [...(regions.get(regionName(t.regionId)) ?? []), t]);
          return (
            <section key={team.id} className="panel team-card" style={{ borderTopColor: team.color }}>
              <div className="panel-head">
                <h3>
                  <GodIcon god={team.god} size={28} /> {team.name}
                </h3>
                <span>
                  <strong>{pointsText(board, team)}</strong> <span className="muted">pts</span>
                </span>
              </div>
              <p className="muted">
                {godName(team.god)} · {team.held} territories · {team.members} players
              </p>
              <h4>Holds</h4>
              {held.length === 0 ? (
                <p className="muted">Nothing yet.</p>
              ) : (
                [...regions.entries()].map(([region, list]) => (
                  <div key={region} className="region-block">
                    <div className="region-name">{region}</div>
                    {list.map((t) => (
                      <HpRow key={t.id} t={t} color={team.color} />
                    ))}
                  </div>
                ))
              )}
              <h4>Can attack{held.length === 0 && targets.length > 0 ? " (any region: it holds none)" : ""}</h4>
              {targets.length === 0 ? (
                <p className="muted">Nothing: no other region is next to its land.</p>
              ) : (
                targets.map((t) => (
                  <HpRow key={t.id} t={t} color={board.teams.find((x) => x.id === t.ownerTeamId)?.color ?? "#8a8f9c"} owner={board.teams.find((x) => x.id === t.ownerTeamId)?.name ?? "unclaimed"} />
                ))
              )}
            </section>
          );
        })}
      </div>
    </div>
  );
}

function HpRow({ t, color, owner }: { t: Territory; color: string; owner?: string }) {
  const pct = Math.round((t.currentHp / Math.max(1, t.maxHp)) * 100);
  return (
    <div className="hp-row">
      <span className="grow">
        {t.name}
        {owner && <span className="muted"> · {owner}</span>}
      </span>
      <span className="hp-bar" title={`${t.currentHp}/${t.maxHp} HP`}>
        <span style={{ width: `${pct}%`, background: color }} />
      </span>
      <span className="muted hp-num">
        {t.currentHp}/{t.maxHp}
      </span>
    </div>
  );
}
