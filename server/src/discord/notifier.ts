import { eq } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { events, submissions, teams, territories, users } from "../db/schema.js";
import type { LiveBus } from "../game/bus.js";
import { getSettings } from "../game/settings.js";
import type { DiscordBot, MessagePayload } from "./rest.js";

type Event = typeof events.$inferSelect;

// Turns game events into Discord messages: rolls and results in the team's
// channel, captures also to the losing team and the announcements channel,
// new submissions to the admins' review channel. Failures are logged only:
// Discord being down must never break the game.
export function startNotifier(opts: { db: Db; bus: LiveBus; bot: DiscordBot; config: Config; log: FastifyBaseLogger }) {
  const { db, bus, bot, config, log } = opts;
  if (!bot.configured) return () => {};
  const queue: Event[] = [];
  let busy = false;
  const unsubscribe = bus.subscribe((m) => {
    if (m.kind !== "event") return;
    queue.push(m.event as Event);
    void drain();
  });
  // One at a time, in order.
  async function drain() {
    if (busy) return;
    busy = true;
    while (queue.length) {
      const e = queue.shift()!;
      try {
        await notify(e);
      } catch (err) {
        log.warn({ err, event: e.type }, "discord notification failed");
      }
    }
    busy = false;
  }

  const teamById = async (id: string | null | undefined) => (id ? (await db.select().from(teams).where(eq(teams.id, id)))[0] : undefined);
  const playerOf = async (submissionId: string | null) => {
    if (!submissionId) return undefined;
    const [row] = await db
      .select({ discordId: users.discordId })
      .from(submissions)
      .innerJoin(users, eq(users.id, submissions.userId))
      .where(eq(submissions.id, submissionId));
    return row?.discordId;
  };
  const send = async (channelId: string | null | undefined, payload: MessagePayload) => {
    if (channelId) await bot.postMessage(channelId, { allowed_mentions: { parse: [] }, ...payload });
  };
  const color = (hex?: string) => (hex ? parseInt(hex.slice(1), 16) : 0x8a8f9c);

  async function notify(e: Event) {
    const d = e.data as Record<string, unknown>;
    const settings = await getSettings(db);
    const team = await teamById(e.teamId);
    switch (e.type) {
      case "attack": {
        const who = await playerOf(e.submissionId);
        const [t] = e.territoryId ? await db.select().from(territories).where(eq(territories.id, e.territoryId)) : [];
        const rolls = Array.isArray(d.rolls) && d.rolls.length ? ` (${(d.rolls as number[]).join(" + ")}${String(d.dice).match(/[+-]\d+$/)?.[0] ?? ""})` : "";
        const left = Number(d.hpAfter) === 0 ? "**0 HP**" : `**${d.hpAfter}**/${t?.maxHp ?? "?"} HP left`;
        await send(team?.discordChannelId, {
          content: who ? `<@${who}>` : undefined,
          allowed_mentions: { users: who ? [who] : [] },
          embeds: [
            {
              color: color(team?.color),
              title: `🎲 ${d.task}: ${d.dice} → ${d.total}${rolls}`,
              description: `**${d.territory}** takes **${d.dealt}** damage: ${left}.`,
            },
          ],
        });
        return;
      }
      case "capture": {
        const embed = { color: color(team?.color), title: `🏴 ${d.team} captured ${d.territory}!`, description: d.from ? `Taken from **${d.from}**.` : "It was unclaimed." };
        await send(team?.discordChannelId, { embeds: [embed] });
        if (d.from) {
          const [loser] = await db.select().from(teams).where(eq(teams.name, String(d.from)));
          await send(loser?.discordChannelId, { embeds: [{ ...embed, title: `⚔️ ${d.team} took ${d.territory} from you` }] });
        }
        await send(settings.discord.announceChannelId, { embeds: [embed] });
        return;
      }
      case "rejected": {
        const who = await playerOf(e.submissionId);
        await send(team?.discordChannelId, {
          content: `❌ ${who ? `<@${who}>, your` : "A"} **${d.task}** claim was rejected: ${d.reason}`,
          allowed_mentions: { users: who ? [who] : [] },
        });
        return;
      }
      case "submitted":
        await send(settings.discord.reviewChannelId, {
          content: `📥 **${d.player}** (${d.team}) claims **${d.task}** against **${d.territory}**. Review: ${config.PUBLIC_URL}/#/submissions`,
        });
        return;
      case "game_started":
        await send(settings.discord.announceChannelId, { content: "⚔️ **The game is live!** Use `/submit` in your team channel." });
        return;
      case "game_paused":
        await send(settings.discord.announceChannelId, { content: "⏸️ The game is paused: submissions are closed for now." });
        return;
    }
  }

  return unsubscribe;
}
