import { afterEach, expect, test } from "vitest";
import sharp from "sharp";
import { tick } from "../src/game/engine.js";
import { putClock } from "../src/game/settings.js";
import type { LiveMessage } from "../src/game/bus.js";
import { COMMANDS } from "../src/discord/interactions.js";
import { fakeDiscord, fakeDiscordState, PLAYER, RIVAL, setup, setupWithUsers, signedInteraction, slash, testConfig, waitFor } from "./helpers.js";

type Ctx = Awaited<ReturnType<typeof setupWithUsers>>;
let ctx: Ctx | undefined;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined;
});

const RED_CH = "500000000000000001";
const BLUE_CH = "500000000000000002";
const ANNOUNCE_CH = "500000000000000009";
const REVIEW_CH = "500000000000000008";
const STRING = 3, ATTACHMENT = 11;

const png = (w = 300, h = 300) => sharp({ create: { width: w, height: h, channels: 3, background: { r: 10, g: 60, b: 90 } } }).png().toBuffer();

function multipart(file: Buffer, fields: Record<string, string>, filename = "shot.png") {
  const boundary = "----nkr" + Math.random().toString(16).slice(2);
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: image/png\r\n\r\n`), file, Buffer.from(`\r\n--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}

const sq = (x: number, y = 10, s = 80): [number, number][] => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];

// A board: A - B - C in a line, D on its own. Red (#red-knights) holds A; Blue (#blue-knights) holds D.
async function world(c: Ctx) {
  const inj = (method: string, url: string, payload?: unknown, cookies = c.admin) =>
    c.app.inject({ method: method as "POST", url, payload: payload as object, cookies });
  const up = multipart(await png(1000, 600), { name: "W" }, "w.png");
  expect((await c.app.inject({ method: "POST", url: "/api/admin/maps", cookies: c.admin, ...up })).statusCode).toBe(202);
  await c.jobs.idle();
  const T: Record<string, { id: string }> = {};
  for (const [name, x] of [["A", 10], ["B", 200], ["C", 400], ["D", 700]] as const)
    T[name] = (await inj("POST", "/api/admin/territories", { name, polygon: sq(x), baseHp: 10, maxHp: 15 })).json();
  await inj("POST", "/api/admin/links", { aId: T.A!.id, bId: T.B!.id });
  await inj("POST", "/api/admin/links", { aId: T.B!.id, bId: T.C!.id });
  const red = (await inj("POST", "/api/admin/teams", { name: "Red", god: "zamorak", color: "#c0392b", discordChannelId: RED_CH })).json();
  const blue = (await inj("POST", "/api/admin/teams", { name: "Blue", god: "saradomin", color: "#2e86de", discordChannelId: BLUE_CH })).json();
  expect([red.discordChannelId, blue.discordChannelId]).toEqual([RED_CH, BLUE_CH]);
  expect((await inj("PATCH", `/api/admin/territories/${T.A!.id}/state`, { ownerTeamId: red.id })).statusCode).toBe(200);
  expect((await inj("PATCH", `/api/admin/territories/${T.D!.id}/state`, { ownerTeamId: blue.id })).statusCode).toBe(200);
  const slayer = (await inj("POST", "/api/admin/task-groups", { name: "Slayer" })).json();
  const five = (await inj("POST", "/api/admin/tasks", { name: "Whip", damage: "5", groupId: slayer.id })).json();
  const big = (await inj("POST", "/api/admin/tasks", { name: "Pet", damage: "50" })).json();
  const dice = (await inj("POST", "/api/admin/tasks", { name: "Dice", damage: "2d6+1" })).json();
  return { T, red, blue, five, big, dice, inj };
}

const start = (c: Ctx) => c.app.inject({ method: "POST", url: "/api/admin/game", cookies: c.admin, payload: { running: true } });
const board = async (c: Ctx) => (await c.app.inject("/api/board")).json();
const terr = async (c: Ctx, id: string) => (await board(c)).territories.find((t: { id: string }) => t.id === id);
const approve = (c: Ctx, id: string, territoryId?: string) =>
  c.app.inject({ method: "POST", url: `/api/admin/submissions/${id}/approve`, cookies: c.admin, payload: territoryId ? { territoryId } : {} });
const queue = async (c: Ctx) => (await c.app.inject({ url: "/api/admin/submissions", cookies: c.admin })).json();

