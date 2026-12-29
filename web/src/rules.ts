import type { Board, PublicTask, Team, Territory } from "./api";

// The game's targeting rules, mirrored from the server (engine.targetsFor)
// so the map can explain them: a team attacks territories linked to one it
// holds; a region's tasks count only in that region; anywhere-tasks count
// everywhere; a region's tasks heal the team's own land in that region.

export function neighbours(board: Board, id: string): string[] {
  const out: string[] = [];
  for (const [a, b] of board.links) {
    if (a === id) out.push(b);
    else if (b === id) out.push(a);
  }
  return out;
}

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
export const attackTasks = (tasks: PublicTask[], t: Territory) => tasks.filter((k) => !k.region || k.region.id === t.regionId);

// Tasks its owner can use to heal it.
export const healTasks = (tasks: PublicTask[], t: Territory) => (t.regionId ? tasks.filter((k) => k.region?.id === t.regionId) : []);

export const ownedBy = (board: Board, teamId: string) => board.territories.filter((t) => t.ownerTeamId === teamId);

// Territories a team can attack.
export function targetsOf(board: Board, teamId: string): Territory[] {
  const mine = new Set(ownedBy(board, teamId).map((t) => t.id));
  const ids = new Set<string>();
  for (const [a, b] of board.links) {
    if (mine.has(a) && !mine.has(b)) ids.add(b);
    if (mine.has(b) && !mine.has(a)) ids.add(a);
  }
  return board.territories.filter((t) => ids.has(t.id)).sort((a, b) => a.currentHp - b.currentHp || a.name.localeCompare(b.name));
}

// Tasks grouped for display: each group (with its region), then the ungrouped ones.
export function groupTasks(tasks: PublicTask[]): { key: string; name: string; region: string | null; tasks: PublicTask[] }[] {
  const groups = new Map<string, { key: string; name: string; region: string | null; tasks: PublicTask[] }>();
  for (const k of tasks) {
    const key = k.group?.id ?? "_none";
    const g = groups.get(key) ?? { key, name: k.group?.name ?? "Other tasks", region: k.region?.name ?? null, tasks: [] };
    g.tasks.push(k);
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => (a.key === "_none" ? 1 : b.key === "_none" ? -1 : a.name.localeCompare(b.name)));
}
