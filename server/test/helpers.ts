import type { FastifyInstance } from "fastify";
import { sql as dsql } from "drizzle-orm";
import { generateKeyPairSync, sign } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { loadConfig, type Config } from "../src/config.js";
import { createDb, runMigrations } from "../src/db/client.js";
import { buildApp } from "../src/app.js";
import type { FetchLike } from "../src/auth/discord.js";
import { MapJobs } from "../src/routes/admin.js";
import { LiveBus } from "../src/game/bus.js";
import { upsertPlayer } from "../src/game/submit.js";
import { createSession } from "../src/auth/session.js";

export const GUILD = "111111111111111111";
export const ADMIN_ROLE = "222222222222222222";
export const APP_ID = "333333333333333333";

// A test key pair standing in for the Discord application's signing key.
const keys = generateKeyPairSync("ed25519");
export const PUBLIC_KEY_HEX = keys.publicKey.export({ format: "der", type: "spki" }).subarray(-32).toString("hex");

export function testConfig(overrides: Record<string, string> = {}): Config {
  return loadConfig({
    PUBLIC_URL: "http://localhost:8080",
    DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://nkr:nkr@localhost:5432/nkr_test",
    DISCORD_CLIENT_ID: APP_ID,
    DISCORD_CLIENT_SECRET: "test-secret",
    DISCORD_GUILD_ID: GUILD,
    DISCORD_ADMIN_ROLE_ID: ADMIN_ROLE,
    DISCORD_PUBLIC_KEY: PUBLIC_KEY_HEX,
    DISCORD_BOT_TOKEN: "test-bot-token",
    ...overrides,
  });
}

// ------------------------------------------------------------ fake Discord
// `member` null = not in the server.
export interface FakeDiscordUser {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
  member: { roles: string[]; nick?: string | null } | null;
}

export type SentFile = { name: string; type: string; size: number; data: Buffer };

export interface FakeDiscord {
  user: FakeDiscordUser;
  tokenOk?: boolean;
  // What the bot did:
  messages: { id: string; channelId: string; body: Record<string, unknown>; files?: SentFile[] }[];
  edits: { channelId: string; messageId: string; body: Record<string, unknown> }[];
  followUps: { token: string; body: Record<string, unknown> }[];
  threads: { id: string; channelId: string; messageId: string; name: string }[];
  roles: { id: string; name: string; color: number; position: number; managed: boolean }[];
  canManageRoles?: boolean;
  nextRoleId?: number;
  replies: { token: string; body: Record<string, unknown>; files?: SentFile[] }[];
  commands: unknown[] | null;
  channels: {
    id: string;
    name: string;
    type: number;
    parent_id: string | null;
    position: number;
    topic?: string;
    permission_overwrites?: { id: string; type: number; allow: string; deny: string }[];
  }[];
  canManageChannels?: boolean;
  nextChannelId?: number;
  attachments: Map<string, Buffer>;
  botVisible?: boolean;
}

export function fakeDiscordState(user: FakeDiscordUser): FakeDiscord {
  return {
    user,
    messages: [],
    replies: [],
    edits: [],
    followUps: [],
    threads: [],
    roles: [
      { id: GUILD, name: "@everyone", color: 0, position: 0, managed: false },
      { id: STAFF_ROLE, name: "Staff", color: 0, position: 5, managed: false },
      { id: "800000000000000099", name: "NerdyKnights Risk", color: 0, position: 9, managed: true },
    ],
    commands: null,
    channels: [
      { id: "900000000000000001", name: "Teams", type: 4, parent_id: null, position: 1 },
      { id: "500000000000000001", name: "red-knights", type: 0, parent_id: "900000000000000001", position: 0 },
      { id: "500000000000000002", name: "blue-knights", type: 0, parent_id: "900000000000000001", position: 1 },
      { id: "500000000000000009", name: "announcements", type: 0, parent_id: null, position: 0 },
      { id: "500000000000000010", name: "voice", type: 2, parent_id: null, position: 5 },
    ],
    attachments: new Map(),
    botVisible: true,
  };
}

