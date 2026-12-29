import { eq } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { events, submissions, teams, users } from "../db/schema.js";
import type { LiveBus } from "../game/bus.js";
import { getSettings } from "../game/settings.js";
import type { DiscordBot, MessagePayload } from "./rest.js";

type Event = typeof events.$inferSelect;

// Turns game events into Discord messages. The roll card is the /submit
// reply itself; here: each applied roll to the admins' review channel,
// captures to the losing team and the announcements channel, denials (and
// what was undone) to the team. Failures are logged only:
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
      // The roll itself is the /submit reply in the team's channel; admins get
      // a line in the review channel to confirm or deny it.
      case "attack":
      case "heal": {
        const heal = e.type === "heal";
        const what = heal ? `heals **${d.territory}** +${d.healed}` : `hits **${d.territory}** for ${d.dealt}`;
        await send(settings.discord.reviewChannelId, {
          content: `📥 **${d.player}** (${d.team}) · **${d.task}** · ${d.dice} → ${d.total}: ${what} (${d.hpBefore} → ${d.hpAfter}/${d.maxHp} HP). Applied; confirm or deny: ${config.PUBLIC_URL}/#/submissions`,
        });
        return;
      }
      case "capture": {
        const embed = {
          color: color(team?.color),
          title: `🏴 ${d.team} captured ${d.territory}!`,
          description: `${d.from ? `Taken from **${d.from}**` : "It was unclaimed"}; it now holds ${d.hp} HP.`,
          thumbnail: team ? { url: new URL(`/gods/${team.god}.png`, config.PUBLIC_URL).toString() } : undefined,
        };
        if (d.from) {
          const [loser] = await db.select().from(teams).where(eq(teams.name, String(d.from)));
          await send(loser?.discordChannelId, { embeds: [{ ...embed, color: color(loser?.color), title: `⚔️ ${d.team} took ${d.territory} from you!` }] });
        }
        await send(settings.discord.announceChannelId, { embeds: [embed] });
        return;
      }
      case "rejected": {
        const who = await playerOf(e.submissionId);
        let undone: string;
        if (d.revertNote) undone = String(d.revertNote);
        else if (d.captured) {
          const back = await teamById(d.returnedTo as string | null);
          undone = `**${d.territory}** goes back to ${back ? `**${back.name}**` : "being unclaimed"} at ${d.hp} HP.`;
        } else if (d.territory && d.from !== undefined) undone = `**${d.territory}** HP: ${d.from} → ${d.to}.`;
        else undone = "";
        await send(team?.discordChannelId, {
          content: `❌ ${who ? `<@${who}>, your` : "A"} **${d.task}** claim was denied: ${d.reason}${undone ? `\n↩️ Undone: ${undone}` : ""}${d.amount ? " Points from it were removed." : ""}`,
          allowed_mentions: { users: who ? [who] : [] },
        });
        if (d.captured && !d.revertNote) await send(settings.discord.announceChannelId, { content: `↩️ ${d.team}'s capture of **${d.territory}** was overturned by an admin.` });
        return;
      }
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
