import { and, asc, eq, isNotNull, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { events, maps, points, submissions, taskGroupTerritories, tasks, teams, territories, territoryLinks, users, type SubmissionResult } from "../db/schema.js";
import { formatDice, parseDice, roll } from "./dice.js";
import { dealRegions, DealError, largestGroup } from "./deal.js";
import { getClock, getSettings, putClock, putSettings, type GameSettings } from "./settings.js";
import type { LiveBus } from "./bus.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
export type DbOrTx = Db | Tx;

export class GameError extends Error {
  constructor(message: string, readonly status = 409) {
    super(message);
  }
}

export type NewEvent = Omit<typeof events.$inferInsert, "id" | "createdAt">;

// Writes events inside the transaction; returns them for publishing after commit.
async function addEvents(tx: DbOrTx, list: NewEvent[]) {
  return list.length ? tx.insert(events).values(list).returning() : [];
}

export function publish(bus: LiveBus | undefined, written: (typeof events.$inferSelect)[]) {
  if (!bus) return;
  for (const event of written) bus.publish({ kind: "event", event });
  bus.publish({ kind: "board" });
}

// ------------------------------------------------------------------ targets

// The map regions (territories) a task's items belong to, through its group;
// none means anywhere.
export async function taskTerritories(db: DbOrTx, taskId: string): Promise<{ id: string; name: string }[]> {
  return db
    .select({ id: territories.id, name: territories.name })
    .from(tasks)
    .innerJoin(taskGroupTerritories, eq(taskGroupTerritories.groupId, tasks.groupId))
    .innerJoin(territories, eq(territories.id, taskGroupTerritories.territoryId))
    .where(eq(tasks.id, taskId))
    .orderBy(asc(territories.name));
}

// "A", "A or B", "A, B or C", "A, B, C or 4 more".
export function regionList(names: string[]) {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length > 4) return `${names.slice(0, 3).join(", ")} or ${names.length - 3} more`;
  return `${names.slice(0, -1).join(", ")} or ${names.at(-1)}`;
}

// How many territories a team holds on the active map.
export async function heldCount(db: DbOrTx, teamId: string) {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(territories)
    .innerJoin(maps, and(eq(maps.id, territories.mapId), eq(maps.isActive, true)))
    .where(eq(territories.ownerTeamId, teamId));
  return row?.n ?? 0;
}

// What a team can do with a task:
// - attack: territories on the active map that aren't its own and are linked
//   to one it holds. A team that holds nothing may attack anywhere (to get
//   back into the game). A region's items only count against that region.
// - heal: its own territory, with that region's items.
// A region is in play only if at least one active item belongs to it.
// Regions with none are "not needed by the gods": nobody can be dealt them,
// be given them, or attack them.
// In play: it has health (max HP above 0) and at least one active item of its own.
const IN_PLAY = (t: string) =>
  sql.raw(`(${t}.max_hp > 0 and exists (select 1 from tasks k join task_group_territories gt on gt.group_id = k.group_id where gt.territory_id = ${t}.id and k.is_active))`);
export const NOT_NEEDED = (t: { name: string; maxHp: number }) =>
  `The gods have no need of ${t.name}: ${t.maxHp === 0 ? "it has no health" : "no items belong to it"}, so no team can hold or attack it.`;

export async function inPlayIds(db: DbOrTx, territoryIds: string[]): Promise<Set<string>> {
  if (!territoryIds.length) return new Set();
  const rows = await db.execute<{ id: string }>(sql`
    select t.id from ${territories} t where t.id in (${sql.join(territoryIds.map((id) => sql`${id}`), sql`, `)}) and ${IN_PLAY("t")}
  `);
  return new Set(rows.map((r) => r.id));
}

