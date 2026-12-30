import { afterEach, expect, test } from "vitest";
import sharp from "sharp";
import { tick } from "../src/game/engine.js";
import { putClock } from "../src/game/settings.js";
import type { LiveMessage } from "../src/game/bus.js";
import { COMMANDS } from "../src/discord/interactions.js";
import { APP_ID, fakeDiscord, fakeDiscordState, GUILD, interaction, PLAYER, RIVAL, setup, setupWithUsers, signedInteraction, STAFF_ROLE, testConfig, waitFor } from "./helpers.js";

type Ctx = Awaited<ReturnType<typeof setupWithUsers>>;
let ctx: Ctx | undefined;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined;
});

// Team channels, region channels (one per map region, shared), others.
const RED_CH = "500000000000000001";
const BLUE_CH = "500000000000000002";
const ANNOUNCE_CH = "500000000000000009";
const REVIEW_CH = "500000000000000008";
const CH = { A: "510000000000000001", B: "510000000000000002", C: "510000000000000003", D: "510000000000000004" };
const OTHER_CH = "500000000000000099";
const STAFF = { id: "700000000000000009", username: "staffer", global_name: "Staff Person" };
const COMMAND = 2, COMPONENT = 3, MODAL_SUBMIT = 5;

const png = (w = 300, h = 300) => sharp({ create: { width: w, height: h, channels: 3, background: { r: 10, g: 60, b: 90 } } }).png().toBuffer();

function multipart(file: Buffer, fields: Record<string, string>, filename = "shot.png") {
  const boundary = "----nkr" + Math.random().toString(16).slice(2);
  const parts: Buffer[] = [];
  for (const [k, v] of Object.entries(fields)) parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`));
  parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: image/png\r\n\r\n`), file, Buffer.from(`\r\n--${boundary}--\r\n`));
  return { payload: Buffer.concat(parts), headers: { "content-type": `multipart/form-data; boundary=${boundary}` } };
}

const sq = (x: number, y = 10, s = 80): [number, number][] => [[x, y], [x + s, y], [x + s, y + s], [x, y + s]];

// A board: A - B - C in a line, D on its own; each region has its Discord channel.
// Red holds A; Blue holds D. Items: Whip belongs to B, Ahrim's hood to A,
// Seed to C; Dice and Pet to no region.
async function world(c: Ctx) {
  const inj = (method: string, url: string, payload?: unknown, cookies = c.admin) =>
    c.app.inject({ method: method as "POST", url, payload: payload as object, cookies });
  const up = multipart(await png(1000, 600), { name: "W" }, "w.png");
  expect((await c.app.inject({ method: "POST", url: "/api/admin/maps", cookies: c.admin, ...up })).statusCode).toBe(202);
  await c.jobs.idle();
  const T: Record<string, { id: string }> = {};
  for (const [name, x] of [["A", 10], ["B", 200], ["C", 400], ["D", 700]] as const)
    T[name] = (await inj("POST", "/api/admin/territories", { name, polygon: sq(x), baseHp: 10, maxHp: 15, discordChannelId: CH[name] })).json();
  await inj("POST", "/api/admin/links", { aId: T.A!.id, bId: T.B!.id });
  await inj("POST", "/api/admin/links", { aId: T.B!.id, bId: T.C!.id });
  // The region channels exist in Discord; the teams are made, then pushed there.
  for (const id of Object.values(CH)) c.discord.channels.push({ id, name: "region", type: 0, parent_id: null, position: 0 });
  let red = (await inj("POST", "/api/admin/teams", { name: "Red", god: "zamorak", color: "#c0392b", discordChannelId: RED_CH })).json();
  let blue = (await inj("POST", "/api/admin/teams", { name: "Blue", god: "saradomin", color: "#2e86de", discordChannelId: BLUE_CH })).json();
  expect((await inj("POST", "/api/admin/discord/push")).json()).toEqual({ problems: [] });
  const listed = (await inj("GET", "/api/admin/teams")).json();
  red = { ...red, ...listed.find((t: { id: string }) => t.id === red.id) };
  blue = { ...blue, ...listed.find((t: { id: string }) => t.id === blue.id) };
  const bGroup = (await inj("POST", "/api/admin/task-groups", { name: "B drops", territoryIds: [T.B!.id] })).json();
  const aGroup = (await inj("POST", "/api/admin/task-groups", { name: "A drops", territoryIds: [T.A!.id] })).json();
  const cGroup = (await inj("POST", "/api/admin/task-groups", { name: "C drops", territoryIds: [T.C!.id] })).json();
  const dGroup = (await inj("POST", "/api/admin/task-groups", { name: "D drops", territoryIds: [T.D!.id] })).json();
  await inj("POST", "/api/admin/tasks", { name: "Fang", damage: "2", groupId: dGroup.id });
  const whip = (await inj("POST", "/api/admin/tasks", { name: "Whip", damage: "5", groupId: bGroup.id, notes: "Tradeable drop only" })).json();
  const ahrim = (await inj("POST", "/api/admin/tasks", { name: "Ahrim's hood", damage: "3", groupId: aGroup.id })).json();
  const seed = (await inj("POST", "/api/admin/tasks", { name: "Seed", damage: "4", groupId: cGroup.id })).json();
  const pet = (await inj("POST", "/api/admin/tasks", { name: "Pet", damage: "50" })).json();
  const dice = (await inj("POST", "/api/admin/tasks", { name: "Dice", damage: "2d6+1" })).json();
  // Starting land (regions need items of their own to be held).
  expect((await inj("PATCH", `/api/admin/territories/${T.A!.id}/state`, { ownerTeamId: red.id })).statusCode).toBe(200);
  expect((await inj("PATCH", `/api/admin/territories/${T.D!.id}/state`, { ownerTeamId: blue.id })).statusCode).toBe(200);
  return { T, red, blue, whip, ahrim, seed, pet, dice, bGroup, inj, redRole: [red.discordRoleId as string], blueRole: [blue.discordRoleId as string] };
}
type World = Awaited<ReturnType<typeof world>>;

const start = (c: Ctx) => c.app.inject({ method: "POST", url: "/api/admin/game", cookies: c.admin, payload: { running: true } });
const board = async (c: Ctx) => (await c.app.inject("/api/board")).json();
const terr = async (c: Ctx, id: string) => (await board(c)).territories.find((t: { id: string }) => t.id === id);
const queue = async (c: Ctx, status = "pending") => (await c.app.inject({ url: `/api/admin/submissions?status=${status}`, cookies: c.admin })).json();
const points = async (c: Ctx, teamId: string) => (await board(c)).teams.find((t: { id: string }) => t.id === teamId).points;
const approveOnSite = (c: Ctx, id: string) => c.app.inject({ method: "POST", url: `/api/admin/submissions/${id}/approve`, cookies: c.admin, payload: {} });
const rejectOnSite = (c: Ctx, id: string, reason = "Wrong drop") =>
  c.app.inject({ method: "POST", url: `/api/admin/submissions/${id}/reject`, cookies: c.admin, payload: { reason } });
const setDiscord = async (w: World, discord: Record<string, string | null>) => {
  const current = (await w.inj("GET", "/api/admin/settings")).json();
  await w.inj("PUT", "/api/admin/settings", { ...current, running: undefined, discord: { ...current.discord, ...discord } });
};
type Embed = { title?: string; description?: string; author?: { name: string }; image?: { url: string }; thumbnail?: { url: string }; footer?: { text: string }; fields?: { name: string; value: string }[] };
const embedOf = (body: Record<string, unknown>) => (body.embeds as Embed[])[0]!;
type DUser = { id: string; username: string; global_name?: string | null };
const send = async (c: Ctx, body: unknown) => (await c.app.inject(signedInteraction(body))).json();

// A slash command, as a member with these roles.
const cmd = (c: Ctx, name: string, channel: string, roles: string[], user: DUser = PLAYER) => send(c, interaction(COMMAND, channel, user, roles, { name }));

// The /submit form sent back (item, screenshot, note); waits for the bot's reply.
let shotSeq = 0;
async function claim(c: Ctx, opts: { territoryId: string; channel: string; taskId: string; roles: string[]; user?: DUser; file?: Buffer; size?: number; note?: string }) {
  const url = `https://cdn.discordapp.com/ephemeral-attachments/1/${++shotSeq}/shot.png`;
  const file = opts.file ?? (await png());
  c.discord.attachments.set(url, file);
  const components = [
    { type: 18, component: { type: 3, custom_id: "item", values: [opts.taskId] } },
    { type: 18, component: { type: 19, custom_id: "screenshot", values: ["att1"] } },
    { type: 18, component: { type: 4, custom_id: "note", value: opts.note ?? "" } },
  ];
  const body = interaction(MODAL_SUBMIT, opts.channel, opts.user ?? PLAYER, opts.roles, {
    custom_id: `claim:${opts.territoryId}`,
    components,
    resolved: { attachments: { att1: { id: "att1", url, size: opts.size ?? file.length, filename: "shot.png" } } },
  });
  const immediate = await send(c, body);
  if (immediate.type !== 5) return { immediate, reply: null as null | Record<string, unknown> };
  const reply = await waitFor(() => c.discord.replies.find((r) => r.token === body.token));
  return { immediate, reply: reply.body };
}

// A claim's thread and the message in it with the buttons.
async function claimThread(c: Ctx, submissionId: string) {
  const row = (await queue(c, "all")).submissions.find((s: { id: string }) => s.id === submissionId);
  const thread = c.discord.threads.find((t) => row.threadUrl?.endsWith(`/${t.id}`))!;
  const post = c.discord.messages.find((m) => m.channelId === thread.id)!;
  return { thread, post };
}
const button = (c: Ctx, customId: string, channel: string, user: DUser = STAFF, roles = [STAFF_ROLE]) =>
  send(c, interaction(COMPONENT, channel, user, roles, { custom_id: customId, component_type: 2 }));
