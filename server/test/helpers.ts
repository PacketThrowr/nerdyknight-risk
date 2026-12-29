import type { FastifyInstance } from "fastify";
import { sql as dsql } from "drizzle-orm";
import { loadConfig, type Config } from "../src/config.js";
import { createDb, runMigrations } from "../src/db/client.js";
import { buildApp } from "../src/app.js";
import type { FetchLike } from "../src/auth/discord.js";
import { MapJobs } from "../src/routes/admin.js";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const GUILD = "111111111111111111";
export const ADMIN_ROLE = "222222222222222222";

export function testConfig(overrides: Record<string, string> = {}): Config {
  return loadConfig({
    PUBLIC_URL: "http://localhost:8080",
    DATABASE_URL: process.env.TEST_DATABASE_URL ?? "postgres://nkr:nkr@localhost:5432/nkr_test",
    DISCORD_CLIENT_ID: "test-client",
    DISCORD_CLIENT_SECRET: "test-secret",
    DISCORD_GUILD_ID: GUILD,
    DISCORD_ADMIN_ROLE_ID: ADMIN_ROLE,
    ...overrides,
  });
}

// A fake Discord API. `member` null = not in the server.
export interface FakeDiscordUser {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
  member: { roles: string[]; nick?: string | null } | null;
}

export function fakeDiscord(state: { user: FakeDiscordUser; tokenOk?: boolean }): FetchLike {
  return (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    const json = (status: number, body: unknown) =>
      new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
    if (url.endsWith("/oauth2/token"))
      return state.tokenOk === false ? json(400, { error: "invalid_grant" }) : json(200, { access_token: "tok" });
    if (url.endsWith("/users/@me")) {
      const u = state.user;
      return json(200, { id: u.id, username: u.username, global_name: u.global_name ?? null, avatar: u.avatar ?? null });
    }
    if (url.includes(`/users/@me/guilds/${GUILD}/member`))
      return state.user.member ? json(200, { roles: state.user.member.roles, nick: state.user.member.nick ?? null }) : json(404, {});
    return json(500, { error: `unexpected ${url}` });
  }) as FetchLike;
}

export async function setup(
  config: Config,
  fetchImpl: FetchLike,
): Promise<{ app: FastifyInstance; jobs: MapJobs; config: Config; close: () => Promise<void> }> {
  const dataDir = await mkdtemp(join(tmpdir(), "nkr-test-"));
  config = { ...config, DATA_DIR: dataDir };
  const { db, sql } = createDb(config.DATABASE_URL);
  await runMigrations(db);
  await db.execute(
    dsql`truncate users, sessions, settings, maps, regions, teams, territories, territory_links, team_members, tasks cascade`,
  );
  const jobs = new MapJobs();
  const app = await buildApp({ config, db, sql, fetchImpl, logger: false, jobs });
  return {
    app,
    jobs,
    config,
    close: async () => {
      await jobs.idle();
      await app.close();
      await sql.end({ timeout: 5 });
      await rm(dataDir, { recursive: true, force: true });
    },
  };
}

// Runs the login flow: /login sets the state cookie, /callback uses it.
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

// An app with one admin and one player logged in; returns their cookies.
export async function setupWithUsers() {
  const state = { user: { id: "1", username: "admin", member: { roles: [ADMIN_ROLE] } } as FakeDiscordUser };
  const ctx = await setup(testConfig(), fakeDiscord(state));
  const admin = (await login(ctx.app)).session!;
  state.user = { id: "2", username: "player", member: { roles: [] } };
  const player = (await login(ctx.app)).session!;
  return { ...ctx, admin: { nkr_session: admin }, player: { nkr_session: player } };
}
