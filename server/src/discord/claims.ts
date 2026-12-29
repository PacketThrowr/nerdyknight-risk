import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { eq } from "drizzle-orm";
import type { Config } from "../config.js";
import type { Db } from "../db/client.js";
import { submissions, taskGroups, tasks, teams, territories, users } from "../db/schema.js";
import { parseDice } from "../game/dice.js";
import { SCREENSHOT_MIME, screenshotDir } from "../game/submit.js";
import { diceEmoji, renderCard } from "./card.js";
import type { FileUpload, MessagePayload } from "./rest.js";

// Message components.
export const ACTION_ROW = 1, BUTTON = 2, STRING_SELECT = 3, TEXT_INPUT = 4, LABEL = 18, FILE_UPLOAD = 19;
const SUCCESS = 3, DANGER = 4;

const colorOf = (hex?: string | null) => (hex ? parseInt(hex.slice(1), 16) : 0x8a8f9c);
const godUrl = (config: Config, god: string) => new URL(`/gods/${god}.png`, config.PUBLIC_URL).toString();
export const nameOf = (u: { displayName: string | null; username: string } | undefined | null) => (u ? (u.displayName ?? u.username) : "someone");

// Everything about one claim, for the messages below.
export async function loadClaim(db: Db, submissionId: string) {
  const [row] = await db
    .select({ sub: submissions, task: tasks, team: teams, target: territories, player: users, group: taskGroups })
    .from(submissions)
    .innerJoin(tasks, eq(tasks.id, submissions.taskId))
    .innerJoin(teams, eq(teams.id, submissions.teamId))
    .innerJoin(users, eq(users.id, submissions.userId))
    .leftJoin(territories, eq(territories.id, submissions.territoryId))
    .leftJoin(taskGroups, eq(taskGroups.id, tasks.groupId))
    .where(eq(submissions.id, submissionId));
  if (!row) return null;
  const [reviewer] = row.sub.reviewedBy ? await db.select().from(users).where(eq(users.id, row.sub.reviewedBy)) : [];
  const prevId = row.sub.result?.previousOwnerTeamId;
  const [previousOwner] = row.sub.result?.captured && prevId ? await db.select().from(teams).where(eq(teams.id, prevId)) : [];
  return { ...row, reviewer, previousOwner };
}
type Claim = NonNullable<Awaited<ReturnType<typeof loadClaim>>>;

export const threadName = (c: { team: { name: string }; task: { name: string } }, mark = "") => `${mark}${c.team.name} · ${c.task.name}`.slice(0, 100);

// The short post in the region channel that the thread hangs off.
export function claimStarter(c: Claim): MessagePayload {
  const heal = c.target?.ownerTeamId === c.team.id;
  return {
    content: `${heal ? "💚" : "⚔️"} **${c.team.name}** ${heal ? "heals" : "attacks"} **${c.target?.name ?? "?"}** with **${c.task.name}** (${c.task.damage}) · <@${c.player.discordId}>`,
    allowed_mentions: { parse: [] },
  };
}

// The claim in its thread: who, what, the screenshot, and staff's buttons.
export async function claimPost(c: Claim, config: Config, staffRoleId: string | null): Promise<{ payload: MessagePayload; files: FileUpload[] }> {
  const t = c.target;
  const heal = t?.ownerTeamId === c.team.id;
  const files: FileUpload[] = [];
  if (c.sub.screenshot) {
    const ext = c.sub.screenshot.split(".").pop()!;
    files.push({ name: `screenshot.${ext}`, data: await readFile(join(screenshotDir(config), c.sub.screenshot)), type: SCREENSHOT_MIME[ext] ?? "image/png" });
  }
  const fields = [
    { name: "Player", value: `<@${c.player.discordId}>`, inline: true },
    { name: "Team", value: c.team.name, inline: true },
    { name: heal ? "Heals" : "Attacks", value: t ? `${t.name} · ${t.currentHp}/${t.maxHp} HP` : "?", inline: true },
    { name: "Item", value: `${c.task.name}${c.group ? ` (${c.group.name})` : ""}${c.task.notes ? `\nℹ️ ${c.task.notes.slice(0, 300)}` : ""}${c.group?.notes ? `\nℹ️ ${c.group.name}: ${c.group.notes.slice(0, 300)}` : ""}`, inline: true },
    { name: "Dice", value: `🎲 ${c.task.damage}`, inline: true },
  ];
  if (c.sub.note) fields.push({ name: "Note", value: c.sub.note.slice(0, 1000), inline: false });
  return {
    payload: {
      content: staffRoleId ? `<@&${staffRoleId}> a claim to review:` : "A claim to review:",
      allowed_mentions: { roles: staffRoleId ? [staffRoleId] : [] },
      embeds: [
        {
          color: colorOf(c.team.color),
          author: { name: `${c.team.name}: ${c.task.name}`, icon_url: godUrl(config, c.team.god) },
          fields,
          ...(files.length ? { image: { url: `attachment://${files[0]!.name}` } } : {}),
          footer: { text: "Staff: check the screenshot, then Approve (the dice are rolled) or Deny." },
        },
      ],
      components: [
        {
          type: ACTION_ROW,
          components: [
            { type: BUTTON, style: SUCCESS, label: "Approve & roll", emoji: { name: "🎲" }, custom_id: `approve:${c.sub.id}` },
            { type: BUTTON, style: DANGER, label: "Deny", custom_id: `deny:${c.sub.id}` },
          ],
        },
      ],
    },
    files,
  };
}

