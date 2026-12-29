import sharp from "sharp";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

// The roll card the bot posts for every /submit: the team's god and colour,
// each die as it landed, the HP bar before/after, and the outcome. Drawn as
// SVG and rendered to PNG with sharp (text uses DejaVu Sans, installed in the
// image).

export interface CardInput {
  teamName: string;
  teamColor: string;
  god: string;
  player: string;
  task: string;
  territory: string;
  dice: string; // "2d6+1"
  sides: number; // 0 for a flat number
  rolls: number[];
  // Indexes of dice that didn't count (keep highest/lowest): drawn faded and crossed out.
  dropped?: number[];
  modifier: number;
  // "19-10d2": the modifier comes first and the dice are taken off it.
  subtract?: boolean;
  total: number;
  kind: "attack" | "heal";
  amount: number;
  hpBefore: number;
  hpAfter: number; // after capture: the new owner's HP
  maxHp: number;
  captured: boolean;
  defenderName: string | null;
  defenderColor: string | null;
  // Small print, bottom right (e.g. who approved it).
  footer?: string;
}

const W = 960;
const H = 440;
const FONT = "DejaVu Sans, Verdana, sans-serif";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

function godDataUri(god: string, webDir: string | undefined): string | null {
  const candidates = [webDir && join(webDir, "gods", `${god}.png`), join(process.cwd(), "web", "public", "gods", `${god}.png`), join(process.cwd(), "..", "web", "public", "gods", `${god}.png`)].filter(Boolean) as string[];
  const file = candidates.find((f) => existsSync(f));
  return file ? `data:image/png;base64,${readFileSync(file).toString("base64")}` : null;
}

// Pip positions for a d6 face on a 0..1 grid.
const PIPS: Record<number, [number, number][]> = {
  1: [[0.5, 0.5]],
  2: [[0.27, 0.27], [0.73, 0.73]],
  3: [[0.27, 0.27], [0.5, 0.5], [0.73, 0.73]],
  4: [[0.27, 0.27], [0.73, 0.27], [0.27, 0.73], [0.73, 0.73]],
  5: [[0.27, 0.27], [0.73, 0.27], [0.5, 0.5], [0.27, 0.73], [0.73, 0.73]],
  6: [[0.27, 0.25], [0.73, 0.25], [0.27, 0.5], [0.73, 0.5], [0.27, 0.75], [0.73, 0.75]],
};

function die(x: number, y: number, size: number, value: number, sides: number, accent: string, best: boolean, dropped = false) {
  const r = size * 0.18;
  const parts = [
    dropped ? `<g opacity="0.5">` : "<g>",
    `<rect x="${x + 3}" y="${y + 5}" width="${size}" height="${size}" rx="${r}" fill="#000" opacity="0.35"/>`,
    `<rect x="${x}" y="${y}" width="${size}" height="${size}" rx="${r}" fill="url(#dieFace)" stroke="${best ? accent : "#d8d2c2"}" stroke-width="${best ? 4 : 2}"/>`,
  ];
  if (sides === 6 && PIPS[value]) {
    for (const [px, py] of PIPS[value]!) parts.push(`<circle cx="${x + px * size}" cy="${y + py * size}" r="${size * 0.085}" fill="#1b1b22"/>`);
  } else {
    parts.push(`<text x="${x + size / 2}" y="${y + size * 0.6}" font-family="${FONT}" font-size="${size * 0.46}" font-weight="bold" fill="#1b1b22" text-anchor="middle">${value}</text>`);
    parts.push(`<text x="${x + size / 2}" y="${y + size * 0.86}" font-family="${FONT}" font-size="${size * 0.16}" fill="#6b6a73" text-anchor="middle">d${sides}</text>`);
  }
  parts.push("</g>");
  // A dropped die: crossed out.
  if (dropped) {
    const p = size * 0.12;
    parts.push(
      `<line x1="${x + p}" y1="${y + p}" x2="${x + size - p}" y2="${y + size - p}" stroke="#ff5a5a" stroke-opacity="0.7" stroke-width="${Math.max(3, size * 0.05)}" stroke-linecap="round"/>`,
      `<line x1="${x + size - p}" y1="${y + p}" x2="${x + p}" y2="${y + size - p}" stroke="#ff5a5a" stroke-opacity="0.7" stroke-width="${Math.max(3, size * 0.05)}" stroke-linecap="round"/>`,
    );
  }
  return parts.join("");
}

