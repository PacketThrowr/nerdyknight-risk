import { eq } from "drizzle-orm";
import { z } from "zod";
import type { Db } from "../db/client.js";
import { settings } from "../db/schema.js";

// A Discord id (channels, roles, users, guilds).
export const snowflake = z.string().regex(/^\d{17,20}$/, "a Discord id");

// Game settings the admins edit in the GUI. Stored as one JSON row.
const isoTime = z.string().datetime({ offset: true });

export const gameSettingsSchema = z.object({
  // Paused: no submissions, no regeneration, no holding points.
  running: z.boolean(),
  regen: z.object({
    enabled: z.boolean(),
    // Held territories gain `amount` HP every `everyMinutes`, up to max HP.
    amount: z.number().int().min(1).max(1000),
    everyMinutes: z.number().int().min(1).max(10_080),
  }),
  points: z.object({
    perCapture: z.number().int().min(0).max(100_000),
    // Per point of damage actually dealt (overkill doesn't count).
    perDamage: z.number().int().min(0).max(1000),
    // Each held territory earns its team this many points per full hour.
    perTerritoryPerHour: z.number().int().min(0).max(100_000),
  }),
  capture: z.object({
    // HP a territory has right after it's captured: half its base HP
    // (rounded up), its base HP, or its max HP.
    hpAfterCapture: z.enum(["half", "base", "max"]),
  }),
  // Hide team points from players (the scoreboard, Teams page and /standings show ???).
  display: z.object({ hidePoints: z.boolean() }).default({ hidePoints: false }),
  // The event's dates (ISO times). The game starts itself at startAt and stops at endAt.
  event: z
    .object({ startAt: isoTime.nullable(), endAt: isoTime.nullable() })
    .refine((e) => !e.startAt || !e.endAt || new Date(e.endAt) > new Date(e.startAt), { message: "the end must be after the start" })
    .default({ startAt: null, endAt: null }),
  // Time notices posted to the chosen teams' chats.
  notify: z
    .object({
      teamIds: z.array(z.string().uuid()).max(100),
      start: z.boolean(),
      h48: z.boolean(),
      h24: z.boolean(),
      end: z.boolean(),
    })
    .default({ teamIds: [], start: true, h48: true, h24: true, end: true }),
  // Dealing out the starting regions (Settings → Randomize): each team gets
  // at least this many regions that touch each other; the rest anywhere.
  setup: z
    .object({ minConnected: z.number().int().min(1).max(50) })
    .default({ minConnected: 3 }),
  discord: z.object({
    // Captures and game start/pause are announced here (optional).
    announceChannelId: snowflake.nullable(),
    // New claims are linked here for staff (optional).
    reviewChannelId: snowflake.nullable(),
    // Members with this role approve or deny claims in Discord. Unset: a role named "staff".
    staffRoleId: snowflake.nullable().default(null),
    // Region channels are created in this category (the bot makes one if unset).
    regionCategoryId: snowflake.nullable().default(null),
    // Team channels are created in this category (the bot makes one if unset).
    teamCategoryId: snowflake.nullable().default(null),
  }),
});
export type GameSettings = z.infer<typeof gameSettingsSchema>;

export const DEFAULT_SETTINGS: GameSettings = {
  running: false,
  regen: { enabled: true, amount: 1, everyMinutes: 60 },
  points: { perCapture: 10, perDamage: 1, perTerritoryPerHour: 1 },
  capture: { hpAfterCapture: "half" },
  setup: { minConnected: 3 },
  display: { hidePoints: false },
  event: { startAt: null, endAt: null },
  notify: { teamIds: [], start: true, h48: true, h24: true, end: true },
  discord: { announceChannelId: null, reviewChannelId: null, teamCategoryId: null, staffRoleId: null, regionCategoryId: null },
};

// Internal clock for the periodic work, never edited by hand: the last time
// regeneration and holding points were applied (whole intervals only).
export interface GameClock {
  lastRegenAt: string | null;
  lastHoldAt: string | null;
}

const KEY = "game";
const CLOCK = "game_clock";

type DbLike = Pick<Db, "select" | "insert">;

export async function getSettings(db: DbLike): Promise<GameSettings> {
  const row = (await db.select().from(settings).where(eq(settings.key, KEY)).limit(1))[0];
  // Merge over the defaults so settings added later get sensible values.
  const merged = deepMerge(DEFAULT_SETTINGS, (row?.value ?? {}) as Partial<GameSettings>);
  const parsed = gameSettingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : DEFAULT_SETTINGS;
}

export async function putSettings(db: DbLike, value: GameSettings) {
  await db
    .insert(settings)
    .values({ key: KEY, value })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
}

export async function getClock(db: DbLike): Promise<GameClock> {
  const row = (await db.select().from(settings).where(eq(settings.key, CLOCK)).limit(1))[0];
  return { lastRegenAt: null, lastHoldAt: null, ...((row?.value ?? {}) as Partial<GameClock>) };
}

export async function putClock(db: DbLike, value: GameClock) {
  await db
    .insert(settings)
    .values({ key: CLOCK, value })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
}

// Team changes are pushed to Discord in one go; deleting a team leaves the
// region channels' access to update at the next push.
const DISCORD_STATE = "discord_state";
export interface DiscordState {
  regionsDirty: boolean;
  lastPushAt: string | null;
}

export async function getDiscordState(db: DbLike): Promise<DiscordState> {
  const row = (await db.select().from(settings).where(eq(settings.key, DISCORD_STATE)).limit(1))[0];
  return { regionsDirty: false, lastPushAt: null, ...((row?.value ?? {}) as Partial<DiscordState>) };
}

export async function putDiscordState(db: DbLike, value: DiscordState) {
  await db
    .insert(settings)
    .values({ key: DISCORD_STATE, value })
    .onConflictDoUpdate({ target: settings.key, set: { value, updatedAt: new Date() } });
}

function deepMerge<T>(base: T, over: Partial<T>): T {
  if (typeof base !== "object" || base === null || Array.isArray(base)) return (over ?? base) as T;
  const out = { ...base } as Record<string, unknown>;
  for (const [k, v] of Object.entries(over ?? {})) {
    const b = (base as Record<string, unknown>)[k];
    out[k] = typeof b === "object" && b !== null && !Array.isArray(b) && typeof v === "object" && v !== null ? deepMerge(b, v) : v;
  }
  return out as T;
}