let shotSeq = 0;
// /submit as Discord sends it; waits for the bot to finish its reply.
type DiscordUser = { id: string; username: string; global_name?: string | null };
async function submit(c: Ctx, opts: { taskId: string; territoryId: string; channel?: string; user?: DiscordUser; file?: Buffer; size?: number; note?: string }) {
  const url = `https://cdn.discordapp.com/attachments/1/${++shotSeq}/shot.png`;
  const file = opts.file ?? (await png());
  c.discord.attachments.set(url, file);
  const options = [
    { name: "task", type: STRING, value: opts.taskId },
    { name: "target", type: STRING, value: opts.territoryId },
    { name: "screenshot", type: ATTACHMENT, value: "a1" },
    ...(opts.note ? [{ name: "note", type: STRING, value: opts.note }] : []),
  ];
  const body = slash("submit", opts.channel ?? RED_CH, opts.user ?? PLAYER, options, { a1: { url, size: opts.size ?? file.length, filename: "shot.png" } });
  const res = await c.app.inject(signedInteraction(body));
  if (res.json().type !== 5) return { immediate: res.json(), reply: null as null | Record<string, unknown> };
  const reply = await waitFor(() => c.discord.replies.find((r) => r.token === body.token));
  return { immediate: res.json(), reply: reply.body };
}

// ---------------------------------------------------------- the endpoint

test("interactions: only correctly signed, fresh requests are accepted", async () => {
  ctx = await setupWithUsers();
  expect((await ctx.app.inject(signedInteraction({ type: 1 }))).json()).toEqual({ type: 1 }); // PING -> PONG
  expect((await ctx.app.inject(signedInteraction({ type: 1 }, { badSignature: true }))).statusCode).toBe(401);
  expect((await ctx.app.inject(signedInteraction({ type: 1 }, { timestamp: Math.floor(Date.now() / 1000) - 3600 }))).statusCode).toBe(401);
  const unsigned = signedInteraction({ type: 1 });
  expect((await ctx.app.inject({ ...unsigned, headers: { "content-type": "application/json" } })).statusCode).toBe(401);
  // The JSON parser elsewhere is unaffected by the raw-body parser here.
  expect((await ctx.app.inject({ method: "POST", url: "/api/admin/regions", cookies: ctx.admin, payload: { name: "x" } })).statusCode).toBe(409);
});

test("interactions: without a public key the endpoint says so", async () => {
  const c = await setup(testConfig({ DISCORD_PUBLIC_KEY: "" }), fakeDiscord(fakeDiscordState({ id: "1", username: "a", member: null })));
  try {
    expect((await c.app.inject(signedInteraction({ type: 1 }))).statusCode).toBe(503);
  } finally {
    await c.close();
  }
});

