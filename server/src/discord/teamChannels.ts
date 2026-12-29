import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { GODS, type God } from "../game/gods.js";
import { getSettings, putSettings } from "../game/settings.js";
import { DiscordApiError, type DiscordBot } from "./rest.js";

const CATEGORY_NAME = "NerdyKnights Risk";
const REGION_CATEGORY_NAME = "NerdyKnights Risk — Regions";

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
  `NerdyKnights Risk: ${teamName}, aligned with ${GODS[god].name}. Your team's own chat: claims go in the region channels with /submit; /targets and /territories show your land. ${url}`;

export function channelErrorMessage(err: unknown) {
  if (err instanceof DiscordApiError && err.status === 403)
    return "The bot isn't allowed to manage channels: open Settings → Discord bot and use the invite link again to grant Manage Channels.";
  if (err instanceof DiscordApiError && err.status === 0) return "The bot isn't set up (DISCORD_BOT_TOKEN).";
  return err instanceof Error ? err.message : String(err);
}

// The category a kind of channel lives in: the saved one if it still exists,
// otherwise a new one (saved for next time).
async function category(db: Db, bot: DiscordBot, guildId: string, key: "teamCategoryId" | "regionCategoryId") {
  const settings = await getSettings(db);
  const saved = settings.discord[key];
  if (saved) {
    try {
      const c = await bot.channel(saved);
      if (c.type === 4) return saved;
    } catch (err) {
      if (!(err instanceof DiscordApiError && err.status === 404)) throw err;
    }
  }
  const created = await bot.createChannel(guildId, { name: key === "teamCategoryId" ? CATEGORY_NAME : REGION_CATEGORY_NAME, type: 4 });
  const latest = await getSettings(db);
  await putSettings(db, { ...latest, discord: { ...latest.discord, [key]: created.id } });
  return created.id;
}
const teamCategory = (db: Db, bot: DiscordBot, guildId: string) => category(db, bot, guildId, "teamCategoryId");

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

// ------------------------------------------------------- region channels

const regionTopic = (name: string, url: string) =>
  `NerdyKnights Risk: ${name}. Got one of ${name}'s items? Use /submit here: pick the item, attach your screenshot, and staff review it in a thread. ${url}`;

export async function createRegionChannel(db: Db, bot: DiscordBot, config: Config, territory: { name: string }) {
  if (!config.DISCORD_GUILD_ID) throw new Error("DISCORD_GUILD_ID isn't set on the server.");
  const parent = await category(db, bot, config.DISCORD_GUILD_ID, "regionCategoryId");
  const ch = await bot.createChannel(config.DISCORD_GUILD_ID, {
    name: channelNameFor(territory.name),
    type: 0,
    parent_id: parent,
    topic: regionTopic(territory.name, config.PUBLIC_URL),
  });
  return ch.id;
}

export async function updateRegionChannel(bot: DiscordBot, config: Config, channelId: string, territory: { name: string }) {
  await bot.editChannel(channelId, { name: channelNameFor(territory.name), topic: regionTopic(territory.name, config.PUBLIC_URL) });
}

// ------------------------------------------------------------ team roles

const colorInt = (hex: string) => parseInt(hex.replace("#", ""), 16) || 0;

export async function createTeamRole(bot: DiscordBot, config: Config, team: { name: string; color: string }) {
  if (!config.DISCORD_GUILD_ID) throw new Error("DISCORD_GUILD_ID isn't set on the server.");
  const role = await bot.createRole(config.DISCORD_GUILD_ID, { name: team.name, color: colorInt(team.color), mentionable: true });
  return role.id;
}

export async function updateTeamRole(bot: DiscordBot, config: Config, roleId: string, team: { name: string; color: string }) {
  if (!config.DISCORD_GUILD_ID) return;
  await bot.editRole(config.DISCORD_GUILD_ID, roleId, { name: team.name, color: colorInt(team.color) });
}

export function roleErrorMessage(err: unknown) {
  if (err instanceof DiscordApiError && err.status === 403)
    return "The bot isn't allowed to manage roles: use the invite link in Settings → Discord bot again to grant Manage Roles, and keep the bot's role above the team roles.";
  return channelErrorMessage(err);
}
