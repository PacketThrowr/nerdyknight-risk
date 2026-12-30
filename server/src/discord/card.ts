import sharp from "sharp";
import { parseDice } from "../game/dice.js";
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
  dice: string; // "2d6+1", "1d8+1d4-1": drawn as written, each die as it landed
  rolls: number[];
  // Indexes of dice that didn't count (keep highest/lowest): drawn faded and crossed out.
  dropped?: number[];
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

  // The roll as written: numbers, + and −, and each die as it landed. Sized
  // to fit beside the total; with many dice (past 46px), two rows.
  const parsed = parseDice(c.dice) ?? { terms: [{ kind: "flat" as const, sign: 1 as const, value: c.total }] };
  type Tok = { kind: "die"; i: number; sides: number; plus: boolean } | { kind: "text"; text: string; op: boolean };
  const toks: Tok[] = [];
  let di = 0;
  parsed.terms.forEach((t, ti) => {
    if (ti > 0 || t.sign < 0) toks.push({ kind: "text", text: t.sign < 0 ? "−" : "+", op: true });
    if (t.kind === "flat") toks.push({ kind: "text", text: String(t.value), op: false });
    else for (let k = 0; k < t.count; k++) toks.push({ kind: "die", i: di++, sides: t.sides, plus: t.sign > 0 });
  });
  const diceCount = toks.filter((t) => t.kind === "die").length;
  const fsFor = (size: number) => (diceCount ? Math.max(28, Math.min(46, size * 0.5)) : 54);
  const gapFor = (size: number) => Math.min(16, Math.max(4, size * 0.19));
  const tokW = (t: Tok, size: number) => (t.kind === "die" ? size + gapFor(size) : t.text.length * fsFor(size) * 0.62 + (t.op ? 18 : 12));
  const ROW_W = 570;
  // Rows filled up to `limit` wide; an operator never ends a row.
  const wrap = (size: number, limit: number) => {
    const rows: Tok[][] = [[]];
    let w = 0;
    toks.forEach((t, k) => {
      const tw = tokW(t, size) + (t.kind === "text" && t.op && toks[k + 1] ? tokW(toks[k + 1]!, size) : 0);
      if (w + tw > limit && rows.at(-1)!.length) rows.push([]), (w = 0);
      rows.at(-1)!.push(t);
      w += tokW(t, size);
    });
    return rows;
  };
  const widest = (rows: Tok[][], size: number) => Math.max(...rows.map((r) => r.reduce((a, t) => a + tokW(t, size), 0)));
  // One row while the dice stay readable (34px+); else two even rows.
  let size = 92;
  let rows = wrap(size, ROW_W);
  const fits = (n: number, sz: number) => {
    const total = toks.reduce((a, t) => a + tokW(t, sz), 0);
    const r = n === 1 ? wrap(sz, Infinity) : wrap(sz, total / 2 + sz);
    return r.length <= n && widest(r, sz) <= ROW_W ? r : null;
  };
  found: {
    for (let sz = 92; sz >= 34; sz -= 2) {
      const r = fits(1, sz);
      if (r) ((size = sz), (rows = r));
      if (r) break found;
    }
    for (let sz = 46; sz >= 16; sz -= 2) {
      const r = fits(2, sz);
      if (r) ((size = sz), (rows = r));
      if (r) break found;
    }
  }
  const gap = gapFor(size);
  const fs = fsFor(size);
  const rowH = diceCount ? size : 64;
  const height = rows.length * rowH + (rows.length - 1) * gap;
  const diceY = 170;
  const dropped = new Set(c.dropped ?? []);
  const dice: string[] = [];
  let x = 60;
  let right = 60;
  rows.forEach((row, r) => {
    x = 60;
    const y = diceY + r * (rowH + gap);
    for (const t of row) {
      if (t.kind === "die") {
        const v = c.rolls[t.i] ?? 0;
        // A natural max on a die that adds (not on one-sided dice, or a lone die).
        const best = t.plus && !dropped.has(t.i) && diceCount > 1 && v === t.sides && t.sides > 1;
        dice.push(die(x, y, size, v, t.sides, accent, best, dropped.has(t.i)));
      } else {
        const tx = x + (t.op ? 4 : 0);
        dice.push(`<text x="${tx}" y="${y + rowH / 2 + fs * 0.36}" font-family="${FONT}" font-size="${fs}" font-weight="bold" fill="${diceCount ? "#cfd3dc" : "#f1f3f7"}">${esc(t.text)}</text>`);
      }
      x += tokW(t, size);
    }
    right = Math.max(right, x);
  });
  x = right;
  // Keep highest/lowest: say what counted, under the dice.
  const keeps = parsed.terms.filter((t) => t.kind === "dice" && t.keep);
  if (keeps.length && dropped.size) {
    const k = keeps[0]!;
    const what =
      keeps.length > 1 || k.kind !== "dice" || !k.keep
        ? "Struck-out dice don't count"
        : `${k.keep.mode === "h" ? "Highest" : "Lowest"} ${k.keep.n === 1 ? "die" : `${k.keep.n} dice`} kept${k.keep.n === 1 ? (k.keep.mode === "h" ? " · advantage" : " · disadvantage") : ""}`;
    dice.push(`<text x="60" y="${diceY + height + 24}" font-family="${FONT}" font-size="15" fill="#9aa1b2">${esc(what)}</text>`);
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
export function diceEmoji(rolls: number[], sides: number, dropped: number[] = [], offset = 0) {
  const face = (v: number) => (sides === 6 ? "⚀⚁⚂⚃⚄⚅"[v - 1]! : `\`${v}\``);
  return rolls.map((v, i) => (dropped.includes(i + offset) ? `~~${face(v)}~~` : face(v))).join(" ");
}

// The roll as text, as written: "⚃ ⚁ + `3` − 1".
export function rollText(dice: string, rolls: number[], dropped: number[] = []) {
  const parsed = parseDice(dice);
  if (!parsed) return rolls.join(" ");
  let at = 0;
  return parsed.terms
    .map((t, i) => {
      const op = i > 0 || t.sign < 0 ? `${t.sign < 0 ? "−" : "+"} ` : "";
      if (t.kind === "flat") return `${op}${t.value}`;
      const mine = rolls.slice(at, at + t.count);
      const text = diceEmoji(mine, t.sides, dropped, at);
      at += t.count;
      return `${op}${text}`;
    })
    .join(" ");
}
