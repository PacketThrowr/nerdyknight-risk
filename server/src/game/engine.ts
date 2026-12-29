import { and, eq, isNotNull, lt, sql } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { events, maps, points, regions, submissions, taskGroups, tasks, teams, territories, territoryLinks, users, type SubmissionResult } from "../db/schema.js";
import { formatDice, parseDice, roll } from "./dice.js";
import { getClock, getSettings, putClock, putSettings, type GameSettings } from "./settings.js";
import type { LiveBus } from "./bus.js";

type Tx = Parameters<Parameters<Db["transaction"]>[0]>[0];
type DbOrTx = Db | Tx;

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

// The region a task counts in: its group's region, or null (anywhere).
export async function taskRegion(db: DbOrTx, taskId: string): Promise<{ id: string; name: string } | null> {
  const [row] = await db
    .select({ id: regions.id, name: regions.name })
    .from(tasks)
    .innerJoin(taskGroups, eq(taskGroups.id, tasks.groupId))
    .innerJoin(regions, eq(regions.id, taskGroups.regionId))
    .where(eq(tasks.id, taskId));
  return row ?? null;
}

// Territories a team may attack: on the active map, not its own, and linked
// to at least one territory it holds. With a task whose group is tied to a
// region, only territories in that region.
export async function validTargetIds(db: DbOrTx, teamId: string, taskId?: string): Promise<string[]> {
  const region = taskId ? await taskRegion(db, taskId) : null;
  const rows = await db.execute<{ id: string }>(sql`
    select distinct t.id
    from ${territories} t
    join ${maps} m on m.id = t.map_id and m.is_active
    join ${territoryLinks} l on l.a_id = t.id or l.b_id = t.id
    join ${territories} mine on mine.id = case when l.a_id = t.id then l.b_id else l.a_id end
    where mine.owner_team_id = ${teamId}
      and t.owner_team_id is distinct from ${teamId}
      ${region ? sql`and t.region_id = ${region.id}` : sql``}
  `);
  return rows.map((r) => r.id);
}

// Why a team can't attack a territory with a task, in words (null = it can).
export async function targetProblem(db: DbOrTx, teamId: string, taskId: string, target: { id: string; name: string; ownerTeamId: string | null; regionId: string | null }) {
  if (target.ownerTeamId === teamId) return `${target.name} already belongs to this team. Pick another target.`;
  const region = await taskRegion(db, taskId);
  if (region && target.regionId !== region.id) return `That task only counts against territories in ${region.name}, and ${target.name} isn't there. Pick a target in ${region.name}.`;
  if (!(await validTargetIds(db, teamId, taskId)).includes(target.id)) return `${target.name} isn't next to any territory this team holds. Pick another target.`;
  return null;
}

// ----------------------------------------------------------------- approval