export function fakeDiscord(state: FakeDiscord | { user: FakeDiscordUser; tokenOk?: boolean }): FetchLike {
  const s = state as FakeDiscord;
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const method = (init?.method ?? "GET").toUpperCase();
    const auth = String((init?.headers as Record<string, string> | undefined)?.Authorization ?? "");
    const isJson = String((init?.headers as Record<string, string> | undefined)?.["Content-Type"] ?? "").includes("json");
    let body = init?.body && isJson ? JSON.parse(String(init.body)) : undefined;
    // Messages with files come as multipart: payload_json plus files[n].
    let files: SentFile[] | undefined;
    if (init?.body instanceof FormData) {
      files = [];
      for (const [k, v] of init.body.entries()) {
        if (k.startsWith("files[") && v instanceof Blob) files.push({ name: (v as File).name, type: v.type, size: v.size, data: Buffer.from(await v.arrayBuffer()) });
      }
      body = JSON.parse(String(init.body.get("payload_json")));
    }
    const json = (status: number, b: unknown) => new Response(JSON.stringify(b), { status, headers: { "Content-Type": "application/json" } });
    // Attachments (Discord's CDN).
    if (s.attachments?.has(url)) return new Response(new Uint8Array(s.attachments.get(url)!), { status: 200 });
    // OAuth (site login).
    if (url.endsWith("/oauth2/token")) return s.tokenOk === false ? json(400, { error: "invalid_grant" }) : json(200, { access_token: "tok" });
    if (url.endsWith("/users/@me") && auth.startsWith("Bot ")) return json(200, { id: APP_ID, username: "NerdyKnights Risk" });
    if (url.endsWith("/users/@me")) {
      const u = s.user;
      return json(200, { id: u.id, username: u.username, global_name: u.global_name ?? null, avatar: u.avatar ?? null });
    }
    if (url.includes(`/users/@me/guilds/${GUILD}/member`))
      return s.user.member ? json(200, { roles: s.user.member.roles, nick: s.user.member.nick ?? null }) : json(404, {});
    // The bot.
    if (url.endsWith(`/guilds/${GUILD}`)) return s.botVisible === false ? json(403, { message: "Missing Access" }) : json(200, { id: GUILD, name: "NerdyKnights" });
    if (url.endsWith(`/guilds/${GUILD}/channels`) && method === "GET") return json(200, s.channels);
    // Channels the bot creates (team channels and their category).
    if (url.endsWith(`/guilds/${GUILD}/channels`) && method === "POST") {
      if (s.canManageChannels === false) return json(403, { message: "Missing Permissions" });
      s.nextChannelId = (s.nextChannelId ?? 0) + 1;
      const id = String(600000000000000000n + BigInt(s.nextChannelId));
      s.channels.push({ id, name: body.name, type: body.type, parent_id: body.parent_id ?? null, position: s.channels.length, topic: body.topic, permission_overwrites: body.permission_overwrites ?? [] });
      return json(201, { id, name: body.name, parent_id: body.parent_id ?? null });
    }
    const chan = /\/channels\/(\d+)$/.exec(url);
    if (chan) {
      const c = s.channels.find((x) => x.id === chan[1]);
      if (!c) return json(404, { message: "Unknown Channel" });
      if (method === "PATCH") {
        if (s.canManageChannels === false) return json(403, { message: "Missing Permissions" });
        Object.assign(c, body);
      }
      return json(200, c);
    }
    const msg = /\/channels\/(\d+)\/messages$/.exec(url);
    if (msg && method === "POST") {
      const id = String(900000000000000000n + BigInt(s.messages.length + 1));
      s.messages.push({ id, channelId: msg[1]!, body, files });
      return json(200, { id, channel_id: msg[1] });
    }
    const thread = /\/channels\/(\d+)\/messages\/(\d+)\/threads$/.exec(url);
    if (thread && method === "POST") {
      const id = String(950000000000000000n + BigInt(s.threads.length + 1));
      s.threads.push({ id, channelId: thread[1]!, messageId: thread[2]!, name: body.name });
      s.channels.push({ id, name: body.name, type: 11, parent_id: thread[1]!, position: 0 });
      return json(201, { id, name: body.name });
    }
    const edit = /\/channels\/(\d+)\/messages\/(\d+)$/.exec(url);
    if (edit && method === "PATCH") {
      s.edits.push({ channelId: edit[1]!, messageId: edit[2]!, body });
      return json(200, { id: edit[2] });
    }
    const hook = /\/webhooks\/\d+\/([^/]+)\/messages\/@original$/.exec(url);
    if (hook && method === "PATCH") {
      s.replies.push({ token: hook[1]!, body, files });
      return json(200, {});
    }
    const follow = /\/webhooks\/\d+\/([^/]+)$/.exec(url);
    if (follow && method === "POST") {
      s.followUps.push({ token: follow[1]!, body });
      return json(200, { id: "1" });
    }
    // Roles: listed, and the bot makes team roles.
    if (url.endsWith(`/guilds/${GUILD}/roles`) && method === "GET") return json(200, s.roles);
    if (url.endsWith(`/guilds/${GUILD}/roles`) && method === "POST") {
      if (s.canManageRoles === false) return json(403, { message: "Missing Permissions" });
      s.nextRoleId = (s.nextRoleId ?? 0) + 1;
      const role = { id: String(810000000000000000n + BigInt(s.nextRoleId)), name: body.name, color: body.color ?? 0, position: 1, managed: false };
      s.roles.push(role);
      return json(200, role);
    }
    const role = new RegExp(`/guilds/${GUILD}/roles/(\\d+)$`).exec(url);
    if (role && method === "PATCH") {
      const r = s.roles.find((x) => x.id === role[1]);
      if (!r) return json(404, { message: "Unknown Role" });
      if (s.canManageRoles === false) return json(403, { message: "Missing Permissions" });
      Object.assign(r, body);
      return json(200, r);
    }
    if (url.endsWith(`/applications/${APP_ID}/guilds/${GUILD}/commands`) && method === "PUT") {
      s.commands = body;
      return json(200, (body as { name: string }[]).map((c, n) => ({ id: String(n), name: c.name })));
    }
    return json(500, { error: `unexpected ${method} ${url}` });
  }) as FetchLike;
}

