import { useCallback, useEffect, useState } from "react";
import { api, ApiError, type Task } from "../api";

const EMPTY = { name: "", category: "", damage: "1d6", notes: "" };

// What players can do in OSRS for damage, and how much damage each deals.
export function Tasks() {
  const [tasks, setTasks] = useState<Task[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [draft, setDraft] = useState(EMPTY);

  const reload = useCallback(async () => setTasks(await api.get<Task[]>("/api/admin/tasks")), []);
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

  return (
    <div className="page">
      <h1>Tasks</h1>
      <p className="hint">
        Damage is dice: <code>1d6</code>, <code>2d4+1</code>, <code>3d8-2</code>, or a fixed number. When an admin approves a submission, the task's dice are rolled against
        the territory being attacked.
      </p>
      {error && <div className="notice">{error}</div>}
      <form
        className="panel inline-form wrap"
        onSubmit={async (e) => {
          e.preventDefault();
          if (await act(() => api.post("/api/admin/tasks", { ...draft, category: draft.category || null, notes: draft.notes || null }))) setDraft(EMPTY);
        }}
      >
        <input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} placeholder="Task (e.g. Abyssal whip drop)" required maxLength={120} className="grow" />
        <input value={draft.category} onChange={(e) => setDraft({ ...draft, category: e.target.value })} placeholder="Category" maxLength={60} />
        <input value={draft.damage} onChange={(e) => setDraft({ ...draft, damage: e.target.value })} placeholder="Damage" required maxLength={20} className="narrow" />
        <button className="btn btn-primary" type="submit">
          Add task
        </button>
      </form>
      <table className="table panel">
        <thead>
          <tr>
            <th>Task</th>
            <th>Category</th>
            <th>Damage</th>
            <th>Active</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {tasks.map((t) => (
            <TaskRow key={t.id} task={t} act={act} />
          ))}
          {tasks.length === 0 && (
            <tr>
              <td colSpan={5} className="muted">
                No tasks yet.
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}

function TaskRow({ task, act }: { task: Task; act: (fn: () => Promise<unknown>) => Promise<boolean> }) {
  const [damage, setDamage] = useState(task.damage);
  useEffect(() => setDamage(task.damage), [task.damage]);
  return (
    <tr className={task.isActive ? "" : "row-off"}>
      <td>{task.name}</td>
      <td className="muted">{task.category}</td>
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
