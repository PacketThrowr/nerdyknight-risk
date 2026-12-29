import { useCallback, useEffect, useState } from "react";
import { api, fetchBoard, type Board, type GameEvent } from "../api";
import { BoardMap } from "../components/BoardMap";
import { describeEvent, timeAgo, useLive } from "../live";
import { GodIcon } from "../gods";

// The board everyone sees: live map, standings and what's happening.
export function PublicMap({ isAdmin }: { isAdmin: boolean }) {
  const [board, setBoard] = useState<Board | null>(null);
  const [feed, setFeed] = useState<GameEvent[]>([]);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    fetchBoard().then(setBoard, (e) => setError(String(e.message ?? e)));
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

  if (!board) return <div className="page-msg">{error ?? "Loading…"}</div>;
  const ready = board.map?.status === "ready";
  const ranked = [...board.teams].sort((a, b) => b.points - a.points || b.held - a.held);
  const teamColor = (id: string | null) => board.teams.find((t) => t.id === id)?.color;

  return (
    <div className="public">
      <div className="map-wrap">
        {ready ? (
          <BoardMap board={board} />
        ) : (
          <div className="map-placeholder">
            <div>
              <h2>No map yet</h2>
              <p>{isAdmin ? "Upload the map in the Map builder." : "The board appears here once an admin uploads the map."}</p>
            </div>
          </div>
        )}
        {board.map?.credit && <div className="map-credit">{board.map.credit}</div>}
      </div>
      <aside className="side">
        <div className="panel">
          <div className="panel-head">
            <h3>Standings</h3>
            <span className={`badge ${board.game.running ? "badge-live" : ""}`}>{board.game.running ? "Live" : "Paused"}</span>
          </div>
          {ranked.length === 0 ? (
            <p className="muted">No teams yet.</p>
          ) : (
            <ol className="standings">
              {ranked.map((t) => (
                <li key={t.id}>
                  <span className="swatch" style={{ background: t.color }} />
                  <GodIcon god={t.god} size={18} />
                  <span className="grow">{t.name}</span>
                  <span className="muted" title="Territories held">
                    {t.held} ⚑
                  </span>
                  <strong title="Points">{t.points}</strong>
                </li>
              ))}
            </ol>
          )}
        </div>
        <div className="panel feed-panel">
          <h3>Happening</h3>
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
      </aside>
    </div>
  );
}
