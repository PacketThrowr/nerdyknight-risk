import { useEffect, useState } from "react";
import { api, type PublicTask } from "../api";
import { InfoTip } from "../components/InfoTip";
import { regionNames } from "../rules";

// Public: what counts, where, and how hard it hits.
export function TasksView() {
  const [tasks, setTasks] = useState<PublicTask[] | null>(null);
  const [q, setQ] = useState("");
  useEffect(() => {
    api.get<PublicTask[]>("/api/tasks").then(setTasks, () => setTasks([]));
  }, []);
  if (!tasks) return <div className="page-msg">Loading…</div>;
  const shown = tasks.filter((t) => !q || `${t.name} ${t.group?.name ?? ""} ${t.territories.map((x) => x.name).join(" ")}`.toLowerCase().includes(q.toLowerCase()));
  const groups = new Map<string, { name: string; notes: string | null; region: string | null; list: PublicTask[] }>();
  for (const t of shown) {
    const key = t.group?.id ?? "";
    if (!groups.has(key)) groups.set(key, { name: t.group?.name ?? "Other items", notes: t.group?.notes ?? null, region: regionNames(t), list: [] });
    groups.get(key)!.list.push(t);
  }
  return (
    <div className="page">
      <h1>Tasks</h1>
      <p className="muted">
        Get one in OSRS, then claim it with <code>/submit</code> in that region's Discord channel: pick the item and attach a screenshot. When staff approve it,
        its dice are rolled against the region, or heal it if your team holds it. Items that belong to no region count against any region your team can attack.
      </p>
      <input className="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search tasks, groups or regions…" aria-label="Search tasks" />
      {shown.length === 0 && <div className="panel muted">No tasks{q ? " match" : " yet"}.</div>}
      {[...groups.values()].map((g) => (
        <div key={g.name} className="panel">
          <div className="panel-head">
            <h3>
              {g.name} <InfoTip text={g.notes} />
            </h3>
            <span className={g.region ? "badge" : "muted"}>{g.region ? `Belongs to ${g.region}` : "Any region"}</span>
          </div>
          <table className="table">
            <tbody>
              {g.list.map((t) => (
                <tr key={t.id}>
                  <td>
                    {t.name} <InfoTip text={t.notes} />
                  </td>
                  <td className="dice">{t.damage}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
    </div>
  );
}