test("commands only work in a team's channel; info commands answer there", async () => {
  ctx = await setupWithUsers();
  await world(ctx);
  await start(ctx);
  const other = (await ctx.app.inject(signedInteraction(slash("targets", "500000000000000099")))).json();
  expect(other.data).toMatchObject({ flags: 64 });
  expect(other.data.content).toMatch(/team's channel/);

  const targets = (await ctx.app.inject(signedInteraction(slash("targets", RED_CH)))).json();
  expect(targets.data.content).toMatch(/Red\*\* can attack/);
  expect(targets.data.content).toMatch(/\*\*B\*\* 10\/15 HP · unclaimed/);
  expect(targets.data.content).not.toMatch(/\*\*C\*\*/);
  const held = (await ctx.app.inject(signedInteraction(slash("territories", RED_CH)))).json();
  expect(held.data.content).toMatch(/holds 1:[\s\S]*\*\*A\*\* 10\/15 HP/);
  expect((await ctx.app.inject(signedInteraction(slash("tasks", "500000000000000099")))).json().data.content).toMatch(/__Slayer__\n• \*\*Whip\*\* — 5[\s\S]*__Other__ \(count anywhere\)/);
  expect((await ctx.app.inject(signedInteraction(slash("standings", RED_CH)))).json().data.content).toMatch(/Standings:[\s\S]*Red/);
  expect((await ctx.app.inject(signedInteraction(slash("targets", BLUE_CH)))).json().data.content).toMatch(/can't attack anything/);
});

test("autocomplete: tasks by name, and only the channel team's valid targets", async () => {
  ctx = await setupWithUsers();
  const { T } = await world(ctx);
  const ac = (channel: string, name: string, value: string) =>
    ctx!.app.inject(signedInteraction(slash("submit", channel, PLAYER, [{ name, type: STRING, value, focused: true }], undefined, 4)));
  const tasks = (await ac(RED_CH, "task", "wh")).json();
  expect(tasks.type).toBe(8);
  expect(tasks.data.choices).toEqual([{ name: "Whip (5) · Slayer", value: expect.any(String) }]);
  // Searching by group name finds its tasks too.
  expect((await ac(RED_CH, "task", "slay")).json().data.choices.map((c: { name: string }) => c.name)).toEqual(["Whip (5) · Slayer"]);
  expect((await ac(RED_CH, "target", "")).json().data.choices).toEqual([{ name: "B — 10/15 HP (unclaimed)", value: T.B!.id }]);
  expect((await ac(BLUE_CH, "target", "")).json().data.choices).toEqual([]);
  expect((await ac("500000000000000099", "target", "")).json().data.choices).toEqual([]);
});

// ------------------------------------------------------------- /submit

test("/submit: records the claim, puts the player on the channel's team, pings the review channel", async () => {
  ctx = await setupWithUsers();
  const { T, five, red, inj } = await world(ctx);
  const current = (await inj("GET", "/api/admin/settings")).json();
  await inj("PUT", "/api/admin/settings", { ...current, running: undefined, discord: { announceChannelId: ANNOUNCE_CH, reviewChannelId: REVIEW_CH } });

  const paused = await submit(ctx, { taskId: five.id, territoryId: T.B!.id });
  expect(paused.reply!.content).toMatch(/paused/);
  await start(ctx);

  const r = await submit(ctx, { taskId: five.id, territoryId: T.B!.id, note: "gz me" });
  expect(r.reply!.content).toMatch(new RegExp(`<@${PLAYER.id}> claims \\*\\*Whip\\*\\* \\(5\\) against \\*\\*B\\*\\*`));
  expect(r.reply!.allowed_mentions).toEqual({ users: [PLAYER.id] });

  const q = await queue(ctx);
  expect(q.submissions).toHaveLength(1);
  expect(q.submissions[0]).toMatchObject({ source: "discord", note: "gz me", player: { name: "Player One" }, team: { name: "Red" }, territory: { name: "B" } });
  const users = (await inj("GET", "/api/admin/users")).json();
  expect(users.find((u: { username: string; teamId: string | null }) => u.username === "player" && u.teamId === red.id)).toBeTruthy();
  const review = await waitFor(() => ctx!.discord.messages.find((m) => m.channelId === REVIEW_CH));
  expect(String(review.body.content)).toMatch(/Player One\*\* \(Red\) claims \*\*Whip\*\* against \*\*B\*\*.*#\/submissions/);
});

test("/submit: refuses bad targets, non-images and oversized files, with a reason", async () => {
  ctx = await setupWithUsers();
  const { T, five } = await world(ctx);
  await start(ctx);
  expect((await submit(ctx, { taskId: five.id, territoryId: T.C!.id })).reply!.content).toMatch(/C isn't next to any territory your team holds/);
  expect((await submit(ctx, { taskId: five.id, territoryId: T.A!.id })).reply!.content).toMatch(/A already belongs to this team/);
  expect((await submit(ctx, { taskId: five.id, territoryId: T.B!.id, file: Buffer.from("not an image") })).reply!.content).toMatch(/PNG, JPEG or WebP/);
  const big = await submit(ctx, { taskId: five.id, territoryId: T.B!.id, size: 20 * 1024 * 1024 });
  expect(big.immediate.data.content).toMatch(/too large/);
  const freeText = await ctx.app.inject(signedInteraction(slash("submit", RED_CH, PLAYER, [
    { name: "task", type: STRING, value: "abyssal whip" },
    { name: "target", type: STRING, value: T.B!.id },
    { name: "screenshot", type: ATTACHMENT, value: "a1" },
  ], { a1: { url: "https://cdn.discordapp.com/x.png", size: 10, filename: "x.png" } })));
  expect(freeText.json().data.content).toMatch(/Pick the task from the list/);
  expect((await queue(ctx)).submissions).toEqual([]);
});

test("screenshots: admins only", async () => {
  ctx = await setupWithUsers();
  const { T, five } = await world(ctx);
  await start(ctx);
  await submit(ctx, { taskId: five.id, territoryId: T.B!.id });
  const url = (await queue(ctx)).submissions[0].screenshotUrl;
  const res = await ctx.app.inject({ url, cookies: ctx.admin });
  expect(res.statusCode).toBe(200);
  expect(res.headers["content-type"]).toBe("image/png");
  expect((await ctx.app.inject({ url, cookies: ctx.nonAdmin })).statusCode).toBe(404);
  expect((await ctx.app.inject({ url })).statusCode).toBe(401);
});

// ----------------------------------------------- approval and the results

test("approval rolls and posts the result in the team's channel; a capture goes to everyone involved", async () => {
  ctx = await setupWithUsers();
  const { T, five, red, blue, inj } = await world(ctx);
  const current = (await inj("GET", "/api/admin/settings")).json();
  await inj("PUT", "/api/admin/settings", { ...current, running: undefined, discord: { announceChannelId: ANNOUNCE_CH, reviewChannelId: null } });
  await start(ctx);

  await submit(ctx, { taskId: five.id, territoryId: T.B!.id });
  const s1 = (await queue(ctx)).submissions[0];
  expect((await approve(ctx, s1.id)).json()).toMatchObject({ dice: "5", total: 5, hpBefore: 10, hpAfter: 5, captured: false });
  const hit = await waitFor(() => ctx!.discord.messages.find((m) => m.channelId === RED_CH));
  expect(hit.body.content).toBe(`<@${PLAYER.id}>`);
  expect((hit.body.embeds as { title: string; description: string }[])[0]).toMatchObject({ title: "🎲 Whip: 5 → 5", description: "**B** takes **5** damage: **5**/15 HP left." });
  expect((await approve(ctx, s1.id)).json().error).toMatch(/already approved/);

  await submit(ctx, { taskId: five.id, territoryId: T.B!.id });
  const s2 = (await queue(ctx)).submissions[0];
  expect((await approve(ctx, s2.id)).json()).toMatchObject({ captured: true, hpAfter: 10 });
  expect(await terr(ctx, T.B!.id)).toMatchObject({ ownerTeamId: red.id, currentHp: 10 });
  const announce = await waitFor(() => ctx!.discord.messages.find((m) => m.channelId === ANNOUNCE_CH && JSON.stringify(m.body).includes("captured")));
  expect((announce.body.embeds as { title: string }[])[0]!.title).toBe("🏴 Red captured B!");
  expect((await board(ctx)).teams.find((t: { id: string }) => t.id === red.id)).toMatchObject({ points: 20, held: 2 });

  // Blue takes B back: Red's channel hears about it.
  await inj("PATCH", `/api/admin/territories/${T.C!.id}/state`, { ownerTeamId: blue.id });
  await submit(ctx, { taskId: five.id, territoryId: T.B!.id, channel: BLUE_CH, user: RIVAL });
  await submit(ctx, { taskId: five.id, territoryId: T.B!.id, channel: BLUE_CH, user: RIVAL });
  for (const s of (await queue(ctx)).submissions) await approve(ctx, s.id);
  const lost = await waitFor(() => ctx!.discord.messages.find((m) => m.channelId === RED_CH && JSON.stringify(m.body).includes("took B from you")));
  expect((lost.body.embeds as { description: string }[])[0]!.description).toBe("Taken from **Red**.");
});

test("rejection tells the player why, in the team's channel", async () => {
  ctx = await setupWithUsers();
  const { T, five } = await world(ctx);
  await start(ctx);
  await submit(ctx, { taskId: five.id, territoryId: T.B!.id });
  const s = (await queue(ctx)).submissions[0];
  const url = `/api/admin/submissions/${s.id}/reject`;
  expect((await ctx.app.inject({ method: "POST", url, cookies: ctx.admin, payload: {} })).statusCode).toBe(400);
  expect((await ctx.app.inject({ method: "POST", url, cookies: ctx.admin, payload: { reason: "Screenshot is cropped" } })).statusCode).toBe(200);
  const msg = await waitFor(() => ctx!.discord.messages.find((m) => m.channelId === RED_CH));
  expect(msg.body.content).toBe(`❌ <@${PLAYER.id}>, your **Whip** claim was rejected: Screenshot is cropped`);
  expect((await terr(ctx, T.B!.id)).currentHp).toBe(10);
});

test("overkill doesn't earn damage points beyond the HP that was left", async () => {
  ctx = await setupWithUsers();
  const { T, big, red } = await world(ctx);
  await start(ctx);
  await submit(ctx, { taskId: big.id, territoryId: T.B!.id });
  expect((await approve(ctx, (await queue(ctx)).submissions[0].id)).json()).toMatchObject({ total: 50, hpBefore: 10, captured: true });
  expect((await board(ctx)).teams.find((t: { id: string }) => t.id === red.id).points).toBe(10 + 10);
});

test("dice tasks roll with the server's rng", async () => {
  ctx = await setupWithUsers({ rng: () => 0.5 }); // every d6 rolls 4
  const { T, dice } = await world(ctx);
  await start(ctx);
  await submit(ctx, { taskId: dice.id, territoryId: T.B!.id });
  expect((await approve(ctx, (await queue(ctx)).submissions[0].id)).json()).toMatchObject({ dice: "2d6+1", rolls: [4, 4], total: 9, hpAfter: 1 });
});

test("reviewers can redirect an attack, but only to a valid target", async () => {
  ctx = await setupWithUsers();
  const { T, big, five } = await world(ctx);
  await start(ctx);
  await submit(ctx, { taskId: big.id, territoryId: T.B!.id });
  await approve(ctx, (await queue(ctx)).submissions[0].id); // Red holds A and B
  await submit(ctx, { taskId: five.id, territoryId: T.C!.id });
  const s = (await queue(ctx)).submissions[0];
  expect((await approve(ctx, s.id, T.D!.id)).json().error).toMatch(/isn't next to any territory/);
  expect((await approve(ctx, s.id, T.A!.id)).json().error).toMatch(/already belongs/);
  expect((await approve(ctx, s.id, T.C!.id)).json()).toMatchObject({ territoryId: T.C!.id, hpAfter: 5 });
});

test("a target that became invalid after submitting must be redirected", async () => {
  ctx = await setupWithUsers();
  const { T, five, blue, inj } = await world(ctx);
  await start(ctx);
  await submit(ctx, { taskId: five.id, territoryId: T.B!.id });
  await inj("PATCH", `/api/admin/territories/${T.A!.id}/state`, { ownerTeamId: blue.id }); // Red loses its only link
  expect((await approve(ctx, (await queue(ctx)).submissions[0].id)).statusCode).toBe(409);
  expect((await terr(ctx, T.B!.id)).currentHp).toBe(10);
});

// ----------------------------------------------------------- the clock

test("regeneration and holding points: whole intervals, only while running, no catch-up after a pause", async () => {
  ctx = await setupWithUsers();
  const { T, red, inj } = await world(ctx);
  await start(ctx);
  await inj("PATCH", `/api/admin/territories/${T.A!.id}/state`, { currentHp: 3 });
  const t0 = new Date("2027-01-01T00:00:00Z");
  await putClock(ctx.db, { lastRegenAt: t0.toISOString(), lastHoldAt: t0.toISOString() });

  expect(await tick(ctx.db, new Date(t0.getTime() + 125 * 60_000))).toEqual({ regenIntervals: 2, holdHours: 2 });
  expect((await terr(ctx, T.A!.id)).currentHp).toBe(5);
  expect((await terr(ctx, T.B!.id)).currentHp).toBe(10); // unowned: no regen
  expect((await board(ctx)).teams.find((t: { id: string }) => t.id === red.id).points).toBe(2);
  expect(await tick(ctx.db, new Date(t0.getTime() + 125 * 60_000))).toEqual({ regenIntervals: 0, holdHours: 0 });
  await tick(ctx.db, new Date(t0.getTime() + 30 * 3_600_000));
  expect((await terr(ctx, T.A!.id)).currentHp).toBe(15); // capped at max

  await ctx.app.inject({ method: "POST", url: "/api/admin/game", cookies: ctx.admin, payload: { running: false } });
  expect(await tick(ctx.db, new Date(t0.getTime() + 100 * 3_600_000))).toEqual({ regenIntervals: 0, holdHours: 0 });
  const before = (await board(ctx)).teams.find((t: { id: string }) => t.id === red.id).points;
  await start(ctx);
  expect(await tick(ctx.db, new Date(Date.now() + 10 * 60_000))).toEqual({ regenIntervals: 0, holdHours: 0 });
  expect((await board(ctx)).teams.find((t: { id: string }) => t.id === red.id).points).toBe(before);
});

// ------------------------------------------------------ admin settings

test("settings: validated (including Discord channel ids), and they change the rules", async () => {
  ctx = await setupWithUsers();
  const { T, big, red } = await world(ctx);
  const put = (payload: unknown) => ctx!.app.inject({ method: "PUT", url: "/api/admin/settings", cookies: ctx!.admin, payload: payload as object });
  const current = (await ctx.app.inject({ url: "/api/admin/settings", cookies: ctx.admin })).json();
  expect(current).toMatchObject({ running: false, regen: { amount: 1, everyMinutes: 60 }, points: { perCapture: 10 }, discord: { announceChannelId: null } });
  expect((await put({ ...current, regen: { ...current.regen, everyMinutes: 0 } })).statusCode).toBe(400);
  expect((await put({ ...current, discord: { announceChannelId: "general", reviewChannelId: null } })).json().error).toMatch(/Discord id/);
  const next = { regen: current.regen, points: { perCapture: 100, perDamage: 0, perTerritoryPerHour: 3 }, capture: { hpAfterCapture: "max" }, discord: current.discord };
  expect((await put(next)).json()).toMatchObject({ ...next, running: false });
  expect((await ctx.app.inject({ method: "PUT", url: "/api/admin/settings", cookies: ctx.nonAdmin, payload: next })).statusCode).toBe(403);

  await start(ctx);
  await submit(ctx, { taskId: big.id, territoryId: T.B!.id });
  expect((await approve(ctx, (await queue(ctx)).submissions[0].id)).json()).toMatchObject({ captured: true, hpAfter: 15 });
  expect((await board(ctx)).teams.find((t: { id: string }) => t.id === red.id).points).toBe(100);
});

test("teams: one Discord channel per team", async () => {
  ctx = await setupWithUsers();
  const { blue, inj } = await world(ctx);
  const res = await inj("PATCH", `/api/admin/teams/${blue.id}`, { discordChannelId: RED_CH });
  expect(res.statusCode).toBe(409);
  expect(res.json().error).toMatch(/already another team's/);
  expect((await inj("PATCH", `/api/admin/teams/${blue.id}`, { discordChannelId: "blue" })).statusCode).toBe(400);
  expect((await inj("PATCH", `/api/admin/teams/${blue.id}`, { discordChannelId: null })).json().discordChannelId).toBeNull();
  const list = (await inj("GET", "/api/admin/teams")).json();
  expect(list.map((t: { name: string; discordChannelId: string | null }) => [t.name, t.discordChannelId])).toEqual([["Blue", null], ["Red", RED_CH]]);
  expect((await ctx.app.inject({ url: "/api/admin/teams", cookies: ctx.nonAdmin })).statusCode).toBe(403);
  // The public board doesn't expose channels.
  expect(JSON.stringify((await board(ctx)).teams)).not.toContain(RED_CH);
});

test("admin Discord page: bot status, the server's text channels, command registration", async () => {
  ctx = await setupWithUsers();
  const status = (await ctx.app.inject({ url: "/api/admin/discord", cookies: ctx.admin })).json();
  expect(status).toMatchObject({ tokenSet: true, publicKeySet: true, error: null, bot: { username: "NerdyKnights Risk" }, guild: { name: "NerdyKnights" } });
  expect(status.interactionsUrl).toBe("http://localhost:8080/api/discord/interactions");
  expect(status.inviteUrl).toMatch(/scope=bot\+applications\.commands/);
  expect(status.channels).toEqual([
    { id: "500000000000000009", name: "announcements", category: null },
    { id: "500000000000000001", name: "red-knights", category: "Teams" },
    { id: "500000000000000002", name: "blue-knights", category: "Teams" },
  ]);
  const reg = await ctx.app.inject({ method: "POST", url: "/api/admin/discord/commands", cookies: ctx.admin });
  expect(reg.json().registered).toEqual(["submit", "targets", "territories", "tasks", "standings"]);
  expect(ctx.discord.commands).toEqual(COMMANDS);

  ctx.discord.botVisible = false;
  expect((await ctx.app.inject({ url: "/api/admin/discord", cookies: ctx.admin })).json().error).toMatch(/invite it/);
  expect((await ctx.app.inject({ url: "/api/admin/discord", cookies: ctx.nonAdmin })).statusCode).toBe(403);
});

test("admin overrides: owner and HP, bounded, logged", async () => {
  ctx = await setupWithUsers();
  const { T, blue, inj } = await world(ctx);
  expect((await inj("PATCH", `/api/admin/territories/${T.C!.id}/state`, { currentHp: 99 })).statusCode).toBe(400);
  expect((await inj("PATCH", `/api/admin/territories/${T.C!.id}/state`, { ownerTeamId: "00000000-0000-0000-0000-000000000000" })).statusCode).toBe(400);
  expect((await inj("PATCH", `/api/admin/territories/${T.C!.id}/state`, { ownerTeamId: blue.id, currentHp: 12 })).json()).toMatchObject({ ownerTeamId: blue.id, currentHp: 12 });
  const feed = (await ctx.app.inject("/api/events")).json();
  expect(feed.slice(0, 2).map((e: { type: string }) => e.type)).toEqual(["admin_hp", "admin_owner"]);
});

test("public: tasks list and map credit", async () => {
  ctx = await setupWithUsers();
  await world(ctx);
  // Grouped first (by group name), ungrouped last.
  const list = (await ctx.app.inject("/api/tasks")).json();
  expect(list.map((t: { name: string; group: { name: string } | null }) => [t.name, t.group?.name ?? null])).toEqual([["Whip", "Slayer"], ["Dice", null], ["Pet", null]]);
  const id = (await board(ctx)).map.id;
  await ctx.app.inject({ method: "PATCH", url: `/api/admin/maps/${id}`, cookies: ctx.admin, payload: { credit: "Map: OSRS Wiki (CC BY-NC-SA 3.0) · © Jagex" } });
  expect((await board(ctx)).map.credit).toBe("Map: OSRS Wiki (CC BY-NC-SA 3.0) · © Jagex");
  // Players don't submit on the website any more.
  expect((await ctx.app.inject({ method: "POST", url: "/api/submissions", cookies: ctx.nonAdmin })).statusCode).toBe(404);
  expect((await ctx.app.inject({ url: "/api/play", cookies: ctx.nonAdmin })).statusCode).toBe(404);
});

test("live bus: approvals publish the events and a board refresh", async () => {
  ctx = await setupWithUsers();
  const { T, five } = await world(ctx);
  await start(ctx);
  await submit(ctx, { taskId: five.id, territoryId: T.B!.id });
  const seen: LiveMessage[] = [];
  const stop = ctx.bus.subscribe((m) => seen.push(m));
  await approve(ctx, (await queue(ctx)).submissions[0].id);
  stop();
  expect(seen.some((m) => m.kind === "board")).toBe(true);
  expect(seen.some((m) => m.kind === "event" && (m.event as { type: string }).type === "attack")).toBe(true);
});

test("two approvals at once against the same territory apply one after the other", async () => {
  ctx = await setupWithUsers();
  const { T, five } = await world(ctx);
  await start(ctx);
  await submit(ctx, { taskId: five.id, territoryId: T.B!.id });
  await submit(ctx, { taskId: five.id, territoryId: T.B!.id });
  const [a, b] = (await queue(ctx)).submissions;
  const [ra, rb] = await Promise.all([approve(ctx, a.id), approve(ctx, b.id)]);
  const results = [ra.json(), rb.json()].sort((x, y) => y.hpBefore - x.hpBefore);
  expect(results.map((r) => r.hpBefore)).toEqual([10, 5]);
  expect(results[1].captured).toBe(true);
});

// ------------------------------------------------------- teams and gods

test("creating a team picks its god, takes the god's colour, and creates its Discord channel", async () => {
  ctx = await setupWithUsers();
  const inj = (method: string, url: string, payload?: unknown) => ctx!.app.inject({ method: method as "POST", url, payload: payload as object, cookies: ctx!.admin });
  const res = await inj("POST", "/api/admin/teams", { name: "Zammy's Finest!", god: "zamorak" });
  expect(res.statusCode).toBe(201);
  const team = res.json();
  expect(team).toMatchObject({ name: "Zammy's Finest!", god: "zamorak", color: "#c62828", channelError: null });
  const channel = ctx.discord.channels.find((c) => c.id === team.discordChannelId)!;
  const category = ctx.discord.channels.find((c) => c.id === channel.parent_id)!;
  expect(channel).toMatchObject({ name: "zammy-s-finest", type: 0 });
  expect(channel.topic).toMatch(/Zammy's Finest!, aligned with Zamorak\. Use \/submit here/);
  expect(category).toMatchObject({ name: "NerdyKnights Risk", type: 4 });

  // The next team goes in the same category; the board shows the god.
  const second = (await inj("POST", "/api/admin/teams", { name: "Sara Squad", god: "saradomin", color: "#123456" })).json();
  expect(ctx.discord.channels.find((c) => c.id === second.discordChannelId)!.parent_id).toBe(category.id);
  expect(second.color).toBe("#123456");
  expect(ctx.discord.channels.filter((c) => c.type === 4 && c.name === "NerdyKnights Risk")).toHaveLength(1);
  expect((await board(ctx)).teams.map((t: { god: string }) => t.god).sort()).toEqual(["saradomin", "zamorak"]);

  // Renaming the team renames the channel.
  const renamed = (await inj("PATCH", `/api/admin/teams/${team.id}`, { name: "Red Horde" })).json();
  expect(renamed.channelError).toBeNull();
  expect(channel.name).toBe("red-horde");

  expect((await inj("POST", "/api/admin/teams", { name: "No God" })).statusCode).toBe(400);
  expect((await inj("POST", "/api/admin/teams", { name: "Bad", god: "jagex" })).statusCode).toBe(400);
});

test("if Discord refuses, the team is still created and the reason is given; the channel can be made later", async () => {
  ctx = await setupWithUsers();
  ctx.discord.canManageChannels = false;
  const res = await ctx.app.inject({ method: "POST", url: "/api/admin/teams", cookies: ctx.admin, payload: { name: "Bandos Boys", god: "bandos" } });
  expect(res.statusCode).toBe(201);
  expect(res.json()).toMatchObject({ discordChannelId: null, channelError: expect.stringMatching(/Manage Channels/) });

  ctx.discord.canManageChannels = true;
  const made = await ctx.app.inject({ method: "POST", url: `/api/admin/teams/${res.json().id}/channel`, cookies: ctx.admin });
  expect(made.statusCode).toBe(200);
  expect(ctx.discord.channels.find((c) => c.id === made.json().discordChannelId)!.name).toBe("bandos-boys");
  expect((await ctx.app.inject({ method: "POST", url: `/api/admin/teams/${res.json().id}/channel`, cookies: ctx.nonAdmin })).statusCode).toBe(403);
});

test("a deleted team category is replaced", async () => {
  ctx = await setupWithUsers();
  await ctx.app.inject({ method: "POST", url: "/api/admin/teams", cookies: ctx.admin, payload: { name: "One", god: "guthix" } });
  const firstCat = ctx.discord.channels.find((c) => c.type === 4 && c.name === "NerdyKnights Risk")!;
  ctx.discord.channels = ctx.discord.channels.filter((c) => c.id !== firstCat.id); // deleted in Discord
  const two = (await ctx.app.inject({ method: "POST", url: "/api/admin/teams", cookies: ctx.admin, payload: { name: "Two", god: "seren" } })).json();
  const parent = ctx.discord.channels.find((c) => c.id === two.discordChannelId)!.parent_id;
  expect(parent).not.toBe(firstCat.id);
  expect(ctx.discord.channels.find((c) => c.id === parent)!.name).toBe("NerdyKnights Risk");
});

// ------------------------------------------------- task groups and regions

// B is in Misthalin, C in Asgarnia; "Corrupted Gauntlet" tasks count only in Asgarnia.
async function regionWorld(c: Ctx) {
  const w = await world(c);
  const { inj, T } = w;
  const misthalin = (await inj("POST", "/api/admin/regions", { name: "Misthalin" })).json();
  const asgarnia = (await inj("POST", "/api/admin/regions", { name: "Asgarnia" })).json();
  await inj("PATCH", `/api/admin/territories/${T.B!.id}`, { regionId: misthalin.id });
  await inj("PATCH", `/api/admin/territories/${T.C!.id}`, { regionId: asgarnia.id });
  const cg = (await inj("POST", "/api/admin/task-groups", { name: "Corrupted Gauntlet", regionId: asgarnia.id })).json();
  const seed = (await inj("POST", "/api/admin/tasks", { name: "Enhanced weapon seed", damage: "4", groupId: cg.id })).json();
  return { ...w, misthalin, asgarnia, cg, seed };
}

const targetChoices = async (c: Ctx, taskId?: string) =>
  (
    await c.app.inject(
      signedInteraction(
        slash("submit", RED_CH, PLAYER, [...(taskId ? [{ name: "task", type: STRING, value: taskId }] : []), { name: "target", type: STRING, value: "", focused: true }], undefined, 4),
      ),
    )
  ).json().data.choices.map((x: { name: string }) => x.name.split(" — ")[0]);

test("a group's tasks only count against its region: autocomplete, /submit and approval all agree", async () => {
  ctx = await setupWithUsers();
  const { T, seed, big, five } = await regionWorld(ctx);
  await start(ctx);

  // Red holds A (no region), next to B (Misthalin). The Gauntlet seed counts only in Asgarnia: no targets yet.
  expect(await targetChoices(ctx)).toEqual(["B"]);
  expect(await targetChoices(ctx, five.id)).toEqual(["B"]); // Slayer has no region: anywhere
  expect(await targetChoices(ctx, seed.id)).toEqual([]);
  const refused = await submit(ctx, { taskId: seed.id, territoryId: T.B!.id });
  expect(refused.reply!.content).toMatch(/only counts against territories in Asgarnia, and B isn't there/);

  // Red takes B; now C (Asgarnia) borders Red's land.
  await submit(ctx, { taskId: big.id, territoryId: T.B!.id });
  await approve(ctx, (await queue(ctx)).submissions[0].id);
  expect(await targetChoices(ctx, seed.id)).toEqual(["C"]);
  const ok = await submit(ctx, { taskId: seed.id, territoryId: T.C!.id });
  expect(ok.reply!.content).toMatch(/claims \*\*Enhanced weapon seed\*\* \(4\) against \*\*C\*\*/);
  const q = await queue(ctx);
  expect(q.validTargets[q.submissions[0].id]).toEqual([T.C!.id]);
  expect((await approve(ctx, q.submissions[0].id)).json()).toMatchObject({ territoryId: T.C!.id, hpAfter: 6 });
});

test("approval refuses redirecting a region task outside its region", async () => {
  ctx = await setupWithUsers();
  const { T, seed, big, red, inj } = await regionWorld(ctx);
  await start(ctx);
  await submit(ctx, { taskId: big.id, territoryId: T.B!.id });
  await approve(ctx, (await queue(ctx)).submissions[0].id); // Red holds A, B
  await submit(ctx, { taskId: seed.id, territoryId: T.C!.id });
  // An admin moves C to Misthalin before review: the seed no longer counts there.
  await inj("PATCH", `/api/admin/territories/${T.C!.id}`, { regionId: (await inj("GET", "/api/board")).json().regions.find((r: { name: string }) => r.name === "Misthalin").id });
  const res = await approve(ctx, (await queue(ctx)).submissions[0].id);
  expect(res.statusCode).toBe(409);
  expect(res.json().error).toMatch(/only counts against territories in Asgarnia/);
  void red;
});

test("task groups: unique names, real regions; deleting a region or group frees the tasks", async () => {
  ctx = await setupWithUsers();
  const { T, seed, cg, asgarnia, inj } = await regionWorld(ctx);
  expect((await inj("POST", "/api/admin/task-groups", { name: "Corrupted Gauntlet" })).statusCode).toBe(409);
  expect((await inj("POST", "/api/admin/task-groups", { name: "X", regionId: "00000000-0000-0000-0000-000000000000" })).statusCode).toBe(400);
  expect((await inj("POST", "/api/admin/tasks", { name: "Y", damage: "1", groupId: "00000000-0000-0000-0000-000000000000" })).statusCode).toBe(400);
  expect((await ctx.app.inject({ url: "/api/admin/task-groups", cookies: ctx.nonAdmin })).statusCode).toBe(403);
  const groups = (await inj("GET", "/api/admin/task-groups")).json();
  expect(groups.find((g: { id: string }) => g.id === cg.id)).toMatchObject({ name: "Corrupted Gauntlet", regionName: "Asgarnia" });

  // The public list shows where the seed counts.
  const pub = (await ctx.app.inject("/api/tasks")).json().find((t: { id: string }) => t.id === seed.id);
  expect(pub).toMatchObject({ group: { name: "Corrupted Gauntlet" }, region: { name: "Asgarnia" } });

  // Deleting the region: the group stays, linked to nothing, so the seed counts anywhere.
  await inj("DELETE", `/api/admin/regions/${asgarnia.id}`);
  expect((await inj("GET", "/api/admin/task-groups")).json().find((g: { id: string }) => g.id === cg.id).regionId).toBeNull();
  await start(ctx);
  expect(await targetChoices(ctx, seed.id)).toEqual(["B"]);

  // Deleting the group: the task stays, ungrouped.
  await inj("DELETE", `/api/admin/task-groups/${cg.id}`);
  expect((await inj("GET", "/api/admin/tasks")).json().find((t: { id: string }) => t.id === seed.id).groupId).toBeNull();
  void T;
});
