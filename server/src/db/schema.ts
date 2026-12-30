import { bigserial, boolean, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// People and sessions; the settings store the admin GUI edits (HP
// regeneration, points, ...); the board: the uploaded map, regions,
// territories with their neighbour links, teams and tasks; and the game:
// submissions, the points ledger and the event log.

export const users = pgTable("users", {
  id: uuid("id").primaryKey().defaultRandom(),
  discordId: text("discord_id").notNull().unique(),
  username: text("username").notNull(),
  displayName: text("display_name"),
  avatar: text("avatar"),
  isAdmin: boolean("is_admin").notNull().default(false),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  lastLoginAt: timestamp("last_login_at", { withTimezone: true }).notNull().defaultNow(),
});

export const sessions = pgTable(
  "sessions",
  {
    // SHA-256 of the cookie value: a leaked database row can't be replayed.
    id: text("id").primaryKey(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("sessions_user_idx").on(t.userId), index("sessions_expires_idx").on(t.expiresAt)],
);

// Game-wide settings edited in the admin GUI, one JSON value per key.
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

// ---------------------------------------------------------------- the board

// An uploaded map image, cut into a tile pyramid on disk (DATA_DIR/maps/<id>).
// Coordinates everywhere are pixels of the original image, origin top-left.
// Exactly one map is active: the one the board shows.
export const maps = pgTable(
  "maps",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    name: text("name").notNull(),
    width: integer("width").notNull(),
    height: integer("height").notNull(),
    // Highest zoom level of the pyramid: at maxZoom one image pixel is one
    // screen pixel. Level 0 fits the whole image in one 256-pixel tile.
    maxZoom: integer("max_zoom").notNull(),
    status: text("status", { enum: ["processing", "ready", "failed"] }).notNull().default("processing"),
    // Shown on the map, e.g. "Map: OSRS Wiki (CC BY-NC-SA 3.0) · © Jagex".
    credit: text("credit"),
    error: text("error"),
    isActive: boolean("is_active").notNull().default(false),
    uploadedBy: uuid("uploaded_by").references(() => users.id, { onDelete: "set null" }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex("maps_one_active").on(t.isActive).where(sql`${t.isActive}`)],
);

export const regions = pgTable("regions", {
  id: uuid("id").primaryKey().defaultRandom(),
  mapId: uuid("map_id")
    .notNull()
    .references(() => maps.id, { onDelete: "cascade" }),
  name: text("name").notNull(),
  color: text("color").notNull().default("#8a8f9c"),
  // Shown as a "continent" on the site: its map regions' Discord channels
  // live in this category (named after it).
  discordCategoryId: text("discord_category_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const teams = pgTable("teams", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  color: text("color").notNull(),
  // Guthix, Saradomin, Zamorak, Armadyl, Bandos, Zaros or Seren (src/game/gods.ts).
  god: text("god", { enum: ["guthix", "saradomin", "zamorak", "armadyl", "bandos", "zaros", "seren"] }).notNull().default("guthix"),
  // The team's own Discord text and voice channels (team role and staff
  // only), and its role: whoever has the role is on the team.
  discordChannelId: text("discord_channel_id").unique(),
  discordVoiceChannelId: text("discord_voice_channel_id").unique(),
  discordRoleId: text("discord_role_id"),
  // Changed on the site since the last push to Discord (or never pushed).
  discordDirty: boolean("discord_dirty").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// [x, y] pixel points of the original map image.
export type Point = [number, number];

export const territories = pgTable(
  "territories",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    mapId: uuid("map_id")
      .notNull()
      .references(() => maps.id, { onDelete: "cascade" }),
    regionId: uuid("region_id").references(() => regions.id, { onDelete: "set null" }),
    name: text("name").notNull(),
    polygon: jsonb("polygon").$type<Point[]>().notNull(),
    baseHp: integer("base_hp").notNull().default(10),
    maxHp: integer("max_hp").notNull().default(15),
    // Game state (milestone 3): who holds it and how much HP is left.
    ownerTeamId: uuid("owner_team_id").references(() => teams.id, { onDelete: "set null" }),
    currentHp: integer("current_hp").notNull().default(10),
    capturedAt: timestamp("captured_at", { withTimezone: true }),
    // The region's Discord channel, shared by all teams: /submit there claims an item against it.
    discordChannelId: text("discord_channel_id").unique(),
    // Changed on the site since the last push to Discord (its channel's name, category...).
    discordDirty: boolean("discord_dirty").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("territories_map_idx").on(t.mapId),
    check("territories_hp_valid", sql`${t.baseHp} >= 0 and ${t.maxHp} >= ${t.baseHp} and (${t.baseHp} > 0 or ${t.maxHp} = 0) and ${t.currentHp} >= 0`),
  ],
);

// Neighbours: a team may only attack a territory linked to one it holds.
// Stored once per pair, with the smaller id first.
export const territoryLinks = pgTable(
  "territory_links",
  {
    aId: uuid("a_id")
      .notNull()
      .references(() => territories.id, { onDelete: "cascade" }),
    bId: uuid("b_id")
      .notNull()
      .references(() => territories.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.aId, t.bId] }), check("territory_links_ordered", sql`${t.aId} < ${t.bId}`)],
);

export const teamMembers = pgTable(
  "team_members",
  {
    // One team per player.
    userId: uuid("user_id")
      .primaryKey()
      .references(() => users.id, { onDelete: "cascade" }),
    teamId: uuid("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("team_members_team_idx").on(t.teamId)],
);

// A group of tasks players see together, e.g. "Corrupted Gauntlet". Given
// map regions (territories), its items count only in those: they damage
// them, or heal them for their owner. With none they count anywhere (attack only).
export const taskGroups = pgTable("task_groups", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  // Optional note for players (shown as ⓘ on the site and in Discord).
  notes: text("notes"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// The map regions a task group's items belong to (any number).
export const taskGroupTerritories = pgTable(
  "task_group_territories",
  {
    groupId: uuid("group_id")
      .notNull()
      .references(() => taskGroups.id, { onDelete: "cascade" }),
    territoryId: uuid("territory_id")
      .notNull()
      .references(() => territories.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.groupId, t.territoryId] }), index("task_group_territories_territory_idx").on(t.territoryId)],
);

// Something a player does in OSRS (a drop, a kill count, a quest...) and the
// damage it deals when approved, as dice: "1d6", "2d4+1", "3".
export const tasks = pgTable("tasks", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  groupId: uuid("group_id").references(() => taskGroups.id, { onDelete: "set null" }),
  damage: text("damage").notNull(),
  notes: text("notes"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

// ----------------------------------------------------------------- the game

// A player's claim: "I did <task>; attack <territory>". An admin approves it
// (the task's dice are rolled against the target) or rejects it.
export const submissions = pgTable(
  "submissions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    // The team at the time of submitting (players can move later).
    teamId: uuid("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    taskId: uuid("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "restrict" }),
    territoryId: uuid("territory_id").references(() => territories.id, { onDelete: "set null" }),
    note: text("note"),
    // Stored under DATA_DIR/screenshots; served only to the submitter and admins.
    screenshot: text("screenshot"),
    source: text("source", { enum: ["web", "discord"] }).notNull().default("web"),
    // pending: waiting for staff; approved: rolled and applied; rejected
    // (if it had been approved, its effects reversed). applied/confirmed: unused.
    status: text("status", { enum: ["applied", "confirmed", "rejected", "pending", "approved"] }).notNull().default("pending"),
    // Where the claim is in Discord: the region channel, its thread, and the
    // message there with the Approve / Deny buttons.
    discordChannelId: text("discord_channel_id"),
    discordThreadId: text("discord_thread_id"),
    discordMessageId: text("discord_message_id"),
    reviewedBy: uuid("reviewed_by").references(() => users.id, { onDelete: "set null" }),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    rejectReason: text("reject_reason"),
    // The roll and what it did (see SubmissionResult); used to reverse it.
    result: jsonb("result").$type<SubmissionResult>(),
    // Set if a rejection couldn't fully reverse the roll (e.g. the territory changed hands since).
    revertNote: text("revert_note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("submissions_status_idx").on(t.status, t.createdAt), index("submissions_user_idx").on(t.userId)],
);

export interface SubmissionResult {
  dice: string;
  rolls: number[];
  // Indexes into rolls of dice that didn't count (keep highest/lowest).
  dropped?: number[];
  total: number;
  territoryId: string;
  // attack: damage to someone else's (or unclaimed) territory; heal: the
  // team's own territory, in the task's region.
  kind: "attack" | "heal";
  // HP actually taken off (attack) or added (heal); overkill and overheal don't count.
  amount: number;
  hpBefore: number;
  hpAfter: number;
  captured: boolean;
  previousOwnerTeamId: string | null;
  previousCapturedAt: string | null;
}

// Every point a team earns, and why: totals are sums, so each can be traced.
export const points = pgTable(
  "points",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    teamId: uuid("team_id")
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    amount: integer("amount").notNull(),
    reason: text("reason", { enum: ["capture", "damage", "hold", "admin", "revert"] }).notNull(),
    territoryId: uuid("territory_id").references(() => territories.id, { onDelete: "set null" }),
    submissionId: uuid("submission_id").references(() => submissions.id, { onDelete: "set null" }),
    note: text("note"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("points_team_idx").on(t.teamId)],
);

// The public feed: everything that happened, newest last.
export const events = pgTable(
  "events",
  {
    id: bigserial("id", { mode: "number" }).primaryKey(),
    type: text("type").notNull(),
    actorUserId: uuid("actor_user_id").references(() => users.id, { onDelete: "set null" }),
    teamId: uuid("team_id").references(() => teams.id, { onDelete: "set null" }),
    territoryId: uuid("territory_id").references(() => territories.id, { onDelete: "set null" }),
    submissionId: uuid("submission_id").references(() => submissions.id, { onDelete: "set null" }),
    // Names are copied in, so the feed still reads right after renames/deletes.
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("events_created_idx").on(t.createdAt)],
);
