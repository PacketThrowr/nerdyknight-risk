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
const confirm = (c: Ctx, id: string) => c.app.inject({ method: "POST", url: `/api/admin/submissions/${id}/confirm`, cookies: c.admin, payload: {} });
const deny = (c: Ctx, id: string, reason = "Wrong drop") =>
  c.app.inject({ method: "POST", url: `/api/admin/submissions/${id}/reject`, cookies: c.admin, payload: { reason } });
const queue = async (c: Ctx, status = "applied") => (await c.app.inject({ url: `/api/admin/submissions?status=${status}`, cookies: c.admin })).json();
const points = async (c: Ctx, teamId: string) => (await board(c)).teams.find((t: { id: string }) => t.id === teamId).points;
const setDiscord = async (c: Ctx, inj: Awaited<ReturnType<typeof world>>["inj"], discord: Record<string, string | null>) => {
  const current = (await inj("GET", "/api/admin/settings")).json();
  await inj("PUT", "/api/admin/settings", { ...current, running: undefined, discord: { ...current.discord, ...discord } });
};
type Embed = { title: string; description: string; author?: { name: string }; image?: { url: string }; thumbnail?: { url: string }; footer?: { text: string } };
const embedOf = (body: Record<string, unknown> | null) => (body!.embeds as Embed[])[0]!;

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
  if (res.json().type !== 5) return { immediate: res.json(), reply: null as null | Record<string, unknown>, files: [] as { name: string; type: string; size: number; data: Buffer }[] };
  const reply = await waitFor(() => c.discord.replies.find((r) => r.token === body.token));
  return { immediate: res.json(), reply: reply.body, files: reply.files ?? [] };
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