const denyForm = (c: Ctx, id: string, reason: string, channel: string, user: DUser = STAFF, roles = [STAFF_ROLE]) =>
  send(c, interaction(MODAL_SUBMIT, channel, user, roles, { custom_id: `deny:${id}`, components: [{ type: 18, component: { type: 4, custom_id: "reason", value: reason } }] }));
const rollIn = (c: Ctx, threadId: string) => waitFor(() => c.discord.messages.find((m) => m.channelId === threadId && m.files?.some((f) => f.name === "roll.png")));

// A claim from Red against a region with an item, once its thread is up.
async function redClaims(c: Ctx, w: World, taskId: string, target = "B", extra: { note?: string } = {}) {
  const r = await claim(c, { territoryId: w.T[target]!.id, channel: CH[target as keyof typeof CH], taskId, roles: w.redRole, ...extra });
  expect(r.reply!.content).toMatch(/Claim sent/);
  const sub = (await queue(c)).submissions[0];
  return { ...r, sub };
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

// ------------------------------------------------------------ commands

test("the team comes from the player's Discord role; info commands answer privately", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  await start(ctx);
  expect((await cmd(ctx, "targets", OTHER_CH, [])).data.content).toMatch(/aren't on a team yet/);
  expect((await cmd(ctx, "targets", OTHER_CH, [...w.redRole, ...w.blueRole])).data.content).toMatch(/more than one team's role/);

  const targets = (await cmd(ctx, "targets", OTHER_CH, w.redRole)).data;
  expect(targets.flags).toBe(64);
  expect(targets.content).toMatch(/Red\*\* can attack:\n.*\*\*B\*\* 10\/15 HP · unclaimed <#510000000000000002>/);
  expect(targets.content).not.toMatch(/\*\*C\*\*/);
  expect((await cmd(ctx, "territories", OTHER_CH, w.redRole)).data.content).toMatch(/holds 1:[\s\S]*\*\*A\*\* 10\/15 HP <#510000000000000001>/);
  expect((await cmd(ctx, "targets", OTHER_CH, w.blueRole)).data.content).toMatch(/can't attack anything/);
  const tasks = (await cmd(ctx, "tasks", OTHER_CH, [])).data.content;
  expect(tasks).toMatch(/__A drops__ · <#510000000000000001>\n• \*\*Ahrim's hood\*\* — 3[\s\S]*__B drops__ · <#510000000000000002>\n• \*\*Whip\*\* — 5\n  ℹ️ Tradeable drop only[\s\S]*__Other items__ · any region\n• \*\*Dice\*\*/);
  expect((await cmd(ctx, "standings", OTHER_CH, [])).data.content).toMatch(/Standings:[\s\S]*Red/);
});

test("/submit in a region's channel opens a form with that region's items, a required screenshot and a note", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  expect((await cmd(ctx, "submit", CH.B, w.redRole)).data.content).toMatch(/paused/);
  await start(ctx);
  expect((await cmd(ctx, "submit", RED_CH, w.redRole)).data.content).toMatch(/Use \/submit in a region's channel/);
  expect((await cmd(ctx, "submit", CH.B, [])).data.content).toMatch(/aren't on a team/);

  const form = await cmd(ctx, "submit", CH.B, w.redRole);
  expect(form.type).toBe(9);
  expect(form.data).toMatchObject({ custom_id: `claim:${w.T.B!.id}`, title: "Attack: B" });
  const [item, shot, note] = form.data.components;
  expect(item).toMatchObject({ type: 18, label: "Item", description: "Attacks B (10/15 HP) for Red", component: { type: 3, custom_id: "item", required: true } });
  // B's own items first, then items for any region; never another region's.
  expect(item.component.options).toEqual([
    { label: "Whip", value: w.whip.id, description: "🎲 5 · B drops · ℹ️ Tradeable drop only" },
    { label: "Dice", value: w.dice.id, description: "🎲 2d6+1 · any region" },
    { label: "Pet", value: w.pet.id, description: "🎲 50 · any region" },
  ]);
  expect(shot).toMatchObject({ type: 18, label: "Screenshot", component: { type: 19, custom_id: "screenshot", min_values: 1, max_values: 1, required: true } });
  expect(note).toMatchObject({ type: 18, component: { type: 4, custom_id: "note", required: false } });

  // Red's own region: only its items, to heal it.
  const own = await cmd(ctx, "submit", CH.A, w.redRole);
  expect(own.data.title).toBe("Heal: A");
  expect(own.data.components[0].component.options.map((o: { label: string }) => o.label)).toEqual(["Ahrim's hood"]);
  // Not next to Red's land: refused before the form.
  expect((await cmd(ctx, "submit", CH.C, w.redRole)).data.content).toMatch(/C\*\* isn't next to any region \*\*Red\*\* holds/);
});

test("a claim opens a thread in the region channel with the screenshot and staff's buttons; nothing is rolled yet", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  await setDiscord(w, { reviewChannelId: REVIEW_CH, staffRoleId: STAFF_ROLE });
  await start(ctx);
  const r = await redClaims(ctx, w, w.whip.id, "B", { note: "gz me" });
  expect(r.immediate).toEqual({ type: 5, data: { flags: 64 } });
  const thread = ctx.discord.threads[0]!;
  expect(r.reply!.content).toBe(`✅ Claim sent! Staff will review it in <#${thread.id}>; the dice are rolled when it's approved.`);
  expect(thread).toMatchObject({ channelId: CH.B, name: "Red · Whip" });

  // The post in the region channel the thread hangs off.
  const starter = ctx.discord.messages.find((m) => m.id === thread.messageId)!;
  expect(starter).toMatchObject({ channelId: CH.B, body: { content: `⚔️ **Red** attacks **B** with **Whip** (5) · <@${PLAYER.id}>` } });
  // The claim in the thread: staff pinged, the details, the screenshot, the buttons.
  const post = ctx.discord.messages.find((m) => m.channelId === thread.id)!;
  expect(post.body.content).toBe(`<@&${STAFF_ROLE}> a claim to review:`);
  expect(post.body.allowed_mentions).toEqual({ roles: [STAFF_ROLE] });
  const e = embedOf(post.body);
  expect(e.fields!.map((f) => `${f.name}: ${f.value}`)).toEqual([`Player: <@${PLAYER.id}>`, "Team: Red", "Attacks: B · 10/15 HP", "Item: Whip (B drops)\nℹ️ Tradeable drop only", "Dice: 🎲 5", "Note: gz me"]);
  expect(e.image!.url).toBe("attachment://screenshot.png");
  expect(post.files!.map((f) => [f.name, f.type])).toEqual([["screenshot.png", "image/png"]]);
  expect(post.body.components).toEqual([
    {
      type: 1,
      components: [
        { type: 2, style: 3, label: "Approve & roll", emoji: { name: "🎲" }, custom_id: `approve:${r.sub.id}` },
        { type: 2, style: 4, label: "Deny", custom_id: `deny:${r.sub.id}` },
      ],
    },
  ]);
  expect(ctx.discord.messages.find((m) => m.channelId === REVIEW_CH)!.body.content).toBe(`📥 **Red** · **Whip** against **B**: review in <#${thread.id}>`);

  // Waiting for staff: on the site's queue, the board untouched.
  expect(r.sub).toMatchObject({
    status: "pending",
    player: { name: "Player One", discordId: PLAYER.id },
    team: { name: "Red" },
    task: { name: "Whip" },
    territory: { name: "B" },
    result: null,
    threadUrl: `https://discord.com/channels/111111111111111111/${thread.id}`,
  });
  expect((await terr(ctx, w.T.B!.id)).currentHp).toBe(10);
  const users = (await w.inj("GET", "/api/admin/users")).json();
  expect(users.find((u: { username: string; teamId: string | null }) => u.username === "player" && u.teamId === w.red.id)).toBeTruthy();
});

test("claims are refused with a reason: bad screenshots, missing items, another region's items", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  await start(ctx);
  const at = (taskId: string, extra: Partial<Parameters<typeof claim>[1]> = {}) => claim(ctx!, { territoryId: w.T.B!.id, channel: CH.B, taskId, roles: w.redRole, ...extra });
  expect((await at(w.whip.id, { file: Buffer.from("not an image") })).reply!.content).toMatch(/PNG, JPEG or WebP/);
  expect((await at(w.whip.id, { size: 20 * 1024 * 1024 })).immediate.data.content).toMatch(/too large/);
  expect((await at("nope")).immediate.data.content).toMatch(/Pick an item/);
  expect((await at(w.seed.id)).reply!.content).toMatch(/That item belongs to C, so it only counts there/);
  expect((await at(w.whip.id, { roles: [] })).immediate.data.content).toMatch(/aren't on a team/);
  expect((await claim(ctx, { territoryId: w.T.C!.id, channel: CH.C, taskId: w.seed.id, roles: w.redRole })).reply!.content).toMatch(/C isn't next to any region your team holds/);
  expect((await queue(ctx, "all")).submissions).toEqual([]);
  expect(ctx.discord.threads).toEqual([]);
});

test("screenshots: admins only", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  await start(ctx);
  const { sub } = await redClaims(ctx, w, w.whip.id);
  const res = await ctx.app.inject({ url: sub.screenshotUrl, cookies: ctx.admin });
  expect(res.statusCode).toBe(200);
  expect(res.headers["content-type"]).toBe("image/png");
  expect((await ctx.app.inject({ url: sub.screenshotUrl, cookies: ctx.nonAdmin })).statusCode).toBe(404);
  expect((await ctx.app.inject({ url: sub.screenshotUrl })).statusCode).toBe(401);
});

// --------------------------------------------------------- staff review

test("only staff can press the buttons; Approve rolls and posts the roll card in the thread", async () => {
  ctx = await setupWithUsers({ rng: () => 0.5 }); // every d6 rolls 4
  const w = await world(ctx);
  await start(ctx);
  const { sub } = await redClaims(ctx, w, w.dice.id);
  const { thread, post } = await claimThread(ctx, sub.id);

  // Not staff: refused, privately.
  const refused = await button(ctx, `approve:${sub.id}`, thread.id, PLAYER, w.redRole);
  expect(refused).toMatchObject({ type: 4, data: { flags: 64, content: "Only staff can approve or deny claims." } });
  // Staff (no staff role set, so a role named "Staff"): acknowledged; the roll follows.
  expect(await button(ctx, `approve:${sub.id}`, thread.id)).toEqual({ type: 6 });
  const roll = await rollIn(ctx, thread.id);
  expect(roll.body.content).toBe(`<@${PLAYER.id}>`);
  const e = embedOf(roll.body);
  expect(e.author!.name).toBe("Red attacks B");
  expect(e.title).toBe("🎲 Dice: 2d6+1 → 9");
  expect(e.description).toBe("⚃ ⚃ + 1 = **9**\nDamage: **9** · 10 → 1 / 15 HP\n🛡️ **B holds** with **1**/15 HP left.");
  expect(e.fields).toEqual([{ name: "Result", value: "✅ Hit", inline: true }]);
  expect(e.footer!.text).toBe("Approved by Staff Person");
  expect(e.image!.url).toBe("attachment://roll.png");
  expect(await sharp(roll.files!.find((f) => f.name === "roll.png")!.data).metadata()).toMatchObject({ format: "png", width: 960, height: 440 });

  // The claim loses its buttons and says so; the thread is marked.
  const edit = await waitFor(() => ctx!.discord.edits.find((x) => x.messageId === post.id));
  expect(edit.body).toEqual({ content: "✅ **Approved** by Staff Person: the roll is below.", components: [], allowed_mentions: { parse: [] } });
  await waitFor(() => ctx!.discord.channels.find((c) => c.id === thread.id && c.name === "✅ Red · Dice"));

  expect(await terr(ctx, w.T.B!.id)).toMatchObject({ currentHp: 1 });
  expect(await points(ctx, w.red.id)).toBe(9);
  expect((await queue(ctx, "all")).submissions[0]).toMatchObject({ status: "approved", reviewerName: "Staff Person", result: { rolls: [4, 4], total: 9 } });
  // Too late for anyone else.
  expect((await button(ctx, `approve:${sub.id}`, thread.id)).data.content).toBe("That claim was already approved.");
  expect((await approveOnSite(ctx, sub.id)).json().error).toMatch(/already approved/);
});

test("keep-highest dice: both dice shown, the dropped one struck through; only the best counts", async () => {
  const xs = [0, 0.9]; // d3s: 1 then 3
  let i = 0;
  ctx = await setupWithUsers({ rng: () => xs[i++ % 2]! });
  const w = await world(ctx);
  const adv = await w.inj("POST", "/api/admin/tasks", { name: "Lucky drop", damage: " 2D3 KH1 " });
  expect(adv.json().damage).toBe("2d3kh1");
  expect((await w.inj("POST", "/api/admin/tasks", { name: "Bad", damage: "2d3kh3" })).json().error).toMatch(/2d20kh1 \(keep highest\)/);
  await start(ctx);
  const { sub } = await redClaims(ctx, w, adv.json().id);
  const { thread } = await claimThread(ctx, sub.id);
  await button(ctx, `approve:${sub.id}`, thread.id);
  const roll = await rollIn(ctx, thread.id);
  const e = embedOf(roll.body);
  expect(e.title).toBe("🎲 Lucky drop: 2d3kh1 → 3");
  expect(e.description).toContain("~~`1`~~ `3` = **3**");
  expect(e.description).toContain("Damage: **3** · 10 → 7 / 15 HP");
  expect((await queue(ctx, "all")).submissions[0].result).toMatchObject({ dice: "2d3kh1", rolls: [1, 3], dropped: [0], total: 3 });
  expect((await ctx.app.inject("/api/events")).json()[0]).toMatchObject({ type: "attack", data: { rolls: [1, 3], dropped: [0], dealt: 3 } });
});

test("a roll of 0 does nothing, and says so", async () => {
  ctx = await setupWithUsers({ rng: () => 0 }); // every die rolls 1
  const w = await world(ctx);
  const weak = (await w.inj("POST", "/api/admin/tasks", { name: "Weak drop", damage: "1d3-2" })).json();
  expect(weak.damage).toBe("1d3-2");
  expect((await w.inj("POST", "/api/admin/tasks", { name: "Useless", damage: "1d2-2" })).statusCode).toBe(400);
  await start(ctx);
  const { sub } = await redClaims(ctx, w, weak.id);
  expect((await approveOnSite(ctx, sub.id)).json()).toMatchObject({ total: 0, amount: 0, hpBefore: 10, hpAfter: 10, captured: false });
  const roll = await rollIn(ctx, (await claimThread(ctx, sub.id)).thread.id);
  expect(embedOf(roll.body).description).toContain("Rolled 0: no damage this time. **B** stays at **10**/15 HP.");
  expect(embedOf(roll.body).fields).toEqual([{ name: "Result", value: "➖ No damage", inline: true }]);
  expect(await terr(ctx, w.T.B!.id)).toMatchObject({ currentHp: 10, ownerTeamId: null });
  expect(await points(ctx, w.red.id)).toBe(0);
});

test("a region with no items of its own isn't needed by the gods: not dealt, not given, not attacked", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  // E: next to A (Red's), no items of its own.
  const E = (await w.inj("POST", "/api/admin/territories", { name: "E", polygon: sq(10, 300), baseHp: 10, maxHp: 15, discordChannelId: "510000000000000005" })).json();
  await w.inj("POST", "/api/admin/links", { aId: w.T.A!.id, bId: E.id });
  ctx.discord.channels.push({ id: "510000000000000005", name: "e", type: 0, parent_id: null, position: 0 });
  // Can't be given to a team.
  const given = await w.inj("PATCH", `/api/admin/territories/${E.id}/state`, { ownerTeamId: w.red.id });
  expect(given.statusCode).toBe(400);
  expect(given.json().error).toMatch(/The gods have no need of E: no items belong to it.*Give it items in Manage tasks first/);
  // Can't be attacked: not a target, even with items for any region, even for a team with no land.
  await start(ctx);
  expect((await cmd(ctx, "targets", OTHER_CH, w.redRole)).data.content).not.toMatch(/\*\*E\*\*/);
  expect((await cmd(ctx, "submit", "510000000000000005", w.redRole)).data.content).toBe("⚜️ The gods have no need of E: no items belong to it, so no team can hold or attack it.");
  expect((await claim(ctx, { territoryId: E.id, channel: "510000000000000005", taskId: w.pet.id, roles: w.redRole })).reply!.content).toMatch(/The gods have no need of E/);
  await w.inj("PATCH", `/api/admin/territories/${w.T.D!.id}/state`, { ownerTeamId: null }); // Blue: no land now
  expect((await cmd(ctx, "targets", OTHER_CH, w.blueRole, RIVAL)).data.content).not.toMatch(/\*\*E\*\*/);
  // Not dealt: the four needed regions are; E stays unclaimed.
  await ctx.app.inject({ method: "POST", url: "/api/admin/game", cookies: ctx.admin, payload: { running: false } });
  const current = (await w.inj("GET", "/api/admin/settings")).json();
  await w.inj("PUT", "/api/admin/settings", { ...current, running: undefined, setup: { minConnected: 1 } });
  const dealt = (await ctx.app.inject({ method: "POST", url: "/api/admin/game/randomize", cookies: ctx.admin })).json();
  expect(dealt.teams.reduce((a: number, t: { regions: number }) => a + t.regions, 0)).toBe(4);
  expect((await terr(ctx, E.id)).ownerTeamId).toBeNull();
  expect((await ctx.app.inject("/api/events")).json()[0]).toMatchObject({ type: "dealt", data: { regions: 4, notNeeded: 1 } });
  // Give E an item: it's needed again.
  const eGroup = (await w.inj("POST", "/api/admin/task-groups", { name: "E drops", territoryIds: [E.id] })).json();
  await w.inj("POST", "/api/admin/tasks", { name: "Egg", damage: "1", groupId: eGroup.id });
  expect((await w.inj("PATCH", `/api/admin/territories/${E.id}/state`, { ownerTeamId: w.red.id })).statusCode).toBe(200);
});

test("a region with 0 HP has no health: out of play even with items, and held regions can't be set to 0", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  // Base 0 only goes with max 0; omitting max with base 0 means no health.
  expect((await w.inj("POST", "/api/admin/territories", { name: "Bad", polygon: sq(10, 300), baseHp: 0, maxHp: 15 })).statusCode).toBe(400);
  const E = (await w.inj("POST", "/api/admin/territories", { name: "E", polygon: sq(10, 300), baseHp: 0, discordChannelId: "510000000000000005" })).json();
  expect(E).toMatchObject({ baseHp: 0, maxHp: 0, currentHp: 0 });
  await w.inj("POST", "/api/admin/links", { aId: w.T.A!.id, bId: E.id });
  ctx.discord.channels.push({ id: "510000000000000005", name: "e", type: 0, parent_id: null, position: 0 });
  const eGroup = (await w.inj("POST", "/api/admin/task-groups", { name: "E drops", territoryIds: [E.id] })).json();
  await w.inj("POST", "/api/admin/tasks", { name: "Egg", damage: "1", groupId: eGroup.id });
  // Items, but no health: still not needed.
  const given = await w.inj("PATCH", `/api/admin/territories/${E.id}/state`, { ownerTeamId: w.red.id });
  expect(given.statusCode).toBe(400);
  expect(given.json().error).toMatch(/The gods have no need of E: it has no health.*Give it health in the Builder first/);
  await start(ctx);
  expect((await cmd(ctx, "targets", OTHER_CH, w.redRole)).data.content).not.toMatch(/\*\*E\*\*/);
  expect((await cmd(ctx, "submit", "510000000000000005", w.redRole)).data.content).toBe("⚜️ The gods have no need of E: it has no health, so no team can hold or attack it.");
  // A held region can't lose its health; an unheld one can, and its HP follows.
  expect((await w.inj("PATCH", `/api/admin/territories/${w.T.A!.id}`, { baseHp: 0, maxHp: 0 })).statusCode).toBe(400);
  expect((await w.inj("PATCH", `/api/admin/territories/${w.T.B!.id}`, { baseHp: 0, maxHp: 0 })).json()).toMatchObject({ baseHp: 0, maxHp: 0, currentHp: 0 });
  expect((await cmd(ctx, "targets", OTHER_CH, w.redRole)).data.content).not.toMatch(/\*\*B\*\*/);
  // Health back: in play again.
  await w.inj("PATCH", `/api/admin/territories/${E.id}`, { baseHp: 5, maxHp: 8 });
  expect((await w.inj("PATCH", `/api/admin/territories/${E.id}/state`, { ownerTeamId: w.red.id })).statusCode).toBe(200);
});

test("a configured staff role replaces the name rule", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  const OTHER_STAFF = "800000000000000077";
  await setDiscord(w, { staffRoleId: OTHER_STAFF });
  await start(ctx);
  const { sub } = await redClaims(ctx, w, w.whip.id);
  const { thread } = await claimThread(ctx, sub.id);
  expect((await button(ctx, `approve:${sub.id}`, thread.id)).data.content).toMatch(/Only staff/);
  expect(await button(ctx, `approve:${sub.id}`, thread.id, STAFF, [OTHER_STAFF])).toEqual({ type: 6 });
  await rollIn(ctx, thread.id);
});

test("Deny asks staff why, then tells the player in the thread; nothing changes on the board", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  await start(ctx);
  const { sub } = await redClaims(ctx, w, w.whip.id);
  const { thread, post } = await claimThread(ctx, sub.id);
  const form = await button(ctx, `deny:${sub.id}`, thread.id);
  expect(form).toMatchObject({ type: 9, data: { custom_id: `deny:${sub.id}`, title: "Deny this claim", components: [{ type: 18, component: { type: 4, custom_id: "reason", required: true } }] } });
  expect((await denyForm(ctx, sub.id, "Screenshot is cropped", thread.id, PLAYER, w.redRole)).data.content).toMatch(/Only staff/);
  expect(await denyForm(ctx, sub.id, "Screenshot is cropped", thread.id)).toEqual({ type: 6 });
  const msg = await waitFor(() => ctx!.discord.messages.find((m) => m.channelId === thread.id && String(m.body.content).startsWith("❌")));
  expect(msg.body.content).toBe(`❌ <@${PLAYER.id}>, your **Whip** claim was denied by Staff Person: Screenshot is cropped`);
  const edit = await waitFor(() => ctx!.discord.edits.find((x) => x.messageId === post.id));
  expect(edit.body.content).toBe("❌ **Denied** by Staff Person: Screenshot is cropped");
  expect(edit.body.components).toEqual([]);
  expect((await terr(ctx, w.T.B!.id)).currentHp).toBe(10);
  expect((await queue(ctx, "all")).submissions[0]).toMatchObject({ status: "rejected", rejectReason: "Screenshot is cropped" });
  expect((await button(ctx, `deny:${sub.id}`, thread.id)).data.content).toBe("That claim was already rejected.");
});

// ------------------------------------------------------- the game rules

test("at 0 HP the attacker takes the region at half its base HP; a team left with nothing can attack anywhere", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  await setDiscord(w, { announceChannelId: ANNOUNCE_CH });
  // Blue holds only B.
  await w.inj("PATCH", `/api/admin/territories/${w.T.D!.id}/state`, { ownerTeamId: null });
  await w.inj("PATCH", `/api/admin/territories/${w.T.B!.id}/state`, { ownerTeamId: w.blue.id });
  await start(ctx);
  const { sub } = await redClaims(ctx, w, w.pet.id);
  const { thread } = await claimThread(ctx, sub.id);
  await button(ctx, `approve:${sub.id}`, thread.id);
  const roll = await rollIn(ctx, thread.id);
  expect(embedOf(roll.body).description).toContain("Damage: **10** · 10 → 0 HP\n🏴 **CAPTURED!** Red takes **B** from Blue with 5/15 HP.");
  expect(embedOf(roll.body).fields).toEqual([{ name: "Result", value: "✅ Success: the region is taken!", inline: true }]);
  expect(await terr(ctx, w.T.B!.id)).toMatchObject({ ownerTeamId: w.red.id, currentHp: 5 }); // half of base 10
  expect(await points(ctx, w.red.id)).toBe(10 + 10); // damage (no overkill) + capture

  const announce = await waitFor(() => ctx!.discord.messages.find((m) => m.channelId === ANNOUNCE_CH && m.body.embeds));
  expect(embedOf(announce.body)).toMatchObject({ title: "🏴 Red captured B!", description: "Taken from **Blue**; it now holds 5 HP." });
  const lost = await waitFor(() => ctx!.discord.messages.find((m) => m.channelId === BLUE_CH));
  expect(embedOf(lost.body).description).toBe("Taken from **Blue**; it now holds 5 HP.\nThat was your last region: you can now attack **any** region to get back in.");

  // Blue, with no land, may attack anything, even far from anything.
  expect((await cmd(ctx, "targets", OTHER_CH, w.blueRole, RIVAL)).data.content).toMatch(/holds no land, so it can attack any region/);
  expect((await cmd(ctx, "submit", CH.C, w.blueRole, RIVAL)).type).toBe(9);
  const back = await claim(ctx, { territoryId: w.T.C!.id, channel: CH.C, taskId: w.seed.id, roles: w.blueRole, user: RIVAL });
  expect(back.reply!.content).toMatch(/Claim sent/);
});

test("a region's own items heal it for its owner, up to max HP", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  await start(ctx);
  await w.inj("PATCH", `/api/admin/territories/${w.T.A!.id}/state`, { currentHp: 5 });
  await claim(ctx, { territoryId: w.T.A!.id, channel: CH.A, taskId: w.ahrim.id, roles: w.redRole });
  const sub = (await queue(ctx)).submissions[0];
  const { thread } = await claimThread(ctx, sub.id);
  expect(ctx.discord.messages.find((m) => m.id === thread.messageId)!.body.content).toBe(`💚 **Red** heals **A** with **Ahrim's hood** (3) · <@${PLAYER.id}>`);
  await button(ctx, `approve:${sub.id}`, thread.id);
  const roll = await rollIn(ctx, thread.id);
  expect(embedOf(roll.body).author!.name).toBe("Red heals A");
  expect(embedOf(roll.body).description).toContain("Healing: **3** · 5 → 8 / 15 HP\n💚 **Healed +3**: A is at 8/15 HP.");
  expect(await terr(ctx, w.T.A!.id)).toMatchObject({ currentHp: 8 });
  expect(await points(ctx, w.red.id)).toBe(0);

  await w.inj("PATCH", `/api/admin/territories/${w.T.A!.id}/state`, { currentHp: 14 });
  await claim(ctx, { territoryId: w.T.A!.id, channel: CH.A, taskId: w.ahrim.id, roles: w.redRole });
  const capped = (await queue(ctx)).submissions[0];
  expect((await approveOnSite(ctx, capped.id)).json()).toMatchObject({ kind: "heal", total: 3, amount: 1, hpBefore: 14, hpAfter: 15 });
  // Items for any region never heal.
  expect((await claim(ctx, { territoryId: w.T.A!.id, channel: CH.A, taskId: w.pet.id, roles: w.redRole })).reply!.content).toMatch(/Only A's own items heal it/);
});

test("on the site: approving posts the roll in the thread; undoing an approved roll reverses it", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  await setDiscord(w, { announceChannelId: ANNOUNCE_CH });
  await w.inj("PATCH", `/api/admin/territories/${w.T.C!.id}/state`, { ownerTeamId: w.blue.id, currentHp: 7 });
  await start(ctx);
  const { sub } = await redClaims(ctx, w, w.whip.id);
  const { thread, post } = await claimThread(ctx, sub.id);
  expect((await approveOnSite(ctx, sub.id)).json()).toMatchObject({ kind: "attack", amount: 5, hpBefore: 10, hpAfter: 5 });
  await rollIn(ctx, thread.id);
  await waitFor(() => ctx!.discord.edits.find((x) => x.messageId === post.id && String(x.body.content).startsWith("✅ **Approved**")));
  expect(await points(ctx, w.red.id)).toBe(5);

  expect((await rejectOnSite(ctx, sub.id, "Wrong account")).statusCode).toBe(200);
  expect((await terr(ctx, w.T.B!.id)).currentHp).toBe(10);
  expect(await points(ctx, w.red.id)).toBe(0);
  const msg = await waitFor(() => ctx!.discord.messages.find((m) => m.channelId === thread.id && String(m.body.content).startsWith("❌")));
  expect(msg.body.content).toMatch(new RegExp(`^❌ <@${PLAYER.id}>, your \\*\\*Whip\\*\\* claim was undone by .+: Wrong account\\n↩️ Undone: \\*\\*B\\*\\* HP: 5 → 10\\. Points from it were removed\\.$`));

  // Undoing a capture hands the region back.
  const cap = await redClaims(ctx, w, w.pet.id);
  await approveOnSite(ctx, cap.sub.id); // Red takes B
  const capC = await redClaims(ctx, w, w.seed.id, "C");
  await w.inj("PATCH", `/api/admin/territories/${w.T.C!.id}/state`, { currentHp: 4 });
  expect((await approveOnSite(ctx, capC.sub.id)).json()).toMatchObject({ captured: true });
  expect(await terr(ctx, w.T.C!.id)).toMatchObject({ ownerTeamId: w.red.id, currentHp: 5 });
  await rejectOnSite(ctx, capC.sub.id, "Not a seed");
  expect(await terr(ctx, w.T.C!.id)).toMatchObject({ ownerTeamId: w.blue.id, currentHp: 4 });
  await waitFor(() => ctx!.discord.messages.find((m) => m.channelId === ANNOUNCE_CH && String(m.body.content).includes("overturned")));
});

test("two approvals at once against the same region apply one after the other", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  await start(ctx);
  await redClaims(ctx, w, w.whip.id);
  await redClaims(ctx, w, w.whip.id);
  const [a, b] = (await queue(ctx)).submissions;
  const results = (await Promise.all([approveOnSite(ctx, a.id), approveOnSite(ctx, b.id)])).map((r) => r.json()).sort((x, y) => y.hpBefore - x.hpBefore);
  expect(results.map((r) => r.hpBefore)).toEqual([10, 5]);
  expect(results[1].captured).toBe(true);
});

