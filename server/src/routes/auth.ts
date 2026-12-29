import type { FastifyInstance } from "fastify";
import { eq } from "drizzle-orm";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { sessions, users } from "../db/schema.js";
import { authorizeUrl, avatarUrl, DiscordClient, DiscordError } from "../auth/discord.js";
import { createSession, deleteSession, newToken, SESSION_COOKIE } from "../auth/session.js";

const STATE_COOKIE = "nkr_oauth_state";

export interface AuthDeps {
  config: Config;
  db: Db;
  discord: DiscordClient;
}

export function redirectUri(config: Config): string {
  return new URL("/api/auth/callback", config.PUBLIC_URL).toString();
}

export function isSecure(config: Config): boolean {
  return config.PUBLIC_URL.startsWith("https://");
}

export async function authRoutes(app: FastifyInstance, { config, db, discord }: AuthDeps) {
  const secure = isSecure(config);

  app.get("/api/auth/login", async (_req, reply) => {
    const state = newToken();
    reply.setCookie(STATE_COOKIE, state, { path: "/api/auth", httpOnly: true, sameSite: "lax", secure, maxAge: 600 });
    return reply.redirect(authorizeUrl(config.DISCORD_CLIENT_ID, redirectUri(config), state));
  });

  app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/api/auth/callback", async (req, reply) => {
    const fail = (reason: string) => reply.redirect(`/?login_error=${encodeURIComponent(reason)}`);
    const { code, state, error } = req.query;
    const expected = req.cookies[STATE_COOKIE];
    reply.clearCookie(STATE_COOKIE, { path: "/api/auth" });
    if (error) return fail("cancelled");
    if (!code || !state || !expected || state !== expected) return fail("state");

    try {
      const token = await discord.exchangeCode(code, redirectUri(config));
      const profile = await discord.me(token);

      let roles: string[] = [];
      let nick: string | null = null;
      if (config.DISCORD_GUILD_ID) {
        const member = await discord.member(token, config.DISCORD_GUILD_ID);
        if (!member) return fail("not_member");
        roles = member.roles;
        nick = member.nick;
      }

      const isAdmin =
        config.ADMIN_DISCORD_IDS.includes(profile.id) ||
        (!!config.DISCORD_ADMIN_ROLE_ID && roles.includes(config.DISCORD_ADMIN_ROLE_ID));
      // The site is for admins only; players use their team's Discord channel.
      // A former admin who logs in again loses admin, and gets no session.
      if (!isAdmin) {
        const [former] = await db.update(users).set({ isAdmin: false }).where(eq(users.discordId, profile.id)).returning({ id: users.id });
        if (former) await db.delete(sessions).where(eq(sessions.userId, former.id));
        return fail("admins_only");
      }

      const values = {
        discordId: profile.id,
        username: profile.username,
        displayName: nick ?? profile.global_name,
        avatar: avatarUrl(profile),
        isAdmin,
        lastLoginAt: new Date(),
      };
      // Admin status follows Discord at every login.
      const [user] = await db
        .insert(users)
        .values(values)
        .onConflictDoUpdate({ target: users.discordId, set: values })
        .returning({ id: users.id });

      const session = await createSession(db, user!.id, config.SESSION_TTL_DAYS);
      reply.setCookie(SESSION_COOKIE, session.token, {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure,
        expires: session.expiresAt,
      });
      return reply.redirect("/");
    } catch (err) {
      req.log.warn({ err: err instanceof DiscordError ? err.message : err }, "discord login failed");
      return fail("discord");
    }
  });

  app.post("/api/auth/logout", async (req, reply) => {
    await deleteSession(db, req.cookies[SESSION_COOKIE]);
    reply.clearCookie(SESSION_COOKIE, { path: "/" });
    return { ok: true };
  });

  app.get("/api/me", async (req, reply) => {
    const user = req.user;
    if (!user) return reply.code(401).send({ error: "not_logged_in" });
    return {
      id: user.id,
      discordId: user.discordId,
      name: user.displayName ?? user.username,
      avatar: user.avatar,
      isAdmin: user.isAdmin,
    };
  });
}
