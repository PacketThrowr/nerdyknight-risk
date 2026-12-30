import type { FastifyInstance, FastifyReply } from "fastify";
import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { submissions, taskGroups, taskGroupTerritories, tasks, teams, territories } from "../db/schema.js";
import type { LiveBus } from "../game/bus.js";
import { approveSubmission, GameError, heldCount, inPlayIds, NOT_NEEDED, rejectSubmission, standings, validTargetIds } from "../game/engine.js";
import { getSettings } from "../game/settings.js";
import { createSubmission, MAX_SCREENSHOT_BYTES, teamForRoles, territoryForChannel, upsertPlayer, type DiscordPlayer } from "../game/submit.js";
import { activeMap } from "../routes/board.js";
import { claimPost, claimStarter, FILE_UPLOAD, LABEL, loadClaim, STRING_SELECT, TEXT_INPUT, threadName } from "./claims.js";
import type { DiscordBot } from "./rest.js";
import { publicKeyFromHex, verifyDiscordRequest } from "./verify.js";

// Interaction and response types from Discord's API.
const PING = 1, COMMAND = 2, COMPONENT = 3, MODAL_SUBMIT = 5;
const PONG = 1, MESSAGE = 4, DEFERRED = 5, DEFERRED_UPDATE = 6, MODAL = 9;
const EPHEMERAL = 64;

// The slash commands, registered per guild from the admin Settings page.
export const COMMANDS = [
  { name: "submit", description: "Claim an item for this region: pick it, attach your screenshot, staff review it" },
  { name: "targets", description: "Regions your team can attack, with their HP" },
  { name: "territories", description: "Regions your team holds, with their HP" },
  { name: "tasks", description: "Every region's items and their dice" },
  { name: "standings", description: "Team points and regions held" },
];

type User = { id: string; username: string; global_name?: string | null; avatar?: string | null };
interface ModalChild {
  type: number;
  custom_id?: string;
  value?: string;
  values?: string[];
}
export interface Interaction {
  type: number;
  token: string;
  channel_id?: string;
  guild_id?: string;
  member?: { nick?: string | null; roles?: string[]; permissions?: string; user: User };
  user?: User;
  message?: { id: string; channel_id: string };
  data?: {
    name?: string;
    custom_id?: string;
    component_type?: number;
    // Modal submits: Labels wrapping one component each (or, older, action rows).
    components?: { type: number; component?: ModalChild; components?: ModalChild[] }[];
    resolved?: { attachments?: Record<string, { id?: string; url: string; size: number; filename: string; content_type?: string }> };
  };
}

const ephemeral = (content: string) => ({ type: MESSAGE, data: { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } } });
const hpBar = (hp: number, max: number) => {
  const n = Math.round((hp / Math.max(1, max)) * 10);
  return "█".repeat(n) + "░".repeat(10 - n);
};
const uuidRe = /^[0-9a-f-]{36}$/i;