test("/submit applies the roll at once and replies with the roll card; admins get a line to confirm", async () => {
  ctx = await setupWithUsers({ rng: () => 0.5 }); // every d6 rolls 4
  const { T, five, dice, red, inj } = await world(ctx);
  await setDiscord(ctx, inj, { announceChannelId: ANNOUNCE_CH, reviewChannelId: REVIEW_CH });

  const paused = await submit(ctx, { taskId: five.id, territoryId: T.B!.id });
  expect(paused.reply!.content).toMatch(/paused/);
  await start(ctx);

  const r = await submit(ctx, { taskId: dice.id, territoryId: T.B!.id, note: "gz me" });
  expect(r.reply!.content).toBe(`<@${PLAYER.id}>`);
  expect(r.reply!.allowed_mentions).toEqual({ users: [PLAYER.id] });
  const e = embedOf(r.reply);
  expect(e.author!.name).toBe("Red attacks B");
  expect(e.title).toBe("🎲 Dice: 2d6+1 → 9");
  expect(e.description).toContain("⚃ ⚃ + 1 = **9**");
  expect(e.description).toContain("Damage: **9** · 10 → 1 / 15 HP");
  expect(e.description).toContain("🛡️ **B holds** with **1**/15 HP left.");
  expect(e.thumbnail!.url).toBe("http://localhost:8080/gods/zamorak.png");
  expect(e.footer!.text).toBe("Applied now; an admin will confirm it. Note: gz me");
  // The card: a PNG attached to the reply and shown in the embed.
  expect(e.image!.url).toBe("attachment://roll.png");
  expect(r.files.map((f) => [f.name, f.type])).toEqual([["roll.png", "image/png"]]);
  expect(await sharp(r.files[0]!.data).metadata()).toMatchObject({ format: "png", width: 960, height: 440 });

  // On the board straight away, and in the admins' queue to confirm.
  expect(await terr(ctx, T.B!.id)).toMatchObject({ currentHp: 1, ownerTeamId: null });
  expect(await points(ctx, red.id)).toBe(9);
  const q = await queue(ctx);
  expect(q.submissions).toHaveLength(1);
  expect(q.submissions[0]).toMatchObject({
    status: "applied",
    source: "discord",
    note: "gz me",
    player: { name: "Player One", username: "player", discordId: PLAYER.id },
    team: { name: "Red", god: "zamorak" },
    task: { name: "Dice" },
    territory: { name: "B" },
    result: { kind: "attack", dice: "2d6+1", rolls: [4, 4], total: 9, amount: 9, hpBefore: 10, hpAfter: 1, captured: false },
  });
  const users = (await inj("GET", "/api/admin/users")).json();
  expect(users.find((u: { username: string; teamId: string | null }) => u.username === "player" && u.teamId === red.id)).toBeTruthy();
  const review = await waitFor(() => ctx!.discord.messages.find((m) => m.channelId === REVIEW_CH));
  expect(String(review.body.content)).toMatch(/Player One\*\* \(Red\) · \*\*Dice\*\* · 2d6\+1 → 9: hits \*\*B\*\* for 9 \(10 → 1\/15 HP\)\. Applied; confirm or deny: .*#\/submissions/);
  // The roll is the reply: nothing extra in the team's channel.
  await new Promise((res) => setTimeout(res, 100));
  expect(ctx.discord.messages.filter((m) => m.channelId === RED_CH)).toEqual([]);

  // Confirming takes it out of the queue; it can't be confirmed or denied again.
  expect((await confirm(ctx, q.submissions[0].id)).json()).toEqual({ ok: true });
  expect((await queue(ctx)).submissions).toEqual([]);
  expect((await queue(ctx, "all")).submissions[0]).toMatchObject({ status: "confirmed", reviewerName: expect.any(String) });
  expect((await confirm(ctx, q.submissions[0].id)).json().error).toMatch(/already confirmed/);
  expect((await deny(ctx, q.submissions[0].id)).statusCode).toBe(409);
  expect((await ctx.app.inject({ method: "POST", url: `/api/admin/submissions/${q.submissions[0].id}/confirm`, cookies: ctx.nonAdmin })).statusCode).toBe(403);
});

test("/submit: refuses bad targets, non-images and oversized files, with a reason", async () => {
  ctx = await setupWithUsers();
  const { T, five } = await world(ctx);
  await start(ctx);
  expect((await submit(ctx, { taskId: five.id, territoryId: T.C!.id })).reply!.content).toMatch(/C isn't next to any territory your team holds/);
  expect((await submit(ctx, { taskId: five.id, territoryId: T.A!.id })).reply!.content).toMatch(/A already belongs to this team\. Only tasks from a region's group can heal/);
  expect((await submit(ctx, { taskId: five.id, territoryId: T.B!.id, file: Buffer.from("not an image") })).reply!.content).toMatch(/PNG, JPEG or WebP/);
  const big = await submit(ctx, { taskId: five.id, territoryId: T.B!.id, size: 20 * 1024 * 1024 });
  expect(big.immediate.data.content).toMatch(/too large/);
  const freeText = await ctx.app.inject(signedInteraction(slash("submit", RED_CH, PLAYER, [
    { name: "task", type: STRING, value: "abyssal whip" },
    { name: "target", type: STRING, value: T.B!.id },
    { name: "screenshot", type: ATTACHMENT, value: "a1" },
  ], { a1: { url: "https://cdn.discordapp.com/x.png", size: 10, filename: "x.png" } })));
  expect(freeText.json().data.content).toMatch(/Pick the task from the list/);
  expect((await queue(ctx, "all")).submissions).toEqual([]);
  expect((await terr(ctx, T.B!.id)).currentHp).toBe(10);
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

// ------------------------------------------------- captures and the results

test("at 0 HP the attacker takes the territory at half its base HP; the loser and the announcements hear", async () => {
  ctx = await setupWithUsers();
  const { T, five, red, blue, inj } = await world(ctx);
  await setDiscord(ctx, inj, { announceChannelId: ANNOUNCE_CH });
  await start(ctx);

  await submit(ctx, { taskId: five.id, territoryId: T.B!.id });
  const cap = await submit(ctx, { taskId: five.id, territoryId: T.B!.id });
  expect(embedOf(cap.reply).description).toContain("🏴 **CAPTURED!** Red takes **B** with 5/15 HP.");
  expect(await terr(ctx, T.B!.id)).toMatchObject({ ownerTeamId: red.id, currentHp: 5 }); // half of base 10
  const announce = await waitFor(() => ctx!.discord.messages.find((m) => m.channelId === ANNOUNCE_CH && JSON.stringify(m.body).includes("captured")));
  expect(embedOf(announce.body)).toMatchObject({ title: "🏴 Red captured B!", description: "It was unclaimed; it now holds 5 HP." });
  expect((await board(ctx)).teams.find((t: { id: string }) => t.id === red.id)).toMatchObject({ points: 20, held: 2 });

  // Blue takes B back: Red's channel hears about it.
  await inj("PATCH", `/api/admin/territories/${T.C!.id}/state`, { ownerTeamId: blue.id });
  const back = await submit(ctx, { taskId: five.id, territoryId: T.B!.id, channel: BLUE_CH, user: RIVAL });
  expect(embedOf(back.reply).description).toContain("🏴 **CAPTURED!** Blue takes **B** from Red with 5/15 HP.");
  const lost = await waitFor(() => ctx!.discord.messages.find((m) => m.channelId === RED_CH && JSON.stringify(m.body).includes("took B from you")));
  expect(embedOf(lost.body).description).toBe("Taken from **Red**; it now holds 5 HP.");
});

test("overkill doesn't earn damage points beyond the HP that was left", async () => {
  ctx = await setupWithUsers();
  const { T, big, red } = await world(ctx);
  await start(ctx);
  const r = await submit(ctx, { taskId: big.id, territoryId: T.B!.id });
  expect((await queue(ctx)).submissions[0].result).toMatchObject({ total: 50, amount: 10, hpBefore: 10, captured: true });
  expect(embedOf(r.reply).description).toContain("Damage: **10** · 10 → 0 HP");
  expect(await points(ctx, red.id)).toBe(10 + 10);
});

// --------------------------------------------------------------- denying

test("denying an attack gives the HP and points back and tells the team what was undone", async () => {
  ctx = await setupWithUsers();
  const { T, five, red, inj } = await world(ctx);
  await setDiscord(ctx, inj, { announceChannelId: ANNOUNCE_CH });
  await start(ctx);
  await submit(ctx, { taskId: five.id, territoryId: T.B!.id });
  const s = (await queue(ctx)).submissions[0];
  expect((await ctx.app.inject({ method: "POST", url: `/api/admin/submissions/${s.id}/reject`, cookies: ctx.admin, payload: {} })).statusCode).toBe(400);
  expect((await ctx.app.inject({ method: "POST", url: `/api/admin/submissions/${s.id}/reject`, cookies: ctx.nonAdmin, payload: { reason: "x" } })).statusCode).toBe(403);
  expect((await deny(ctx, s.id, "Screenshot is cropped")).statusCode).toBe(200);
  expect((await terr(ctx, T.B!.id)).currentHp).toBe(10);
  expect(await points(ctx, red.id)).toBe(0);
  const msg = await waitFor(() => ctx!.discord.messages.find((m) => m.channelId === RED_CH));
  expect(msg.body.content).toBe(`❌ <@${PLAYER.id}>, your **Whip** claim was denied: Screenshot is cropped\n↩️ Undone: **B** HP: 5 → 10. Points from it were removed.`);
  expect((await queue(ctx, "all")).submissions[0]).toMatchObject({ status: "rejected", rejectReason: "Screenshot is cropped", revertNote: null });
  expect((await deny(ctx, s.id)).json().error).toMatch(/already rejected/);
  expect((await ctx.app.inject("/api/events")).json()[0]).toMatchObject({ type: "rejected" });
});

test("denying a capture hands the territory back to its owner", async () => {
  ctx = await setupWithUsers();
  const { T, five, big, red, blue, inj } = await world(ctx);
  await setDiscord(ctx, inj, { announceChannelId: ANNOUNCE_CH });
  await inj("PATCH", `/api/admin/territories/${T.C!.id}/state`, { ownerTeamId: blue.id, currentHp: 7 });
  await start(ctx);
  await submit(ctx, { taskId: big.id, territoryId: T.B!.id }); // Red takes B
  await submit(ctx, { taskId: big.id, territoryId: T.C!.id }); // ...and C, from Blue
  expect(await terr(ctx, T.C!.id)).toMatchObject({ ownerTeamId: red.id, currentHp: 5 });
  const before = await points(ctx, red.id);
  const capC = (await queue(ctx)).submissions.find((x: { territory: { id: string } }) => x.territory.id === T.C!.id);
  await deny(ctx, capC.id, "Not a pet");
  expect(await terr(ctx, T.C!.id)).toMatchObject({ ownerTeamId: blue.id, currentHp: 7 });
  expect(await points(ctx, red.id)).toBe(before - 7 - 10);
  const msg = await waitFor(() => ctx!.discord.messages.find((m) => m.channelId === RED_CH && String(m.body.content).includes("denied")));
  expect(msg.body.content).toContain("↩️ Undone: **C** goes back to **Blue** at 7 HP.");
  await waitFor(() => ctx!.discord.messages.find((m) => m.channelId === ANNOUNCE_CH && String(m.body.content).includes("overturned")));

  // Once a territory has changed hands since, its owner stays; the points still go.
  await submit(ctx, { taskId: five.id, territoryId: T.C!.id }); // 7 -> 2, Blue still owns it
  const hit = (await queue(ctx)).submissions.find((x: { territory: { id: string }; result: { hpBefore: number } }) => x.territory.id === T.C!.id && x.result.hpBefore === 7);
  await inj("PATCH", `/api/admin/territories/${T.C!.id}/state`, { ownerTeamId: red.id, currentHp: 2 });
  const p = await points(ctx, red.id);
  await deny(ctx, hit.id);
  expect(await terr(ctx, T.C!.id)).toMatchObject({ ownerTeamId: red.id, currentHp: 2 });
  expect(await points(ctx, red.id)).toBe(p - 5);
  expect((await queue(ctx, "all")).submissions.find((x: { id: string }) => x.id === hit.id).revertNote).toMatch(/C has changed hands since/);
});

test("dice tasks roll with the server's rng", async () => {
  ctx = await setupWithUsers({ rng: () => 0.99 }); // every d6 rolls 6
  const { T, dice } = await world(ctx);
  await start(ctx);
  const r = await submit(ctx, { taskId: dice.id, territoryId: T.B!.id });
  expect(embedOf(r.reply).description).toContain("⚅ ⚅ + 1 = **13**");
  expect((await queue(ctx)).submissions[0].result).toMatchObject({ dice: "2d6+1", rolls: [6, 6], total: 13, captured: true, hpAfter: 5 });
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
  expect(current).toMatchObject({ running: false, regen: { amount: 1, everyMinutes: 60 }, points: { perCapture: 10 }, capture: { hpAfterCapture: "half" }, discord: { announceChannelId: null } });
  expect((await put({ ...current, regen: { ...current.regen, everyMinutes: 0 } })).statusCode).toBe(400);
  expect((await put({ ...current, discord: { announceChannelId: "general", reviewChannelId: null } })).json().error).toMatch(/Discord id/);
  const next = { regen: current.regen, points: { perCapture: 100, perDamage: 0, perTerritoryPerHour: 3 }, capture: { hpAfterCapture: "max" }, discord: current.discord };
  expect((await put(next)).json()).toMatchObject({ ...next, running: false });
  expect((await ctx.app.inject({ method: "PUT", url: "/api/admin/settings", cookies: ctx.nonAdmin, payload: next })).statusCode).toBe(403);

  await start(ctx);
  await submit(ctx, { taskId: big.id, territoryId: T.B!.id });
  expect(await terr(ctx, T.B!.id)).toMatchObject({ ownerTeamId: red.id, currentHp: 15 });
  expect((await board(ctx)).teams.find((t: { id: string }) => t.id === red.id).points).toBe(100);
  expect((await put({ ...next, capture: { hpAfterCapture: "half" } })).statusCode).toBe(200);
  expect((await put({ ...next, capture: { hpAfterCapture: "all" } })).statusCode).toBe(400);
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

test("live bus: a submission publishes its events and a board refresh", async () => {
  ctx = await setupWithUsers();
  const { T, five } = await world(ctx);
  await start(ctx);
  const seen: LiveMessage[] = [];
  const stop = ctx.bus.subscribe((m) => seen.push(m));
  await submit(ctx, { taskId: five.id, territoryId: T.B!.id });
  stop();
  expect(seen.some((m) => m.kind === "board")).toBe(true);
  expect(seen.some((m) => m.kind === "event" && (m.event as { type: string }).type === "attack")).toBe(true);
});

test("two submissions at once against the same territory apply one after the other", async () => {
  ctx = await setupWithUsers();
  const { T, five } = await world(ctx);
  await start(ctx);
  const both = await Promise.all([
    submit(ctx, { taskId: five.id, territoryId: T.B!.id }),
    submit(ctx, { taskId: five.id, territoryId: T.B!.id, user: { id: "300000000000000077", username: "third" } }),
  ]);
  expect(both.map((b) => b.reply!.content)).toEqual([`<@${PLAYER.id}>`, "<@300000000000000077>"]);
  type R = { hpBefore: number; captured: boolean };
  const results: R[] = (await queue(ctx)).submissions.map((s: { result: R }) => s.result).sort((x: R, y: R) => y.hpBefore - x.hpBefore);
  expect(results.map((r) => r.hpBefore)).toEqual([10, 5]);
  expect(results[1]!.captured).toBe(true);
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

test("a group's tasks only count against its region: autocomplete and /submit agree", async () => {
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
  expect(await targetChoices(ctx, seed.id)).toEqual(["C"]);
  const ok = await submit(ctx, { taskId: seed.id, territoryId: T.C!.id });
  expect(embedOf(ok.reply).title).toBe("🎲 Enhanced weapon seed: 4 → 4");
  expect(await terr(ctx, T.C!.id)).toMatchObject({ currentHp: 6 });
});

test("a drop from a region the team holds land in heals it, up to max HP; denying takes the healing back", async () => {
  ctx = await setupWithUsers();
  const { T, big, five, seed, misthalin, red, inj } = await regionWorld(ctx);
  const barrows = (await inj("POST", "/api/admin/task-groups", { name: "Barrows", regionId: misthalin.id })).json();
  const ahrim = (await inj("POST", "/api/admin/tasks", { name: "Ahrim's hood", damage: "3", groupId: barrows.id })).json();
  await start(ctx);
  await submit(ctx, { taskId: big.id, territoryId: T.B!.id }); // Red takes B (Misthalin) at 5 HP
  expect(await terr(ctx, T.B!.id)).toMatchObject({ ownerTeamId: red.id, currentHp: 5 });

  // A Barrows drop can heal B (Red's, in Misthalin); the autocomplete says so.
  const choices = (
    await ctx.app.inject(
      signedInteraction(slash("submit", RED_CH, PLAYER, [{ name: "task", type: STRING, value: ahrim.id }, { name: "target", type: STRING, value: "", focused: true }], undefined, 4)),
    )
  ).json().data.choices;
  expect(choices).toEqual([{ name: "B — 5/15 HP (yours: heal)", value: T.B!.id }]);
  const pts = await points(ctx, red.id);
  const healed = await submit(ctx, { taskId: ahrim.id, territoryId: T.B!.id });
  const e = embedOf(healed.reply);
  expect(e.author!.name).toBe("Red heals B");
  expect(e.description).toContain("Healing: **3** · 5 → 8 / 15 HP");
  expect(e.description).toContain("💚 **Healed +3** — B is at 8/15 HP.");
  expect(await terr(ctx, T.B!.id)).toMatchObject({ currentHp: 8 });
  expect(await points(ctx, red.id)).toBe(pts); // healing earns no damage points
  expect((await ctx.app.inject("/api/events")).json()[0]).toMatchObject({ type: "heal", data: { healed: 3, hpBefore: 5, hpAfter: 8 } });

  // Capped at max HP.
  await inj("PATCH", `/api/admin/territories/${T.B!.id}/state`, { currentHp: 14 });
  await submit(ctx, { taskId: ahrim.id, territoryId: T.B!.id });
  expect(await terr(ctx, T.B!.id)).toMatchObject({ currentHp: 15 });
  const capped = (await queue(ctx)).submissions[0];
  expect(capped.result).toMatchObject({ kind: "heal", total: 3, amount: 1, hpBefore: 14, hpAfter: 15 });
  const full = await submit(ctx, { taskId: ahrim.id, territoryId: T.B!.id });
  expect(embedOf(full.reply).description).toContain("💚 B was already at full HP.");

  // Denying the capped heal takes back only what it healed.
  await deny(ctx, capped.id);
  expect(await terr(ctx, T.B!.id)).toMatchObject({ currentHp: 14 });

  // Only a region's tasks heal, and only in that region.
  expect((await submit(ctx, { taskId: five.id, territoryId: T.B!.id })).reply!.content).toMatch(/Only tasks from a region's group can heal/);
  expect((await submit(ctx, { taskId: seed.id, territoryId: T.B!.id })).reply!.content).toMatch(/heals only your land in Asgarnia/);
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
