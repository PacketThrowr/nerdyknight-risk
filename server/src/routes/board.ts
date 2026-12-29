import type { FastifyInstance } from "fastify";
import { asc, count, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { maps, regions, teamMembers, teams, territories, territoryLinks } from "../db/schema.js";
import { standings } from "../game/engine.js";
import { getSettings } from "../game/settings.js";

export async function activeMap(db: Db) {
  return (await db.select().from(maps).where(eq(maps.isActive, true)).limit(1))[0] ?? null;
}

// Everything the public map shows, in one response.
// The board as everyone sees it. With points hidden, players get null for
// every team's points (the site shows ???); admins still get them.
export async function loadBoard(db: Db, opts: { isAdmin?: boolean } = {}) {
  const map = await activeMap(db);
  const teamRows = await db
    .select({ id: teams.id, name: teams.name, color: teams.color, god: teams.god, members: count(teamMembers.userId) })
    .from(teams)
    .leftJoin(teamMembers, eq(teamMembers.teamId, teams.id))
    .groupBy(teams.id)
    .orderBy(asc(teams.name));
  const score = await standings(db);
  const settings = await getSettings(db);
  const hide = settings.display.hidePoints && !opts.isAdmin;
  const teamsOut = teamRows.map((t) => ({ ...t, points: hide ? null : (score.get(t.id)?.points ?? 0), held: score.get(t.id)?.held ?? 0 }));
  const game = { running: settings.running, startAt: settings.event.startAt, endAt: settings.event.endAt, pointsHidden: settings.display.hidePoints };
  if (!map) return { map: null, regions: [], territories: [], links: [], teams: teamsOut, game };

  const regionRows = await db.select().from(regions).where(eq(regions.mapId, map.id)).orderBy(asc(regions.name));
  const terrRows = await db.select().from(territories).where(eq(territories.mapId, map.id)).orderBy(asc(territories.name));
  const ids = terrRows.map((t) => t.id);
  const links = ids.length ? await db.select().from(territoryLinks).where(inArray(territoryLinks.aId, ids)) : [];

  return {
    map: {
      id: map.id,
      name: map.name,
      width: map.width,
      height: map.height,
      maxZoom: map.maxZoom,
      status: map.status,
      tileUrl: `/map-files/${map.id}/tiles/{z}/{y}/{x}.webp`,
      blankTileUrl: `/map-files/${map.id}/tiles/blank.png`,
      previewUrl: `/map-files/${map.id}/preview.webp`,
      credit: map.credit,
    },
    regions: regionRows.map(({ id, name, color }) => ({ id, name, color })),
    territories: terrRows.map((t) => ({
      id: t.id,
      name: t.name,
      regionId: t.regionId,
      polygon: t.polygon,
      baseHp: t.baseHp,
      maxHp: t.maxHp,
      currentHp: t.currentHp,
      ownerTeamId: t.ownerTeamId,
      // Region channels are shared by every team, so they're public.
      discordChannelId: t.discordChannelId,
    })),
    links: links.map((l) => [l.aId, l.bId] as [string, string]),
    teams: teamsOut,
    game,
  };
}

export async function boardRoutes(app: FastifyInstance, { db, guildId }: { db: Db; guildId?: string }) {
  app.get("/api/board", async (req) => ({ ...(await loadBoard(db, { isAdmin: !!req.user?.isAdmin })), discordGuildId: guildId ?? null }));
}