export async function targetsFor(db: DbOrTx, teamId: string, taskId?: string): Promise<{ attack: string[]; heal: string[] }> {
  const homes = taskId ? (await taskTerritories(db, taskId)).map((h) => h.id) : [];
  // A region's items count only in their regions.
  const onlyHomes = homes.length ? sql`and t.id in (${sql.join(homes.map((id) => sql`${id}`), sql`, `)})` : sql``;
  const anywhere = (await heldCount(db, teamId)) === 0;
  const attack = anywhere
    ? await db.execute<{ id: string }>(sql`
        select t.id from ${territories} t
        join ${maps} m on m.id = t.map_id and m.is_active
        where t.owner_team_id is distinct from ${teamId}
          and ${IN_PLAY("t")}
          ${onlyHomes}
      `)
    : await db.execute<{ id: string }>(sql`
        select distinct t.id
        from ${territories} t
        join ${maps} m on m.id = t.map_id and m.is_active
        join ${territoryLinks} l on l.a_id = t.id or l.b_id = t.id
        join ${territories} mine on mine.id = case when l.a_id = t.id then l.b_id else l.a_id end
        where mine.owner_team_id = ${teamId}
          and t.owner_team_id is distinct from ${teamId}
          and ${IN_PLAY("t")}
          ${onlyHomes}
      `);
  const heal = homes.length
    ? await db.execute<{ id: string }>(sql`
        select t.id from ${territories} t
        join ${maps} m on m.id = t.map_id and m.is_active
        where t.owner_team_id = ${teamId} ${onlyHomes}
      `)
    : [];
  return { attack: attack.map((r) => r.id), heal: heal.map((r) => r.id) };
}

// Everything a team may target with a task (attack or heal).
export async function validTargetIds(db: DbOrTx, teamId: string, taskId?: string): Promise<string[]> {
  const t = await targetsFor(db, teamId, taskId);
  return [...t.attack, ...t.heal];
}

// Why a team can't use a task on a region, in words (null = it can).
export async function targetProblem(db: DbOrTx, teamId: string, taskId: string, target: { id: string; name: string; maxHp: number; ownerTeamId: string | null }) {
  const homes = await taskTerritories(db, taskId);
  const isHome = homes.some((h) => h.id === target.id);
  if (target.ownerTeamId === teamId) {
    if (!isHome) return `${target.name} already belongs to your team. Only ${target.name}'s own items heal it.`;
    return null;
  }
  if (homes.length && !isHome) return `That item belongs to ${regionList(homes.map((h) => h.name))}, so it only counts there.`;
  if (!(await inPlayIds(db, [target.id])).has(target.id)) return NOT_NEEDED(target);
  if (!(await validTargetIds(db, teamId, taskId)).includes(target.id)) return `${target.name} isn't next to any region your team holds.`;
  return null;
}

export function hpAfterCapture(rule: GameSettings["capture"]["hpAfterCapture"], t: { baseHp: number; maxHp: number }) {
  if (rule === "max") return t.maxHp;
  if (rule === "base") return t.baseHp;
  return Math.max(1, Math.ceil(t.baseHp / 2));
}

// ------------------------------------------------------ applying a submission

