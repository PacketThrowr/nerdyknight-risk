import type { Board, PublicTask, Team, Territory } from "./api";

// The game's targeting rules, mirrored from the server (engine.targetsFor)
// so the map can explain them: a team attacks regions linked to one it
// holds (or any region, if it holds none); a region's items count only
// against that region, and heal it for its owner; items in no region count
// anywhere.

export function neighbours(board: Board, id: string): string[] {
  const out: string[] = [];
  for (const [a, b] of board.links) {
    if (a === id) out.push(b);
    else if (b === id) out.push(a);
  }
  return out;
}

// A region is in play only if items of its own exist; the rest are "not
// needed by the gods": nobody holds or attacks them.
// An item counts in a region if its group belongs to it (a group can belong to several).
export const belongsTo = (k: PublicTask, t: { id: string }) => k.territories.some((x) => x.id === t.id);
// "A, B and C", or null for an item that counts anywhere.
export const regionNames = (k: PublicTask) => {
  const n = k.territories.map((x) => x.name);
  return n.length ? (n.length === 1 ? n[0]! : `${n.slice(0, -1).join(", ")} and ${n.at(-1)}`) : null;
};

// In play: it has health (max HP above 0) and items of its own.
export const inPlay = (tasks: PublicTask[], t: Territory) => t.maxHp > 0 && tasks.some((k) => belongsTo(k, t));

// Teams that hold nothing: they may attack any region.
export const landless = (board: Board) => board.teams.filter((x) => !board.territories.some((t) => t.ownerTeamId === x.id));

// Who can attack a territory: each team holding a neighbour (other than the owner), with those neighbours.
export function attackersOf(board: Board, t: Territory): { team: Team; from: Territory[] }[] {
  const byTeam = new Map<string, { team: Team; from: Territory[] }>();
  for (const nid of neighbours(board, t.id)) {
    const n = board.territories.find((x) => x.id === nid);
    if (!n?.ownerTeamId || n.ownerTeamId === t.ownerTeamId) continue;
    const team = board.teams.find((x) => x.id === n.ownerTeamId);
    if (!team) continue;
    const entry = byTeam.get(team.id) ?? { team, from: [] };
    entry.from.push(n);
    byTeam.set(team.id, entry);
  }
  return [...byTeam.values()].sort((a, b) => a.team.name.localeCompare(b.team.name));
}

// Tasks whose dice count against a territory (attacking it).
export const attackTasks = (tasks: PublicTask[], t: Territory) => tasks.filter((k) => !k.territories.length || belongsTo(k, t));

// Tasks its owner can use to heal it.
export const healTasks = (tasks: PublicTask[], t: Territory) => tasks.filter((k) => belongsTo(k, t));

export const ownedBy = (board: Board, teamId: string) => board.territories.filter((t) => t.ownerTeamId === teamId);

// Territories a team can attack.
export function targetsOf(board: Board, teamId: string, tasks?: PublicTask[]): Territory[] {
  const mine = new Set(ownedBy(board, teamId).map((t) => t.id));
  const needed = (t: Territory) => !tasks || inPlay(tasks, t);
  if (!mine.size) return board.territories.filter((t) => needed(t)).sort((a, b) => a.currentHp - b.currentHp || a.name.localeCompare(b.name));
  const ids = new Set<string>();
  for (const [a, b] of board.links) {
    if (mine.has(a) && !mine.has(b)) ids.add(b);
    if (mine.has(b) && !mine.has(a)) ids.add(a);
  }
  return board.territories.filter((t) => ids.has(t.id) && needed(t)).sort((a, b) => a.currentHp - b.currentHp || a.name.localeCompare(b.name));
}

// Tasks grouped for display: each group (with its region), then the ungrouped ones.
export function groupTasks(tasks: PublicTask[]): { key: string; name: string; notes: string | null; region: string | null; tasks: PublicTask[] }[] {
  const groups = new Map<string, { key: string; name: string; notes: string | null; region: string | null; tasks: PublicTask[] }>();
  for (const k of tasks) {
    const key = k.group?.id ?? "_none";
    const g = groups.get(key) ?? { key, name: k.group?.name ?? "Other tasks", notes: k.group?.notes ?? null, region: regionNames(k), tasks: [] };
    g.tasks.push(k);
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => (a.key === "_none" ? 1 : b.key === "_none" ? -1 : a.name.localeCompare(b.name)));
}
