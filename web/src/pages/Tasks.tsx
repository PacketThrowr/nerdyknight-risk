import { useCallback, useEffect, useState } from "react";
import { InfoTip } from "../components/InfoTip";
import { api, ApiError, fetchBoard, type Task, type TaskGroup, type Territory } from "../api";

// Admins: item groups (e.g. "Corrupted Gauntlet"), each belonging to any
// number of map regions: its items are what players pick from in those
// regions' Discord channels (they damage them, or heal them for their owner).
// Then the items.
export function Tasks() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [groups, setGroups] = useState<TaskGroup[]>([]);
  const [regions, setRegions] = useState<Territory[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState({ name: "", groupId: "", damage: "1d6", notes: "" });
  const [newGroup, setNewGroup] = useState({ name: "", territoryIds: [] as string[], notes: "" });
  const [filter, setFilter] = useState<string>("all");

  const reload = useCallback(async () => {
    const [t, g, b] = await Promise.all([api.get<Task[]>("/api/admin/tasks"), api.get<TaskGroup[]>("/api/admin/task-groups"), fetchBoard()]);
    setTasks(t);
    setGroups(g);
    setRegions(b.territories);
  }, []);
  useEffect(() => {
    reload().catch((e) => setError(String(e.message ?? e)));
  }, [reload]);

  const act = async (fn: () => Promise<unknown>) => {
    setError(null);
    try {
      await fn();
      await reload();
      return true;
    } catch (e) {
      setError(e instanceof ApiError ? e.message : String(e));
      return false;
    }
  };

  const count = (groupId: string | null) => tasks.filter((t) => t.groupId === groupId).length;
  const shown = filter === "all" ? tasks : tasks.filter((t) => (filter === "none" ? !t.groupId : t.groupId === filter));

  return (
    <div className="page">
      <h1>Manage tasks</h1>
      <p className="hint">
        Damage is dice: <code>1d6</code>, <code>2d4+1</code>, <code>3d8-2</code>, keep highest <code>2d3kh1</code> (two d3s, the higher counts: advantage),
        keep lowest <code>2d3kl1</code> (disadvantage), or several added or taken away: <code>1d8+1d4-1</code>, <code>19-10d2</code> (19 less ten d2s); or a fixed number. Up to 20 dice and 6 parts. A group can belong to any number of map regions: players pick its
        items in each of those regions' Discord channels, where they damage that region (or heal it, for the team that holds it). Items in no region can be claimed in
        any region a team can attack, but never heal. A form shows at most 25 items.
      </p>
      {error && <div className="notice">{error}</div>}

      <div className="panel">
        <h3>Task groups</h3>
        {groups.length === 0 ? (
          <p className="muted">No groups yet. Make one for each boss or activity, e.g. "Corrupted Gauntlet".</p>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Group</th>
                <th>Map regions</th>
                <th>Note</th>
                <th>Tasks</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {groups.map((g) => (
                <tr key={g.id}>
                  <td>
                    <input
                      defaultValue={g.name}
                      key={g.name}
                      maxLength={80}
                      onBlur={(e) => e.target.value.trim() && e.target.value !== g.name && act(() => api.patch(`/api/admin/task-groups/${g.id}`, { name: e.target.value }))}
                      aria-label={`${g.name} name`}
                    />
                  </td>
                  <td>
<RegionPicker
                      label={g.name}
                      regions={regions}
                      value={g.territories.map((x) => x.id)}
                      onChange={(ids) => act(() => api.patch(`/api/admin/task-groups/${g.id}`, { territoryIds: ids }))}
                    />
                  </td>
                  <td>
                    <input
                      defaultValue={g.notes ?? ""}
                      key={g.notes ?? ""}
                      maxLength={500}
                      placeholder="Optional, shown as ⓘ"
                      onBlur={(e) => e.target.value.trim() !== (g.notes ?? "") && act(() => api.patch(`/api/admin/task-groups/${g.id}`, { notes: e.target.value.trim() || null }))}
                      aria-label={`${g.name} note`}
                    />
                  </td>
                  <td className="muted">{count(g.id)}</td>
                  <td>
                    <button
                      className="btn-icon"
                      onClick={() => confirm(`Delete group ${g.name}? Its ${count(g.id)} tasks stay, ungrouped (any region).`) && act(() => api.del(`/api/admin/task-groups/${g.id}`))}
                      aria-label={`Delete ${g.name}`}
                    >
                      ×
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <form
          className="inline-form"
          onSubmit={async (e) => {
            e.preventDefault();
            if (await act(() => api.post("/api/admin/task-groups", { name: newGroup.name, territoryIds: newGroup.territoryIds, notes: newGroup.notes.trim() || null })))
              setNewGroup({ name: "", territoryIds: [], notes: "" });
          }}
        >
          <input value={newGroup.name} onChange={(e) => setNewGroup({ ...newGroup, name: e.target.value })} placeholder="New group (e.g. Corrupted Gauntlet)" required maxLength={80} className="grow" />
<RegionPicker label="New group" regions={regions} value={newGroup.territoryIds} onChange={(ids) => setNewGroup({ ...newGroup, territoryIds: ids })} />
          <input value={newGroup.notes} onChange={(e) => setNewGroup({ ...newGroup, notes: e.target.value })} placeholder="Note (optional, shown as ⓘ)" maxLength={500} className="grow" aria-label="New group note" />
          <button className="btn btn-ghost" type="submit">
            Add group
          </button>
        </form>
        {regions.length === 0 && <p className="hint">Map regions are drawn in the Map builder.</p>}
      </div>

      <form
        className="panel inline-form wrap"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await act(() => api.post("/api/admin/tasks", { name: draft.name, damage: draft.damage, groupId: draft.groupId || null, notes: draft.notes.trim() || null })))
            setDraft({ ...draft, name: "", notes: "" });
        }}
      >
        <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Task (e.g. Enhanced weapon seed)" required maxLength={120} className="grow" />
        <select value={draft.groupId} onChange={(e) => setDraft({ ...draft, groupId: e.target.value })} aria-label="Group">
          <option value="">No group</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
        <input value={draft.damage} onChange={(e) => setDraft({ ...draft, damage: e.target.value })} placeholder="Damage" required maxLength={20} className="narrow" />
        <input value={draft.notes} onChange={(e) => setDraft({ ...draft, notes: e.target.value })} placeholder="Note (optional, shown as ⓘ)" maxLength={500} className="grow" aria-label="Note" />
        <button className="btn btn-primary" type="submit">
          Add task
        </button>
      </form>

      <div className="panel">
        <div className="panel-head">
          <h3>Tasks</h3>
          <select value={filter} onChange={(e) => setFilter(e.target.value)} aria-label="Show group">
            <option value="all">All groups</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {g.name}
              </option>
            ))}
            <option value="none">No group</option>
          </select>
        </div>
        <table className="table">
          <thead>
            <tr>
              <th>Task</th>
              <th>Group</th>
              <th>Damage</th>
              <th>Note (shown as ⓘ)</th>
              <th>Active</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map((t) => (
              <TaskRow key={t.id} task={t} groups={groups} act={act} />
            ))}
            {shown.length === 0 && (
              <tr>
                <td colSpan={5} className="muted">
                  No tasks{filter !== "all" ? " in this group" : " yet"}.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function TaskRow({ task, groups, act }: { task: Task; groups: TaskGroup[]; act: (fn: () => Promise<unknown>) => Promise<boolean> }) {
  const [damage, setDamage] = useState(task.damage);
  useEffect(() => setDamage(task.damage), [task.damage]);
  const where = groups.find((g) => g.id === task.groupId)?.territories ?? [];
  const region = where.length > 3 ? `${where.length} regions` : where.map((x) => x.name).join(", ");
  return (
    <tr className={task.isActive ? "" : "row-off"}>
      <td>
        {task.name} <InfoTip text={task.notes} />
      </td>
      <td>
        <select value={task.groupId ?? ""} onChange={(e) => act(() => api.patch(`/api/admin/tasks/${task.id}`, { groupId: e.target.value || null }))} aria-label={`${task.name} group`}>
          <option value="">No group</option>
          {groups.map((g) => (
            <option key={g.id} value={g.id}>
              {g.name}
            </option>
          ))}
        </select>
        {region && <span className="muted"> → {region}</span>}
      </td>
      <td>
        <input
          className="narrow"
          value={damage}
          onChange={(e) => setDamage(e.target.value)}
          onBlur={() => damage !== task.damage && act(() => api.patch(`/api/admin/tasks/${task.id}`, { damage })).then((ok) => ok || setDamage(task.damage))}
          aria-label={`${task.name} damage`}
        />
      </td>
      <td>
        <input
          defaultValue={task.notes ?? ""}
          key={task.notes ?? ""}
          maxLength={500}
          placeholder="None"
          onBlur={(e) => e.target.value.trim() !== (task.notes ?? "") && act(() => api.patch(`/api/admin/tasks/${task.id}`, { notes: e.target.value.trim() || null }))}
          aria-label={`${task.name} note`}
        />
      </td>
      <td>
        <input type="checkbox" checked={task.isActive} onChange={(e) => act(() => api.patch(`/api/admin/tasks/${task.id}`, { isActive: e.target.checked }))} aria-label={`${task.name} active`} />
      </td>
      <td>
        <button className="btn-icon" onClick={() => confirm(`Delete ${task.name}?`) && act(() => api.del(`/api/admin/tasks/${task.id}`))} aria-label={`Delete ${task.name}`}>
          ×
        </button>
      </td>
    </tr>
  );
}

// A group's regions: chips (× removes one) and a picker to add another.
// None: its items count against any region (attack only).
function RegionPicker({ label, regions, value, onChange }: { label: string; regions: Territory[]; value: string[]; onChange: (ids: string[]) => void }) {
  const chosen = value.map((id) => regions.find((r) => r.id === id)).filter((r): r is Territory => !!r);
  const left = regions.filter((r) => !value.includes(r.id)).sort((a, b) => a.name.localeCompare(b.name));
  return (
    <div className="region-picker">
      {chosen.length ? (
        <ul className="chips">
          {chosen.map((r) => (
            <li key={r.id}>
              {r.name}
              <button type="button" className="chip-x" onClick={() => onChange(value.filter((id) => id !== r.id))} aria-label={`Remove ${r.name} from ${label}`}>
                ×
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <span className="muted small">Any region</span>
      )}
      {left.length > 0 && (
        <select value="" onChange={(e) => e.target.value && onChange([...value, e.target.value])} aria-label={`${label}: add region`}>
          <option value="">+ Add region…</option>
          {left.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      )}
    </div>
  );
}
