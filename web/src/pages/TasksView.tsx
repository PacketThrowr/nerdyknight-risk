import { useEffect, useState } from "react";
import { api, type PublicTask } from "../api";

// Public: what counts, and how hard it hits.
export function TasksView() {
  const [tasks, setTasks] = useState<PublicTask[] | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    api.get<PublicTask[]>("/api/tasks").then(setTasks, () => setTasks([]));
  }, []);
  if (!tasks) return <div className="page-msg">Loading…</div>;
  const shown = tasks.filter((t) => !q || `${t.name} ${t.category ?? ""}`.toLowerCase().includes(q.toLowerCase()));
  const groups = new Map<string, PublicTask[]>();
  for (const t of shown) groups.set(t.category ?? "Other", [...(groups.get(t.category ?? "Other") ?? []), t]);
  return (
    <div className="page">
      <h1>Tasks</h1>
      <p className="muted">
        Do one in OSRS, then claim it with <code>/submit</code> in your team's Discord channel, with a screenshot. When an admin approves it, its damage dice are
        rolled against the territory you chose.
      </p>
      <input className="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search tasks…" aria-label="Search tasks" />
      {shown.length === 0 && <div className="panel muted">No tasks{q ? " match" : " yet"}.</div>}
      {[...groups.entries()].map(([cat, list]) => (
        <div key={cat} className="panel">
          <h3>{cat}</h3>
          <table className="table">
            <tbody>
              {list.map((t) => (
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