// ------------------------------------------------------------------- setup
export async function setup(config: Config, fetchImpl: FetchLike, opts: { rng?: () => number } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), "nkr-test-"));
  config = { ...config, DATA_DIR: dataDir };
  const { db, sql } = createDb(config.DATABASE_URL);
  await runMigrations(db);
  await db.execute(
    dsql`truncate users, sessions, settings, maps, regions, teams, territories, territory_links, team_members, task_groups, task_group_territories, tasks, submissions, points, events cascade`,
  );
  const jobs = new MapJobs();
  const bus = new LiveBus();
  const app = await buildApp({ config, db, sql, fetchImpl, logger: false, jobs, bus, rng: opts.rng });
  return {
    app,
    jobs,
    bus,
    db,
    config,
    close: async () => {
      await jobs.idle();
      await app.close();
      await sql.end({ timeout: 5 });
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

// Runs the site login flow: /login sets the state cookie, /callback uses it.
export async function login(app: FastifyInstance) {
  const start = await app.inject({ method: "GET", url: "/api/auth/login" });
  const state = new URL(String(start.headers.location)).searchParams.get("state")!;
  const stateCookie = start.cookies.find((c) => c.name === "nkr_oauth_state")!.value;
  const cb = await app.inject({
    method: "GET",
    url: `/api/auth/callback?code=abc&state=${state}`,
    cookies: { nkr_oauth_state: stateCookie },
  });
  const session = cb.cookies.find((c) => c.name === "nkr_session")?.value;
  return { start, cb, session };
}

// An app with an admin logged in, and two Discord players (who never log in).
export async function setupWithUsers(opts: { rng?: () => number } = {}) {
  const discord = fakeDiscordState({ id: "1", username: "admin", member: { roles: [ADMIN_ROLE] } });
  const ctx = await setup(testConfig(), fakeDiscord(discord), opts);
  const admin = (await login(ctx.app)).session!;
  // A session that isn't an admin's (e.g. an admin who has since lost the
  // role): admin endpoints must refuse it.
  const user = await addPlayer(ctx.db, { id: "800000000000000001", username: "player" });
  const { token } = await createSession(ctx.db, user.id, 1);
  return { ...ctx, discord, admin: { nkr_session: admin }, nonAdmin: { nkr_session: token } };
}

// A player as Discord would describe them in an interaction.
export const STAFF_ROLE = "800000000000000001";
export const PLAYER = { id: "700000000000000001", username: "player", global_name: "Player One" };
export const RIVAL = { id: "700000000000000002", username: "rival", global_name: null };

export async function addPlayer(db: Awaited<ReturnType<typeof setup>>["db"], u: { id: string; username: string }) {
  return upsertPlayer(db, { discordId: u.id, username: u.username, displayName: null, avatar: null });
}

// ------------------------------------------------------ signed interactions
export function signedInteraction(body: unknown, opts: { timestamp?: number; badSignature?: boolean } = {}) {
  const raw = JSON.stringify(body);
  const ts = String(opts.timestamp ?? Math.floor(Date.now() / 1000));
  let sig = sign(null, Buffer.concat([Buffer.from(ts), Buffer.from(raw)]), keys.privateKey).toString("hex");
  if (opts.badSignature) sig = (sig[0] === "a" ? "b" : "a") + sig.slice(1);
  return {
    method: "POST" as const,
    url: "/api/discord/interactions",
    payload: raw,
    headers: { "content-type": "application/json", "x-signature-ed25519": sig, "x-signature-timestamp": ts },
  };
}

let tokenSeq = 0;
// Any interaction from a member with these roles.
export function interaction(type: number, channelId: string, user: { id: string; username: string; global_name?: string | null }, roles: string[], data: Record<string, unknown>) {
  return {
    type,
    token: `itok-${++tokenSeq}`,
    channel_id: channelId,
    guild_id: GUILD,
    member: { nick: null, roles, permissions: "0", user: { ...user, avatar: null } },
    data,
  };
}

export function slash(
  name: string,
  channelId: string,
  user: { id: string; username: string; global_name?: string | null } = PLAYER,
  options: { name: string; type: number; value: string; focused?: boolean }[] = [],
  attachments?: Record<string, { url: string; size: number; filename: string }>,
  type = 2,
) {
  return {
    type,
    token: `itok-${++tokenSeq}`,
    channel_id: channelId,
    guild_id: GUILD,
    member: { nick: null, user: { ...user, avatar: null } },
    data: { name, options, ...(attachments ? { resolved: { attachments } } : {}) },
  };
}

export async function waitFor<T>(fn: () => T | undefined | false, ms = 4000): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > until) throw new Error("timed out waiting");
    await new Promise((r) => setTimeout(r, 20));
  }
}