// The roll: the rendered card plus the same story as text.
export async function rollMessage(c: Claim, config: Config, onCardError: (err: unknown) => void): Promise<{ payload: MessagePayload; files: FileUpload[] }> {
  const r = c.sub.result!;
  const t = c.target!;
  const dice = parseDice(r.dice) ?? { count: 0, sides: 0, modifier: 0 };
  const heal = r.kind === "heal";
  const outcome = r.captured
    ? `🏴 **CAPTURED!** ${c.team.name} takes **${t.name}**${c.previousOwner ? ` from ${c.previousOwner.name}` : ""} with ${r.hpAfter}/${t.maxHp} HP.`
    : heal
      ? r.amount > 0
        ? `💚 **Healed +${r.amount}**: ${t.name} is at ${r.hpAfter}/${t.maxHp} HP.`
        : r.total === 0
          ? `💚 Rolled 0: no healing this time. ${t.name} stays at ${r.hpAfter}/${t.maxHp} HP.`
          : `💚 ${t.name} was already at full HP.`
      : r.total === 0
        ? `🛡️ Rolled 0: no damage this time. **${t.name}** stays at **${r.hpAfter}**/${t.maxHp} HP.`
        : `🛡️ **${t.name} holds** with **${r.hpAfter}**/${t.maxHp} HP left.`;
  const hpLine = r.captured ? `${r.hpBefore} → 0 HP` : `${r.hpBefore} → ${r.hpAfter} / ${t.maxHp} HP`;
  const approver = c.reviewer ? `approved by ${nameOf(c.reviewer)}` : "approved";
  let files: FileUpload[] = [];
  try {
    const png = await renderCard(
      {
        teamName: c.team.name,
        teamColor: c.team.color,
        god: c.team.god,
        player: nameOf(c.player),
        task: c.task.name,
        territory: t.name,
        dice: r.dice,
        sides: dice.sides,
        rolls: r.rolls,
        dropped: r.dropped,
        modifier: dice.modifier,
        subtract: !!dice.subtract,
        total: r.total,
        kind: r.kind,
        amount: r.amount,
        hpBefore: r.hpBefore,
        hpAfter: r.hpAfter,
        maxHp: t.maxHp,
        captured: r.captured,
        defenderName: c.previousOwner?.name ?? null,
        defenderColor: c.previousOwner?.color ?? null,
        footer: approver,
      },
      config.WEB_DIR,
    );
    files = [{ name: "roll.png", data: png, type: "image/png" }];
  } catch (err) {
    onCardError(err);
  }
  const success = r.captured ? "✅ Success: the region is taken!" : heal ? (r.amount > 0 ? "✅ Healed" : "➖ Nothing to heal") : r.amount > 0 ? "✅ Hit" : "➖ No damage";
  return {
    payload: {
      content: `<@${c.player.discordId}>`,
      allowed_mentions: { users: [c.player.discordId] },
      embeds: [
        {
          color: colorOf(c.team.color),
          author: { name: `${c.team.name} ${heal ? "heals" : "attacks"} ${t.name}`, icon_url: godUrl(config, c.team.god) },
          title: `🎲 ${c.task.name}: ${r.dice} → ${r.total}`,
          description: [
            `${dice.subtract ? `${dice.modifier} − ` : ""}${diceEmoji(r.rolls, dice.sides, r.dropped)}${dice.modifier && !dice.subtract ? ` ${dice.modifier > 0 ? "+" : "−"} ${Math.abs(dice.modifier)}` : ""} = **${r.total}**`,
            `${heal ? "Healing" : "Damage"}: **${r.amount}** · ${hpLine}`,
            outcome,
          ].join("\n"),
          fields: [{ name: "Result", value: success, inline: true }],
          thumbnail: { url: godUrl(config, c.team.god) },
          ...(files.length ? { image: { url: "attachment://roll.png" } } : {}),
          footer: { text: `${approver[0]!.toUpperCase()}${approver.slice(1)}` },
        },
      ],
    },
    files,
  };
}
