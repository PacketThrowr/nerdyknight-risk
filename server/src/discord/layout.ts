import { and, eq, isNotNull } from "drizzle-orm";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { maps, regions, teams, territories } from "../db/schema.js";
import { GODS, type God } from "../game/gods.js";
import { getDiscordState, getSettings, putDiscordState, putSettings } from "../game/settings.js";
import { DiscordApiError, type DiscordBot, type Overwrite } from "./rest.js";

// How the game looks in Discord, kept in step with the site:
// - each team: a role (its players), a text and a voice channel, both in the
//   teams category, seen only by that team's role and staff;
// - each map region: a text channel shared by all teams (every team role and
//   staff; nobody else, not even to read), in a category named after its
//   continent (the site's "continent", a map region group), or in a default
//   regions category if it has none.

const TEAM_CATEGORY = "NerdyKnights Risk — Teams";
const REGION_CATEGORY = "NerdyKnights Risk — Regions";
const TEXT = 0, VOICE = 2, CATEGORY = 4;
const ROLE = 0, MEMBER = 1;

// Permission bits.
const P = {
  addReactions: 6n,
  stream: 9n,
  view: 10n,
  send: 11n,
  embed: 14n,
  attach: 15n,
  history: 16n,
  connect: 20n,
  speak: 21n,
  voiceActivity: 25n,
  appCommands: 31n,
  createThreads: 35n,
  sendInThreads: 38n,
};
const bits = (...b: bigint[]) => b.reduce((a, x) => a | (1n << x), 0n).toString();
const CHAT = bits(P.view, P.send, P.embed, P.attach, P.history, P.addReactions, P.appCommands, P.sendInThreads);
const TEAM_CHAT = bits(P.view, P.send, P.embed, P.attach, P.history, P.addReactions, P.appCommands, P.sendInThreads, P.createThreads);
const TALK = bits(P.view, P.connect, P.speak, P.stream, P.voiceActivity, P.send, P.history);
const BOT_TEXT = bits(P.view, P.send, P.embed, P.attach, P.history, P.createThreads, P.sendInThreads);
const BOT_VOICE = bits(P.view, P.connect);
const HIDDEN = bits(P.view);

// "Red Knights!" -> "red-knights" (Discord's own text-channel-name rules).
export function channelNameFor(name: string) {
  const slug = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 90);
  return slug || "channel";
}

export function discordErrorMessage(err: unknown) {
  if (err instanceof DiscordApiError && err.status === 403)
    return "the bot is missing a permission: use the invite link in Settings → Discord bot again (it asks for everything needed), and keep the bot's role above the team roles.";
  if (err instanceof DiscordApiError && err.status === 0) return "the bot isn't set up (DISCORD_BOT_TOKEN).";
  return err instanceof Error ? err.message : String(err);
}

const colorInt = (hex: string) => parseInt(hex.replace("#", ""), 16) || 0;
const teamTopic = (name: string, god: God, url: string) =>
  `NerdyKnights Risk: ${name}, aligned with ${GODS[god].name}. Your team's own chat (your team and staff only). Claims go in the region channels with /submit. ${url}`;
const regionTopic = (name: string, url: string) =>
  `NerdyKnights Risk: ${name}. Got one of ${name}'s items? Use /submit here: pick the item, attach your screenshot, and staff review it in a thread. ${url}`;
const isMissing = (err: unknown) => err instanceof DiscordApiError && err.status === 404;

type Team = typeof teams.$inferSelect;
type Territory = typeof territories.$inferSelect;

export class DiscordLayout {
  private botId: string | null = null;
  private staffCache: { at: number; id: string | null } | null = null;

  constructor(
    private readonly db: Db,
    private readonly bot: DiscordBot,
    private readonly config: Config,
  ) {}

  private guild() {
    if (!this.config.DISCORD_GUILD_ID) throw new Error("DISCORD_GUILD_ID isn't set on the server.");
    return this.config.DISCORD_GUILD_ID;
  }

  private async botUser() {
    this.botId ??= (await this.bot.me()).id;
    return this.botId;
  }

  // The staff role: the one picked in Settings, or a role named "staff".
  async staffRoleId() {
    const picked = (await getSettings(this.db)).discord.staffRoleId;
    if (picked) return picked;
    if (!this.staffCache || Date.now() - this.staffCache.at > 60_000) {
      const roles = await this.bot.roles(this.guild()).catch(() => []);
      this.staffCache = { at: Date.now(), id: roles.find((r) => r.name.toLowerCase() === "staff")?.id ?? null };
    }
    return this.staffCache.id;
  }

  forgetStaffRole() {
    this.staffCache = null;
  }

  // ------------------------------------------------------- who sees what