test("live bus: an approval publishes its events and a board refresh", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  await start(ctx);
  const { sub } = await redClaims(ctx, w, w.whip.id);
  const seen: LiveMessage[] = [];
  const stop = ctx.bus.subscribe((m) => seen.push(m));
  await approveOnSite(ctx, sub.id);
  stop();
  expect(seen.some((m) => m.kind === "board")).toBe(true);
  expect(seen.some((m) => m.kind === "event" && (m.event as { type: string }).type === "attack")).toBe(true);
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

test("starting regions are dealt out at random: every region, even counts, each team with its touching group; only while paused", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx); // A-B-C linked, D alone; Red and Blue
  const deal = () => ctx!.app.inject({ method: "POST", url: "/api/admin/game/randomize", cookies: ctx!.admin });
  const current = (await w.inj("GET", "/api/admin/settings")).json();
  expect(current.setup).toEqual({ minConnected: 3 });
  // 2 teams × 3 touching regions can't fit in 4 regions.
  expect((await deal()).json().error).toMatch(/needs 6 regions; the map has 4/);
  await w.inj("PUT", "/api/admin/settings", { ...current, running: undefined, setup: { minConnected: 2 } });
  // Only A-B-C touch, so two teams can't both have 2 touching: said plainly.
  expect((await deal()).json().error).toMatch(/Couldn't give every team 2 regions that touch each other/);
  await w.inj("PUT", "/api/admin/settings", { ...current, running: undefined, setup: { minConnected: 1 } });
  const res = await deal();
  expect(res.statusCode).toBe(200);
  expect(res.json().teams.map((t: { team: string; regions: number }) => [t.team, t.regions])).toEqual([["Blue", 2], ["Red", 2]]);
  const b = await board(ctx);
  expect(b.territories.every((t: { ownerTeamId: string | null; currentHp: number }) => t.ownerTeamId && t.currentHp === 10)).toBe(true);
  expect((await ctx.app.inject("/api/events")).json()[0]).toMatchObject({ type: "dealt", data: { teams: 2, regions: 4, minConnected: 1 } });
  // Validated; admins only; not while the game runs.
  expect((await w.inj("PUT", "/api/admin/settings", { ...current, running: undefined, setup: { minConnected: 0 } })).statusCode).toBe(400);
  expect((await ctx.app.inject({ method: "POST", url: "/api/admin/game/randomize", cookies: ctx.nonAdmin })).statusCode).toBe(403);
  await start(ctx);
  expect((await deal()).json().error).toMatch(/Pause the game first/);
});

