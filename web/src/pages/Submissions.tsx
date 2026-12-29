import { useCallback, useEffect, useState } from "react";
import { api, ApiError, fetchBoard, type AdminSubmission, type Board } from "../api";
import { timeAgo, useLive } from "../live";

// Admins: check each screenshot, then approve (the dice are rolled) or reject.
export function Submissions() {
  const [pending, setPending] = useState<AdminSubmission[]>([]);
  const [recent, setRecent] = useState<AdminSubmission[]>([]);
  const [validTargets, setValidTargets] = useState<Record<string, string[]>>({});
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<string | null>(null);

  const reload = useCallback(async () => {
    const [p, all, b] = await Promise.all([
      api.get<{ submissions: AdminSubmission[]; validTargets: Record<string, string[]> }>("/api/admin/submissions?status=pending"),
      api.get<{ submissions: AdminSubmission[] }>("/api/admin/submissions?status=all"),
      fetchBoard(),
    ]);
    setPending(p.submissions);
    setValidTargets(p.validTargets);
    setRecent(all.submissions.filter((s) => s.status !== "pending").slice(0, 25));
    setBoard(b);
  }, []);
  useEffect(() => {
    reload().catch((e) => setError(String(e.message ?? e)));
  }, [reload]);
  useLive({ onBoard: () => void reload().catch(() => {}) });

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  };
  const territoryName = (id: string) => board?.territories.find((t) => t.id === id)?.name ?? "?";

  return (
    <div className="page">
      <h1>Submissions</h1>
      {board && !board.game.running && <p className="warn">The game is paused: players can't submit, but you can still review.</p>}
      {error && <div className="notice">{error}</div>}
      {pending.length === 0 ? (
        <div className="panel">
          <p className="muted">Nothing waiting. New submissions appear here as they come in.</p>
        </div>
      ) : (
        <div className="queue">
          {pending.map((s) => (
            <Review key={s.id} s={s} targets={validTargets[s.id] ?? []} territoryName={territoryName} onZoom={setZoom} act={act} />
          ))}
        </div>
      )}

      <div className="panel">
        <h3>Recently reviewed</h3>
        <table className="table">
          <tbody>
            {recent.map((s) => (
              <tr key={s.id}>
                <td>
                  <span className="swatch" style={{ background: s.team.color }} /> {s.player.name}
                </td>
                <td>{s.task.name}</td>
                <td className="muted">{s.territory?.name ?? "—"}</td>
                <td>
                  <span className={`badge badge-${s.status}`}>{s.status}</span>
                </td>
                <td className="muted">
                  {s.result ? `${s.result.total} (${s.result.dice})${s.result.captured ? " — captured" : ""}` : s.rejectReason}
                </td>
                <td className="muted">
                  {s.reviewerName ?? ""} {s.reviewedAt ? timeAgo(s.reviewedAt) : ""}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {zoom && (
        <div className="lightbox" onClick={() => setZoom(null)} role="dialog" aria-label="Screenshot">
          <img src={zoom} alt="Submitted screenshot" />
        </div>
      )}
    </div>
  );
}

function Review(props: {
  s: AdminSubmission;
  targets: string[];
  territoryName: (id: string) => string;
  onZoom: (url: string) => void;
  act: (fn: () => Promise<unknown>) => Promise<void>;
}) {
  const { s, targets } = props;
  const [target, setTarget] = useState(s.territory && targets.includes(s.territory.id) ? s.territory.id : (targets[0] ?? ""));
  const [reason, setReason] = useState("");
  const stale = !!s.territory && !targets.includes(s.territory.id);
  return (
    <div className="panel review">
      {s.screenshotUrl ? (
        <button className="shot" onClick={() => props.onZoom(s.screenshotUrl!)} aria-label="Enlarge screenshot">
          <img src={s.screenshotUrl} alt="Submitted screenshot" loading="lazy" />
        </button>
      ) : (
        <div className="shot shot-none">No screenshot</div>
      )}
      <div className="review-body">
        <div className="review-who">
          {s.player.avatar && <img className="avatar" src={s.player.avatar} alt="" />}
          <strong>{s.player.name}</strong>
          <span className="swatch" style={{ background: s.team.color }} />
          <span className="muted">{s.team.name}</span>
          <span className="muted grow-right">{timeAgo(s.createdAt)}</span>
        </div>
        <p>
          <strong>{s.task.name}</strong> <span className="muted">({s.task.damage})</span>
        </p>
        {s.note && <p className="muted">“{s.note}”</p>}
        {stale && <p className="warn">They chose {s.territory!.name}, which this team can no longer attack with this task. Pick another target.</p>}
        <div className="inline-form">
          <select value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Target">
            {targets.length === 0 && <option value="">No valid targets</option>}
            {targets.map((id) => (
              <option key={id} value={id}>
                {props.territoryName(id)}
              </option>
            ))}
          </select>
          <button className="btn btn-primary" disabled={!target} onClick={() => props.act(() => api.post(`/api/admin/submissions/${s.id}/approve`, { territoryId: target }))}>
            Approve &amp; roll
          </button>
        </div>
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            props.act(() => api.post(`/api/admin/submissions/${s.id}/reject`, { reason }));
          }}
        >
          <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason for rejecting" required maxLength={300} className="grow" />
          <button className="btn btn-danger" type="submit">
            Reject
          </button>
        </form>
      </div>
    </div>
  );
}