// Approving a claim rolls its dice and applies them: damage (capture at 0
// HP) or, on the team's own region, healing up to max HP. Runs inside the
// caller's transaction, with the submission and territory rows locked.
export async function applySubmission(tx: Tx, opts: { submissionId: string; reviewerId: string; rng?: () => number; settings: GameSettings }) {
  const [sub] = await tx.select().from(submissions).where(eq(submissions.id, opts.submissionId)).for("update");
  if (!sub) throw new GameError("No such submission.", 404);
  if (sub.status !== "pending") throw new GameError(`That claim was already ${sub.status}.`);
  if (!sub.territoryId) throw new GameError("Pick a territory.");
  const [target] = await tx.select().from(territories).where(eq(territories.id, sub.territoryId)).for("update");
  if (!target) throw new GameError("That territory no longer exists.");
  const problem = await targetProblem(tx, sub.teamId, sub.taskId, target);
  if (problem) throw new GameError(problem);
  const [task] = await tx.select().from(tasks).where(eq(tasks.id, sub.taskId));
  const dice = task && parseDice(task.damage);
  if (!task || !dice) throw new GameError("The task's damage dice are invalid.");
  const [team] = await tx.select().from(teams).where(eq(teams.id, sub.teamId));
  const [player] = await tx.select().from(users).where(eq(users.id, sub.userId));

  const { rolls, dropped, total } = roll(dice, opts.rng);
  const kind: "attack" | "heal" = target.ownerTeamId === sub.teamId ? "heal" : "attack";
  const hpBefore = target.currentHp;
  let amount: number, hpAfter: number, captured = false;
  if (kind === "heal") {
    hpAfter = Math.min(target.maxHp, hpBefore + total);
    amount = hpAfter - hpBefore;
  } else {
    amount = Math.min(total, hpBefore);
    hpAfter = hpBefore - amount;
    captured = hpAfter === 0;
    if (captured) hpAfter = hpAfterCapture(opts.settings.capture.hpAfterCapture, target);
  }
  await tx
    .update(territories)
    .set(captured ? { ownerTeamId: sub.teamId, currentHp: hpAfter, capturedAt: new Date(), updatedAt: new Date() } : { currentHp: hpAfter, updatedAt: new Date() })
    .where(eq(territories.id, target.id));

  const result: SubmissionResult = {
    dice: formatDice(dice),
    rolls,
    ...(dropped.length ? { dropped } : {}),
    total,
    territoryId: target.id,
    kind,
    amount,
    hpBefore,
    hpAfter,
    captured,
    previousOwnerTeamId: target.ownerTeamId,
    previousCapturedAt: target.capturedAt ? target.capturedAt.toISOString() : null,
  };
  await tx.update(submissions).set({ status: "approved", result, reviewedBy: opts.reviewerId, reviewedAt: new Date() }).where(eq(submissions.id, sub.id));

  const ledger: (typeof points.$inferInsert)[] = [];
  if (kind === "attack" && opts.settings.points.perDamage > 0 && amount > 0)
    ledger.push({ teamId: sub.teamId, amount: amount * opts.settings.points.perDamage, reason: "damage", territoryId: target.id, submissionId: sub.id });
  if (captured && opts.settings.points.perCapture > 0)
    ledger.push({ teamId: sub.teamId, amount: opts.settings.points.perCapture, reason: "capture", territoryId: target.id, submissionId: sub.id });
  if (ledger.length) await tx.insert(points).values(ledger);

  const names = { team: team?.name, player: player?.displayName ?? player?.username, task: task.name, territory: target.name };
  const base = { actorUserId: sub.userId, teamId: sub.teamId, territoryId: target.id, submissionId: sub.id };
  const list: NewEvent[] = [
    kind === "heal"
      ? { ...base, type: "heal", data: { ...names, dice: result.dice, rolls, dropped, total, healed: amount, hpBefore, hpAfter, maxHp: target.maxHp } }
      : { ...base, type: "attack", data: { ...names, dice: result.dice, rolls, dropped, total, dealt: amount, hpBefore, hpAfter: captured ? 0 : hpAfter, maxHp: target.maxHp } },
  ];
  let previousOwner: { name: string; color: string; god: string; discordChannelId: string | null } | undefined;
  if (captured) {
    [previousOwner] = target.ownerTeamId ? await tx.select().from(teams).where(eq(teams.id, target.ownerTeamId)) : [];
    list.push({ ...base, type: "capture", data: { ...names, from: previousOwner?.name ?? null, hp: hpAfter } });
  }
  const written = await addEvents(tx, list);
  return { result, written, task, team: team!, target: { ...target, currentHp: hpAfter }, player: player!, previousOwner };
}

// ------------------------------------------------------------ admin review

export async function approveSubmission(db: Db, opts: { submissionId: string; reviewerId: string; rng?: () => number; bus?: LiveBus }) {
  const settings = await getSettings(db);
  const out = await db.transaction((tx) => applySubmission(tx, { ...opts, settings }));
  publish(opts.bus, out.written);
  return out;
}

