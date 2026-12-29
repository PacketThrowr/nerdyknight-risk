import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type AdminSubmission } from "../api";
import { GodIcon } from "../gods";
import { timeAgo, useLive } from "../live";

// Admins: every roll from Discord is already on the board. Check the
// screenshot, then confirm it, or deny it (which undoes the HP and points).
export function Submissions() {
  const [rows, setRows] = useState<AdminSubmission[]>([]);
  const [show, setShow] = useState<"applied" | "all">("applied");
  const [error, setError] = useState<string | null>(null);
  const [zoom, setZoom] = useState<string | null>(null);
  const [denying, setDenying] = useState<string | null>(null);
  const [reason, setReason] = useState("");

  const reload = useCallback(async () => {
    const r = await api.get<{ submissions: AdminSubmission[] }>(`/api/admin/submissions?status=${show}`);
    setRows(r.submissions);
  }, [show]);
  useEffect(() => {
    reload().catch((e) => setError(String(e.message ?? e)));
  }, [reload]);
  useLive({ onBoard: () => void reload().catch(() => {}) });

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      setDenying(null);
      setReason("");
      await reload();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
    }
  };
  const waiting = rows.filter((s) => s.status === "applied").length;

  return (
    <div className="page page-wide">
      <h1>Submissions</h1>
      <p className="muted">
        Rolls from Discord go on the board straight away. Confirm the ones whose screenshot checks out; denying one undoes its damage or healing (and a
        capture) and takes back its points.
      </p>
      {error && <div className="notice">{error}</div>}
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={show === "applied"} className={show === "applied" ? "active" : ""} onClick={() => setShow("applied")}>
          To confirm{show === "applied" ? ` (${waiting})` : ""}
        </button>
        <button role="tab" aria-selected={show === "all"} className={show === "all" ? "active" : ""} onClick={() => setShow("all")}>
          All
        </button>
      </div>
      {rows.length === 0 ? (
        <div className="panel">
          <p className="muted">{show === "applied" ? "Nothing to confirm. New rolls appear here as they come in." : "No submissions yet."}</p>
        </div>
      ) : (
        <div className="panel table-wrap">
          <table className="table subs">
            <thead>
              <tr>
                <th>Screenshot</th>
                <th>Discord user</th>
                <th>Team</th>
                <th>Territory</th>
                <th>Item / task</th>
                <th>Roll</th>
                <th>HP</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {rows.map((s) => {
                const r = s.result;
                return (
                  <tr key={s.id} className={`sub-${s.status}`}>
                    <td>
                      {s.screenshotUrl ? (
                        <button className="thumb" onClick={() => setZoom(s.screenshotUrl)} aria-label={`Screenshot from ${s.player.name}`}>
                          <img src={s.screenshotUrl} alt="" loading="lazy" />
                        </button>
                      ) : (
                        <span className="muted">none</span>
                      )}
                    </td>
                    <td>
                      <div className="who">
                        {s.player.avatar && <img className="avatar" src={s.player.avatar} alt="" />}
                        <div>
                          <strong>{s.player.name}</strong>
                          <div className="muted small">@{s.player.username}</div>
                        </div>
                      </div>
                      <div className="muted small">{timeAgo(s.createdAt)}</div>
                    </td>
                    <td>
                      <span className="team-chip" style={{ borderColor: s.team.color }}>
                        <GodIcon god={s.team.god} size={18} /> {s.team.name}
                      </span>
                    </td>
                    <td>{s.territory?.name ?? "—"}</td>
                    <td>
                      {s.task.name}
                      {s.note && <div className="muted small">“{s.note}”</div>}
                    </td>
                    <td>
                      {r ? (
                        <>
                          <span className="mono">{r.dice}</span> → <strong>{r.total}</strong>
                          <div className="muted small">{r.rolls.length ? `rolled ${r.rolls.join(", ")}` : "flat"}</div>
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>
                      {r ? (
                        <>
                          <span className={r.kind === "heal" ? "good" : "bad"}>
                            {r.kind === "heal" ? `+${r.amount}` : `−${r.amount}`}
                          </span>{" "}
                          <span className="muted">
                            {r.hpBefore} → {r.captured ? 0 : r.hpAfter}
                          </span>
                          {r.captured && <div className="badge badge-bad">captured · now {r.hpAfter} HP</div>}
                          {r.kind === "heal" && <div className="muted small">heal</div>}
                        </>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td>
                      <span className={`badge badge-${s.status}`}>{s.status === "applied" ? "to confirm" : s.status}</span>
                      {s.status === "rejected" && s.rejectReason && <div className="muted small">{s.rejectReason}</div>}
                      {s.revertNote && <div className="warn small">{s.revertNote}</div>}
                      {s.reviewedAt && (
                        <div className="muted small">
                          {s.reviewerName ?? ""} {timeAgo(s.reviewedAt)}
                        </div>
                      )}
                    </td>
                    <td className="row-actions">
                      {s.status === "applied" &&
                        (denying === s.id ? (
                          <form
                            className="inline-form"
                            onSubmit={(e) => {
                              e.preventDefault();
                              void act(() => api.post(`/api/admin/submissions/${s.id}/reject`, { reason }));
                            }}
                          >
                            <input autoFocus value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Why? (sent to the team)" required maxLength={300} />
                            <button className="btn btn-danger" type="submit">
                              Deny &amp; undo
                            </button>
                            <button className="btn" type="button" onClick={() => setDenying(null)}>
                              Cancel
                            </button>
                          </form>
                        ) : (
                          <>
                            <button className="btn btn-primary" onClick={() => void act(() => api.post(`/api/admin/submissions/${s.id}/confirm`, {}))}>
                              Confirm
                            </button>
                            <button
                              className="btn btn-danger"
                              onClick={() => {
                                setDenying(s.id);
                                setReason("");
                              }}
                            >
                              Deny
                            </button>
                          </>
                        ))}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {zoom && (
        <div className="lightbox" onClick={() => setZoom(null)} role="dialog" aria-label="Screenshot">
          <img src={zoom} alt="Submitted screenshot" />
        </div>
      )}
    </div>
  );
}
