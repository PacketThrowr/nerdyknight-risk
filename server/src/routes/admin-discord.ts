import type { FastifyInstance } from "fastify";
import type { Config } from "../config.js";
import { COMMANDS } from "../discord/interactions.js";
import { DiscordApiError, inviteUrl, type DiscordBot } from "../discord/rest.js";
import type { DiscordLayout } from "../discord/layout.js";
import { requireAdmin } from "./guards.js";

export async function adminDiscordRoutes(app: FastifyInstance, { config, bot, layout }: { config: Config; bot: DiscordBot; layout: DiscordLayout }) {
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

  // Bring Discord in line with the site: every team's role and channels,
  // every region channel in its continent's category, who sees what.
  app.post("/api/admin/discord/sync", async () => ({ problems: await layout.syncAll() }));
}
