import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { GODS, type God } from "../game/gods.js";
import { getSettings, putSettings } from "../game/settings.js";
import { DiscordApiError, type DiscordBot } from "./rest.js";

const CATEGORY_NAME = "NerdyKnights Risk";

// "Red Knights!" -> "red-knights" (Discord's own channel-name rules).
export function channelNameFor(teamName: string) {
  const slug = teamName
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90);
  return slug || "team";
}

const topicFor = (teamName: string, god: God, url: string) =>
  `NerdyKnights Risk: ${teamName}, aligned with ${GODS[god].name}. Use /submit here to claim tasks; /targets and /territories for your land. ${url}`;

export function channelErrorMessage(err: unknown) {
  if (err instanceof DiscordApiError && err.status === 403)
    return "The bot isn't allowed to manage channels: open Settings → Discord bot and use the invite link again to grant Manage Channels.";
  if (err instanceof DiscordApiError && err.status === 0) return "The bot isn't set up (DISCORD_BOT_TOKEN).";
  return err instanceof Error ? err.message : String(err);
}

// The category team channels live in: the saved one if it still exists,
// otherwise a new "NerdyKnights Risk" category (saved for next time).
async function teamCategory(db: Db, bot: DiscordBot, guildId: string) {
  const settings = await getSettings(db);
  const saved = settings.discord.teamCategoryId;
  if (saved) {
    try {
      const c = await bot.channel(saved);
      if (c.type === 4) return saved;
    } catch (err) {
      if (!(err instanceof DiscordApiError && err.status === 404)) throw err;
    }
  }
  const created = await bot.createChannel(guildId, { name: CATEGORY_NAME, type: 4 });
  await putSettings(db, { ...settings, discord: { ...settings.discord, teamCategoryId: created.id } });
  return created.id;
}

export async function createTeamChannel(db: Db, bot: DiscordBot, config: Config, team: { name: string; god: God }) {
  if (!config.DISCORD_GUILD_ID) throw new Error("DISCORD_GUILD_ID isn't set on the server.");
  const parent = await teamCategory(db, bot, config.DISCORD_GUILD_ID);
  const ch = await bot.createChannel(config.DISCORD_GUILD_ID, {
    name: channelNameFor(team.name),
    type: 0,
    parent_id: parent,
    topic: topicFor(team.name, team.god, config.PUBLIC_URL),
  });
  return ch.id;
}

export async function updateTeamChannel(bot: DiscordBot, config: Config, channelId: string, team: { name: string; god: God }) {
  await bot.editChannel(channelId, { name: channelNameFor(team.name), topic: topicFor(team.name, team.god, config.PUBLIC_URL) });
}
