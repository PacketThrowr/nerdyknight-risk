import type { FastifyInstance, FastifyReply } from "fastify";
import { asc, desc, eq, lt, sql } from "drizzle-orm";
import { createReadStream } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { events, submissions, taskGroups, taskGroupTerritories, tasks, territories } from "../db/schema.js";
import type { LiveBus } from "../game/bus.js";
import { SCREENSHOT_MIME, screenshotDir } from "../game/submit.js";

function bad(reply: FastifyReply, error: string, status = 400) {
  return reply.code(status).send({ error });
}

export async function gameRoutes(app: FastifyInstance, { config, db, bus }: { config: Config; db: Db; bus: LiveBus }) {
  // ------------------------------------------------------------ public feed
  app.get<{ Querystring: { before?: string; limit?: string } }>("/api/events", async (req) => {
    const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
    const before = Number(req.query.before);
    const rows = await db
      .select({ id: events.id, type: events.type, teamId: events.teamId, territoryId: events.territoryId, data: events.data, createdAt: events.createdAt })
      .from(events)
      .where(Number.isFinite(before) && before > 0 ? lt(events.id, before) : undefined)
      .orderBy(desc(events.id))
      .limit(limit);
    return rows;
  });

  // Live updates (Server-Sent Events): "board" means refetch /api/board;
  // "event" carries a new feed entry.
  app.get("/api/stream", (req, reply) => {
    reply.raw.writeHead(200, {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    });
    reply.raw.write("retry: 5000\n\n");
    const send = (name: string, data: unknown) => reply.raw.write(`event: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    const unsubscribe = bus.subscribe((msg) => (msg.kind === "board" ? send("board", {}) : send("event", msg.event)));
    const ping = setInterval(() => reply.raw.write(": ping\n\n"), 25_000);
    req.raw.on("close", () => {
      clearInterval(ping);
      unsubscribe();
    });
  });

  // Public: the active items, their dice, their group and the map regions (territories) they belong to.
  app.get("/api/tasks", async () => {
    const rows = await db
      .select({
        id: tasks.id,
        name: tasks.name,
        damage: tasks.damage,
        notes: tasks.notes,
        groupId: taskGroups.id,
        groupName: taskGroups.name,
        groupNotes: taskGroups.notes,
      })
      .from(tasks)
      .leftJoin(taskGroups, eq(taskGroups.id, tasks.groupId))
      .where(eq(tasks.isActive, true))
      .orderBy(sql`${taskGroups.name} nulls last`, asc(tasks.name));
    const links = await db
      .select({ groupId: taskGroupTerritories.groupId, id: territories.id, name: territories.name })
      .from(taskGroupTerritories)
      .innerJoin(territories, eq(territories.id, taskGroupTerritories.territoryId))
      .orderBy(asc(territories.name));
    return rows.map(({ groupId, groupName, groupNotes, ...t }) => ({
      ...t,
      group: groupId ? { id: groupId, name: groupName!, notes: groupNotes } : null,
      // None: the item counts against any region (attack only).
      territories: groupId ? links.filter((l) => l.groupId === groupId).map(({ id, name }) => ({ id, name })) : [],
    }));
  });

  // Screenshots: admins only (players see theirs in Discord).
  app.get<{ Params: { id: string } }>("/api/submissions/:id/screenshot", async (req, reply) => {
    if (!req.user) return bad(reply, "not_logged_in", 401);
    if (!req.user.isAdmin) return bad(reply, "not_found", 404);
    if (!z.string().uuid().safeParse(req.params.id).success) return bad(reply, "not_found", 404);
    const [sub] = await db.select().from(submissions).where(eq(submissions.id, req.params.id));
    if (!sub || !sub.screenshot) return bad(reply, "not_found", 404);
    const ext = sub.screenshot.split(".").pop()!;
    reply.header("Content-Type", SCREENSHOT_MIME[ext] ?? "application/octet-stream");
    reply.header("Cache-Control", "private, max-age=86400");
    return reply.send(createReadStream(join(screenshotDir(config), sub.screenshot)));
  });
}
