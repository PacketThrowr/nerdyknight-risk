import { useEffect, useState } from "react";
import { fetchBoard, type Board } from "../api";
import { BoardMap } from "../components/BoardMap";

// The board everyone sees.
export function PublicMap({ isAdmin }: { isAdmin: boolean }) {
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetchBoard().then(setBoard, (e) => setError(String(e.message ?? e)));
  }, []);

  if (!board) return <div className="page-msg">{error ?? "Loading…"}</div>;
  const ready = board.map?.status === "ready";
  const held = (teamId: string) => board.territories.filter((t) => t.ownerTeamId === teamId).length;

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
      </div>
      {ready && board.teams.length > 0 && (
        <aside className="legend">
          <h3>Teams</h3>
          <ul>
            {board.teams.map((t) => (
              <li key={t.id}>
                <span className="swatch" style={{ background: t.color }} />
                <span className="grow">{t.name}</span>
                <span className="muted">{held(t.id)} held</span>
              </li>
            ))}
          </ul>
        </aside>
      )}
    </div>
  );
}