// A modal's submitted values by custom_id.
function modalValues(i: Interaction) {
  const out = new Map<string, ModalChild>();
  for (const row of i.data?.components ?? []) for (const c of row.component ? [row.component] : (row.components ?? [])) if (c.custom_id) out.set(c.custom_id, c);
  return out;
}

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
  const logError = (err: unknown) => app.log.error({ err }, "discord interaction failed");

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
    if (i.type === COMMAND) return command(i);
    if (i.type === COMPONENT) return component(i, reply);
    if (i.type === MODAL_SUBMIT) return modalSubmit(i, reply);
    return reply.code(400).send({ error: "unsupported interaction" });
  });

  // The player's team, from their Discord roles; or what to tell them.
  async function teamOf(i: Interaction): Promise<{ team: typeof teams.$inferSelect } | { problem: string }> {
    const { team, many } = await teamForRoles(db, i.member?.roles);
    if (many) return { problem: "You have more than one team's role. Ask staff to fix your roles." };
    if (!team) return { problem: "You aren't on a team yet: ask staff to give you your team's role." };
    return { team };
  }

  async function command(i: Interaction) {
    const name = i.data?.name;
    if (name === "standings") return standingsReply();
    if (name === "tasks") return tasksReply();
    const who = await teamOf(i);
    if ("problem" in who) return ephemeral(who.problem);
    if (name === "targets") return targetsReply(who.team);
    if (name === "territories") return territoriesReply(who.team);
    if (name === "submit") return openClaimForm(i, who.team);
    return ephemeral("Unknown command.");
  }

  // ----------------------------------------------------------- claiming

  // The items a team can claim in a region: the region's own items (attack
  // it, or heal it if it's theirs), and items that count anywhere (attack).
  async function itemsFor(teamId: string, t: typeof territories.$inferSelect) {
    const own = t.ownerTeamId === teamId;
    // Its group belongs to this region / to no region at all.
    const here = sql`exists (select 1 from ${taskGroupTerritories} gt where gt.group_id = ${tasks.groupId} and gt.territory_id = ${t.id})`;
    const anywhere = sql`not exists (select 1 from ${taskGroupTerritories} gt where gt.group_id = ${tasks.groupId})`;
    const rows = await db
      .select({ id: tasks.id, name: tasks.name, damage: tasks.damage, notes: tasks.notes, group: taskGroups.name, groupNotes: taskGroups.notes, home: sql<boolean>`${here}` })
      .from(tasks)
      .leftJoin(taskGroups, eq(taskGroups.id, tasks.groupId))
      .where(and(eq(tasks.isActive, true), own ? here : or(here, anywhere)))
      .orderBy(sql`${here} desc`, sql`${taskGroups.name} nulls last`, asc(tasks.name));
    return { own, items: rows };
  }

  // /submit in a region's channel: a form with the region's items, a
  // screenshot (required) and an optional note.
  async function openClaimForm(i: Interaction, team: typeof teams.$inferSelect) {
    const t = await territoryForChannel(db, i.channel_id);
    if (!t) return ephemeral("Use /submit in a region's channel (under “NerdyKnights Risk — Regions”).");
    if (!(await getSettings(db)).running) return ephemeral("The game is paused, so claims are closed.");
    if (!(await inPlayIds(db, [t.id])).has(t.id)) return ephemeral(`⚜️ ${NOT_NEEDED(t)}`);
    const { own, items } = await itemsFor(team.id, t);
    if (!own) {
      const reachable = (await validTargetIds(db, team.id)).includes(t.id);
      if (!reachable) return ephemeral(`**${t.name}** isn't next to any region **${team.name}** holds, so you can't attack it yet. Try /targets.`);
    }
    if (!items.length)
      return ephemeral(own ? `**${t.name}** is yours, but it has no items to heal it with yet.` : `No items are set up for **${t.name}** yet.`);
    const hp = `${t.currentHp}/${t.maxHp} HP`;
    return {
      type: MODAL,
      data: {
        custom_id: `claim:${t.id}`,
        title: `${own ? "Heal" : "Attack"}: ${t.name}`.slice(0, 45),
        components: [
          {
            type: LABEL,
            label: "Item",
            description: `${own ? "Heals" : "Attacks"} ${t.name} (${hp}) for ${team.name}`.slice(0, 100),
            component: {
              type: STRING_SELECT,
              custom_id: "item",
              placeholder: "What did you get?",
              required: true,
              options: items.slice(0, 25).map((k) => ({
                label: k.name.slice(0, 100),
                value: k.id,
                // Dice, group, and the item's note if it has one (Discord allows 100 characters).
                description: `🎲 ${k.damage}${k.group ? ` · ${k.group}` : ""}${k.home ? "" : " · any region"}${k.notes || k.groupNotes ? ` · ℹ️ ${[k.notes, k.groupNotes].filter(Boolean).join(" · ")}` : ""}`.slice(0, 100),
              })),
            },
          },
          {
            type: LABEL,
            label: "Screenshot",
            description: "Required: PNG, JPEG or WebP, up to 10 MB",
            component: { type: FILE_UPLOAD, custom_id: "screenshot", min_values: 1, max_values: 1, required: true },
          },
          {
            type: LABEL,
            label: "Note (optional)",
            component: { type: TEXT_INPUT, custom_id: "note", style: 2, max_length: 300, required: false },
          },
        ],
      },
    };
  }

  async function modalSubmit(i: Interaction, reply: FastifyReply) {
    const [kind, target] = (i.data?.custom_id ?? "").split(":");
    if (kind === "claim" && target && uuidRe.test(target)) return submitClaim(i, target, reply);
    if (kind === "deny" && target && uuidRe.test(target)) return denyClaim(i, target, reply);
    return ephemeral("That form has expired.");
  }

  // The form came back: save the claim, then open its thread for staff.
  async function submitClaim(i: Interaction, territoryId: string, reply: FastifyReply) {
    const player = playerOf(i);
    const v = modalValues(i);
    const taskId = v.get("item")?.values?.[0] ?? "";
    const fileId = v.get("screenshot")?.values?.[0];
    const attachment = fileId ? i.data?.resolved?.attachments?.[fileId] : undefined;
    const note = v.get("note")?.value?.trim().slice(0, 300) || undefined;
    if (!player) return ephemeral("Couldn't tell who you are.");
    if (!uuidRe.test(taskId)) return ephemeral("Pick an item from the list.");
    if (!attachment) return ephemeral("Attach your screenshot.");
    if (attachment.size > MAX_SCREENSHOT_BYTES) return ephemeral("The screenshot is too large (limit 10 MB).");
    const who = await teamOf(i);
    if ("problem" in who) return ephemeral(who.problem);

    reply.send({ type: DEFERRED, data: { flags: EPHEMERAL } });
    void (async () => {
      let saved: Awaited<ReturnType<typeof createSubmission>>;
      try {
        const screenshot = await bot.download(attachment.url, MAX_SCREENSHOT_BYTES);
        saved = await createSubmission(db, config, bus, { player, teamId: who.team.id, taskId, territoryId, note, screenshot, source: "discord" });
      } catch (err) {
        if (!(err instanceof GameError)) logError(err);
        const content = `⚠️ ${err instanceof GameError ? err.message : "Something went wrong saving that; try again or tell staff."}`;
        await bot.editOriginalResponse(i.token, { content, allowed_mentions: { parse: [] } }).catch(logError);
        return;
      }
      try {
        const threadId = await openThread(saved.submission.id, i.channel_id!);
        await bot.editOriginalResponse(i.token, {
          content: `✅ Claim sent! Staff will review it in <#${threadId}>; the dice are rolled when it's approved.`,
          allowed_mentions: { parse: [] },
        });
      } catch (err) {
        logError(err);
        await bot
          .editOriginalResponse(i.token, { content: "✅ Claim saved, but the bot couldn't open its thread here. Staff can still approve it on the website.", allowed_mentions: { parse: [] } })
          .catch(logError);
      }
    })();
    return reply;
  }

  // A post in the region channel, a thread on it, and the claim (screenshot
  // and buttons) inside.
  async function openThread(submissionId: string, channelId: string) {
    const c = (await loadClaim(db, submissionId))!;
    const settings = await getSettings(db);
    const starter = await bot.postMessage(channelId, claimStarter(c));
    const thread = await bot.startThread(channelId, starter.id, threadName(c));
    const post = await claimPost(c, config, settings.discord.staffRoleId);
    const msg = await bot.postMessage(thread.id, post.payload, post.files);
    await db.update(submissions).set({ discordChannelId: channelId, discordThreadId: thread.id, discordMessageId: msg.id }).where(eq(submissions.id, submissionId));
    if (settings.discord.reviewChannelId)
      await bot
        .postMessage(settings.discord.reviewChannelId, {
          content: `📥 **${c.team.name}** · **${c.task.name}** against **${c.target?.name}**: review in <#${thread.id}>`,
          allowed_mentions: { parse: [] },
        })
        .catch(logError);
    return thread.id;
  }

  // ------------------------------------------------------ staff review

  // Staff: the configured role, or else a role named "staff".
  let rolesCache: { at: number; staff: string | null } | null = null;
  async function isStaff(i: Interaction) {
    const roles = i.member?.roles ?? [];
    const settings = await getSettings(db);
    let staff = settings.discord.staffRoleId;
    if (!staff && config.DISCORD_GUILD_ID) {
      if (!rolesCache || Date.now() - rolesCache.at > 60_000) {
        const all = await bot.roles(config.DISCORD_GUILD_ID).catch(() => []);
        rolesCache = { at: Date.now(), staff: all.find((r) => r.name.toLowerCase() === "staff")?.id ?? null };
      }
      staff = rolesCache.staff;
    }
    return !!staff && roles.includes(staff);
  }

  async function component(i: Interaction, reply: FastifyReply) {
    const [kind, id] = (i.data?.custom_id ?? "").split(":");
    if ((kind !== "approve" && kind !== "deny") || !id || !uuidRe.test(id)) return ephemeral("That button has expired.");
    if (!(await isStaff(i))) return ephemeral("Only staff can approve or deny claims.");
    const [sub] = await db.select({ status: submissions.status }).from(submissions).where(eq(submissions.id, id));
    if (!sub) return ephemeral("That claim no longer exists.");
    if (sub.status !== "pending") return ephemeral(`That claim was already ${sub.status}.`);
    if (kind === "deny") {
      return {
        type: MODAL,
        data: {
          custom_id: `deny:${id}`,
          title: "Deny this claim",
          components: [
            {
              type: LABEL,
              label: "Why?",
              description: "The player sees this in the thread.",
              component: { type: TEXT_INPUT, custom_id: "reason", style: 2, min_length: 1, max_length: 300, required: true },
            },
          ],
        },
      };
    }
    // Approve: acknowledge now; the roll appears in the thread (see the notifier).
    reply.send({ type: DEFERRED_UPDATE });
    void (async () => {
      try {
        const reviewer = await upsertPlayer(db, playerOf(i)!);
        await approveSubmission(db, { submissionId: id, reviewerId: reviewer.id, rng, bus });
      } catch (err) {
        if (!(err instanceof GameError)) logError(err);
        const content = `⚠️ ${err instanceof GameError ? err.message : "Something went wrong approving that; try again."}`;
        await bot.followUp(i.token, { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } }).catch(logError);
      }
    })();
    return reply;
  }

  async function denyClaim(i: Interaction, id: string, reply: FastifyReply) {
    if (!(await isStaff(i))) return ephemeral("Only staff can approve or deny claims.");
    const reason = modalValues(i).get("reason")?.value?.trim().slice(0, 300);
    if (!reason) return ephemeral("Give a reason, so the player knows why.");
    reply.send({ type: DEFERRED_UPDATE });
    void (async () => {
      try {
        const reviewer = await upsertPlayer(db, playerOf(i)!);
        await rejectSubmission(db, { submissionId: id, reviewerId: reviewer.id, reason, bus });
      } catch (err) {
        if (!(err instanceof GameError)) logError(err);
        const content = `⚠️ ${err instanceof GameError ? err.message : "Something went wrong denying that; try again."}`;
        await bot.followUp(i.token, { content, flags: EPHEMERAL, allowed_mentions: { parse: [] } }).catch(logError);
      }
    })();
    return reply;
  }

  // ---------------------------------------------------------- info

  async function targetsReply(team: { id: string; name: string }) {
    const ids = await validTargetIds(db, team.id);
    if (!ids.length) return ephemeral(`**${team.name}** can't attack anything yet: it needs land next to other regions.`);
    const rows = await db.select().from(territories).where(inArray(territories.id, ids)).orderBy(asc(territories.currentHp));
    const anywhere = (await heldCount(db, team.id)) === 0;
    const lines = rows
      .slice(0, 30)
      .map(
        (t) =>
          `\`${hpBar(t.currentHp, t.maxHp)}\` **${t.name}** ${t.currentHp}/${t.maxHp} HP${t.ownerTeamId ? "" : " · unclaimed"}${t.discordChannelId ? ` <#${t.discordChannelId}>` : ""}`,
      );
    const head = anywhere ? `🎯 **${team.name}** holds no land, so it can attack any region to get back in:` : `🎯 **${team.name}** can attack:`;
    return ephemeral(`${head}\n${lines.join("\n")}`);
  }

  async function territoriesReply(team: { id: string; name: string }) {
    const map = await activeMap(db);
    const rows = map
      ? await db
          .select()
          .from(territories)
          .where(and(eq(territories.ownerTeamId, team.id), eq(territories.mapId, map.id)))
          .orderBy(asc(territories.name))
      : [];
    if (!rows.length) return ephemeral(`**${team.name}** holds no regions, so it can attack any region to get back in.`);
    const lines = rows.map((t) => `\`${hpBar(t.currentHp, t.maxHp)}\` **${t.name}** ${t.currentHp}/${t.maxHp} HP${t.discordChannelId ? ` <#${t.discordChannelId}>` : ""}`);
    return ephemeral(`🏰 **${team.name}** holds ${rows.length}:\n${lines.slice(0, 30).join("\n")}`);
  }

  // Items by group, each group with the regions it counts in (a group can
  // belong to several); groups in no region, and ungrouped items, count anywhere.
  async function tasksReply() {
    const rows = await db
      .select({ name: tasks.name, damage: tasks.damage, notes: tasks.notes, groupId: tasks.groupId, group: taskGroups.name, groupNotes: taskGroups.notes })
      .from(tasks)
      .leftJoin(taskGroups, eq(taskGroups.id, tasks.groupId))
      .where(eq(tasks.isActive, true))
      .orderBy(sql`${taskGroups.name} nulls last`, asc(tasks.name));
    if (!rows.length) return ephemeral("No items yet.");
    const links = await db
      .select({ groupId: taskGroupTerritories.groupId, name: territories.name, channel: territories.discordChannelId })
      .from(taskGroupTerritories)
      .innerJoin(territories, eq(territories.id, taskGroupTerritories.territoryId))
      .orderBy(asc(territories.name));
    const regionsOf = (groupId: string | null) => links.filter((l) => l.groupId === groupId);
    // Groups with regions first, then the ones that count anywhere.
    const sorted = [...rows].sort((a, b) => Number(!regionsOf(a.groupId).length) - Number(!regionsOf(b.groupId).length));
    const lines: string[] = [];
    let current: string | null | undefined;
    for (const t of sorted.slice(0, 40)) {
      if (t.groupId !== current) {
        current = t.groupId;
        const where = regionsOf(t.groupId);
        const places = where.length ? where.map((r) => (r.channel ? `<#${r.channel}>` : r.name)).join(", ") : "any region";
        lines.push(`__${t.group ?? "Other items"}__ · ${places}`);
        if (t.groupNotes) lines.push(`ℹ️ ${t.groupNotes.slice(0, 200)}`);
      }
      lines.push(`• **${t.name}** — ${t.damage}${t.notes ? `\n  ℹ️ ${t.notes.slice(0, 200)}` : ""}`);
    }
    const more = rows.length > 40 ? `\n…and ${rows.length - 40} more on the website.` : "";
    return ephemeral(`📜 Items (dice):\n${lines.join("\n")}${more}\n${config.PUBLIC_URL}/#/tasks`);
  }

  async function standingsReply() {
    const s = await standings(db);
    const rows = await db.select().from(teams);
    const settings = await getSettings(db);
    // With points hidden, nothing that gives them away: ??? and order by regions held.
    const hide = settings.display.hidePoints;
    const ranked = rows
      .map((t) => ({ ...t, ...(s.get(t.id) ?? { points: 0, held: 0 }) }))
      .sort((a, b) => (hide ? b.held - a.held || a.name.localeCompare(b.name) : b.points - a.points || b.held - a.held));
    if (!ranked.length) return ephemeral("No teams yet.");
    const lines = ranked.map((t, n) => `${hide ? "•" : `${n + 1}.`} **${t.name}** — ${hide ? "???" : t.points} pts · ${t.held} regions`);
    return { type: MESSAGE, data: { content: `🏆 Standings${settings.running ? "" : " (paused)"}:\n${lines.join("\n")}\n${config.PUBLIC_URL}`, allowed_mentions: { parse: [] } } };
  }
}
