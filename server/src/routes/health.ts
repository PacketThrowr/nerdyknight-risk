import type { FastifyInstance } from "fastify";
import type { Sql } from "postgres";

export async function healthRoutes(app: FastifyInstance, opts: { sql: Sql }) {
  // Liveness: the process is up.
  app.get("/api/health", async () => ({ status: "ok" }));

  // Readiness: the database answers.
  app.get("/api/health/ready", async (_req, reply) => {
    try {
      await opts.sql`select 1`;
      return { status: "ready", checks: { database: "ok" } };
    } catch {
      return reply.code(503).send({ status: "unavailable", checks: { database: "error" } });
    }
  });
}