test("hidden points: players see ??? (null) and no ranking by points; admins still see them", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  await start(ctx);
  const { sub } = await redClaims(ctx, w, w.whip.id);
  await approveOnSite(ctx, sub.id); // Red: 5 points
  const current = (await w.inj("GET", "/api/admin/settings")).json();
  expect(current.display).toEqual({ hidePoints: false });
  await w.inj("PUT", "/api/admin/settings", { ...current, running: undefined, display: { hidePoints: true } });

  const pub = (await ctx.app.inject("/api/board")).json();
  expect(pub.game.pointsHidden).toBe(true);
  expect(pub.teams.map((t: { points: number | null }) => t.points)).toEqual([null, null]);
  const asPlayer = (await ctx.app.inject({ url: "/api/board", cookies: ctx.nonAdmin })).json();
  expect(asPlayer.teams.every((t: { points: number | null }) => t.points === null)).toBe(true);
  const asAdmin = (await ctx.app.inject({ url: "/api/board", cookies: ctx.admin })).json();
  expect(asAdmin.teams.find((t: { id: string }) => t.id === w.red.id).points).toBe(5);
  const standings = (await cmd(ctx, "standings", OTHER_CH, [])).data.content;
  expect(standings).toMatch(/• \*\*Blue\*\* — \?\?\? pts · 1 regions\n• \*\*Red\*\* — \?\?\? pts · 1 regions/);
  expect(standings).not.toMatch(/\d+ pts/);
});

