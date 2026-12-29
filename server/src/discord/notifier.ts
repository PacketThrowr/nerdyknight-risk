import { eq } from "drizzle-orm";
import type { FastifyBaseLogger } from "fastify";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { events, teams } from "../db/schema.js";
import { heldCount } from "../game/engine.js";
import { loadClaim, nameOf, rollMessage, threadName } from "./claims.js";
import type { LiveBus } from "../game/bus.js";
import { getSettings } from "../game/settings.js";
import type { DiscordBot, MessagePayload } from "./rest.js";

type Event = typeof events.$inferSelect;

// Turns game events into Discord messages: an approved claim's roll card in
// its thread (whether staff approved it in Discord or on the website),
// denials there too, captures to the losing team's channel and the
// announcements channel. Failures are logged only:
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
  const send = async (channelId: string | null | undefined, payload: MessagePayload) => {
    if (channelId) await bot.postMessage(channelId, { allowed_mentions: { parse: [] }, ...payload });
  };
  const color = (hex?: string) => (hex ? parseInt(hex.slice(1), 16) : 0x8a8f9c);
  // A decided claim: its buttons removed, the verdict on top, the thread renamed.
  const closeClaim = async (c: NonNullable<Awaited<ReturnType<typeof loadClaim>>>, verdict: string, mark: string) => {
    if (!c.sub.discordThreadId || !c.sub.discordMessageId) return;
    await bot.editMessage(c.sub.discordThreadId, c.sub.discordMessageId, { content: verdict, components: [], allowed_mentions: { parse: [] } }).catch((err) => log.warn({ err }, "claim edit failed"));
    await bot.editChannel(c.sub.discordThreadId, { name: threadName(c, mark) }).catch((err) => log.warn({ err }, "thread rename failed"));
  };

  async function notify(e: Event) {
    const d = e.data as Record<string, unknown>;
    const settings = await getSettings(db);
    const team = await teamById(e.teamId);
    switch (e.type) {
      // Approved: the roll card in the claim's thread; the claim's buttons go.
      case "attack":
      case "heal": {
        if (!e.submissionId) return;
        const c = await loadClaim(db, e.submissionId);
        if (!c) return;
        const roll = await rollMessage(c, config, (err) => log.warn({ err }, "roll card failed"));
        const where = c.sub.discordThreadId ?? c.team.discordChannelId;
        if (where) await bot.postMessage(where, roll.payload, roll.files);
        await closeClaim(c, `✅ **Approved** by ${nameOf(c.reviewer)}: the roll is below.`, "✅ ");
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
          const left = loser ? await heldCount(db, loser.id) : 1;
          const comeback = left === 0 ? "\nThat was your last region: you can now attack **any** region to get back in." : "";
          await send(loser?.discordChannelId, {
            embeds: [{ ...embed, color: color(loser?.color), title: `⚔️ ${d.team} took ${d.territory} from you!`, description: `${embed.description}${comeback}` }],
          });
        }
        await send(settings.discord.announceChannelId, { embeds: [embed] });
        return;
      }
      case "rejected": {
        const c = e.submissionId ? await loadClaim(db, e.submissionId) : null;
        const who = c?.player.discordId;
        let undone = "";
        if (d.undone) {
          if (d.revertNote) undone = String(d.revertNote);
          else if (d.captured) {
            const back = await teamById(d.returnedTo as string | null);
            undone = `**${d.territory}** goes back to ${back ? `**${back.name}**` : "being unclaimed"} at ${d.hp} HP.`;
          } else if (d.territory && d.from !== undefined) undone = `**${d.territory}** HP: ${d.from} → ${d.to}.`;
        }
        const verb = d.undone ? "was undone" : "was denied";
        const by = d.by ? ` by ${d.by}` : "";
        await send(c?.sub.discordThreadId ?? team?.discordChannelId, {
          content: `❌ ${who ? `<@${who}>, your` : "A"} **${d.task}** claim ${verb}${by}: ${d.reason}${undone ? `\n↩️ Undone: ${undone}` : ""}${d.undone && d.amount ? " Points from it were removed." : ""}`,
          allowed_mentions: { users: who ? [who] : [] },
        });
        if (c && !d.undone) await closeClaim(c, `❌ **Denied**${by}: ${d.reason}`, "❌ ");
        if (d.captured && !d.revertNote) await send(settings.discord.announceChannelId, { content: `↩️ ${d.team}'s capture of **${d.territory}** was overturned by staff.` });
        return;
      }
      case "game_started":
        await send(settings.discord.announceChannelId, { content: "⚔️ **The game is live!** Use `/submit` in a region's channel to claim an item." });
        return;
      case "game_paused":
        await send(settings.discord.announceChannelId, { content: "⏸️ The game is paused: submissions are closed for now." });
        return;
    }
  }

  return unsubscribe;
}