  private async overwrites(roles: string[], roleAllow: string, botAllow: string): Promise<Overwrite[]> {
    const staff = await this.staffRoleId();
    const allowed = [...new Set([...roles, ...(staff ? [staff] : [])])];
    return [
      { id: this.guild(), type: ROLE, allow: "0", deny: HIDDEN }, // @everyone: hidden
      ...allowed.map((id) => ({ id, type: ROLE as 0, allow: roleAllow, deny: "0" })),
      { id: await this.botUser(), type: MEMBER, allow: botAllow, deny: "0" },
    ];
  }

  private async regionOverwrites() {
    const roles = await this.db.select({ id: teams.discordRoleId }).from(teams).where(isNotNull(teams.discordRoleId));
    return this.overwrites(
      roles.map((r) => r.id!),
      CHAT,
      BOT_TEXT,
    );
  }

  // ---------------------------------------------------------- categories

  // A category by its saved id if it still exists (renamed if need be), else a new one.
  private async category(savedId: string | null, name: string): Promise<{ id: string; created: boolean }> {
    if (savedId) {
      try {
        const c = await this.bot.channel(savedId);
        if (c.type === CATEGORY) {
          if (c.name !== name) await this.bot.editChannel(savedId, { name });
          return { id: savedId, created: false };
        }
      } catch (err) {
        if (!isMissing(err)) throw err;
      }
    }
    const made = await this.bot.createChannel(this.guild(), { name, type: CATEGORY });
    return { id: made.id, created: true };
  }

  private async settingsCategory(key: "teamCategoryId" | "regionCategoryId", name: string) {
    const settings = await getSettings(this.db);
    const c = await this.category(settings.discord[key], name);
    if (c.created) {
      const latest = await getSettings(this.db);
      await putSettings(this.db, { ...latest, discord: { ...latest.discord, [key]: c.id } });
    }
    return c.id;
  }

  // A continent's category, named after it.
  async continentCategory(regionId: string) {
    const [r] = await this.db.select().from(regions).where(eq(regions.id, regionId));
    if (!r) return this.settingsCategory("regionCategoryId", REGION_CATEGORY);
    const c = await this.category(r.discordCategoryId, r.name.slice(0, 100));
    if (c.created) await this.db.update(regions).set({ discordCategoryId: c.id }).where(eq(regions.id, r.id));
    return c.id;
  }

  // ------------------------------------------------------------ channels

  // Update a channel, or create it if it's gone (or was never made). Returns its id.
  private async upsertChannel(
    id: string | null,
    body: { name: string; type: 0 | 2; parent_id: string; topic?: string; permission_overwrites: Overwrite[] },
  ): Promise<string> {
    if (id) {
      try {
        const { type: _type, ...edit } = body;
        await this.bot.editChannel(id, edit);
        return id;
      } catch (err) {
        if (!isMissing(err)) throw err;
      }
    }
    return (await this.bot.createChannel(this.guild(), body)).id;
  }

  // ---------------------------------------------------------------- teams

  // A team's role, text and voice channels: made if missing, else brought in
  // line (names, colour, category, who sees them). Every region channel is
  // then updated for the team's role. Returns what went wrong, if anything.
  async setUpTeam(teamId: string, opts: { regions?: boolean } = {}): Promise<string | null> {
    const problems: string[] = [];
    const step = async (what: string, fn: () => Promise<void>) => {
      try {
        await fn();
      } catch (err) {
        problems.push(`${what}: ${discordErrorMessage(err)}`);
      }
    };
    const load = async () => (await this.db.select().from(teams).where(eq(teams.id, teamId)))[0];
    let team = await load();
    if (!team) return null;
    await step("role", async () => {
      const body = { name: team!.name, color: colorInt(team!.color) };
      if (team!.discordRoleId) {
        try {
          await this.bot.editRole(this.guild(), team!.discordRoleId, body);
          return;
        } catch (err) {
          if (!isMissing(err)) throw err;
        }
      }
      const role = await this.bot.createRole(this.guild(), { ...body, mentionable: true });
      await this.db.update(teams).set({ discordRoleId: role.id }).where(eq(teams.id, teamId));
    });
    team = (await load())!;
    const roles = team.discordRoleId ? [team.discordRoleId] : [];
    let parent: string | null = null;
    await step("category", async () => {
      parent = await this.settingsCategory("teamCategoryId", TEAM_CATEGORY);
    });
    if (parent) {
      await step("text channel", async () => {
        const id = await this.upsertChannel(team!.discordChannelId, {
          name: channelNameFor(team!.name),
          type: TEXT,
          parent_id: parent!,
          topic: teamTopic(team!.name, team!.god, this.config.PUBLIC_URL),
          permission_overwrites: await this.overwrites(roles, TEAM_CHAT, BOT_TEXT),
        });
        if (id !== team!.discordChannelId) await this.db.update(teams).set({ discordChannelId: id }).where(eq(teams.id, teamId));
      });
      await step("voice channel", async () => {
        const id = await this.upsertChannel(team!.discordVoiceChannelId, {
          name: team!.name.slice(0, 100),
          type: VOICE,
          parent_id: parent!,
          permission_overwrites: await this.overwrites(roles, TALK, BOT_VOICE),
        });
        if (id !== team!.discordVoiceChannelId) await this.db.update(teams).set({ discordVoiceChannelId: id }).where(eq(teams.id, teamId));
      });
    }
    if (!problems.length) await this.db.update(teams).set({ discordDirty: false }).where(eq(teams.id, teamId));
    if (opts.regions !== false) {
      const regionProblem = await this.regionPermissions();
      if (regionProblem) problems.push(regionProblem);
    }
    return problems.length ? problems.join("; ") : null;
  }

