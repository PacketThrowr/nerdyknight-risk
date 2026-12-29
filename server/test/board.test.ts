import { afterEach, expect, test } from "vitest";
import sharp from "sharp";
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { FastifyInstance } from "fastify";
import { setupWithUsers } from "./helpers.js";

type Ctx = Awaited<ReturnType<typeof setupWithUsers>>;
let ctx: Ctx | undefined;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined;
});

async function png(width: number, height: number) {
  return sharp({ create: { width, height, channels: 3, background: { r: 30, g: 90, b: 40 } } }).png().toBuffer();
}

function multipart(file: Buffer, filename: string, fields: Record<string, string> = {}) {
  const boundary = "----nkrtest" + Math.random().toString(16).slice(2);
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  }
  parts.push(
    Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: image/png\r\n\r\n`),
    file,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  );
  return { payload: Buffer.concat(parts), headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}

async function upload(app: FastifyInstance, cookies: Record<string, string>, file: Buffer, fields: Record<string, string> = {}) {
  const { payload, headers } = multipart(file, "world.png", fields);
  return app.inject({ method: "POST", url: "/api/admin/maps", cookies, payload, headers });
}

// Upload a map, wait for tiling, return the board.
async function withMap(c: Ctx, w = 1300, h = 700) {
  const res = await upload(c.app, c.admin, await png(w, h), { name: "Gielinor" });
  expect(res.statusCode).toBe(202);
  await c.jobs.idle();
  return (await c.app.inject("/api/board")).json();
}

const square = (x: number, y: number, s = 100): [number, number][] => [
  [x, y],
  [x + s, y],
  [x + s, y + s],
  [x, y + s],
];

async function territory(c: Ctx, name: string, poly = square(10, 10), extra: Record<string, unknown> = {}) {
  const res = await c.app.inject({ method: "POST", url: "/api/admin/territories", cookies: c.admin, payload: { name, polygon: poly, ...extra } });
  expect(res.statusCode, res.body).toBe(201);
  return res.json();
}

test("the board is public and empty before any map", async () => {
  ctx = await setupWithUsers();
  const board = (await ctx.app.inject("/api/board")).json();
  expect(board).toEqual({ discordGuildId: "111111111111111111", map: null, regions: [], territories: [], links: [], teams: [], game: { running: false, startAt: null, endAt: null, pointsHidden: false } });
});

test("admin endpoints refuse non-admins (403) and visitors (401)", async () => {
  ctx = await setupWithUsers();
  for (const [method, url] of [
    ["GET", "/api/admin/maps"],
    ["POST", "/api/admin/territories"],
    ["POST", "/api/admin/teams"],
    ["GET", "/api/admin/users"],
    ["DELETE", "/api/admin/links"],
  ] as const) {
    expect((await ctx.app.inject({ method, url, cookies: ctx.nonAdmin, payload: {} })).statusCode, `${method} ${url}`).toBe(403);
    expect((await ctx.app.inject({ method, url, payload: {} })).statusCode, `${method} ${url}`).toBe(401);
  }
  const up = await upload(ctx.app, ctx.nonAdmin, await png(300, 300));
  expect(up.statusCode).toBe(403);
});

test("an uploaded map is tiled, becomes active, and its tiles are served", async () => {
  ctx = await setupWithUsers();
  const board = await withMap(ctx);
  expect(board.map).toMatchObject({ name: "Gielinor", width: 1300, height: 700, maxZoom: 3, status: "ready" });

  const tile = await ctx.app.inject(board.map.tileUrl.replace("{z}", "3").replace("{y}", "0").replace("{x}", "0"));
  expect(tile.statusCode).toBe(200);
  expect(tile.headers["content-type"]).toBe("image/webp");
  expect(String(tile.headers["cache-control"])).toContain("immutable");
  expect((await ctx.app.inject(board.map.blankTileUrl)).statusCode).toBe(200);
  expect((await ctx.app.inject(board.map.previewUrl)).statusCode).toBe(200);

  // Only tile files are served: not the original, and no path tricks.
  expect((await ctx.app.inject(`/map-files/${board.map.id}/original`)).statusCode).toBe(404);
  expect((await ctx.app.inject(`/map-files/${board.map.id}/tiles/9/9/9.webp`)).statusCode).toBe(404);
  expect((await ctx.app.inject(`/map-files/../../etc/passwd`)).statusCode).toBe(404);
});

test("uploads that aren't usable images are refused and leave nothing behind", async () => {
  ctx = await setupWithUsers();
  const notImage = await upload(ctx.app, ctx.admin, Buffer.from("hello, not an image"));
  expect(notImage.statusCode).toBe(400);
  const tiny = await upload(ctx.app, ctx.admin, await png(100, 100));
  expect(tiny.statusCode).toBe(400);
  expect(tiny.json().error).toMatch(/at least 256/);
  expect((await ctx.app.inject({ url: "/api/admin/maps", cookies: ctx.admin })).json()).toEqual([]);
});

test("a second map doesn't replace the active one until it's activated", async () => {
  ctx = await setupWithUsers();
  const first = await withMap(ctx);
  const second = await upload(ctx.app, ctx.admin, await png(600, 400), { name: "Zeah" });
  await ctx.jobs.idle();
  expect((await ctx.app.inject("/api/board")).json().map.id).toBe(first.map.id);

  const act = await ctx.app.inject({ method: "POST", url: `/api/admin/maps/${second.json().id}/activate`, cookies: ctx.admin });
  expect(act.statusCode).toBe(200);
  expect((await ctx.app.inject("/api/board")).json().map.name).toBe("Zeah");

  const del = await ctx.app.inject({ method: "DELETE", url: `/api/admin/maps/${first.map.id}`, cookies: ctx.admin });
  expect(del.statusCode).toBe(200);
  expect(existsSync(join(ctx.config.DATA_DIR, "maps", first.map.id))).toBe(false);
});

test("territories: created on the active map, in bounds, with sane HP", async () => {
  ctx = await setupWithUsers();
  expect(
    (await ctx.app.inject({ method: "POST", url: "/api/admin/territories", cookies: ctx.admin, payload: { name: "X", polygon: square(0, 0) } })).statusCode,
  ).toBe(409); // no map yet
  await withMap(ctx);

  const t = await territory(ctx, "Varrock", [[10.4, 10.6], [200, 10], [200, 200]], { baseHp: 8, maxHp: 12 });
  expect(t).toMatchObject({ name: "Varrock", baseHp: 8, maxHp: 12, currentHp: 8, ownerTeamId: null, polygon: [[10, 11], [200, 10], [200, 200]] });

  const bad = async (payload: object) =>
    (await ctx!.app.inject({ method: "POST", url: "/api/admin/territories", cookies: ctx!.admin, payload })).json().error;
  expect(await bad({ name: "Out", polygon: square(1250, 10) })).toMatch(/inside the map/);
  expect(await bad({ name: "Line", polygon: [[0, 0], [5, 5]] })).toMatch(/polygon/);
  expect(await bad({ name: "HP", polygon: square(10, 10), baseHp: 10, maxHp: 5 })).toMatch(/maxHp/);
  expect(await bad({ name: "", polygon: square(10, 10) })).toMatch(/name/);

  const edit = await ctx.app.inject({ method: "PATCH", url: `/api/admin/territories/${t.id}`, cookies: ctx.admin, payload: { name: "Varrock Palace", baseHp: 11 } });
  expect(edit.statusCode).toBe(200);
  expect(edit.json()).toMatchObject({ name: "Varrock Palace", baseHp: 11, maxHp: 12, currentHp: 11 });
}, 30000);

test("editing an unowned territory's base HP resets its current HP", async () => {
  ctx = await setupWithUsers();
  await withMap(ctx);
  const t = await territory(ctx, "Lumbridge", square(10, 10), { baseHp: 5, maxHp: 20 });
  const edit = await ctx.app.inject({ method: "PATCH", url: `/api/admin/territories/${t.id}`, cookies: ctx.admin, payload: { baseHp: 9 } });
  expect(edit.json()).toMatchObject({ baseHp: 9, currentHp: 9, maxHp: 20 });
  const tooHigh = await ctx.app.inject({ method: "PATCH", url: `/api/admin/territories/${t.id}`, cookies: ctx.admin, payload: { baseHp: 25 } });
  expect(tooHigh.statusCode).toBe(400);
});

test("regions group territories; deleting a region keeps its territories", async () => {
  ctx = await setupWithUsers();
  await withMap(ctx);
  const region = (await ctx.app.inject({ method: "POST", url: "/api/admin/regions", cookies: ctx.admin, payload: { name: "Misthalin", color: "#3a7bd5" } })).json();
  const t = await territory(ctx, "Draynor", square(10, 10), { regionId: region.id });
  expect(t.regionId).toBe(region.id);
  expect((await ctx.app.inject({ method: "POST", url: "/api/admin/territories", cookies: ctx.admin, payload: { name: "Y", polygon: square(0, 0), regionId: "00000000-0000-0000-0000-000000000000" } })).statusCode).toBe(400);
  expect((await ctx.app.inject({ method: "POST", url: "/api/admin/regions", cookies: ctx.admin, payload: { name: "Bad", color: "blue" } })).statusCode).toBe(400);

  await ctx.app.inject({ method: "DELETE", url: `/api/admin/regions/${region.id}`, cookies: ctx.admin });
  const board = (await ctx.app.inject("/api/board")).json();
  expect(board.regions).toEqual([]);
  expect(board.territories[0]).toMatchObject({ name: "Draynor", regionId: null });
});

test("links connect two territories once, in either order, and can be removed", async () => {
  ctx = await setupWithUsers();
  await withMap(ctx);
  const a = await territory(ctx, "A", square(10, 10));
  const b = await territory(ctx, "B", square(200, 10));
  const link = (aId: string, bId: string, method: "POST" | "DELETE" = "POST") =>
    ctx!.app.inject({ method, url: "/api/admin/links", cookies: ctx!.admin, payload: { aId, bId } });

  expect((await link(a.id, b.id)).statusCode).toBe(201);
  expect((await link(b.id, a.id)).statusCode).toBe(201); // same pair: no duplicate
  let board = (await ctx.app.inject("/api/board")).json();
  expect(board.links).toEqual([[a.id < b.id ? a.id : b.id, a.id < b.id ? b.id : a.id]]);

  expect((await link(a.id, a.id)).statusCode).toBe(400);
  expect((await link(a.id, "00000000-0000-0000-0000-000000000000")).statusCode).toBe(404);

  await link(b.id, a.id, "DELETE");
  board = (await ctx.app.inject("/api/board")).json();
  expect(board.links).toEqual([]);

  // Deleting a territory removes its links.
  await link(a.id, b.id);
  await ctx.app.inject({ method: "DELETE", url: `/api/admin/territories/${a.id}`, cookies: ctx.admin });
  expect((await ctx.app.inject("/api/board")).json().links).toEqual([]);
});

test("teams: unique names, members move between teams, counts on the board", async () => {
  ctx = await setupWithUsers();
  const red = (await ctx.app.inject({ method: "POST", url: "/api/admin/teams", cookies: ctx.admin, payload: { name: "Red Knights", god: "zamorak", color: "#c0392b" } })).json();
  const blue = (await ctx.app.inject({ method: "POST", url: "/api/admin/teams", cookies: ctx.admin, payload: { name: "Blue Knights", god: "saradomin", color: "#2e86de" } })).json();
  expect((await ctx.app.inject({ method: "POST", url: "/api/admin/teams", cookies: ctx.admin, payload: { name: "Red Knights", god: "zamorak", color: "#000000" } })).statusCode).toBe(409);

  const users = (await ctx.app.inject({ url: "/api/admin/users", cookies: ctx.admin })).json();
  const player = users.find((u: { username: string }) => u.username === "player");
  expect(users).toHaveLength(2); // the admin, and the player
  expect(player.teamId).toBeNull();

  await ctx.app.inject({ method: "PUT", url: `/api/admin/teams/${red.id}/members/${player.id}`, cookies: ctx.admin });
  await ctx.app.inject({ method: "PUT", url: `/api/admin/teams/${blue.id}/members/${player.id}`, cookies: ctx.admin });
  const teams = (await ctx.app.inject("/api/board")).json().teams;
  expect(teams).toEqual([
    { id: blue.id, name: "Blue Knights", color: "#2e86de", god: "saradomin", members: 1, points: 0, held: 0 },
    { id: red.id, name: "Red Knights", color: "#c0392b", god: "zamorak", members: 0, points: 0, held: 0 },
  ]);

  await ctx.app.inject({ method: "DELETE", url: `/api/admin/teams/${blue.id}/members/${player.id}`, cookies: ctx.admin });
  expect((await ctx.app.inject("/api/board")).json().teams.every((t: { members: number }) => t.members === 0)).toBe(true);
});

test("tasks: damage must be valid dice and is stored in canonical form", async () => {
  ctx = await setupWithUsers();
  const ok = await ctx.app.inject({ method: "POST", url: "/api/admin/tasks", cookies: ctx.admin, payload: { name: "Abyssal whip", category: "Slayer", damage: " 2D6 + 1 " } });
  expect(ok.statusCode).toBe(201);
  expect(ok.json()).toMatchObject({ name: "Abyssal whip", damage: "2d6+1", isActive: true });

  const bad = await ctx.app.inject({ method: "POST", url: "/api/admin/tasks", cookies: ctx.admin, payload: { name: "Nope", damage: "lots" } });
  expect(bad.statusCode).toBe(400);
  expect(bad.json().error).toMatch(/damage/);

  const edit = await ctx.app.inject({ method: "PATCH", url: `/api/admin/tasks/${ok.json().id}`, cookies: ctx.admin, payload: { damage: "3", isActive: false } });
  expect(edit.json()).toMatchObject({ damage: "3", isActive: false });
  expect((await ctx.app.inject({ url: "/api/admin/tasks", cookies: ctx.admin })).json()).toHaveLength(1);
});
