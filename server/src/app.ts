import Fastify, { type FastifyInstance } from "fastify";
import cookie from "@fastify/cookie";
import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import type { Sql } from "postgres";
import type { Config } from "./config.js";
import type { Db } from "./db/client.js";
import { users } from "./db/schema.js";
import { DiscordClient, type FetchLike } from "./auth/discord.js";
import { SESSION_COOKIE, userForToken } from "./auth/session.js";
import { healthRoutes } from "./routes/health.js";
import { authRoutes } from "./routes/auth.js";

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
}

export async function buildApp({ config, db, sql, fetchImpl, logger = true }: AppDeps): Promise<FastifyInstance> {
  const app = Fastify({ logger, trustProxy: true });
  await app.register(cookie);

  // Who's asking: resolved once per request from the session cookie.
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (req) => {
    if (req.url.startsWith("/api/")) req.user = await userForToken(db, req.cookies[SESSION_COOKIE]);
  });

  const discord = new DiscordClient(config.DISCORD_CLIENT_ID, config.DISCORD_CLIENT_SECRET, fetchImpl);
  await app.register(healthRoutes, { sql });
  await app.register(authRoutes, { config, db, discord });

  app.get("/api/*", async (_req, reply) => reply.code(404).send({ error: "not_found" }));

  // The built frontend; any non-API path falls back to index.html (client-side routes).
  if (config.WEB_DIR && existsSync(config.WEB_DIR)) {
    await app.register(fastifyStatic, { root: config.WEB_DIR, wildcard: false });
    app.setNotFoundHandler((req, reply) =>
      req.url.startsWith("/api/") ? reply.code(404).send({ error: "not_found" }) : reply.sendFile("index.html"),
    );
  }
  return app;
}
