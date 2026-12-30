import type { FastifyInstance, FastifyReply } from "fastify";
import { and, asc, eq, inArray, isNotNull, ne, or, type SQL } from "drizzle-orm";
import { createWriteStream } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { maps, regions, taskGroups, taskGroupTerritories, tasks, teamMembers, teams, territories, territoryLinks, users } from "../db/schema.js";
import { formatDice, parseDice } from "../game/dice.js";
import { buildTiles, inspectImage, MapImageError } from "../maps/tiles.js";
import { activeMap } from "./board.js";
import type { DbOrTx } from "../game/engine.js";
import { GOD_IDS, GODS } from "../game/gods.js";
import type { DiscordBot } from "../discord/rest.js";
import type { DiscordLayout } from "../discord/layout.js";
import { getDiscordState, putDiscordState } from "../game/settings.js";
import { requireAdmin } from "./guards.js";

const uuid = z.string().uuid();
const color = z.string().regex(/^#[0-9a-fA-F]{6}$/, "a colour like #3a7bd5");
const name = z.string().trim().min(1).max(80);
// 0 = no health: the region stays out of play (base and max both 0).
const hp = z.number().int().min(0).max(10_000);

const regionBody = z.object({ name, color: color.optional() });
const territoryBody = z.object({
  name,
  regionId: uuid.nullable().optional(),
  polygon: z.array(z.tuple([z.number().finite(), z.number().finite()])).min(3).max(500),
  baseHp: hp.optional(),
  maxHp: hp.optional(),
  discordChannelId: z.string().regex(/^\d{17,20}$/, "a Discord channel id").nullable().optional(),
});
const teamBody = z.object({
  name,
  god: z.enum(GOD_IDS),
  // Defaults to the god's colour.
  color: color.optional(),
  discordChannelId: z.string().regex(/^\d{17,20}$/, "a Discord channel id").nullable().optional(),
  discordRoleId: z.string().regex(/^\d{17,20}$/, "a Discord role id").nullable().optional(),
});
const taskBody = z.object({
  name: z.string().trim().min(1).max(120),
  groupId: z.string().uuid().nullable().optional(),
  damage: z.string().trim().min(1).max(20),
  notes: z.string().trim().max(500).nullable().optional(),
  isActive: z.boolean().optional(),
});

export function mapDir(config: Config, id: string) {
  return join(config.DATA_DIR, "maps", id);
}

function bad(reply: FastifyReply, error: string, status = 400) {
  return reply.code(status).send({ error });
}

function parse<T extends z.ZodTypeAny>(schema: T, body: unknown, reply: FastifyReply): z.infer<T> | undefined {
  const r = schema.safeParse(body);
  if (r.success) return r.data;
  const issue = r.error.issues[0];
  bad(reply, `${issue?.path.join(".") || "body"}: ${issue?.message ?? "invalid"}`);
  return undefined;
}

// Map tiling runs one job at a time (it's CPU- and memory-heavy), after the
// upload has answered. `idle()` lets tests wait for it.
export class MapJobs {
  private chain: Promise<void> = Promise.resolve();
  enqueue(job: () => Promise<void>) {
    this.chain = this.chain.then(job, job);
  }
  idle() {
    return this.chain;
  }
}

export async function adminRoutes(app: FastifyInstance, { config, db, jobs, layout }: { config: Config; db: Db; jobs: MapJobs; layout: DiscordLayout }) {
  app.addHook("preHandler", requireAdmin);

  // ------------------------------------------------------------------ maps
  app.get("/api/admin/maps", async () => db.select().from(maps).orderBy(asc(maps.createdAt)));

  app.post("/api/admin/maps", async (req, reply) => {
    const file = await req.file();
    if (!file) return bad(reply, "Attach the map image as the 'file' field.");
    const field = file.fields.name;
    const mapName =
      (field && !Array.isArray(field) && "value" in field ? String(field.value).trim() : "") ||
      file.filename.replace(/\.[^.]+$/, "") ||
      "Map";

    const [row] = await db.insert(maps).values({ name: mapName.slice(0, 80), width: 0, height: 0, maxZoom: 0, uploadedBy: req.user!.id }).returning();
    const dir = mapDir(config, row!.id);
    const original = join(dir, "original");
    await mkdir(dir, { recursive: true });
    await pipeline(file.file, createWriteStream(original));
    if (file.file.truncated) {
      await db.delete(maps).where(eq(maps.id, row!.id));
      await rm(dir, { recursive: true, force: true });
      return bad(reply, "The image is too large (limit 200 MB).", 413);
    }

    let info;
    try {
      info = await inspectImage(original);
    } catch (err) {
      await db.delete(maps).where(eq(maps.id, row!.id));
      await rm(dir, { recursive: true, force: true });
      return bad(reply, err instanceof MapImageError ? err.message : "Couldn't read that image.");
    }
    const [map] = await db
      .update(maps)
      .set({ width: info.width, height: info.height, maxZoom: info.maxZoom })
      .where(eq(maps.id, row!.id))
      .returning();

    jobs.enqueue(async () => {
      try {
        const { maxZoom } = await buildTiles(original, dir);
        // The first map to finish becomes the active one.
        const hasActive = !!(await activeMap(db));
        await db.update(maps).set({ status: "ready", maxZoom, isActive: !hasActive }).where(eq(maps.id, map!.id));
      } catch (err) {
        req.log.error({ err }, "map tiling failed");
        await db
          .update(maps)
          .set({ status: "failed", error: err instanceof Error ? err.message : String(err) })
          .where(eq(maps.id, map!.id));
      }
    });
    return reply.code(202).send(map);
  });

  app.post<{ Params: { id: string } }>("/api/admin/maps/:id/activate", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return bad(reply, "not_found", 404);
    const [map] = await db.select().from(maps).where(eq(maps.id, req.params.id));
    if (!map) return bad(reply, "not_found", 404);
    if (map.status !== "ready") return bad(reply, "That map isn't ready yet.", 409);
    await db.transaction(async (tx) => {
      await tx.update(maps).set({ isActive: false }).where(ne(maps.id, map.id));
      await tx.update(maps).set({ isActive: true }).where(eq(maps.id, map.id));
    });
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>("/api/admin/maps/:id", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return bad(reply, "not_found", 404);
    const [gone] = await db.delete(maps).where(eq(maps.id, req.params.id)).returning();
    if (!gone) return bad(reply, "not_found", 404);
    await rm(mapDir(config, gone.id), { recursive: true, force: true });
    return { ok: true };
  });

  // The builder edits the active map.
  async function requireActiveMap(reply: FastifyReply) {
    const map = await activeMap(db);
    if (!map) bad(reply, "Upload a map first.", 409);
    return map;
  }

  // --------------------------------------------------------------- regions
  app.post("/api/admin/regions", async (req, reply) => {
    const body = parse(regionBody, req.body, reply);
    if (!body) return;
    const map = await requireActiveMap(reply);
    if (!map) return;
    const [row] = await db.insert(regions).values({ ...body, mapId: map.id }).returning();
    return reply.code(201).send(row);
  });

  app.patch<{ Params: { id: string } }>("/api/admin/regions/:id", async (req, reply) => {
    const body = parse(regionBody.partial(), req.body, reply);
    if (!body) return;
    if (!uuid.safeParse(req.params.id).success) return bad(reply, "not_found", 404);
    const [before] = await db.select().from(regions).where(eq(regions.id, req.params.id));
    const [row] = await db.update(regions).set(body).where(eq(regions.id, req.params.id)).returning();
    if (!row) return bad(reply, "not_found", 404);
    // A continent's name is its Discord category's name: renamed at the next push.
    if (row.name !== before?.name) await markRegions(eq(territories.regionId, row.id));
    return row;
  });

  app.delete<{ Params: { id: string } }>("/api/admin/regions/:id", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return bad(reply, "not_found", 404);
    const members = await db.select({ id: territories.id }).from(territories).where(eq(territories.regionId, req.params.id));
    const [row] = await db.delete(regions).where(eq(regions.id, req.params.id)).returning();
    if (!row) return bad(reply, "not_found", 404);
    // At the next push its regions' channels move to the default regions category (its own category stays, empty).
    if (members.length) await markRegions(inArray(territories.id, members.map((m) => m.id)));
    return { ok: true };
  });

  // ----------------------------------------------------------- territories
  const defaultMax = (baseHp: number) => (baseHp === 0 ? 0 : Math.max(15, baseHp));
  async function checkTerritory(
    body: { polygon?: [number, number][]; regionId?: string | null; baseHp?: number; maxHp?: number },
    map: typeof maps.$inferSelect,
    current: { baseHp: number; maxHp: number; ownerTeamId: string | null } | null,
    reply: FastifyReply,
  ): Promise<boolean> {
    if (body.polygon && body.polygon.some(([x, y]) => x < 0 || y < 0 || x > map.width || y > map.height)) {
      bad(reply, `polygon: every point must be inside the map (0..${map.width}, 0..${map.height})`);
      return false;
    }
    if (body.regionId) {
      const [region] = await db.select().from(regions).where(and(eq(regions.id, body.regionId), eq(regions.mapId, map.id)));
      if (!region) {
        bad(reply, "regionId: no such region on this map");
        return false;
      }
    }
    const baseHp = body.baseHp ?? current?.baseHp ?? 10;
    const maxHp = body.maxHp ?? current?.maxHp ?? defaultMax(baseHp);
    if (maxHp < baseHp) {
      bad(reply, "maxHp: must be at least baseHp");
      return false;
    }
    if (baseHp === 0 && maxHp > 0) {
      bad(reply, "baseHp: 0 is only for a region with no health (max HP 0 too)");
      return false;
    }
    if (maxHp === 0 && current?.ownerTeamId) {
      bad(reply, "maxHp: a held region needs health; take it from its team first");
      return false;
    }
    return true;
  }

  app.post("/api/admin/territories", async (req, reply) => {
    const body = parse(territoryBody, req.body, reply);
    if (!body) return;
    const map = await requireActiveMap(reply);
    if (!map || !(await checkTerritory(body, map, null, reply))) return;
    const baseHp = body.baseHp ?? 10;
    const maxHp = body.maxHp ?? defaultMax(baseHp);
    if (body.discordChannelId && (await channelTaken(body.discordChannelId, null))) return bad(reply, channelTakenMsg, 409);
    const [row] = await db
      .insert(territories)
      .values({ ...body, polygon: body.polygon.map(([x, y]) => [Math.round(x), Math.round(y)] as [number, number]), mapId: map.id, baseHp, maxHp, currentHp: baseHp })
      .returning();
    return reply.code(201).send(row);
  });

  app.patch<{ Params: { id: string } }>("/api/admin/territories/:id", async (req, reply) => {
    const body = parse(territoryBody.partial(), req.body, reply);
    if (!body) return;
    if (!uuid.safeParse(req.params.id).success) return bad(reply, "not_found", 404);
    const [current] = await db.select().from(territories).where(eq(territories.id, req.params.id));
    if (!current) return bad(reply, "not_found", 404);
    const [map] = await db.select().from(maps).where(eq(maps.id, current.mapId));
    if (!(await checkTerritory(body, map!, current, reply))) return;
    const set: Partial<typeof territories.$inferInsert> = { ...body, updatedAt: new Date() };
    if (body.polygon) set.polygon = body.polygon.map(([x, y]) => [Math.round(x), Math.round(y)] as [number, number]);
    // Unowned territories sit at base HP; editing base HP resets them.
    if (body.baseHp !== undefined && !current.ownerTeamId) set.currentHp = body.baseHp;
    // Never more HP than it can hold (0 for a region with no health).
    if (body.maxHp !== undefined && (set.currentHp ?? current.currentHp) > body.maxHp) set.currentHp = body.maxHp;
    if (body.discordChannelId && (await channelTaken(body.discordChannelId, current.id))) return bad(reply, channelTakenMsg, 409);
    const [row] = await db.update(territories).set(set).where(eq(territories.id, current.id)).returning();
    // Its channel follows at the next push: its name, its continent's category, who sees it.
    if (row!.discordChannelId && (row!.name !== current.name || row!.regionId !== current.regionId || row!.discordChannelId !== current.discordChannelId))
      await markRegions(eq(territories.id, row!.id));
    return (await db.select().from(territories).where(eq(territories.id, current.id)))[0];
  });

  // Regions whose Discord channel the next push must update.
  async function markRegions(where: SQL) {
    await db.update(territories).set({ discordDirty: true }).where(and(where, isNotNull(territories.discordChannelId)));
  }

  // A channel is one region's, or one team's: never both, never two.
  const channelTakenMsg = "That channel is already used by another region or a team.";
  async function channelTaken(channelId: string, territoryId: string | null) {
    const [t] = await db.select({ id: territories.id }).from(territories).where(eq(territories.discordChannelId, channelId));
    if (t && t.id !== territoryId) return true;
    const [team] = await db.select({ id: teams.id }).from(teams).where(or(eq(teams.discordChannelId, channelId), eq(teams.discordVoiceChannelId, channelId)));
    return !!team;
  }

  app.delete<{ Params: { id: string } }>("/api/admin/territories/:id", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return bad(reply, "not_found", 404);
    const [row] = await db.delete(territories).where(eq(territories.id, req.params.id)).returning();
    return row ? { ok: true } : bad(reply, "not_found", 404);
  });

  // ----------------------------------------------------------------- links
  const linkBody = z.object({ aId: uuid, bId: uuid });
  const ordered = (a: string, b: string) => (a < b ? { aId: a, bId: b } : { aId: b, bId: a });

  app.post("/api/admin/links", async (req, reply) => {
    const body = parse(linkBody, req.body, reply);
    if (!body) return;
    if (body.aId === body.bId) return bad(reply, "A territory can't be linked to itself.");
    const rows = await db
      .select({ id: territories.id, mapId: territories.mapId })
      .from(territories)
      .where(or(eq(territories.id, body.aId), eq(territories.id, body.bId)));
    if (rows.length !== 2) return bad(reply, "Both territories must exist.", 404);
    if (rows[0]!.mapId !== rows[1]!.mapId) return bad(reply, "Both territories must be on the same map.");
    await db.insert(territoryLinks).values(ordered(body.aId, body.bId)).onConflictDoNothing();
    return reply.code(201).send(ordered(body.aId, body.bId));
  });

  app.delete("/api/admin/links", async (req, reply) => {
    const body = parse(linkBody, req.body, reply);
    if (!body) return;
    const { aId, bId } = ordered(body.aId, body.bId);
    await db.delete(territoryLinks).where(and(eq(territoryLinks.aId, aId), eq(territoryLinks.bId, bId)));
    return { ok: true };
  });

  // ----------------------------------------------------- teams and players
  app.get("/api/admin/users", async () => {
    const rows = await db
      .select({ id: users.id, name: users.displayName, username: users.username, avatar: users.avatar, isAdmin: users.isAdmin, teamId: teamMembers.teamId })
      .from(users)
      .leftJoin(teamMembers, eq(teamMembers.userId, users.id))
      .orderBy(asc(users.username));
    return rows.map((r) => ({ ...r, name: r.name ?? r.username }));
  });

  // Teams with their Discord channels (the public board leaves channels out).
  app.get("/api/admin/teams", async () =>
    db
      .select({ id: teams.id, name: teams.name, color: teams.color, god: teams.god, discordChannelId: teams.discordChannelId, discordVoiceChannelId: teams.discordVoiceChannelId, discordRoleId: teams.discordRoleId, discordDirty: teams.discordDirty })
      .from(teams)
      .orderBy(asc(teams.name)),
  );

  // Teams are made and edited on the site only; "Push to Discord" then sets
  // them all up there at once (role, chat and voice channels, who sees what).
  app.post("/api/admin/teams", async (req, reply) => {
    const body = parse(teamBody, req.body, reply);
    if (!body) return;
    const values = { name: body.name, god: body.god, color: body.color ?? GODS[body.god].color, discordChannelId: body.discordChannelId ?? null, discordRoleId: body.discordRoleId ?? null };
    if (values.discordRoleId && (await roleTaken(values.discordRoleId, null))) return bad(reply, "That role is already another team's.", 409);
    if (values.discordChannelId && (await db.select().from(territories).where(eq(territories.discordChannelId, values.discordChannelId)))[0])
      return bad(reply, channelTakenMsg, 409);
    let row;
    try {
      [row] = await db.insert(teams).values(values).onConflictDoNothing({ target: teams.name }).returning();
    } catch {
      return bad(reply, "That channel is already another team's.", 409);
    }
    if (!row) return bad(reply, "A team with that name already exists.", 409);
    return reply.code(201).send(row);
  });


  // Renaming a team renames its role and channels at the next push; a new
  // colour recolours the role; a different role or channel is set up like the old one.
  app.patch<{ Params: { id: string } }>("/api/admin/teams/:id", async (req, reply) => {
    const body = parse(teamBody.partial(), req.body, reply);
    if (!body) return;
    if (!uuid.safeParse(req.params.id).success) return bad(reply, "not_found", 404);
    const [before] = await db.select().from(teams).where(eq(teams.id, req.params.id));
    if (!before) return bad(reply, "not_found", 404);
    if (body.discordRoleId && (await roleTaken(body.discordRoleId, before.id))) return bad(reply, "That role is already another team's.", 409);
    if (body.discordChannelId && (await db.select().from(territories).where(eq(territories.discordChannelId, body.discordChannelId)))[0])
      return bad(reply, channelTakenMsg, 409);
    let row;
    try {
      [row] = await db.update(teams).set(body).where(eq(teams.id, req.params.id)).returning();
    } catch (err) {
      const constraint = (err as { cause?: { constraint_name?: string }; constraint_name?: string }).cause?.constraint_name ?? (err as { constraint_name?: string }).constraint_name ?? "";
      return bad(reply, constraint.includes("channel") ? "That channel is already another team's." : "A team with that name already exists.", 409);
    }
    const changed = (["name", "god", "color", "discordRoleId", "discordChannelId"] as const).some((k) => row![k] !== before[k]);
    if (changed) [row] = await db.update(teams).set({ discordDirty: true }).where(eq(teams.id, row!.id)).returning();
    return row;
  });

  async function roleTaken(roleId: string, teamId: string | null) {
    const [t] = await db.select({ id: teams.id }).from(teams).where(eq(teams.discordRoleId, roleId));
    return !!t && t.id !== teamId;
  }

  // Deleting a team leaves its Discord role and channels (delete them in
  // Discord if you want); its role loses the region channels at the next push.
  app.delete<{ Params: { id: string } }>("/api/admin/teams/:id", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return bad(reply, "not_found", 404);
    const [row] = await db.delete(teams).where(eq(teams.id, req.params.id)).returning();
    if (!row) return bad(reply, "not_found", 404);
    if (row.discordRoleId) await putDiscordState(db, { ...(await getDiscordState(db)), regionsDirty: true });
    return { ok: true };
  });

  // Put a player on a team (moves them if they're on another), or take them off.
  app.put<{ Params: { id: string; userId: string } }>("/api/admin/teams/:id/members/:userId", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success || !uuid.safeParse(req.params.userId).success) return bad(reply, "not_found", 404);
    const [team] = await db.select().from(teams).where(eq(teams.id, req.params.id));
    const [user] = await db.select().from(users).where(eq(users.id, req.params.userId));
    if (!team || !user) return bad(reply, "not_found", 404);
    await db
      .insert(teamMembers)
      .values({ userId: user.id, teamId: team.id })
      .onConflictDoUpdate({ target: teamMembers.userId, set: { teamId: team.id, joinedAt: new Date() } });
    return { ok: true };
  });

  app.delete<{ Params: { id: string; userId: string } }>("/api/admin/teams/:id/members/:userId", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success || !uuid.safeParse(req.params.userId).success) return bad(reply, "not_found", 404);
    await db.delete(teamMembers).where(and(eq(teamMembers.teamId, req.params.id), eq(teamMembers.userId, req.params.userId)));
    return { ok: true };
  });

  // ----------------------------------------------------------------- tasks
  // ---------------------------------------------------------- task groups
  // A group's items belong to one map region (territory): they damage it, or heal it for its owner.
  const groupBody = z.object({
    name: z.string().trim().min(1).max(80),
    // The regions its items count in (any number; none = anywhere, attack only).
    territoryIds: z.array(uuid).max(500).optional(),
    // Empty means no note.
    notes: z.string().trim().max(500).nullable().optional().transform((v) => (v === "" ? null : v)),
  });

  // Groups with their regions (by name).
  async function loadGroups(id?: string) {
    const rows = await db.select().from(taskGroups).where(id ? eq(taskGroups.id, id) : undefined).orderBy(asc(taskGroups.name));
    const links = await db
      .select({ groupId: taskGroupTerritories.groupId, id: territories.id, name: territories.name })
      .from(taskGroupTerritories)
      .innerJoin(territories, eq(territories.id, taskGroupTerritories.territoryId))
      .where(id ? eq(taskGroupTerritories.groupId, id) : undefined)
      .orderBy(asc(territories.name));
    return rows.map((g) => ({
      id: g.id,
      name: g.name,
      notes: g.notes,
      territories: links.filter((l) => l.groupId === g.id).map(({ id, name }) => ({ id, name })),
    }));
  }

  app.get("/api/admin/task-groups", async () => loadGroups());

  async function regionsMissing(ids: string[] | undefined) {
    if (!ids?.length) return false;
    const found = await db.select({ id: territories.id }).from(territories).where(inArray(territories.id, [...new Set(ids)]));
    return found.length !== new Set(ids).size;
  }

  async function setGroupRegions(tx: DbOrTx, groupId: string, ids: string[]) {
    await tx.delete(taskGroupTerritories).where(eq(taskGroupTerritories.groupId, groupId));
    const unique = [...new Set(ids)];
    if (unique.length) await tx.insert(taskGroupTerritories).values(unique.map((territoryId) => ({ groupId, territoryId })));
  }

  app.post("/api/admin/task-groups", async (req, reply) => {
    const body = parse(groupBody, req.body, reply);
    if (!body) return;
    if (await regionsMissing(body.territoryIds)) return bad(reply, "territoryIds: no such region");
    const id = await db.transaction(async (tx) => {
      const [row] = await tx.insert(taskGroups).values({ name: body.name, notes: body.notes }).onConflictDoNothing({ target: taskGroups.name }).returning();
      if (row) await setGroupRegions(tx, row.id, body.territoryIds ?? []);
      return row?.id;
    });
    return id ? reply.code(201).send((await loadGroups(id))[0]) : bad(reply, "A group with that name already exists.", 409);
  });

  app.patch<{ Params: { id: string } }>("/api/admin/task-groups/:id", async (req, reply) => {
    const body = parse(groupBody.partial(), req.body, reply);
    if (!body) return;
    if (!uuid.safeParse(req.params.id).success) return bad(reply, "not_found", 404);
    if (await regionsMissing(body.territoryIds)) return bad(reply, "territoryIds: no such region");
    const { territoryIds, ...fields } = body;
    try {
      const found = await db.transaction(async (tx) => {
        const [row] = Object.keys(fields).length
          ? await tx.update(taskGroups).set(fields).where(eq(taskGroups.id, req.params.id)).returning()
          : await tx.select().from(taskGroups).where(eq(taskGroups.id, req.params.id));
        if (row && territoryIds) await setGroupRegions(tx, row.id, territoryIds);
        return !!row;
      });
      return found ? (await loadGroups(req.params.id))[0] : bad(reply, "not_found", 404);
    } catch {
      return bad(reply, "A group with that name already exists.", 409);
    }
  });

  // Deleting a group keeps its tasks (they become ungrouped: usable anywhere).
  app.delete<{ Params: { id: string } }>("/api/admin/task-groups/:id", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return bad(reply, "not_found", 404);
    const [row] = await db.delete(taskGroups).where(eq(taskGroups.id, req.params.id)).returning();
    return row ? { ok: true } : bad(reply, "not_found", 404);
  });

  async function groupExists(id: string | null | undefined) {
    return !id || !!(await db.select({ id: taskGroups.id }).from(taskGroups).where(eq(taskGroups.id, id)))[0];
  }

  app.get("/api/admin/tasks", async () => db.select().from(tasks).orderBy(asc(tasks.name)));

  function normalizeDamage(raw: string | undefined, reply: FastifyReply): string | null | undefined {
    if (raw === undefined) return undefined;
    const dice = parseDice(raw);
    if (!dice) {
      bad(reply, "damage: use dice like 1d6, 2d4+1, 3d8-2, 2d20kh1 (keep highest), 2d20kl1 (keep lowest), 19-10d2, 1d8+1d4-1 (dice and numbers added or taken away), or a number (1-100)");
      return null;
    }
    return formatDice(dice);
  }

  app.post("/api/admin/tasks", async (req, reply) => {
    const body = parse(taskBody, req.body, reply);
    if (!body) return;
    const damage = normalizeDamage(body.damage, reply);
    if (damage === null) return;
    if (!(await groupExists(body.groupId))) return bad(reply, "groupId: no such group");
    const [row] = await db.insert(tasks).values({ ...body, damage: damage! }).returning();
    return reply.code(201).send(row);
  });

  app.patch<{ Params: { id: string } }>("/api/admin/tasks/:id", async (req, reply) => {
    const body = parse(taskBody.partial(), req.body, reply);
    if (!body) return;
    if (!uuid.safeParse(req.params.id).success) return bad(reply, "not_found", 404);
    const damage = normalizeDamage(body.damage, reply);
    if (damage === null) return;
    if (!(await groupExists(body.groupId))) return bad(reply, "groupId: no such group");
    const [row] = await db
      .update(tasks)
      .set({ ...body, ...(damage ? { damage } : {}) })
      .where(eq(tasks.id, req.params.id))
      .returning();
    return row ?? bad(reply, "not_found", 404);
  });

  app.delete<{ Params: { id: string } }>("/api/admin/tasks/:id", async (req, reply) => {
    if (!uuid.safeParse(req.params.id).success) return bad(reply, "not_found", 404);
    const [row] = await db.delete(tasks).where(eq(tasks.id, req.params.id)).returning();
    return row ? { ok: true } : bad(reply, "not_found", 404);
  });
}