test("the event clock: starts and stops the game at its times, and sends each notice once to the chosen team chats", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  const current = (await w.inj("GET", "/api/admin/settings")).json();
  const put = (body: object) => w.inj("PUT", "/api/admin/settings", { ...current, running: undefined, ...body });
  const T = new Date("2027-06-01T18:00:00Z");
  const H = 3_600_000;
  const at = (ms: number) => new Date(T.getTime() + ms);
  // Validated: real times, end after start.
  expect((await put({ event: { startAt: "tomorrow", endAt: null } })).statusCode).toBe(400);
  expect((await put({ event: { startAt: at(H).toISOString(), endAt: T.toISOString() } })).json().error).toMatch(/end must be after the start/);
  const endAt = at(72 * H);
  expect((await put({ event: { startAt: T.toISOString(), endAt: endAt.toISOString() }, notify: { teamIds: [w.red.id], start: true, h48: true, h24: false, end: true } })).statusCode).toBe(200);
  expect((await board(ctx)).game).toMatchObject({ running: false, startAt: T.toISOString(), endAt: endAt.toISOString() });
  const toRed = () => ctx!.discord.messages.filter((m) => m.channelId === RED_CH).map((m) => String(m.body.content));

  expect(await ctx.app.eventTick(at(-60_000))).toEqual([]);
  expect(await ctx.app.eventTick(at(60_000))).toEqual(["started", "start:Red"]);
  expect((await board(ctx)).game.running).toBe(true);
  expect(toRed()[0]).toMatch(new RegExp(`^⚔️ \\*\\*The event has started!\\*\\*.*It ends <t:${endAt.getTime() / 1000}:F>`));
  expect(await ctx.app.eventTick(at(120_000))).toEqual([]); // once only
  expect(await ctx.app.eventTick(at(24 * H + 60_000))).toEqual(["h48:Red"]);
  expect(toRed()[1]).toMatch(/^⏳ \*\*48 hours left!\*\*/);
  expect(await ctx.app.eventTick(at(48 * H + 60_000))).toEqual([]); // 24h notice switched off
  expect(await ctx.app.eventTick(at(72 * H + 60_000))).toEqual(["stopped", "end:Red"]);
  expect((await board(ctx)).game.running).toBe(false);
  expect(toRed()[2]).toMatch(/^🏁 \*\*The event is over!\*\* Claims are closed\. Final standings:\n🥇 \*\*/);
  // Blue wasn't chosen.
  expect(ctx.discord.messages.filter((m) => m.channelId === BLUE_CH)).toEqual([]);

  // Times set in the past aren't acted on (beyond 3 hours), except stopping at the end.
  await put({ event: { startAt: at(80 * H).toISOString(), endAt: at(90 * H).toISOString() }, notify: { teamIds: [w.red.id], start: true, h48: true, h24: true, end: true } });
  await start(ctx);
  expect(await ctx.app.eventTick(at(100 * H))).toEqual(["stopped"]);
  // With points hidden, the end notice doesn't give them away.
  await put({ event: { startAt: null, endAt: at(101 * H).toISOString() }, display: { hidePoints: true }, notify: { teamIds: [w.red.id], start: true, h48: false, h24: false, end: true } });
  expect(await ctx.app.eventTick(at(101 * H + 60_000))).toEqual(["end:Red"]);
  expect(toRed().at(-1)).toBe("🏁 **The event is over!** Claims are closed. Staff will reveal the final scores.");
});