  // -------------------------------------------------------------- regions

  // A region's channel: made if `create` (or if it was deleted in Discord),
  // else moved to its continent's category, renamed, and opened to every team.
  async setUpRegion(territoryId: string, opts: { create?: boolean } = {}): Promise<string | null> {
    const [t] = await this.db.select().from(territories).where(eq(territories.id, territoryId));
    if (!t || (!t.discordChannelId && !opts.create)) return null;
    try {
      await this.regionChannel(t, opts.create ? null : t.discordChannelId);
      return null;
    } catch (err) {
      return `${t.name}: ${discordErrorMessage(err)}`;
    }
  }

  private async regionChannel(t: Territory, existing: string | null) {
    const parent = t.regionId ? await this.continentCategory(t.regionId) : await this.settingsCategory("regionCategoryId", REGION_CATEGORY);
    const id = await this.upsertChannel(existing, {
      name: channelNameFor(t.name),
      type: TEXT,
      parent_id: parent,
      topic: regionTopic(t.name, this.config.PUBLIC_URL),
      permission_overwrites: await this.regionOverwrites(),
    });
    await this.db.update(territories).set({ discordChannelId: id, discordDirty: false, updatedAt: new Date() }).where(eq(territories.id, t.id));
    return id;
  }

  // Every region channel open to every team role (after teams change).
  async regionPermissions(): Promise<string | null> {
    const rows = await this.activeRegions();
    if (!rows.length) return null;
    try {
      const permission_overwrites = await this.regionOverwrites();
      for (const t of rows) {
        try {
          await this.bot.editChannel(t.discordChannelId!, { permission_overwrites });
        } catch (err) {
          if (!isMissing(err)) throw err;
        }
      }
      return null;
    } catch (err) {
      return `region channels: ${discordErrorMessage(err)}`;
    }
  }

  private async activeRegions() {
    return this.db
      .select({ t: territories })
      .from(territories)
      .innerJoin(maps, and(eq(maps.id, territories.mapId), eq(maps.isActive, true)))
      .where(isNotNull(territories.discordChannelId))
      .then((rows) => rows.map((r) => r.t));
  }

  // A new staff role, straight away: the existing team and region channels
  // let it in (and the old one out). Nothing else waiting is pushed.
  async staffAccess(): Promise<string | null> {
    const problems: string[] = [];
    for (const team of await this.db.select().from(teams)) {
      const roles = team.discordRoleId ? [team.discordRoleId] : [];
      for (const [id, allow, bot] of [
        [team.discordChannelId, TEAM_CHAT, BOT_TEXT],
        [team.discordVoiceChannelId, TALK, BOT_VOICE],
      ] as const) {
        if (!id) continue;
        try {
          await this.bot.editChannel(id, { permission_overwrites: await this.overwrites(roles, allow, bot) });
        } catch (err) {
          if (!isMissing(err)) problems.push(`${team.name}: ${discordErrorMessage(err)}`);
        }
      }
    }
    const regions = await this.regionPermissions();
    if (regions) problems.push(regions);
    return problems.length ? [...new Set(problems)].join("; ") : null;
  }

  // --------------------------------------------------------------- all

  // Push everything to Discord in one go: every team's role and channels,
  // every region's channel (made if it has none; its continent's category,
  // name, who sees it). Returns the problems.
  async syncAll(): Promise<string[]> {
    const problems: string[] = [];
    for (const t of await this.db.select().from(teams).orderBy(teams.name)) {
      const p = await this.setUpTeam(t.id, { regions: false });
      if (p) problems.push(`${t.name}: ${p}`);
    }
    const map = (await this.db.select().from(maps).where(eq(maps.isActive, true)))[0];
    const regionRows = map ? await this.db.select().from(territories).where(eq(territories.mapId, map.id)).orderBy(territories.name) : [];
    for (const t of regionRows) {
      const p = await this.setUpRegion(t.id, { create: !t.discordChannelId });
      if (p) problems.push(p);
    }
    const state = await getDiscordState(this.db);
    await putDiscordState(this.db, { regionsDirty: problems.length > 0 && state.regionsDirty, lastPushAt: new Date().toISOString() });
    return [...new Set(problems)];
  }
}