// Denying a pending claim just closes it. Undoing an approved one reverses
// it: damage given back, healing taken away, a capture handed back (if the
// territory hasn't changed hands since), and its points removed.
export async function rejectSubmission(db: Db, opts: { submissionId: string; reviewerId: string; reason: string; bus?: LiveBus }) {
  const written = await db.transaction(async (tx) => {
    const [sub] = await tx.select().from(submissions).where(eq(submissions.id, opts.submissionId)).for("update");
    if (!sub) throw new GameError("No such submission.", 404);
    if (sub.status !== "approved" && sub.status !== "pending") throw new GameError(`That claim was already ${sub.status}.`);
    const [task] = await tx.select().from(tasks).where(eq(tasks.id, sub.taskId));
    const [player] = await tx.select().from(users).where(eq(users.id, sub.userId));
    const [team] = await tx.select().from(teams).where(eq(teams.id, sub.teamId));
    const r = sub.status === "approved" ? sub.result : null;
    const [reviewer] = await tx.select().from(users).where(eq(users.id, opts.reviewerId));

    let revertNote: string | null = null;
    let reverted: Record<string, unknown> = {};
    if (r) {
      const [t] = await tx.select().from(territories).where(eq(territories.id, r.territoryId)).for("update");
      if (!t) revertNote = "The territory no longer exists.";
      else if (r.captured) {
        if (t.ownerTeamId === sub.teamId) {
          await tx
            .update(territories)
            .set({ ownerTeamId: r.previousOwnerTeamId, currentHp: Math.min(t.maxHp, Math.max(1, r.hpBefore)), capturedAt: r.previousCapturedAt ? new Date(r.previousCapturedAt) : null, updatedAt: new Date() })
            .where(eq(territories.id, t.id));
          reverted = { territory: t.name, hp: Math.max(1, r.hpBefore), returnedTo: r.previousOwnerTeamId };
        } else revertNote = `${t.name} has changed hands since, so the capture couldn't be undone (points were still removed).`;
      } else {
        const expectedOwner = r.kind === "heal" ? sub.teamId : r.previousOwnerTeamId;
        if (t.ownerTeamId !== expectedOwner) revertNote = `${t.name} has changed hands since, so its HP was left as it is (points were still removed).`;
        else {
          const hp = r.kind === "heal" ? Math.max(1, t.currentHp - r.amount) : Math.min(t.maxHp, t.currentHp + r.amount);
          await tx.update(territories).set({ currentHp: hp, updatedAt: new Date() }).where(eq(territories.id, t.id));
          reverted = { territory: t.name, from: t.currentHp, to: hp };
        }
      }
      // Undo the points this submission earned.
      const earned = await tx.select().from(points).where(eq(points.submissionId, sub.id));
      const byTeam = new Map<string, number>();
      for (const p of earned) if (p.reason !== "revert") byTeam.set(p.teamId, (byTeam.get(p.teamId) ?? 0) + p.amount);
      const undo = [...byTeam.entries()].filter(([, a]) => a !== 0).map(([teamId, a]) => ({ teamId, amount: -a, reason: "revert" as const, submissionId: sub.id, territoryId: r.territoryId, note: "submission rejected" }));
      if (undo.length) await tx.insert(points).values(undo);
    }
    await tx
      .update(submissions)
      .set({ status: "rejected", reviewedBy: opts.reviewerId, reviewedAt: new Date(), rejectReason: opts.reason, revertNote })
      .where(eq(submissions.id, sub.id));
    return addEvents(tx, [
      {
        type: "rejected",
        actorUserId: sub.userId,
        teamId: sub.teamId,
        territoryId: r?.territoryId ?? sub.territoryId,
        submissionId: sub.id,
        data: { player: player?.displayName ?? player?.username, team: team?.name, task: task?.name, reason: opts.reason, undone: !!r, by: reviewer?.displayName ?? reviewer?.username ?? null, kind: r?.kind ?? null, amount: r?.amount ?? 0, captured: r?.captured ?? false, ...reverted, revertNote },
      },
    ]);
  });
  publish(opts.bus, written);
}

// --------------------------------------------------------------- periodic