test("settings: validated (including Discord ids), and they change the rules", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  const put = (payload: unknown) => ctx!.app.inject({ method: "PUT", url: "/api/admin/settings", cookies: ctx!.admin, payload: payload as object });
  const current = (await ctx.app.inject({ url: "/api/admin/settings", cookies: ctx.admin })).json();
  expect(current).toMatchObject({
    running: false,
    regen: { amount: 1, everyMinutes: 60 },
    points: { perCapture: 10 },
    capture: { hpAfterCapture: "half" },
    discord: { announceChannelId: null, staffRoleId: null },
  });
  expect((await put({ ...current, regen: { ...current.regen, everyMinutes: 0 } })).statusCode).toBe(400);
  expect((await put({ ...current, discord: { ...current.discord, announceChannelId: "general" } })).json().error).toMatch(/Discord id/);
  expect((await put({ ...current, discord: { ...current.discord, staffRoleId: "staff" } })).json().error).toMatch(/Discord id/);
  const next = { regen: current.regen, points: { perCapture: 100, perDamage: 0, perTerritoryPerHour: 3 }, capture: { hpAfterCapture: "max" }, discord: current.discord };
  expect((await put(next)).json()).toMatchObject({ ...next, running: false });
  expect((await ctx.app.inject({ method: "PUT", url: "/api/admin/settings", cookies: ctx.nonAdmin, payload: next })).statusCode).toBe(403);
  expect((await put({ ...next, capture: { hpAfterCapture: "all" } })).statusCode).toBe(400);

  await start(ctx);
  const { sub } = await redClaims(ctx, w, w.pet.id);
  await approveOnSite(ctx, sub.id);
  expect(await terr(ctx, w.T.B!.id)).toMatchObject({ ownerTeamId: w.red.id, currentHp: 15 });
  expect(await points(ctx, w.red.id)).toBe(100);
});

// ---------------------------------------------------- teams, roles, channels

// Who may see a channel: overwrite id -> "allow"/"deny"/"hidden".
const VIEW = 1n << 10n;
function access(c: Ctx, channelId: string) {
  const ch = c.discord.channels.find((x) => x.id === channelId)!;
  const out: Record<string, string> = {};
  for (const o of ch.permission_overwrites ?? []) out[o.id] = BigInt(o.deny) & VIEW ? "hidden" : BigInt(o.allow) & VIEW ? "sees" : "-";
  return out;
}
const chan = (c: Ctx, id: string) => c.discord.channels.find((x) => x.id === id)!;

const push = async (c: Ctx) => (await c.app.inject({ method: "POST", url: "/api/admin/discord/push", cookies: c.admin })).json();
const pending = async (c: Ctx) => (await c.app.inject({ url: "/api/admin/discord/pending", cookies: c.admin })).json();
const teamById = async (c: Ctx, id: string) => (await c.app.inject({ url: "/api/admin/teams", cookies: c.admin })).json().find((t: { id: string }) => t.id === id);

test("teams are made on the site, then pushed to Discord at once: a role, chat and voice channel each, seen only by the team and staff", async () => {
  ctx = await setupWithUsers();
  const inj = (method: string, url: string, payload?: unknown) => ctx!.app.inject({ method: method as "POST", url, payload: payload as object, cookies: ctx!.admin });
  const res = await inj("POST", "/api/admin/teams", { name: "Zammy's Finest!", god: "zamorak" });
  expect(res.statusCode).toBe(201);
  expect(res.json()).toMatchObject({ name: "Zammy's Finest!", god: "zamorak", color: "#c62828", discordRoleId: null, discordChannelId: null, discordVoiceChannelId: null, discordDirty: true });
  const second = (await inj("POST", "/api/admin/teams", { name: "Sara Squad", god: "saradomin", color: "#123456" })).json();
  // Nothing in Discord yet; both wait for the push.
  expect(ctx.discord.roles.filter((r) => r.name === "Zammy's Finest!")).toEqual([]);
  expect(ctx.discord.channels.filter((c) => c.type === 2 || c.type === 4).map((c) => c.name)).toEqual(["Teams", "voice"]);
  expect(await pending(ctx)).toMatchObject({ teams: [{ name: "Sara Squad", isNew: true }, { name: "Zammy's Finest!", isNew: true }], regionsDirty: false, lastPushAt: null });

  expect(await push(ctx)).toEqual({ problems: [] });
  const team = await teamById(ctx, res.json().id);
  expect(team.discordDirty).toBe(false);
  expect(await pending(ctx)).toMatchObject({ teams: [], regionsDirty: false, lastPushAt: expect.any(String) });
  expect(ctx.discord.roles.find((r) => r.id === team.discordRoleId)).toMatchObject({ name: "Zammy's Finest!", color: 0xc62828 });
  const text = chan(ctx, team.discordChannelId);
  const voice = chan(ctx, team.discordVoiceChannelId);
  const category = chan(ctx, text.parent_id!);
  expect(text).toMatchObject({ name: "zammy-s-finest", type: 0 });
  expect(text.topic).toMatch(/Zammy's Finest!, aligned with Zamorak\. Your team's own chat \(your team and staff only\)/);
  expect(voice).toMatchObject({ name: "Zammy's Finest!", type: 2, parent_id: category.id });
  expect(category).toMatchObject({ name: "NerdyKnights Risk — Teams", type: 4 });
  // Hidden from everyone but the team's role, staff (a role named "Staff") and the bot.
  for (const id of [text.id, voice.id]) expect(access(ctx, id)).toEqual({ [GUILD]: "hidden", [team.discordRoleId]: "sees", [STAFF_ROLE]: "sees", [APP_ID]: "sees" });
  const talk = voice.permission_overwrites!.find((o) => o.id === team.discordRoleId)!;
  expect(BigInt(talk.allow) & ((1n << 20n) | (1n << 21n))).toBe((1n << 20n) | (1n << 21n)); // connect, speak
  // The other team: same category, its own access.
  const sara = await teamById(ctx, second.id);
  expect(chan(ctx, sara.discordChannelId).parent_id).toBe(category.id);
  expect(chan(ctx, sara.discordVoiceChannelId).parent_id).toBe(category.id);
  expect(access(ctx, sara.discordChannelId)[team.discordRoleId]).toBeUndefined();
  expect(ctx.discord.channels.filter((c) => c.type === 4 && c.name === "NerdyKnights Risk — Teams")).toHaveLength(1);
  expect((await board(ctx)).teams.map((t: { god: string }) => t.god).sort()).toEqual(["saradomin", "zamorak"]);

  // Renaming: on the site now, in Discord at the next push (role, chat and voice).
  const renamed = (await inj("PATCH", `/api/admin/teams/${team.id}`, { name: "Red Horde", color: "#ff0000" })).json();
  expect(renamed).toMatchObject({ name: "Red Horde", discordDirty: true });
  expect(text.name).toBe("zammy-s-finest");
  expect((await pending(ctx)).teams).toEqual([{ id: team.id, name: "Red Horde", isNew: false }]);
  expect(await push(ctx)).toEqual({ problems: [] });
  expect(text.name).toBe("red-horde");
  expect(voice.name).toBe("Red Horde");
  expect(ctx.discord.roles.find((r) => r.id === team.discordRoleId)).toMatchObject({ name: "Red Horde", color: 0xff0000 });
  expect(await teamById(ctx, team.id)).toMatchObject({ discordChannelId: text.id, discordVoiceChannelId: voice.id, discordRoleId: team.discordRoleId, discordDirty: false });
  // Pushing again changes nothing.
  const before = ctx.discord.channels.length;
  expect(await push(ctx)).toEqual({ problems: [] });
  expect(ctx.discord.channels.length).toBe(before);
  expect((await inj("PATCH", `/api/admin/teams/${team.id}`, { name: "Sara Squad" })).statusCode).toBe(409);

  // One role per team.
  expect((await inj("PATCH", `/api/admin/teams/${second.id}`, { discordRoleId: team.discordRoleId })).statusCode).toBe(409);
  expect((await inj("PATCH", `/api/admin/teams/${second.id}`, { discordRoleId: "staff" })).statusCode).toBe(400);

  expect((await inj("POST", "/api/admin/teams", { name: "No God" })).statusCode).toBe(400);
  expect((await inj("POST", "/api/admin/teams", { name: "Bad", god: "jagex" })).statusCode).toBe(400);
  expect((await ctx.app.inject({ method: "POST", url: "/api/admin/discord/push", cookies: ctx.nonAdmin })).statusCode).toBe(403);
  expect((await ctx.app.inject({ url: "/api/admin/discord/pending", cookies: ctx.nonAdmin })).statusCode).toBe(403);
});

test("if Discord refuses, the push says why and the team stays waiting; pushing again finishes it", async () => {
  ctx = await setupWithUsers();
  ctx.discord.canManageChannels = false;
  ctx.discord.canManageRoles = false;
  const res = await ctx.app.inject({ method: "POST", url: "/api/admin/teams", cookies: ctx.admin, payload: { name: "Bandos Boys", god: "bandos" } });
  expect(res.statusCode).toBe(201);
  const r = await push(ctx);
  expect(r.problems).toHaveLength(1);
  expect(r.problems[0]).toMatch(/^Bandos Boys: role: the bot is missing a permission/);
  expect(await teamById(ctx, res.json().id)).toMatchObject({ discordRoleId: null, discordDirty: true });

  ctx.discord.canManageChannels = true;
  ctx.discord.canManageRoles = true;
  expect(await push(ctx)).toEqual({ problems: [] });
  const again = await teamById(ctx, res.json().id);
  expect(again.discordDirty).toBe(false);
  expect(chan(ctx, again.discordChannelId).name).toBe("bandos-boys");
  expect(chan(ctx, again.discordVoiceChannelId).name).toBe("Bandos Boys");
  expect(ctx.discord.roles.find((r) => r.id === again.discordRoleId)!.name).toBe("Bandos Boys");
});

