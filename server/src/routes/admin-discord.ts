import type { FastifyInstance } from "fastify";
import type { Config } from "../config.js";
import { COMMANDS } from "../discord/interactions.js";
import { DiscordApiError, inviteUrl, type DiscordBot } from "../discord/rest.js";
import type { DiscordLayout } from "../discord/layout.js";
import { and, asc, eq, isNull, or } from "drizzle-orm";
import type { Db } from "../db/client.js";
import { maps, teams, territories } from "../db/schema.js";
import { getDiscordState } from "../game/settings.js";
import { requireAdmin } from "./guards.js";

export async function adminDiscordRoutes(
  app: FastifyInstance,
  { config, db, bot, layout }: { config: Config; db: Db; bot: DiscordBot; layout: DiscordLayout },
) {
  app.addHook("preHandler", requireAdmin);

  // Everything the Discord section of Settings shows: is the bot set up,
  // can it see the server, which channels can be picked.
  app.get("/api/admin/discord", async () => {
    const out = {
      tokenSet: bot.configured,
      publicKeySet: !!config.DISCORD_PUBLIC_KEY,
      guildId: config.DISCORD_GUILD_ID ?? null,
      interactionsUrl: new URL("/api/discord/interactions", config.PUBLIC_URL).toString(),
      inviteUrl: inviteUrl(config.DISCORD_CLIENT_ID, config.DISCORD_GUILD_ID),
      bot: null as { id: string; username: string } | null,
      guild: null as { id: string; name: string } | null,
      channels: [] as { id: string; name: string; category: string | null }[],
      roles: [] as { id: string; name: string; color: string | null }[],
      voiceChannels: [] as { id: string; name: string }[],
      error: null as string | null,
    };
    if (!bot.configured) return { ...out, error: "DISCORD_BOT_TOKEN isn't set on the server." };
    try {
      out.bot = await bot.me();
      if (config.DISCORD_GUILD_ID) {
        out.guild = await bot.guild(config.DISCORD_GUILD_ID);
        out.channels = await bot.textChannels(config.DISCORD_GUILD_ID);
        out.voiceChannels = await bot.voiceChannels(config.DISCORD_GUILD_ID);
        // Roles to pick from (not @everyone, not bots' own roles), highest first.
        out.roles = (await bot.roles(config.DISCORD_GUILD_ID))
          .filter((r) => r.id !== config.DISCORD_GUILD_ID && !r.managed)
          .sort((a, b) => b.position - a.position)
          .map((r) => ({ id: r.id, name: r.name, color: r.color ? `#${r.color.toString(16).padStart(6, "0")}` : null }));
      }
    } catch (err) {
      out.error =
        err instanceof DiscordApiError && (err.status === 403 || err.status === 404)
          ? "The bot can't see the server yet: invite it with the link below."
          : err instanceof Error
            ? err.message
            : String(err);
    }
    return out;
  });

  app.post("/api/admin/discord/commands", async (_req, reply) => {
    if (!config.DISCORD_GUILD_ID) return reply.code(400).send({ error: "DISCORD_GUILD_ID isn't set on the server." });
    try {
      const done = await bot.registerGuildCommands(config.DISCORD_GUILD_ID, COMMANDS);
      return { registered: done.map((c) => c.name) };
    } catch (err) {
      return reply.code(502).send({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  // What the next push will do: teams and map regions new or changed since
  // the last push, and whether region access needs updating (a team was deleted).
  app.get("/api/admin/discord/pending", async () => {
    const rows = await db.select({ id: teams.id, name: teams.name, roleId: teams.discordRoleId }).from(teams).where(eq(teams.discordDirty, true)).orderBy(asc(teams.name));
    const map = (await db.select().from(maps).where(eq(maps.isActive, true)))[0];
    const regionRows = map
      ? await db
          .select({ id: territories.id, name: territories.name, channel: territories.discordChannelId })
          .from(territories)
          .where(and(eq(territories.mapId, map.id), or(isNull(territories.discordChannelId), eq(territories.discordDirty, true))))
          .orderBy(asc(territories.name))
      : [];
    const state = await getDiscordState(db);
    return {
      teams: rows.map((t) => ({ id: t.id, name: t.name, isNew: !t.roleId })),
      regions: regionRows.map((t) => ({ id: t.id, name: t.name, isNew: !t.channel })),
      regionsDirty: state.regionsDirty,
      lastPushAt: state.lastPushAt,
    };
  });

  // Push everything to Discord at once: every team's role, chat and voice
  // channel, every region channel in its continent's category, who sees what.
  // Safe to repeat; it also recreates anything deleted in Discord.
  app.post("/api/admin/discord/push", async () => ({ problems: await layout.syncAll() }));
}