// Applies whole intervals of HP regeneration and holding points that have
// passed since the last tick. Call often (every minute); it's idempotent.
export async function tick(db: Db, now: Date = new Date(), bus?: LiveBus) {
  const settings = await getSettings(db);
  if (!settings.running) return { regenIntervals: 0, holdHours: 0 };
  const written = await db.transaction(async (tx) => {
    // Serialise ticks across concurrent callers.
    await tx.execute(sql`select pg_advisory_xact_lock(4242001)`);
    const clock = await getClock(tx);
    const list: NewEvent[] = [];
    let regenIntervals = 0;
    let holdHours = 0;

    const regenMs = settings.regen.everyMinutes * 60_000;
    const lastRegen = clock.lastRegenAt ? new Date(clock.lastRegenAt) : now;
    regenIntervals = Math.floor((now.getTime() - lastRegen.getTime()) / regenMs);
    if (regenIntervals > 0) {
      clock.lastRegenAt = new Date(lastRegen.getTime() + regenIntervals * regenMs).toISOString();
      if (settings.regen.enabled) {
        const healed = await tx
          .update(territories)
          .set({ currentHp: sql`least(${territories.maxHp}, ${territories.currentHp} + ${settings.regen.amount * regenIntervals})` })
          .where(and(isNotNull(territories.ownerTeamId), lt(territories.currentHp, territories.maxHp)))
          .returning({ id: territories.id });
        if (healed.length)
          list.push({ type: "regen", data: { territories: healed.length, hp: settings.regen.amount * regenIntervals } });
      }
    } else if (!clock.lastRegenAt) clock.lastRegenAt = now.toISOString();

    const lastHold = clock.lastHoldAt ? new Date(clock.lastHoldAt) : now;
    holdHours = Math.floor((now.getTime() - lastHold.getTime()) / 3_600_000);
    if (holdHours > 0) {
      clock.lastHoldAt = new Date(lastHold.getTime() + holdHours * 3_600_000).toISOString();
      if (settings.points.perTerritoryPerHour > 0) {
        const held = await tx
          .select({ teamId: territories.ownerTeamId, count: sql<number>`count(*)::int` })
          .from(territories)
          .innerJoin(maps, and(eq(maps.id, territories.mapId), eq(maps.isActive, true)))
          .where(isNotNull(territories.ownerTeamId))
          .groupBy(territories.ownerTeamId);
        const rows = held.map((h) => ({
          teamId: h.teamId!,
          amount: h.count * settings.points.perTerritoryPerHour * holdHours,
          reason: "hold" as const,
          note: `${h.count} territories × ${holdHours}h`,
        }));
        if (rows.length) await tx.insert(points).values(rows);
      }
    } else if (!clock.lastHoldAt) clock.lastHoldAt = now.toISOString();

    await putClock(tx, clock);
    return { written: await addEvents(tx, list), regenIntervals, holdHours };
  });
  if (written.written.length) publish(bus, written.written);
  return { regenIntervals: written.regenIntervals, holdHours: written.holdHours };
}

// Starting or pausing the game. Resuming restarts the clock, so a pause
// doesn't pile up regeneration and points for later.
export async function setRunning(db: Db, running: boolean, actorUserId: string | null, bus?: LiveBus): Promise<GameSettings> {
  const settings = await getSettings(db);
  if (settings.running === running) return settings;
  const next = { ...settings, running };
  const written = await db.transaction(async (tx) => {
    await putSettings(tx, next);
    if (running) {
      const now = new Date().toISOString();
      await putClock(tx, { lastRegenAt: now, lastHoldAt: now });
    }
    return addEvents(tx, [{ type: running ? "game_started" : "game_paused", actorUserId, data: {} }]);
  });
  publish(bus, written);
  return next;
}

// Team standings: points and territories held on the active map.
export async function standings(db: DbOrTx) {
  const rows = await db.execute<{ id: string; points: number; held: number }>(sql`
    select tm.id,
      coalesce((select sum(p.amount) from ${points} p where p.team_id = tm.id), 0)::int as points,
      (select count(*) from ${territories} t join ${maps} m on m.id = t.map_id and m.is_active where t.owner_team_id = tm.id)::int as held
    from ${teams} tm
  `);
  return new Map(rows.map((r) => [r.id, { points: Number(r.points), held: Number(r.held) }]));
}

