import type { FastifyInstance, FastifyReply } from "fastify";
import { and, asc, eq, ilike, inArray, or, sql } from "drizzle-orm";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { regions, taskGroups, tasks, teams, territories } from "../db/schema.js";
import type { LiveBus } from "../game/bus.js";
import { GameError, standings, validTargetIds } from "../game/engine.js";
import { getSettings } from "../game/settings.js";
import { createSubmission, MAX_SCREENSHOT_BYTES, teamForChannel, type DiscordPlayer } from "../game/submit.js";
import { activeMap } from "../routes/board.js";
import type { DiscordBot } from "./rest.js";
import { publicKeyFromHex, verifyDiscordRequest } from "./verify.js";
import { diceEmoji, renderCard } from "./card.js";
import { parseDice } from "../game/dice.js";

// Interaction and response types from Discord's API.
const PING = 1, COMMAND = 2, AUTOCOMPLETE = 4;
const PONG = 1, MESSAGE = 4, DEFERRED = 5, AUTOCOMPLETE_RESULT = 8;
const EPHEMERAL = 64;
const STRING = 3, ATTACHMENT = 11;

// The slash commands, registered per guild from the admin Settings page.
export const COMMANDS = [
  {
    name: "submit",
    description: "Claim a task and attack a territory (admins review it)",
    options: [
      { type: STRING, name: "task", description: "What you did", required: true, autocomplete: true },
      { type: STRING, name: "target", description: "Territory to attack", required: true, autocomplete: true },
      { type: ATTACHMENT, name: "screenshot", description: "Proof: PNG, JPEG or WebP, up to 10 MB", required: true },
      { type: STRING, name: "note", description: "Anything the admins should know", required: false, max_length: 300 },
    ],
  },
  { name: "targets", description: "Territories your team can attack, with their HP" },
  { name: "territories", description: "Territories your team holds, with their HP" },
  { name: "tasks", description: "Tasks you can claim and their damage dice" },
  { name: "standings", description: "Team points and territories held" },
];

interface Option {
  name: string;
  type: number;
  value?: string | number;
  focused?: boolean;
}
export interface Interaction {
  type: number;
  token: string;
  channel_id?: string;
  guild_id?: string;
  member?: { nick?: string | null; user: { id: string; username: string; global_name?: string | null; avatar?: string | null } };
  user?: { id: string; username: string; global_name?: string | null; avatar?: string | null };
  data?: {
    name: string;
    options?: Option[];
    resolved?: { attachments?: Record<string, { url: string; size: number; filename: string; content_type?: string }> };
  };
}

const opt = (i: Interaction, name: string) => i.data?.options?.find((o) => o.name === name);
const ephemeral = (content: string) => ({ type: MESSAGE, data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } } });
const hpBar = (hp: number, max: number) => {
  const n = Math.round((hp / Math.max(1, max)) * 10);
  return "█".repeat(n) + "░".repeat(10 - n);
};

function playerOf(i: Interaction): DiscordPlayer | null {
  const u = i.member?.user ?? i.user;
  if (!u) return null;
  return {
    discordId: u.id,
    username: u.username,
    displayName: i.member?.nick ?? u.global_name ?? null,
    avatar: u.avatar ? `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=64` : null,
  };
}