test("anything deleted in Discord is made again at the next push: the teams category, a team's voice channel", async () => {
  ctx = await setupWithUsers();
  const one = (await ctx.app.inject({ method: "POST", url: "/api/admin/teams", cookies: ctx.admin, payload: { name: "One", god: "guthix" } })).json();
  await push(ctx);
  const first = await teamById(ctx, one.id);
  const firstCat = chan(ctx, chan(ctx, first.discordChannelId).parent_id!);
  ctx.discord.channels = ctx.discord.channels.filter((c) => c.id !== firstCat.id && c.id !== first.discordVoiceChannelId); // deleted in Discord
  const two = (await ctx.app.inject({ method: "POST", url: "/api/admin/teams", cookies: ctx.admin, payload: { name: "Two", god: "seren" } })).json();
  expect(await push(ctx)).toEqual({ problems: [] });
  const parent = chan(ctx, (await teamById(ctx, two.id)).discordChannelId).parent_id!;
  expect(parent).not.toBe(firstCat.id);
  expect(chan(ctx, parent).name).toBe("NerdyKnights Risk — Teams");
  const after = await teamById(ctx, one.id);
  expect(after.discordVoiceChannelId).not.toBe(first.discordVoiceChannelId);
  expect(chan(ctx, after.discordVoiceChannelId)).toMatchObject({ name: "One", type: 2, parent_id: parent });
  expect(chan(ctx, after.discordChannelId).parent_id).toBe(parent);
});

test("region channels: made at the push, in their continent's category, seen only by team roles and staff", async () => {
  ctx = await setupWithUsers();
  const inj = (method: string, url: string, payload?: unknown) => ctx!.app.inject({ method: method as "POST", url, payload: payload as object, cookies: ctx!.admin });
  const up = multipart(await png(1000, 600), { name: "W" }, "w.png");
  await ctx.app.inject({ method: "POST", url: "/api/admin/maps", cookies: ctx.admin, ...up });
  await ctx.jobs.idle();
  const redMade = (await inj("POST", "/api/admin/teams", { name: "Red", god: "zamorak" })).json();
  const misthalin = (await inj("POST", "/api/admin/regions", { name: "Misthalin" })).json();
  const lumb = (await inj("POST", "/api/admin/territories", { name: "Lumbridge", polygon: sq(10), regionId: misthalin.id })).json();
  const fortis = (await inj("POST", "/api/admin/territories", { name: "Fortis Colosseum", polygon: sq(200) })).json();
  expect((await pending(ctx)).regions).toEqual([
    { id: fortis.id, name: "Fortis Colosseum", isNew: true },
    { id: lumb.id, name: "Lumbridge", isNew: true },
  ]);
  expect(await push(ctx)).toEqual({ problems: [] });
  expect((await pending(ctx)).regions).toEqual([]);
  const red = await teamById(ctx, redMade.id);
  const chOf = async (id: string) => {
    const b = await board(ctx!);
    return chan(ctx!, b.territories.find((t: { id: string }) => t.id === id).discordChannelId);
  };
  const lumbCh = await chOf(lumb.id);
  expect(lumbCh).toMatchObject({ name: "lumbridge", type: 0 });
  expect(lumbCh.topic).toMatch(/Lumbridge's items\? Use \/submit here/);
  // The continent is the category; no continent: the default one.
  const misthalinCat = lumbCh.parent_id!;
  expect(chan(ctx, misthalinCat)).toMatchObject({ name: "Misthalin", type: 4 });
  expect(chan(ctx, (await chOf(fortis.id)).parent_id!).name).toBe("NerdyKnights Risk — Regions");
  // Every team role and staff see it; nobody else, not even to read.
  expect(access(ctx, lumbCh.id)).toEqual({ [GUILD]: "hidden", [red.discordRoleId]: "sees", [STAFF_ROLE]: "sees", [APP_ID]: "sees" });
  const send = BigInt(lumbCh.permission_overwrites!.find((o) => o.id === red.discordRoleId)!.allow);
  for (const bit of [11n, 15n, 31n, 38n]) expect(send & (1n << bit)).not.toBe(0n); // send, attach, slash commands, send in threads

  // A new team gets in at the push; a deleted one is taken out at the next.
  const blueMade = (await inj("POST", "/api/admin/teams", { name: "Blue", god: "saradomin" })).json();
  await push(ctx);
  const blue = await teamById(ctx, blueMade.id);
  expect(access(ctx, lumbCh.id)[blue.discordRoleId]).toBe("sees");
  await inj("DELETE", `/api/admin/teams/${red.id}`);
  expect(access(ctx, lumbCh.id)[red.discordRoleId]).toBe("sees");
  expect(await pending(ctx)).toMatchObject({ teams: [], regionsDirty: true });
  expect(await push(ctx)).toEqual({ problems: [] });
  expect(access(ctx, lumbCh.id)[red.discordRoleId]).toBeUndefined();
  expect((await pending(ctx)).regionsDirty).toBe(false);

  // Renaming a continent, moving a region, renaming a region: on the site now, in Discord at the push.
  await inj("PATCH", `/api/admin/regions/${misthalin.id}`, { name: "Misthalin & Co" });
  expect((await pending(ctx)).regions).toEqual([{ id: lumb.id, name: "Lumbridge", isNew: false }]); // its regions show as waiting
  await inj("PATCH", `/api/admin/territories/${fortis.id}`, { regionId: misthalin.id });
  await inj("PATCH", `/api/admin/territories/${lumb.id}`, { name: "Lumbridge Swamp" });
  await inj("PATCH", `/api/admin/territories/${lumb.id}`, { baseHp: 12 }); // not a Discord change
  expect(chan(ctx, misthalinCat).name).toBe("Misthalin");
  expect((await chOf(lumb.id)).name).toBe("lumbridge");
  expect((await pending(ctx)).regions).toEqual([
    { id: fortis.id, name: "Fortis Colosseum", isNew: false },
    { id: lumb.id, name: "Lumbridge Swamp", isNew: false },
  ]);
  expect(await push(ctx)).toEqual({ problems: [] });
  expect(chan(ctx, misthalinCat).name).toBe("Misthalin & Co");
  expect((await chOf(fortis.id)).parent_id).toBe(misthalinCat);
  expect((await chOf(lumb.id)).name).toBe("lumbridge-swamp");
  // Deleting the continent: its regions' channels go back to the default category at the push.
  await inj("DELETE", `/api/admin/regions/${misthalin.id}`);
  expect((await pending(ctx)).regions.map((r: { name: string }) => r.name)).toEqual(["Fortis Colosseum", "Lumbridge Swamp"]);
  await push(ctx);
  expect(chan(ctx, (await chOf(lumb.id)).parent_id!).name).toBe("NerdyKnights Risk — Regions");
  // Pushing with nothing waiting makes no new channels.
  const count = ctx.discord.channels.length;
  expect(await push(ctx)).toEqual({ problems: [] });
  expect(ctx.discord.channels.length).toBe(count);
  expect((await board(ctx)).discordGuildId).toBe("111111111111111111");

  // One region per channel, and never a team's channel.
  expect((await inj("PATCH", `/api/admin/territories/${lumb.id}`, { discordChannelId: (await chOf(fortis.id)).id })).statusCode).toBe(409);
  expect((await inj("PATCH", `/api/admin/territories/${lumb.id}`, { discordChannelId: blue.discordChannelId })).statusCode).toBe(409);
  expect((await inj("PATCH", `/api/admin/territories/${lumb.id}`, { discordChannelId: blue.discordVoiceChannelId })).statusCode).toBe(409);
});

test("a new staff role replaces the old one on every team and region channel", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  const NEW_STAFF = "800000000000000055";
  // A team rename waiting for the push stays waiting: the staff role applies on its own, at once.
  await w.inj("PATCH", `/api/admin/teams/${w.red.id}`, { name: "Red Horde" });
  await setDiscord(w, { staffRoleId: NEW_STAFF });
  expect(ctx.discord.roles.find((r) => r.id === w.red.discordRoleId)!.name).toBe("Red");
  expect((await ctx.app.inject({ url: "/api/admin/discord/pending", cookies: ctx.admin })).json().teams.map((t: { name: string }) => t.name)).toEqual(["Red Horde"]);
  const teamCh = (await w.inj("GET", "/api/admin/teams")).json().find((t: { id: string }) => t.id === w.red.id);
  const regionCh = (await terr(ctx, w.T.A!.id)).discordChannelId;
  expect(regionCh).toBe(CH.A);
  for (const id of [teamCh.discordChannelId, teamCh.discordVoiceChannelId, regionCh]) {
    const a = access(ctx, id);
    expect(a[NEW_STAFF]).toBe("sees");
    expect(a[STAFF_ROLE]).toBeUndefined();
  }
});