// Admin override of a territory's owner or HP (starting territories,
// corrections). Logged in the feed.
export async function adminSetTerritory(
  db: Db,
  opts: { territoryId: string; ownerTeamId?: string | null; currentHp?: number; actorUserId: string; bus?: LiveBus },
) {
  const written = await db.transaction(async (tx) => {
    const [t] = await tx.select().from(territories).where(eq(territories.id, opts.territoryId)).for("update");
    if (!t) throw new GameError("No such territory.", 404);
    const set: Partial<typeof territories.$inferInsert> = { updatedAt: new Date() };
    const list: NewEvent[] = [];
    if (opts.ownerTeamId !== undefined && opts.ownerTeamId !== t.ownerTeamId) {
      let teamName: string | null = null;
      if (opts.ownerTeamId) {
        const [team] = await tx.select().from(teams).where(eq(teams.id, opts.ownerTeamId));
        if (!team) throw new GameError("No such team.", 400);
        if (!(await inPlayIds(tx, [t.id])).has(t.id)) throw new GameError(`${NOT_NEEDED(t)} ${t.maxHp === 0 ? "Give it health in the Builder first." : "Give it items in Manage tasks first."}`, 400);
        teamName = team.name;
      }
      set.ownerTeamId = opts.ownerTeamId;
      set.capturedAt = opts.ownerTeamId ? new Date() : null;
      if (opts.currentHp === undefined) set.currentHp = t.baseHp;
      list.push({ type: "admin_owner", actorUserId: opts.actorUserId, teamId: opts.ownerTeamId, territoryId: t.id, data: { territory: t.name, team: teamName } });
    }
    if (opts.currentHp !== undefined) {
      if (opts.currentHp < 1 || opts.currentHp > t.maxHp) throw new GameError(`Current HP must be between 1 and ${t.maxHp}.`, 400);
      set.currentHp = opts.currentHp;
      if (opts.currentHp !== t.currentHp)
        list.push({ type: "admin_hp", actorUserId: opts.actorUserId, territoryId: t.id, data: { territory: t.name, from: t.currentHp, to: opts.currentHp } });
    }
    const [row] = await tx.update(territories).set(set).where(eq(territories.id, t.id)).returning();
    return { row, written: await addEvents(tx, list) };
  });
  publish(opts.bus, written.written);
  return written.row!;
}

// ------------------------------------------------------- starting regions

// Deal every region on the active map out to the teams (Settings, before
// the game starts): even counts, each team with at least the configured
// number of touching regions. Every region starts at its base HP.
export async function randomizeStart(db: Db, opts: { actorUserId: string; rng?: () => number; bus?: LiveBus }) {
  const settings = await getSettings(db);
  if (settings.running) throw new GameError("Pause the game first: dealing regions replaces who holds what.");
  const [map] = await db.select().from(maps).where(eq(maps.isActive, true));
  if (!map) throw new GameError("Upload a map first.");
  const allRegions = await db.select().from(territories).where(eq(territories.mapId, map.id));
  // Only regions the gods need (with items of their own) are dealt; the rest end up unclaimed.
  const needed = await inPlayIds(db, allRegions.map((t) => t.id));
  const regionRows = allRegions.filter((t) => needed.has(t.id));
  const ids = regionRows.map((t) => t.id);
  if (!ids.length && allRegions.length) throw new GameError("No region has items of its own yet, so there's nothing to deal. Add item groups for regions in Manage tasks.", 400);
  const links = (await db.select().from(territoryLinks)).filter((l) => ids.includes(l.aId)).map((l) => [l.aId, l.bId] as [string, string]);
  const teamRows = await db.select().from(teams).orderBy(teams.name);
  let dealt: Map<string, string[]>;
  try {
    dealt = dealRegions({ regionIds: ids, links, teamIds: teamRows.map((t) => t.id), minConnected: settings.setup.minConnected, rng: opts.rng });
  } catch (err) {
    if (err instanceof DealError) throw new GameError(err.message, 400);
    throw err;
  }
  const written = await db.transaction(async (tx) => {
    const now = new Date();
    for (const t of allRegions)
      if (!needed.has(t.id) && t.ownerTeamId) await tx.update(territories).set({ ownerTeamId: null, currentHp: t.baseHp, capturedAt: null, updatedAt: now }).where(eq(territories.id, t.id));
    for (const [teamId, list] of dealt)
      for (const id of list) {
        const t = regionRows.find((r) => r.id === id)!;
        await tx.update(territories).set({ ownerTeamId: teamId, currentHp: t.baseHp, capturedAt: now, updatedAt: now }).where(eq(territories.id, id));
      }
    return addEvents(tx, [
      { type: "dealt", actorUserId: opts.actorUserId, data: { teams: teamRows.length, regions: ids.length, notNeeded: allRegions.length - ids.length, minConnected: settings.setup.minConnected } },
    ]);
  });
  publish(opts.bus, written);
  return teamRows.map((t) => ({ team: t.name, regions: dealt.get(t.id)!.length, touching: largestGroup(dealt.get(t.id)!, links) }));
}