export async function approveSubmission(
  db: Db,
  opts: { submissionId: string; reviewerId: string; territoryId?: string; rng?: () => number; bus?: LiveBus },
): Promise<SubmissionResult> {
  const settings = await getSettings(db);
  const { result, written } = await db.transaction(async (tx) => {
    const [sub] = await tx.select().from(submissions).where(eq(submissions.id, opts.submissionId)).for("update");
    if (!sub) throw new GameError("No such submission.", 404);
    if (sub.status !== "pending") throw new GameError(`That submission was already ${sub.status}.`);

    const targetId = opts.territoryId ?? sub.territoryId;
    if (!targetId) throw new GameError("Pick a territory to attack.");
    const [target] = await tx.select().from(territories).where(eq(territories.id, targetId)).for("update");
    if (!target) throw new GameError("That territory no longer exists.");
    const problem = await targetProblem(tx, sub.teamId, sub.taskId, target);
    if (problem) throw new GameError(problem);
    const [task] = await tx.select().from(tasks).where(eq(tasks.id, sub.taskId));
    const dice = task && parseDice(task.damage);
    if (!task || !dice) throw new GameError("The task's damage dice are invalid.");
    const [team] = await tx.select().from(teams).where(eq(teams.id, sub.teamId));
    const [player] = await tx.select().from(users).where(eq(users.id, sub.userId));

    const { rolls, total } = roll(dice, opts.rng);
    const hpBefore = target.currentHp;
    const dealt = Math.min(total, hpBefore);
    let hpAfter = hpBefore - dealt;
    const captured = hpAfter === 0;
    const previousOwnerTeamId = target.ownerTeamId;
    if (captured) hpAfter = settings.capture.hpAfterCapture === "max" ? target.maxHp : target.baseHp;

    await tx
      .update(territories)
      .set(
        captured
          ? { ownerTeamId: sub.teamId, currentHp: hpAfter, capturedAt: new Date(), updatedAt: new Date() }
          : { currentHp: hpAfter, updatedAt: new Date() },
      )
      .where(eq(territories.id, target.id));

    const result: SubmissionResult = {
      dice: formatDice(dice),
      rolls,
      total,
      territoryId: target.id,
      hpBefore,
      hpAfter,
      captured,
      previousOwnerTeamId,
    };
    await tx
      .update(submissions)
      .set({ status: "approved", territoryId: target.id, reviewedBy: opts.reviewerId, reviewedAt: new Date(), result })
      .where(eq(submissions.id, sub.id));

    const ledger: (typeof points.$inferInsert)[] = [];
    if (settings.points.perDamage > 0 && dealt > 0)
      ledger.push({ teamId: sub.teamId, amount: dealt * settings.points.perDamage, reason: "damage", territoryId: target.id, submissionId: sub.id });
    if (captured && settings.points.perCapture > 0)
      ledger.push({ teamId: sub.teamId, amount: settings.points.perCapture, reason: "capture", territoryId: target.id, submissionId: sub.id });
    if (ledger.length) await tx.insert(points).values(ledger);

    const names = { team: team?.name, player: player?.displayName ?? player?.username, task: task.name, territory: target.name };
    const list: NewEvent[] = [
      {
        type: "attack",
        actorUserId: sub.userId,
        teamId: sub.teamId,
        territoryId: target.id,
        submissionId: sub.id,
        data: { ...names, dice: result.dice, rolls, total, dealt, hpBefore, hpAfter: captured ? 0 : hpAfter },
      },
    ];
    if (captured) {
      const [prev] = previousOwnerTeamId ? await tx.select().from(teams).where(eq(teams.id, previousOwnerTeamId)) : [];
      list.push({
        type: "capture",
        actorUserId: sub.userId,
        teamId: sub.teamId,
        territoryId: target.id,
        submissionId: sub.id,
        data: { ...names, from: prev?.name ?? null, hp: hpAfter },
      });
    }
    return { result, written: await addEvents(tx, list) };
  });
  publish(opts.bus, written);
  return result;
}

export async function rejectSubmission(db: Db, opts: { submissionId: string; reviewerId: string; reason: string; bus?: LiveBus }) {
  const written = await db.transaction(async (tx) => {
    const [sub] = await tx.select().from(submissions).where(eq(submissions.id, opts.submissionId)).for("update");
    if (!sub) throw new GameError("No such submission.", 404);
    if (sub.status !== "pending") throw new GameError(`That submission was already ${sub.status}.`);
    await tx
      .update(submissions)
      .set({ status: "rejected", reviewedBy: opts.reviewerId, reviewedAt: new Date(), rejectReason: opts.reason })
      .where(eq(submissions.id, sub.id));
    const [task] = await tx.select().from(tasks).where(eq(tasks.id, sub.taskId));
    const [player] = await tx.select().from(users).where(eq(users.id, sub.userId));
    const [team] = await tx.select().from(teams).where(eq(teams.id, sub.teamId));
    return addEvents(tx, [
      {
        type: "rejected",
        actorUserId: sub.userId,
        teamId: sub.teamId,
        submissionId: sub.id,
        data: { player: player?.displayName ?? player?.username, team: team?.name, task: task?.name, reason: opts.reason },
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
export async function setRunning(db: Db, running: boolean, actorUserId: string, bus?: LiveBus): Promise<GameSettings> {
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
