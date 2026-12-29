import type { FastifyReply, FastifyRequest } from "fastify";

export async function requireAdmin(req: FastifyRequest, reply: FastifyReply) {
  if (!req.user) return reply.code(401).send({ error: "not_logged_in" });
  if (!req.user.isAdmin) return reply.code(403).send({ error: "admins_only" });
}
