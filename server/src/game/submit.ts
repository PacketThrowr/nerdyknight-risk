import { and, eq, inArray } from "drizzle-orm";
import sharp from "sharp";
import { randomUUID } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { events, submissions, tasks, teamMembers, teams, territories, users } from "../db/schema.js";
import type { LiveBus } from "./bus.js";
import { GameError, publish, targetProblem } from "./engine.js";
import { getSettings } from "./settings.js";

export const MAX_SCREENSHOT_BYTES = 10 * 1024 * 1024;
export const SCREENSHOT_MIME: Record<string, string> = { png: "image/png", jpeg: "image/jpeg", webp: "image/webp" };

export function screenshotDir(config: Config) {
  return join(config.DATA_DIR, "screenshots");
}

export interface DiscordPlayer {
  discordId: string;
  username: string;
  displayName: string | null;
  avatar: string | null;
}

// A Discord user who plays (never logs in to the site). Admin status is left
// alone: it only changes at site login.
export async function upsertPlayer(db: Db, p: DiscordPlayer) {
  const [row] = await db
    .insert(users)
    .values({ discordId: p.discordId, username: p.username, displayName: p.displayName, avatar: p.avatar })
    .onConflictDoUpdate({ target: users.discordId, set: { username: p.username, displayName: p.displayName, avatar: p.avatar } })
    .returning();
  return row!;
}

// A player's team: the team whose Discord role they have.
export async function teamForRoles(db: Db, roleIds: string[] | undefined) {
  if (!roleIds?.length) return { team: null, many: false };
  const rows = await db.select().from(teams).where(inArray(teams.discordRoleId, roleIds));
  return { team: rows.length === 1 ? rows[0]! : null, many: rows.length > 1 };
}

// The map region (territory) a Discord channel belongs to.
export async function territoryForChannel(db: Db, channelId: string | undefined) {
  if (!channelId) return null;
  const [t] = await db.select().from(territories).where(eq(territories.discordChannelId, channelId));
  return t ?? null;
}

// Records a claim (pending: staff approve it, and the dice are rolled then).
// Throws GameError with a message for the player.
export async function createSubmission(
  db: Db,
  config: Config,
  bus: LiveBus | undefined,
  input: {
    player: DiscordPlayer;
    teamId: string;
    taskId: string;
    territoryId: string;
    note?: string;
    screenshot: Buffer;
    source: "discord" | "web";
  },
) {
  const settings = await getSettings(db);
  if (!settings.running) throw new GameError("The game is paused, so submissions are closed.");
  const [team] = await db.select().from(teams).where(eq(teams.id, input.teamId));
  if (!team) throw new GameError("That team doesn't exist any more.");
  const [task] = await db.select().from(tasks).where(and(eq(tasks.id, input.taskId), eq(tasks.isActive, true)));
  if (!task) throw new GameError("That task isn't available. Pick one from the list.");
  if (input.screenshot.length > MAX_SCREENSHOT_BYTES) throw new GameError("The screenshot is too large (limit 10 MB).");

  let format: string | undefined;
  try {
    format = (await sharp(input.screenshot, { limitInputPixels: 64_000_000 }).metadata()).format;
  } catch {
    format = undefined;
  }
  if (!format || !SCREENSHOT_MIME[format]) throw new GameError("The screenshot must be a PNG, JPEG or WebP image.");

  const user = await upsertPlayer(db, input.player);
  const id = randomUUID();
  const file = `${id}.${format}`;
  await mkdir(screenshotDir(config), { recursive: true });
  await writeFile(join(screenshotDir(config), file), input.screenshot);
  try {
    const row = await db.transaction(async (tx) => {
      const [target] = await tx.select().from(territories).where(eq(territories.id, input.territoryId));
      if (!target) throw new GameError("That region doesn't exist any more.");
      const problem = await targetProblem(tx, team.id, task.id, target);
      if (problem) throw new GameError(problem);
      // The team role decides the team; keep the site's member list in step.
      await tx
        .insert(teamMembers)
        .values({ userId: user.id, teamId: team.id })
        .onConflictDoUpdate({ target: teamMembers.userId, set: { teamId: team.id } });
      const [sub] = await tx
        .insert(submissions)
        .values({ id, userId: user.id, teamId: team.id, taskId: task.id, territoryId: target.id, note: input.note, screenshot: file, source: input.source, status: "pending" })
        .returning();
      const written = await tx
        .insert(events)
        .values({ type: "submitted", actorUserId: user.id, teamId: team.id, territoryId: target.id, submissionId: id, data: { player: user.displayName ?? user.username, team: team.name, task: task.name, territory: target.name } })
        .returning();
      return { sub: sub!, target, written };
    });
    publish(bus, row.written);
    return { submission: row.sub, team, task, target: row.target, user, file, format };
  } catch (err) {
    await rm(join(screenshotDir(config), file), { force: true });
    throw err;
  }
}