export async function discordRoutes(
  app: FastifyInstance,
  { config, db, bus, bot, rng }: { config: Config; db: Db; bus: LiveBus; bot: DiscordBot; rng?: () => number },
) {
  const key = config.DISCORD_PUBLIC_KEY ? publicKeyFromHex(config.DISCORD_PUBLIC_KEY) : null;
  // The signature covers the exact bytes, so keep the raw body (this plugin only).
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (_req, body, done) => done(null, body));

  app.post("/api/discord/interactions", async (req, reply) => {
    if (!key) return reply.code(503).send({ error: "DISCORD_PUBLIC_KEY isn't set" });
    const raw = req.body as Buffer;
    const ok = verifyDiscordRequest(key, req.headers["x-signature-ed25519"] as string, req.headers["x-signature-timestamp"] as string, raw);
    if (!ok) return reply.code(401).send({ error: "invalid request signature" });
    let i: Interaction;
    try {
      i = JSON.parse(raw.toString("utf8"));
    } catch {
      return reply.code(400).send({ error: "bad json" });
    }
    if (i.type === PING) return { type: PONG };
    if (config.DISCORD_GUILD_ID && i.guild_id !== config.DISCORD_GUILD_ID) return ephemeral("This bot only works in the NerdyKnights server.");
    if (i.type === AUTOCOMPLETE) return autocomplete(i);
    if (i.type === COMMAND) return command(i, reply);
    return reply.code(400).send({ error: "unsupported interaction" });
  });

  async function autocomplete(i: Interaction) {
    const focused = i.data?.options?.find((o) => o.focused);
    const q = String(focused?.value ?? "").trim();
    let choices: { name: string; value: string }[] = [];
    if (focused?.name === "task") {
      const like = q ? `%${q.replace(/[%_]/g, "")}%` : undefined;
      const rows = await db
        .select({ id: tasks.id, name: tasks.name, damage: tasks.damage, group: taskGroups.name, region: regions.name })
        .from(tasks)
        .leftJoin(taskGroups, eq(taskGroups.id, tasks.groupId))
        .leftJoin(regions, eq(regions.id, taskGroups.regionId))
        .where(and(eq(tasks.isActive, true), like ? or(ilike(tasks.name, like), ilike(taskGroups.name, like)) : undefined))
        .orderBy(asc(tasks.name))
        .limit(25);
      choices = rows.map((t) => ({
        name: `${t.name} (${t.damage})${t.group ? ` · ${t.group}` : ""}${t.region ? ` → ${t.region}` : ""}`.slice(0, 100),
        value: t.id,
      }));
    } else if (focused?.name === "target") {
      // Once the task is chosen, only targets it counts against (its region).
      const team = await teamForChannel(db, i.channel_id);
      const taskId = String(opt(i, "task")?.value ?? "");
      const ids = team ? await validTargetIds(db, team.id, /^[0-9a-f-]{36}$/i.test(taskId) ? taskId : undefined) : [];
      if (ids.length) {
        const rows = await db.select().from(territories).where(inArray(territories.id, ids)).orderBy(asc(territories.name));
        choices = rows
          .filter((t) => !q || t.name.toLowerCase().includes(q.toLowerCase()))
          .slice(0, 25)
          .map((t) => ({
            name: `${t.name} — ${t.currentHp}/${t.maxHp} HP${t.ownerTeamId === team!.id ? " (yours: heal)" : t.ownerTeamId ? "" : " (unclaimed)"}`.slice(0, 100),
            value: t.id,
          }));
      }
    }
    return { type: AUTOCOMPLETE_RESULT, data: { choices } };
  }

  async function command(i: Interaction, reply: FastifyReply) {
    const name = i.data?.name;
    if (name === "standings") return standingsReply();
    if (name === "tasks") return tasksReply();
    const team = await teamForChannel(db, i.channel_id);
    if (!team) return ephemeral("Use this in your team's channel. (An admin sets each team's channel on the website.)");
    if (name === "targets") return targetsReply(team);
    if (name === "territories") return territoriesReply(team);
    if (name === "submit") return submit(i, team, reply);
    return ephemeral("Unknown command.");
  }

  // /submit: answer within 3 seconds ("thinking…"), then finish the reply.
  function submit(i: Interaction, team: { id: string; name: string; color: string }, reply: FastifyReply) {
    const player = playerOf(i);
    const attachmentId = String(opt(i, "screenshot")?.value ?? "");
    const attachment = i.data?.resolved?.attachments?.[attachmentId];
    const taskId = String(opt(i, "task")?.value ?? "");
    const territoryId = String(opt(i, "target")?.value ?? "");
    const note = opt(i, "note")?.value ? String(opt(i, "note")!.value).slice(0, 300) : undefined;
    const uuidRe = /^[0-9a-f-]{36}$/i;
    if (!player) return ephemeral("Couldn't tell who you are.");
    if (!uuidRe.test(taskId)) return ephemeral("Pick the task from the list that appears as you type.");
    if (!uuidRe.test(territoryId)) return ephemeral("Pick the target from the list that appears as you type.");
    if (!attachment) return ephemeral("Attach your screenshot.");
    if (attachment.size > MAX_SCREENSHOT_BYTES) return ephemeral("The screenshot is too large (limit 10 MB).");

    reply.send({ type: DEFERRED });
    void (async () => {
      try {
        const screenshot = await bot.download(attachment.url, MAX_SCREENSHOT_BYTES);
        const r = await createSubmission(db, config, bus, { player, teamId: team.id, taskId, territoryId, note, screenshot, source: "discord", rng });
        const msg = await rollMessage(r, player.discordId, note);
        await bot.editOriginalResponse(i.token, msg.payload, msg.files);
      } catch (err) {
        if (!(err instanceof GameError)) logError(err);
        const content = `⚠️ ${err instanceof GameError ? err.message : "Something went wrong saving that; try again or tell an admin."}`;
        await bot.editOriginalResponse(i.token, { content, allowed_mentions: { users: [player.discordId] } }).catch(logError);
      }
    })();
    return reply;
  }

  // The reply to /submit: the roll card, plus the same story in text.
  async function rollMessage(r: Awaited<ReturnType<typeof createSubmission>>, discordId: string, note?: string) {
    const { result, task, team, target } = r;
    const dice = parseDice(result.dice)!;
    const name = r.player.displayName ?? r.player.username;
    const heal = result.kind === "heal";
    const outcome = result.captured
      ? `🏴 **CAPTURED!** ${team.name} takes **${target.name}**${r.previousOwner ? ` from ${r.previousOwner.name}` : ""} with ${result.hpAfter}/${target.maxHp} HP.`
      : heal
        ? result.amount > 0
          ? `💚 **Healed +${result.amount}** — ${target.name} is at ${result.hpAfter}/${target.maxHp} HP.`
          : `💚 ${target.name} was already at full HP.`
        : `🛡️ **${target.name} holds** with **${result.hpAfter}**/${target.maxHp} HP left.`;
    const hpLine = result.captured ? `${result.hpBefore} → 0 HP` : `${result.hpBefore} → ${result.hpAfter} / ${target.maxHp} HP`;
    let files: { name: string; data: Buffer; type: string }[] = [];
    try {
      const png = await renderCard(
        {
          teamName: team.name,
          teamColor: team.color,
          god: team.god,
          player: name,
          task: task.name,
          territory: target.name,
          dice: result.dice,
          sides: dice.sides,
          rolls: result.rolls,
          modifier: dice.modifier,
          total: result.total,
          kind: result.kind,
          amount: result.amount,
          hpBefore: result.hpBefore,
          hpAfter: result.hpAfter,
          maxHp: target.maxHp,
          captured: result.captured,
          defenderName: r.previousOwner?.name ?? null,
          defenderColor: r.previousOwner?.color ?? null,
        },
        config.WEB_DIR,
      );
      files = [{ name: "roll.png", data: png, type: "image/png" }];
    } catch (err) {
      logError(err);
    }
    const payload = {
      content: `<@${discordId}>`,
      allowed_mentions: { users: [discordId] },
      embeds: [
        {
          color: parseInt(team.color.slice(1), 16),
          author: { name: `${team.name} ${heal ? "heals" : "attacks"} ${target.name}` },
          title: `🎲 ${task.name}: ${result.dice} → ${result.total}`,
          description: [
            `${diceEmoji(result.rolls, dice.sides)}${dice.modifier ? ` ${dice.modifier > 0 ? "+" : "−"} ${Math.abs(dice.modifier)}` : ""} = **${result.total}**`,
            `${heal ? "Healing" : "Damage"}: **${result.amount}** · ${hpLine}`,
            outcome,
          ].join("\n"),
          thumbnail: { url: new URL(`/gods/${team.god}.png`, config.PUBLIC_URL).toString() },
          ...(files.length ? { image: { url: "attachment://roll.png" } } : {}),
          footer: { text: `Applied now; an admin will confirm it.${note ? ` Note: ${note}` : ""}`.slice(0, 2000) },
        },
      ],
    };
    return { payload, files };
  }
  const logError = (err: unknown) => app.log.error({ err }, "discord interaction failed");

  async function targetsReply(team: { id: string; name: string }) {
    const ids = await validTargetIds(db, team.id);
    if (!ids.length) return ephemeral(`**${team.name}** can't attack anything yet: it needs land next to other territories.`);
    const rows = await db.select().from(territories).where(inArray(territories.id, ids)).orderBy(asc(territories.currentHp));
    const lines = rows.slice(0, 30).map((t) => `\`${hpBar(t.currentHp, t.maxHp)}\` **${t.name}** ${t.currentHp}/${t.maxHp} HP${t.ownerTeamId ? "" : " · unclaimed"}`);
    return { type: MESSAGE, data: { content: `🎯 **${team.name}** can attack:\n${lines.join("\n")}`, allowed_mentions: { parse: [] } } };
  }

  async function territoriesReply(team: { id: string; name: string }) {
    const map = await activeMap(db);
    const rows = map
      ? await db
          .select({ name: territories.name, hp: territories.currentHp, max: territories.maxHp, region: regions.name })
          .from(territories)
          .leftJoin(regions, eq(regions.id, territories.regionId))
          .where(and(eq(territories.ownerTeamId, team.id), eq(territories.mapId, map.id)))
          .orderBy(asc(regions.name), asc(territories.name))
      : [];
    if (!rows.length) return ephemeral(`**${team.name}** holds no territories.`);
    const lines = rows.map((t) => `\`${hpBar(t.hp, t.max)}\` **${t.name}** ${t.hp}/${t.max} HP${t.region ? ` · ${t.region}` : ""}`);
    return { type: MESSAGE, data: { content: `🏰 **${team.name}** holds ${rows.length}:\n${lines.slice(0, 30).join("\n")}`, allowed_mentions: { parse: [] } } };
  }

  async function tasksReply() {
    const rows = await db
      .select({ name: tasks.name, damage: tasks.damage, group: taskGroups.name, region: regions.name })
      .from(tasks)
      .leftJoin(taskGroups, eq(taskGroups.id, tasks.groupId))
      .leftJoin(regions, eq(regions.id, taskGroups.regionId))
      .where(eq(tasks.isActive, true))
      .orderBy(sql`${taskGroups.name} nulls last`, asc(tasks.name));
    if (!rows.length) return ephemeral("No tasks yet.");
    const lines: string[] = [];
    let current: string | null | undefined;
    for (const t of rows.slice(0, 40)) {
      if (t.group !== current) {
        current = t.group;
        lines.push(t.group ? `__${t.group}__${t.region ? ` (counts in ${t.region})` : ""}` : "__Other__ (count anywhere)");
      }
      lines.push(`• **${t.name}** — ${t.damage}`);
    }
    const more = rows.length > 40 ? `\n…and ${rows.length - 40} more on the website.` : "";
    return ephemeral(`📜 Tasks (damage dice):\n${lines.join("\n")}${more}\n${config.PUBLIC_URL}/#/tasks`);
  }

  async function standingsReply() {
    const s = await standings(db);
    const rows = await db.select().from(teams);
    const settings = await getSettings(db);
    const ranked = rows
      .map((t) => ({ ...t, ...(s.get(t.id) ?? { points: 0, held: 0 }) }))
      .sort((a, b) => b.points - a.points || b.held - a.held);
    if (!ranked.length) return ephemeral("No teams yet.");
    const lines = ranked.map((t, n) => `${n + 1}. **${t.name}** — ${t.points} pts · ${t.held} territories`);
    return { type: MESSAGE, data: { content: `🏆 Standings${settings.running ? "" : " (paused)"}:\n${lines.join("\n")}\n${config.PUBLIC_URL}`, allowed_mentions: { parse: [] } } };
  }
}
