import { useEffect, useState } from "react";
import { api, type PublicTask } from "../api";

// Public: what counts, where, and how hard it hits.
export function TasksView() {
  const [tasks, setTasks] = useState<PublicTask[] | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    api.get<PublicTask[]>("/api/tasks").then(setTasks, () => setTasks([]));
  }, []);
  if (!tasks) return <div className="page-msg">Loading…</div>;
  const shown = tasks.filter((t) => !q || `${t.name} ${t.group?.name ?? ""} ${t.region?.name ?? ""}`.toLowerCase().includes(q.toLowerCase()));
  const groups = new Map<string, { name: string; region: string | null; list: PublicTask[] }>();
  for (const t of shown) {
    const key = t.group?.id ?? "";
    if (!groups.has(key)) groups.set(key, { name: t.group?.name ?? "Other tasks", region: t.region?.name ?? null, list: [] });
    groups.get(key)!.list.push(t);
  }
  return (
    <div className="page">
      <h1>Tasks</h1>
      <p className="muted">
        Do one in OSRS, then claim it with <code>/submit</code> in your team's Discord channel, with a screenshot. When an admin approves it, its damage dice are
        rolled against the territory you chose. Tasks in a group with a region only damage territories in that region.
      </p>
      <input className="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search tasks, groups or regions…" aria-label="Search tasks" />
      {shown.length === 0 && <div className="panel muted">No tasks{q ? " match" : " yet"}.</div>}
      {[...groups.values()].map((g) => (
        <div key={g.name} className="panel">
          <div className="panel-head">
            <h3>{g.name}</h3>
            <span className={g.region ? "badge" : "muted"}>{g.region ? `Counts in ${g.region}` : "Counts anywhere"}</span>
          </div>
          <table className="table">
            <tbody>
              {g.list.map((t) => (
                <tr key={t.id}>
                  <td>{t.name}</td>
                  <td className="dice">{t.damage}</td>
                  <td className="muted">{t.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}
