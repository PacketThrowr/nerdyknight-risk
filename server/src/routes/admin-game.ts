import type { FastifyInstance, FastifyReply } from "fastify";
import { alias } from "drizzle-orm/pg-core";
import { desc, eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { maps, submissions, tasks, teams, territories, users } from "../db/schema.js";
import type { LiveBus } from "../game/bus.js";
import { adminSetTerritory, approveSubmission, GameError, publish, rejectSubmission, setRunning, validTargetIds } from "../game/engine.js";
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

export async function adminGameRoutes(app: FastifyInstance, { db, bus, rng }: { db: Db; bus: LiveBus; rng?: () => number }) {
  app.addHook("preHandler", requireAdmin);

  // ------------------------------------------------------------ submissions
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
        result: submissions.result,
        hasScreenshot: submissions.screenshot,
        player: { id: users.id, name: users.displayName, username: users.username, avatar: users.avatar },
        team: { id: teams.id, name: teams.name, color: teams.color },
        task: { id: tasks.id, name: tasks.name, damage: tasks.damage, groupId: tasks.groupId },
        territory: { id: territories.id, name: territories.name, currentHp: territories.currentHp, maxHp: territories.maxHp, ownerTeamId: territories.ownerTeamId },
        reviewerName: reviewer.displayName,
      })
      .from(submissions)
      .innerJoin(users, eq(users.id, submissions.userId))
      .innerJoin(teams, eq(teams.id, submissions.teamId))
      .innerJoin(tasks, eq(tasks.id, submissions.taskId))
      .leftJoin(territories, eq(territories.id, submissions.territoryId))
      .leftJoin(reviewer, eq(reviewer.id, submissions.reviewedBy))
      .where(status ? eq(submissions.status, status as "pending") : undefined)
      .orderBy(status === "pending" ? submissions.createdAt : desc(submissions.createdAt))
      .limit(200);
    // Valid targets per pending submission (its team and its task's region),
    // so the reviewer can redirect an attack.
    const targets: Record<string, string[]> = {};
    for (const r of rows.filter((x) => x.status === "pending")) targets[r.id] = await validTargetIds(db, r.team.id, r.task.id);
    return {
      submissions: rows.map(({ hasScreenshot, ...r }) => ({
        ...r,
        player: { ...r.player, name: r.player.name ?? r.player.username },
        screenshotUrl: hasScreenshot ? `/api/submissions/${r.id}/screenshot` : null,
      })),
      validTargets: targets,
    };
  });

  app.post<{ Params: { id: string } }>("/api/admin/submissions/:id/approve", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return bad(reply, "not_found", 404);
    const body = z.object({ territoryId: uuid.optional() }).safeParse(req.body ?? {});
    if (!body.success) return bad(reply, "territoryId: invalid");
    return run(reply, () =>
      approveSubmission(db, { submissionId: req.params.id, reviewerId: req.user!.id, territoryId: body.data.territoryId, rng, bus }),
    );
  });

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
    return next;
  });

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
