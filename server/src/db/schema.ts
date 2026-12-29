import { boolean, check, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

// People and sessions; the settings store the admin GUI edits (HP
// regeneration, points, ...); and the board: the uploaded map, regions,
// territories with their neighbour links, teams and tasks. Submissions and
// the event log come in milestone 3.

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
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const teams = pgTable("teams", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull().unique(),
  color: text("color").notNull(),
  // Milestone 4: the Discord role synced to its members.
  discordRoleId: text("discord_role_id"),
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
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("territories_map_idx").on(t.mapId),
    check("territories_hp_valid", sql`${t.baseHp} > 0 and ${t.maxHp} >= ${t.baseHp} and ${t.currentHp} >= 0`),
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

// Something a player does in OSRS (a drop, a kill count, a quest...) and the
// damage it deals when approved, as dice: "1d6", "2d4+1", "3".
export const tasks = pgTable("tasks", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  category: text("category"),
  damage: text("damage").notNull(),
  notes: text("notes"),
  isActive: boolean("is_active").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
