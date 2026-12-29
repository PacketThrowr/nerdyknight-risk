// Dealing the map's regions out to the teams at the start, like a Risk board:
// every region goes to a team, as evenly as possible, and each team gets at
// least `minConnected` regions that touch each other (one connected group);
// the rest are spread at random.

export class DealError extends Error {}

export function dealRegions(opts: {
  regionIds: string[];
  links: [string, string][];
  teamIds: string[];
  minConnected: number;
  rng?: () => number;
  attempts?: number;
}): Map<string, string[]> {
  const { regionIds, teamIds, minConnected } = opts;
  const rng = opts.rng ?? Math.random;
  if (!teamIds.length) throw new DealError("Make some teams first.");
  if (!regionIds.length) throw new DealError("The map has no regions yet.");
  if (minConnected * teamIds.length > regionIds.length)
    throw new DealError(
      `${teamIds.length} teams × ${minConnected} touching regions needs ${minConnected * teamIds.length} regions; the map has ${regionIds.length}. Lower the minimum or add regions.`,
    );
  const known = new Set(regionIds);
  const next = new Map(regionIds.map((id) => [id, [] as string[]]));
  for (const [a, b] of opts.links) {
    if (!known.has(a) || !known.has(b)) continue;
    next.get(a)!.push(b);
    next.get(b)!.push(a);
  }
  const pick = <T>(xs: T[]) => xs[Math.floor(rng() * xs.length)]!;
  const shuffle = <T>(xs: T[]) => {
    const a = [...xs];
    for (let i = a.length - 1; i > 0; i--) {
      const j = Math.floor(rng() * (i + 1));
      [a[i], a[j]] = [a[j]!, a[i]!];
    }
    return a;
  };

  // Each try: give every team (in random order) a connected group grown from
  // a random free region, one random free neighbour at a time.
  for (let attempt = 0; attempt < (opts.attempts ?? 400); attempt++) {
    const owner = new Map<string, string>();
    const groups = new Map<string, string[]>();
    let ok = true;
    for (const team of shuffle(teamIds)) {
      const free = regionIds.filter((id) => !owner.has(id));
      // Prefer seeds with room to grow.
      const seeds = free.filter((id) => next.get(id)!.some((n) => !owner.has(n)) || minConnected === 1);
      if (!seeds.length) {
        ok = false;
        break;
      }
      const group = [pick(seeds)];
      owner.set(group[0]!, team);
      while (group.length < minConnected) {
        const frontier = [...new Set(group.flatMap((id) => next.get(id)!.filter((n) => !owner.has(n))))];
        if (!frontier.length) break;
        const g = pick(frontier);
        owner.set(g, team);
        group.push(g);
      }
      if (group.length < minConnected) {
        ok = false;
        break;
      }
      groups.set(team, group);
    }
    if (!ok) continue;
    // The rest, at random, topping up whoever has fewest (counts differ by at most one).
    const rest = shuffle(regionIds.filter((id) => !owner.has(id)));
    const counts = new Map(teamIds.map((t) => [t, groups.get(t)!.length]));
    for (const id of rest) {
      const fewest = Math.min(...counts.values());
      const team = pick(teamIds.filter((t) => counts.get(t) === fewest));
      owner.set(id, team);
      counts.set(team, counts.get(team)! + 1);
    }
    const out = new Map(teamIds.map((t) => [t, [] as string[]]));
    for (const [id, team] of owner) out.get(team)!.push(id);
    return out;
  }
  throw new DealError(
    `Couldn't give every team ${minConnected} regions that touch each other: the map's links don't allow it. Lower the minimum, or link more regions in the Map builder.`,
  );
}

// The biggest group of a team's regions that touch each other.
export function largestGroup(ids: string[], links: [string, string][]) {
  const mine = new Set(ids);
  const next = new Map(ids.map((id) => [id, [] as string[]]));
  for (const [a, b] of links)
    if (mine.has(a) && mine.has(b)) {
      next.get(a)!.push(b);
      next.get(b)!.push(a);
    }
  const seen = new Set<string>();
  let best = 0;
  for (const id of ids) {
    if (seen.has(id)) continue;
    let size = 0;
    const stack = [id];
    seen.add(id);
    while (stack.length) {
      const x = stack.pop()!;
      size++;
      for (const n of next.get(x)!) if (!seen.has(n)) (seen.add(n), stack.push(n));
    }
    best = Math.max(best, size);
  }
  return best;
}
