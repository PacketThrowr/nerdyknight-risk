import type { FastifyInstance } from "fastify";
import { asc, count, eq, inArray } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { maps, regions, teamMembers, teams, territories, territoryLinks } from "../db/schema.js";

export async function activeMap(db: Db) {
  return (await db.select().from(maps).where(eq(maps.isActive, true)).limit(1))[0] ?? null;
}

// Everything the public map shows, in one response.
export async function loadBoard(db: Db) {
  const map = await activeMap(db);
  const teamRows = await db
    .select({ id: teams.id, name: teams.name, color: teams.color, members: count(teamMembers.userId) })
    .from(teams)
    .leftJoin(teamMembers, eq(teamMembers.teamId, teams.id))
    .groupBy(teams.id)
    .orderBy(asc(teams.name));
  if (!map) return { map: null, regions: [], territories: [], links: [], teams: teamRows };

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
    })),
    links: links.map((l) => [l.aId, l.bId] as [string, string]),
    teams: teamRows,
  };
}

export async function boardRoutes(app: FastifyInstance, { db }: { db: Db }) {
  app.get("/api/board", async () => loadBoard(db));
}