test("admin Discord page: bot status, the server's text channels and roles, command registration", async () => {
  ctx = await setupWithUsers();
  const status = (await ctx.app.inject({ url: "/api/admin/discord", cookies: ctx.admin })).json();
  expect(status).toMatchObject({ tokenSet: true, publicKeySet: true, error: null, bot: { username: "NerdyKnights Risk" }, guild: { name: "NerdyKnights" } });
  expect(status.interactionsUrl).toBe("http://localhost:8080/api/discord/interactions");
  expect(status.inviteUrl).toMatch(/scope=bot\+applications\.commands/);
  // Manage Channels, Manage Roles and the thread permissions are in the invite.
  const perms = BigInt(new URL(status.inviteUrl).searchParams.get("permissions")!);
  for (const bit of [4n, 28n, 35n, 38n]) expect(perms & (1n << bit)).not.toBe(0n);
  expect(status.channels).toEqual([
    { id: "500000000000000009", name: "announcements", category: null },
    { id: "500000000000000001", name: "red-knights", category: "Teams" },
    { id: "500000000000000002", name: "blue-knights", category: "Teams" },
  ]);
  expect(status.roles).toEqual([{ id: STAFF_ROLE, name: "Staff", color: null }]);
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

test("public: items with their map region, region channels, map credit; no website submissions", async () => {
  ctx = await setupWithUsers();
  const { T } = await world(ctx);
  const list = (await ctx.app.inject("/api/tasks")).json();
  expect(list.map((t: { name: string; group: { name: string } | null; territories: { name: string }[] }) => [t.name, t.group?.name ?? null, t.territories[0]?.name ?? null])).toEqual([
    ["Ahrim's hood", "A drops", "A"],
    ["Whip", "B drops", "B"],
    ["Seed", "C drops", "C"],
    ["Fang", "D drops", "D"],
    ["Dice", null, null],
    ["Pet", null, null],
  ]);
  expect((await board(ctx)).territories.find((t: { id: string }) => t.id === T.B!.id).discordChannelId).toBe(CH.B);
  const id = (await board(ctx)).map.id;
  await ctx.app.inject({ method: "PATCH", url: `/api/admin/maps/${id}`, cookies: ctx.admin, payload: { credit: "Map: OSRS Wiki (CC BY-NC-SA 3.0) · © Jagex" } });
  expect((await board(ctx)).map.credit).toBe("Map: OSRS Wiki (CC BY-NC-SA 3.0) · © Jagex");
  expect((await ctx.app.inject({ method: "POST", url: "/api/submissions", cookies: ctx.nonAdmin })).statusCode).toBe(404);
  // The public board doesn't expose team channels.
  expect(JSON.stringify((await board(ctx)).teams)).not.toContain(RED_CH);
});

test("item groups: unique names, real regions; deleting a region or group frees the items", async () => {
  ctx = await setupWithUsers();
  const { T, whip, bGroup, inj } = await world(ctx);
  expect((await inj("POST", "/api/admin/task-groups", { name: "B drops" })).statusCode).toBe(409);
  expect((await inj("POST", "/api/admin/task-groups", { name: "X", territoryIds: ["00000000-0000-0000-0000-000000000000"] })).statusCode).toBe(400);
  expect((await ctx.app.inject({ url: "/api/admin/task-groups", cookies: ctx.nonAdmin })).statusCode).toBe(403);
  expect((await inj("GET", "/api/admin/task-groups")).json().find((g: { id: string }) => g.id === bGroup.id)).toMatchObject({ name: "B drops", territories: [{ id: T.B!.id, name: "B" }] });

  // Deleting the region: the group stays, belonging nowhere, so its items count in any region.
  await inj("DELETE", `/api/admin/territories/${T.B!.id}`);
  expect((await inj("GET", "/api/admin/task-groups")).json().find((g: { id: string }) => g.id === bGroup.id).territories).toEqual([]);
  // Deleting the group: the item stays, ungrouped.
  await inj("DELETE", `/api/admin/task-groups/${bGroup.id}`);
  expect((await inj("GET", "/api/admin/tasks")).json().find((t: { id: string }) => t.id === whip.id).groupId).toBeNull();
});

test("a task group can carry a note: admin list, public tasks, /tasks, the form and the claim post", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  const patched = (await w.inj("PATCH", `/api/admin/task-groups/${w.bGroup.id}`, { notes: "  Kill count screenshots only " })).json();
  expect(patched.notes).toBe("Kill count screenshots only");
  expect((await w.inj("GET", "/api/admin/task-groups")).json().find((g: { id: string }) => g.id === w.bGroup.id).notes).toBe("Kill count screenshots only");
  expect((await w.inj("POST", "/api/admin/task-groups", { name: "Long", notes: "x".repeat(501) })).statusCode).toBe(400);
  const made = (await w.inj("POST", "/api/admin/task-groups", { name: "Plain", notes: "" })).json();
  expect(made.notes).toBeNull();
  const pub = (await ctx.app.inject("/api/tasks")).json();
  expect(pub.find((t: { id: string }) => t.id === w.whip.id).group).toEqual({ id: w.bGroup.id, name: "B drops", notes: "Kill count screenshots only" });
  expect(pub.find((t: { id: string }) => t.id === w.ahrim.id).group.notes).toBeNull();
  // /tasks: the note once, before the group's first item.
  const tasks = (await cmd(ctx, "tasks", OTHER_CH, [])).data.content;
  expect(tasks).toMatch(/__B drops__ · <#510000000000000002>\nℹ️ Kill count screenshots only\n• \*\*Whip\*\*/);
  expect(tasks.match(/Kill count/g)).toHaveLength(1);
  // The form's option and the claim post.
  await setDiscord(w, { reviewChannelId: REVIEW_CH, staffRoleId: STAFF_ROLE });
  await start(ctx);
  const form = await cmd(ctx, "submit", CH.B, w.redRole);
  expect(form.data.components[0].component.options[0].description).toBe("🎲 5 · B drops · ℹ️ Tradeable drop only · Kill count screenshots only");
  await redClaims(ctx, w, w.whip.id, "B");
  const post = ctx.discord.messages.find((m) => m.channelId === ctx!.discord.threads[0]!.id)!;
  expect(embedOf(post.body).fields!.find((f) => f.name === "Item")!.value).toBe("Whip (B drops)\nℹ️ Tradeable drop only\nℹ️ B drops: Kill count screenshots only");
  // Clearing it.
  expect((await w.inj("PATCH", `/api/admin/task-groups/${w.bGroup.id}`, { notes: null })).json().notes).toBeNull();
});

test("a task group can belong to several regions: its items count in each, heal each, and keep them in play", async () => {
  ctx = await setupWithUsers();
  const w = await world(ctx);
  // Red holds A; B and C are next to it (B unclaimed, C Blue's in this world or not: whatever targets says).
  const multi = (await w.inj("POST", "/api/admin/task-groups", { name: "Slayer", territoryIds: [w.T.A!.id, w.T.B!.id, w.T.A!.id] })).json();
  expect(multi.territories.map((t: { name: string }) => t.name)).toEqual(["A", "B"]);
  const kill = (await w.inj("POST", "/api/admin/tasks", { name: "Kill", damage: "1", groupId: multi.id })).json();
  // Public tasks list every region.
  const pub = (await ctx.app.inject("/api/tasks")).json().find((t: { id: string }) => t.id === kill.id);
  expect(pub.territories.map((t: { name: string }) => t.name)).toEqual(["A", "B"]);
  await start(ctx);
  // In A's channel (Red's): heals A. In B's: attacks B. In C's: not offered.
  const formA = await cmd(ctx, "submit", CH.A, w.redRole);
  expect(formA.data.components[0].component.options.map((o: { label: string }) => o.label)).toContain("Kill");
  const formB = await cmd(ctx, "submit", CH.B, w.redRole);
  expect(formB.data.components[0].component.options.find((o: { label: string }) => o.label === "Kill").description).toBe("🎲 1 · Slayer");
  const formC = await cmd(ctx, "submit", CH.C, w.blueRole, RIVAL);
  expect(JSON.stringify(formC.data)).not.toContain("Kill");
  expect((await claim(ctx, { territoryId: w.T.B!.id, channel: CH.B, taskId: kill.id, roles: w.redRole })).reply!.content).toMatch(/Claim sent/);
  expect((await claim(ctx, { territoryId: w.T.C!.id, channel: CH.C, taskId: kill.id, roles: w.blueRole, user: RIVAL })).reply!.content).toMatch(/That item belongs to A or B, so it only counts there/);
  // /tasks: one heading with both channels.
  expect((await cmd(ctx, "tasks", OTHER_CH, [])).data.content).toContain(`__Slayer__ · <#${CH.A}>, <#${CH.B}>`);
  // Dropping B's own group: B stays in play through Slayer.
  await w.inj("DELETE", `/api/admin/task-groups/${w.bGroup.id}`);
  await w.inj("PATCH", `/api/admin/tasks/${w.whip.id}`, { isActive: false });
  expect((await cmd(ctx, "targets", OTHER_CH, w.redRole)).data.content).toMatch(/\*\*B\*\*/);
  // Down to A only: B is no longer needed by the gods.
  expect((await w.inj("PATCH", `/api/admin/task-groups/${multi.id}`, { territoryIds: [w.T.A!.id] })).json().territories).toEqual([{ id: w.T.A!.id, name: "A" }]);
  expect((await cmd(ctx, "targets", OTHER_CH, w.redRole)).data.content).not.toMatch(/\*\*B\*\*/);
  // A notes-only patch leaves the regions alone.
  expect((await w.inj("PATCH", `/api/admin/task-groups/${multi.id}`, { notes: "hi" })).json().territories).toHaveLength(1);
});

test("several dice terms: 1d8+1d4-1 rolls both dice and shows the sum as written", async () => {
  ctx = await setupWithUsers({ rng: () => 0.99 }); // every die rolls its max
  const w = await world(ctx);
  const mixed = (await w.inj("POST", "/api/admin/tasks", { name: "Mixed", damage: " 1D8 + 1d4 - 1 " })).json();
  expect(mixed.damage).toBe("1d8+1d4-1");
  await start(ctx);
  const { sub } = await redClaims(ctx, w, mixed.id);
  expect((await approveOnSite(ctx, sub.id)).json()).toMatchObject({ dice: "1d8+1d4-1", rolls: [8, 4], total: 11, amount: 10, captured: true });
  const roll = await rollIn(ctx, (await claimThread(ctx, sub.id)).thread.id);
  expect(embedOf(roll.body).title).toBe("🎲 Mixed: 1d8+1d4-1 → 11");
  expect(embedOf(roll.body).description).toContain("`8` + `4` − 1 = **11**");
});
