import { eq, inArray } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { settings as settingsTable, teams } from "../db/schema.js";
import type { LiveBus } from "../game/bus.js";
import { setRunning, standings } from "../game/engine.js";
import { getSettings, type GameSettings } from "../game/settings.js";
import type { DiscordBot } from "./rest.js";

// The event's clock: at the start time the game starts itself, at the end
// time it stops; and time notices (start, 48 hours left, 24 hours left, end)
// go to the chosen teams' chats. Each moment happens once (per time set);
// a moment missed by more than GRACE (the server was down, or the time was
// set in the past) is skipped, except stopping at the end.

const HOUR = 3_600_000;
const GRACE = 3 * HOUR;
const STATE = "event_state";

type Moment = "start" | "h48" | "h24" | "end";

export function momentsOf(event: GameSettings["event"]): { moment: Moment; at: Date }[] {
  const out: { moment: Moment; at: Date }[] = [];
  if (event.startAt) out.push({ moment: "start", at: new Date(event.startAt) });
  if (event.endAt) {
    const end = new Date(event.endAt).getTime();
    out.push({ moment: "h48", at: new Date(end - 48 * HOUR) }, { moment: "h24", at: new Date(end - 24 * HOUR) }, { moment: "end", at: new Date(end) });
  }
  return out;
}

const ts = (iso: string | null, style: string) => (iso ? `<t:${Math.floor(new Date(iso).getTime() / 1000)}:${style}>` : "");

async function noticeText(db: Db, moment: Moment, s: GameSettings) {
  const ends = s.event.endAt ? ` It ends ${ts(s.event.endAt, "F")} (${ts(s.event.endAt, "R")}).` : "";
  if (moment === "start") return `⚔️ **The event has started!** Claim your drops with /submit in the region channels.${ends}`;
  if (moment === "h48") return `⏳ **48 hours left!** The event ends ${ts(s.event.endAt, "F")}. Get those drops in.`;
  if (moment === "h24") return `⏰ **24 hours left!** The event ends ${ts(s.event.endAt, "F")}. Last push!`;
  if (s.display.hidePoints) return "🏁 **The event is over!** Claims are closed. Staff will reveal the final scores.";
  const score = await standings(db);
  const rows = (await db.select().from(teams)).map((t) => ({ name: t.name, ...(score.get(t.id) ?? { points: 0, held: 0 }) })).sort((a, b) => b.points - a.points || b.held - a.held);
  const lines = rows.slice(0, 10).map((t, i) => `${["🥇", "🥈", "🥉"][i] ?? `${i + 1}.`} **${t.name}** — ${t.points} pts · ${t.held} regions`);
  return `🏁 **The event is over!** Claims are closed. Final standings:\n${lines.join("\n")}`;
}

async function doneKeys(db: Db): Promise<string[]> {
  const [row] = await db.select().from(settingsTable).where(eq(settingsTable.key, STATE));
  return ((row?.value as { done?: string[] } | undefined)?.done ?? []).slice(-50);
}

async function markDone(db: Db, keys: string[]) {
  const value = { done: keys.slice(-50) };
  await db.insert(settingsTable).values({ key: STATE, value }).onConflictDoUpdate({ target: settingsTable.key, set: { value, updatedAt: new Date() } });
}

export interface EventClockDeps {
  db: Db;
  bus: LiveBus;
  bot: DiscordBot;
  config: Config;
  log: FastifyBaseLogger;
}

// One check (every minute). Returns what it did, for tests.
export async function eventTick(deps: EventClockDeps, now = new Date()) {
  const { db, bus, bot, log } = deps;
  const did: string[] = [];
  const s = await getSettings(db);
  const done = await doneKeys(db);
  for (const { moment, at } of momentsOf(s.event)) {
    const key = `${moment}@${at.toISOString()}`;
    if (now < at || done.includes(key)) continue;
    done.push(key);
    await markDone(db, done);
    const late = now.getTime() - at.getTime() > GRACE;
    if (moment === "end") {
      const latest = await getSettings(db);
      if (latest.running) {
        await setRunning(db, false, null, bus);
        did.push("stopped");
      }
    }
    if (late) continue;
    if (moment === "start") {
      const latest = await getSettings(db);
      if (!latest.running) {
        await setRunning(db, true, null, bus);
        did.push("started");
      }
    }
    if (!s.notify[moment] || !s.notify.teamIds.length || !bot.configured) continue;
    const content = await noticeText(db, moment, s);
    const targets = await db.select().from(teams).where(inArray(teams.id, s.notify.teamIds));
    for (const t of targets) {
      if (!t.discordChannelId) continue;
      try {
        await bot.postMessage(t.discordChannelId, { content, allowed_mentions: { parse: [] } });
        did.push(`${moment}:${t.name}`);
      } catch (err) {
        log.warn({ err, team: t.name, moment }, "event notice failed");
      }
    }
  }
  return did;
}

export function startEventClock(deps: EventClockDeps) {
  const timer = setInterval(() => void eventTick(deps).catch((err) => deps.log.error({ err }, "event clock failed")), 60_000);
  return { stop: () => clearInterval(timer), tick: (now?: Date) => eventTick(deps, now) };
}
