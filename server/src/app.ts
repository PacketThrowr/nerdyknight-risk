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
}

export async function buildApp({ config, db, sql, fetchImpl, logger = true, jobs = new MapJobs() }: AppDeps): Promise<FastifyInstance> {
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
  await app.register(boardRoutes, { db });
  await app.register(adminRoutes, { config, db, jobs });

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
