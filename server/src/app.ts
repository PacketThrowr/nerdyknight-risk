import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import multipart from "@fastify/multipart";
import { join } from "node:path";
import { existsSync } from "node:fs";
import type { Sql } from "postgres";
import type { Config } from "./config.js";
import type { Db } from "./db/client.js";
import { users } from "./db/schema.js";
import { DiscordClient, type FetchLike } from "./auth/discord.js";
import { SESSION_COOKIE, userForToken } from "./auth/session.js";
import { healthRoutes } from "./routes/health.js";
import { authRoutes } from "./routes/auth.js";
import { boardRoutes } from "./routes/board.js";
import { adminRoutes, MapJobs } from "./routes/admin.js";
import { adminGameRoutes } from "./routes/admin-game.js";
import { gameRoutes } from "./routes/game.js";
import { LiveBus } from "./game/bus.js";
import { DiscordBot } from "./discord/rest.js";
import { discordRoutes } from "./discord/interactions.js";
import { DiscordLayout } from "./discord/layout.js";
import { startEventClock } from "./discord/eventClock.js";
import { startNotifier } from "./discord/notifier.js";
import { adminDiscordRoutes } from "./routes/admin-discord.js";

declare module "fastify" {
  interface FastifyRequest {
    user: typeof users.$inferSelect | null;
  }
}

export interface AppDeps {
  config: Config;
  db: Db;
  sql: Sql;
  fetchImpl?: FetchLike;
  logger?: boolean;
  jobs?: MapJobs;
  bus?: LiveBus;
  // Dice randomness; tests pass a fixed one.
  rng?: () => number;
}

export async function buildApp({ config, db, sql, fetchImpl, logger = true, jobs = new MapJobs(), bus = new LiveBus(), rng }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger, trustProxy: true, bodyLimit: 2 * 1024 * 1024 });
  await app.register(cookie);
  await app.register(multipart, { limits: { fileSize: 200 * 1024 * 1024, files: 1, fields: 5 } });

  // Who's asking: resolved once per request from the session cookie.
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (req) => {
    if (req.url.startsWith("/api/")) req.user = await userForToken(db, req.cookies[SESSION_COOKIE]);
  });

  const discord = new DiscordClient(config.DISCORD_CLIENT_ID, config.DISCORD_CLIENT_SECRET, fetchImpl);
  await app.register(healthRoutes, { sql });
  await app.register(authRoutes, { config, db, discord });
  await app.register(boardRoutes, { db, guildId: config.DISCORD_GUILD_ID });
  await app.register(gameRoutes, { config, db, bus });
  // Discord: slash commands arrive over HTTPS; the bot posts results back.
  const bot = new DiscordBot(config.DISCORD_BOT_TOKEN, config.DISCORD_CLIENT_ID, fetchImpl);
  const layout = new DiscordLayout(db, bot, config);
  await app.register(adminRoutes, { config, db, jobs, layout });
  await app.register(adminGameRoutes, { db, bus, rng, config, layout });
  await app.register(discordRoutes, { config, db, bus, bot, rng });
  await app.register(adminDiscordRoutes, { config, db, bot, layout });
  const stopNotifier = startNotifier({ db, bus, bot, config, log: app.log });
  const clock = startEventClock({ db, bus, bot, config, log: app.log });
  app.decorate("eventTick", clock.tick);
  app.addHook("onClose", async () => {
    stopNotifier();
    clock.stop();
  });

  // Map tiles. A map's id changes with every upload, so they never go stale.
  await app.register(fastifyStatic, {
    root: join(config.DATA_DIR, "maps"),
    prefix: "/map-files/",
    decorateReply: false,
    wildcard: true,
    index: false,
    maxAge: "365d",
    immutable: true,
    allowedPath: (path) => /^\/[0-9a-f-]{36}\/(tiles\/\d+\/\d+\/\d+\.webp|tiles\/blank\.png|preview\.webp)$/.test(path),
  });

  app.get("/api/*", async (_req, reply) => reply.code(404).send({ error: "not_found" }));

  // The built frontend; any non-API path falls back to index.html (client-side routes).
  if (config.WEB_DIR && existsSync(config.WEB_DIR)) {
    await app.register(fastifyStatic, { root: config.WEB_DIR, wildcard: false });
    app.setNotFoundHandler((req, reply) =>
      req.url.startsWith("/api/") || req.url.startsWith("/map-files/")
        ? reply.code(404).send({ error: "not_found" })
        : reply.sendFile("index.html"),
    );
  }
  return app;
}

declare module "fastify" {
  interface FastifyInstance {
    // The event clock's check, normally every minute (tests call it with a time).
    eventTick: (now?: Date) => Promise<string[]>;
  }
}