export function cardSvg(c: CardInput, webDir?: string): string {
  const accent = c.teamColor;
  const god = godDataUri(c.god, webDir);
  const heal = c.kind === "heal";
  const verb = heal ? "HEALS" : "ATTACKS";

  // Dice row: as many as fit, sized to the count; past 10 dice, two rows.
  const n = Math.max(1, c.rolls.length);
  const rows = n > 10 ? 2 : 1;
  const perRow = Math.ceil(n / rows);
  // "19 − …": the number in front takes some of the row.
  const lead = c.subtract && c.rolls.length ? 62 + 23 * String(c.modifier).length : 0;
  // Shrink to fit so the row never runs into the total.
  const slot = (570 - lead) / perRow;
  const size = Math.floor(Math.min(rows > 1 ? 46 : 92, slot * 0.84));
  const gap = Math.min(16, slot - size);
  const height = rows * size + (rows - 1) * gap;
  const diceY = 170;
  const midY = (fs: number) => diceY + height / 2 + fs * 0.36;
  const dropped = new Set(c.dropped ?? []);
  const kept = c.rolls.filter((_, i) => !dropped.has(i));
  const best = kept.length ? Math.max(...kept) : 0;
  let x = 60;
  const dice: string[] = [];
  if (c.rolls.length === 0) {
    dice.push(`<text x="${x}" y="${diceY + 62}" font-family="${FONT}" font-size="54" font-weight="bold" fill="#f1f3f7">${c.total}</text>`);
    x += 90;
  }
  if (c.subtract && c.rolls.length) {
    dice.push(`<text x="${x}" y="${midY(36)}" font-family="${FONT}" font-size="36" font-weight="bold" fill="#cfd3dc">${c.modifier} −</text>`);
    x += lead;
  }
  const rowX = x;
  c.rolls.forEach((v, i) => {
    const dx = rowX + (i % perRow) * (size + gap);
    const dy = diceY + Math.floor(i / perRow) * (size + gap);
    dice.push(die(dx, dy, size, v, c.sides, accent, !c.subtract && !dropped.has(i) && c.rolls.length > 1 && v === best && v === c.sides && c.sides > 1, dropped.has(i)));
  });
  if (c.rolls.length) x = rowX + perRow * (size + gap);
  // Keep highest/lowest: say what counted, under the dice.
  const keep = /k([hl])(\d+)/.exec(c.dice);
  if (keep && dropped.size) {
    const n = Number(keep[2]);
    const what = `${keep[1] === "h" ? "Highest" : "Lowest"} ${n === 1 ? "die" : `${n} dice`} kept${n === 1 ? (keep[1] === "h" ? " · advantage" : " · disadvantage") : ""}`;
    dice.push(`<text x="60" y="${diceY + height + 24}" font-family="${FONT}" font-size="15" fill="#9aa1b2">${esc(what)}</text>`);
  }
  if (c.modifier !== 0 && !c.subtract) {
    const fs = Math.max(28, Math.min(46, size * 0.5));
    dice.push(`<text x="${x + 4}" y="${midY(fs)}" font-family="${FONT}" font-size="${fs}" font-weight="bold" fill="#cfd3dc">${c.modifier > 0 ? "+" : "−"}${Math.abs(c.modifier)}</text>`);
    x += Math.max(60, size * 0.9);
  }

  // Total badge on the right of the dice.
  const totalX = Math.max(x + 40, 700);
  const totalCy = diceY + Math.max(height, 80) / 2;
  const total = [
    `<text x="${totalX - 26}" y="${totalCy + 14}" font-family="${FONT}" font-size="40" fill="#8f96a6" text-anchor="end">=</text>`,
    `<circle cx="${totalX + 60}" cy="${totalCy}" r="62" fill="${accent}" opacity="0.25"/>`,
    `<circle cx="${totalX + 60}" cy="${totalCy}" r="52" fill="#11141b" stroke="${accent}" stroke-width="5"/>`,
    `<text x="${totalX + 60}" y="${totalCy + 20}" font-family="${FONT}" font-size="${c.total >= 100 ? 40 : 54}" font-weight="bold" fill="#ffffff" text-anchor="middle">${c.total}</text>`,
    `<text x="${totalX + 60}" y="${totalCy - 74}" font-family="${FONT}" font-size="15" letter-spacing="2" fill="#8f96a6" text-anchor="middle">${heal ? "HEALING" : "DAMAGE"}</text>`,
  ];

  // HP bar: before → after on the territory's max HP.
  const barX = 60, barY = 330, barW = 600, barH = 26;
  const scale = (hp: number) => (Math.max(0, Math.min(c.maxHp, hp)) / Math.max(1, c.maxHp)) * barW;
  const owner = c.captured ? accent : heal ? accent : (c.defenderColor ?? "#8a8f9c");
  const bar: string[] = [`<rect x="${barX}" y="${barY}" width="${barW}" height="${barH}" rx="${barH / 2}" fill="#0b0d12" stroke="#2a3040"/>`];
  if (heal) {
    bar.push(`<rect x="${barX}" y="${barY}" width="${scale(c.hpBefore)}" height="${barH}" rx="${barH / 2}" fill="${owner}"/>`);
    if (c.amount > 0) bar.push(`<rect x="${barX + scale(c.hpBefore)}" y="${barY}" width="${scale(c.hpAfter) - scale(c.hpBefore)}" height="${barH}" fill="#4cd27a"/>`);
  } else if (c.captured) {
    bar.push(`<rect x="${barX}" y="${barY}" width="${scale(c.hpBefore)}" height="${barH}" rx="${barH / 2}" fill="url(#lost)"/>`);
    bar.push(`<rect x="${barX}" y="${barY}" width="${scale(c.hpAfter)}" height="${barH}" rx="${barH / 2}" fill="${accent}"/>`);
  } else {
    bar.push(`<rect x="${barX}" y="${barY}" width="${scale(c.hpBefore)}" height="${barH}" rx="${barH / 2}" fill="url(#lost)"/>`);
    if (c.hpAfter > 0) bar.push(`<rect x="${barX}" y="${barY}" width="${scale(c.hpAfter)}" height="${barH}" rx="${barH / 2}" fill="${owner}"/>`);
  }
  const possessive = c.teamName.endsWith("s") ? `${c.teamName}'` : `${c.teamName}'s`;
  const hpText = c.captured
    ? `${c.hpBefore} → 0 HP · now ${possessive} at ${c.hpAfter}/${c.maxHp}`
    : `${c.hpBefore} → ${c.hpAfter} / ${c.maxHp} HP`;
  bar.push(`<text x="${barX}" y="${barY - 12}" font-family="${FONT}" font-size="18" fill="#cfd3dc">${esc(clip(c.territory, 30))}</text>`);
  bar.push(`<text x="${barX + barW}" y="${barY - 12}" font-family="${FONT}" font-size="18" fill="#cfd3dc" text-anchor="end">${esc(hpText)}</text>`);

  // Outcome banner.
  const outcome = c.captured
    ? { text: "CAPTURED!", fill: "#f5d76e", ink: "#1a1405" }
    : heal
      ? { text: c.amount > 0 ? `HEALED +${c.amount}` : c.total === 0 ? "NO HEALING" : "ALREADY FULL", fill: "#4cd27a", ink: "#08210f" }
      : { text: `${c.hpAfter} HP LEFT`, fill: "#e24b4b", ink: "#ffffff" };
  const sub = c.captured
    ? `${c.defenderName ? `Taken from ${c.defenderName}` : "Unclaimed land taken"}`
    : heal
      ? c.total === 0 ? "Rolled 0 this time" : "Your land holds stronger"
      : c.total === 0 ? "Rolled 0: no damage" : `${c.defenderName ?? "Unclaimed"} holds on`;
  const banner = [
    `<g transform="translate(700 300)">`,
    `<rect x="0" y="0" width="220" height="74" rx="14" fill="${outcome.fill}"/>`,
    `<text x="110" y="34" font-family="${FONT}" font-size="${outcome.text.length > 11 ? 22 : 28}" font-weight="bold" fill="${outcome.ink}" text-anchor="middle">${esc(outcome.text)}</text>`,
    `<text x="110" y="58" font-family="${FONT}" font-size="13" fill="${outcome.ink}" opacity="0.8" text-anchor="middle">${esc(clip(sub, 28))}</text>`,
    `</g>`,
  ];

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#1a1f2b"/>
      <stop offset="1" stop-color="#0c0e13"/>
    </linearGradient>
    <radialGradient id="glow" cx="0.12" cy="0.2" r="0.7">
      <stop offset="0" stop-color="${accent}" stop-opacity="0.45"/>
      <stop offset="1" stop-color="${accent}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="dieFace" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#fffdf6"/>
      <stop offset="1" stop-color="#e9e2cf"/>
    </linearGradient>
    <pattern id="lost" width="12" height="12" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
      <rect width="12" height="12" fill="#7a1f1f"/>
      <rect width="6" height="12" fill="#b23131"/>
    </pattern>
  </defs>
  <rect width="${W}" height="${H}" rx="24" fill="url(#bg)"/>
  <rect width="${W}" height="${H}" rx="24" fill="url(#glow)"/>
  <rect x="0" y="0" width="10" height="${H}" fill="${accent}"/>
  ${god ? `<image href="${god}" x="52" y="34" width="84" height="84" preserveAspectRatio="xMidYMid meet"/>` : ""}
  <text x="${god ? 156 : 60}" y="72" font-family="${FONT}" font-size="34" font-weight="bold" fill="#ffffff">${esc(clip(c.teamName.toUpperCase(), 22))} ${verb}</text>
  <text x="${god ? 156 : 60}" y="108" font-family="${FONT}" font-size="22" fill="${accent}" font-weight="bold">${esc(clip(c.territory, 40))}</text>
  <text x="${god ? 156 : 60}" y="138" font-family="${FONT}" font-size="17" fill="#9aa3b5">${esc(clip(`${c.player} · ${c.task} · ${c.dice}`, 70))}</text>
  ${dice.join("\n  ")}
  ${total.join("\n  ")}
  ${bar.join("\n  ")}
  ${banner.join("\n  ")}
  <text x="${W - 24}" y="${H - 16}" font-family="${FONT}" font-size="12" fill="#5c6475" text-anchor="end">${esc(`NerdyKnights Risk${c.footer ? ` · ${c.footer}` : ""}`)}</text>
</svg>`;
}

export async function renderCard(c: CardInput, webDir?: string): Promise<Buffer> {
  return sharp(Buffer.from(cardSvg(c, webDir))).png().toBuffer();
}

// Unicode die faces for d6 rolls in the text version of the message.
// Dice that didn't count (keep highest/lowest) are struck through.
export function diceEmoji(rolls: number[], sides: number, dropped: number[] = []) {
  const face = (v: number) => (sides === 6 ? "⚀⚁⚂⚃⚄⚅"[v - 1]! : `\`${v}\``);
  return rolls.map((v, i) => (dropped.includes(i) ? `~~${face(v)}~~` : face(v))).join(" ");
}
