import type { FastifyInstance, FastifyReply } from "fastify";
import { alias } from "drizzle-orm/pg-core";
import { desc, eq, sql } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { maps, submissions, tasks, teams, territories, users } from "../db/schema.js";
import type { Config } from "../config.js";
import type { DiscordLayout } from "../discord/layout.js";
import type { LiveBus } from "../game/bus.js";
import { adminSetTerritory, approveSubmission, GameError, randomizeStart, publish, rejectSubmission, setRunning } from "../game/engine.js";
import { gameSettingsSchema, getSettings, putSettings } from "../game/settings.js";
import { requireAdmin } from "./guards.js";

const uuid = z.string().uuid();

function bad(reply: FastifyReply, error: string, status = 400) {
  return reply.code(status).send({ error });
}

async function run<T>(reply: FastifyReply, fn: () => Promise<T>) {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof GameError) return bad(reply, err.message, err.status);
    throw err;
  }
}

export async function adminGameRoutes(
  app: FastifyInstance,
  { db, bus, rng, config, layout }: { db: Db; bus: LiveBus; rng?: () => number; config: Config; layout: DiscordLayout },
) {
  app.addHook("preHandler", requireAdmin);

  // ------------------------------------------------------------ submissions
  // The review queue: claims waiting for staff (?status=pending, the
  // default), or everything (?status=all).
  const reviewer = alias(users, "reviewer");
  app.get<{ Querystring: { status?: string } }>("/api/admin/submissions", async (req) => {
    const status = req.query.status === "all" ? undefined : (req.query.status ?? "pending");
    const rows = await db
      .select({
        id: submissions.id,
        status: submissions.status,
        source: submissions.source,
        note: submissions.note,
        createdAt: submissions.createdAt,
        reviewedAt: submissions.reviewedAt,
        rejectReason: submissions.rejectReason,
        revertNote: submissions.revertNote,
        discordThreadId: submissions.discordThreadId,
        result: submissions.result,
        hasScreenshot: submissions.screenshot,
        player: { id: users.id, name: users.displayName, username: users.username, avatar: users.avatar, discordId: users.discordId },
        team: { id: teams.id, name: teams.name, color: teams.color, god: teams.god },
        task: { id: tasks.id, name: tasks.name, damage: tasks.damage, groupId: tasks.groupId },
        territory: { id: territories.id, name: territories.name, currentHp: territories.currentHp, maxHp: territories.maxHp, ownerTeamId: territories.ownerTeamId },
        reviewerName: sql<string | null>`coalesce(${reviewer.displayName}, ${reviewer.username})`,
      })
      .from(submissions)
      .innerJoin(users, eq(users.id, submissions.userId))
      .innerJoin(teams, eq(teams.id, submissions.teamId))
      .innerJoin(tasks, eq(tasks.id, submissions.taskId))
      .leftJoin(territories, eq(territories.id, submissions.territoryId))
      .leftJoin(reviewer, eq(reviewer.id, submissions.reviewedBy))
      .where(status ? eq(submissions.status, status as "pending") : undefined)
      .orderBy(desc(submissions.createdAt))
      .limit(200);
    return {
      submissions: rows.map(({ hasScreenshot, ...r }) => ({
        ...r,
        player: { ...r.player, name: r.player.name ?? r.player.username },
        screenshotUrl: hasScreenshot ? `/api/submissions/${r.id}/screenshot` : null,
        threadUrl: r.discordThreadId && config.DISCORD_GUILD_ID ? `https://discord.com/channels/${config.DISCORD_GUILD_ID}/${r.discordThreadId}` : null,
      })),
    };
  });

  // Approve: roll the dice and apply them (the roll also goes to the claim's Discord thread).
  app.post<{ Params: { id: string } }>("/api/admin/submissions/:id/approve", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return bad(reply, "not_found", 404);
    return run(reply, async () => (await approveSubmission(db, { submissionId: req.params.id, reviewerId: req.user!.id, rng, bus })).result);
  });

  // Deny a pending claim, or undo an approved one (reversing its roll).
  app.post<{ Params: { id: string } }>("/api/admin/submissions/:id/reject", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return bad(reply, "not_found", 404);
    const body = z.object({ reason: z.string().trim().min(1).max(300) }).safeParse(req.body ?? {});
    if (!body.success) return bad(reply, "Give a reason, so the player knows why.");
    return run(reply, async () => {
      await rejectSubmission(db, { submissionId: req.params.id, reviewerId: req.user!.id, reason: body.data.reason, bus });
      return { ok: true };
    });
  });

  // --------------------------------------------------------------- settings
  app.get("/api/admin/settings", async () => getSettings(db));

  app.put("/api/admin/settings", async (req, reply) => {
    // The running flag has its own endpoint (it restarts the clock).
    const parsed = gameSettingsSchema.omit({ running: true }).safeParse(req.body);
    if (!parsed.success) {
      const i = parsed.error.issues[0];
      return bad(reply, `${i?.path.join(".")}: ${i?.message}`);
    }
    const current = await getSettings(db);
    const next = { ...parsed.data, running: current.running };
    await putSettings(db, next);
    publish(bus, []);
    // A new staff role, at once: every team and region channel lets it in instead.
    let discordError: string | null = null;
    if (next.discord.staffRoleId !== current.discord.staffRoleId) {
      layout.forgetStaffRole();
      discordError = await layout.staffAccess();
    }
    return { ...next, discordError };
  });

  // Deal the map's regions out to the teams at random (before starting).
  app.post("/api/admin/game/randomize", async (req, reply) => run(reply, async () => ({ teams: await randomizeStart(db, { actorUserId: req.user!.id, rng, bus }) })));

  app.post("/api/admin/game", async (req, reply) => {
    const body = z.object({ running: z.boolean() }).safeParse(req.body);
    if (!body.success) return bad(reply, "running: true or false");
    return setRunning(db, body.data.running, req.user!.id, bus);
  });

  // ------------------------------------------------------ territory state
  app.patch<{ Params: { id: string } }>("/api/admin/territories/:id/state", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return bad(reply, "not_found", 404);
    const body = z
      .object({ ownerTeamId: uuid.nullable().optional(), currentHp: z.number().int().optional() })
      .safeParse(req.body);
    if (!body.success) return bad(reply, "ownerTeamId / currentHp: invalid");
    return run(reply, () => adminSetTerritory(db, { territoryId: req.params.id, ...body.data, actorUserId: req.user!.id, bus }));
  });

  // ------------------------------------------------------------- map info
  app.patch<{ Params: { id: string } }>("/api/admin/maps/:id", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return bad(reply, "not_found", 404);
    const body = z
      .object({ name: z.string().trim().min(1).max(80).optional(), credit: z.string().trim().max(200).nullable().optional() })
      .safeParse(req.body);
    if (!body.success) return bad(reply, "name / credit: invalid");
    const [row] = await db
      .update(maps)
      .set({ ...body.data, ...(body.data.credit === "" ? { credit: null } : {}) })
      .where(eq(maps.id, req.params.id))
      .returning();
    if (!row) return bad(reply, "not_found", 404);
    publish(bus, []);
    return row;
  });
}
