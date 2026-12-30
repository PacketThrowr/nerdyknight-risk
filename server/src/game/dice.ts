// Damage expressions for tasks: dice and numbers added or taken away, in any
// order: "1d6", "2d4+1", "19-10d2", "1d8+1d4-1", "7".
// A dice term is "NdS", or keep-highest / keep-lowest: "NdSkhK" rolls N dice
// and keeps the K highest ("2d20kh1": advantage), "NdSklK" the K lowest
// ("2d20kl1": disadvantage); "kh"/"kl" alone keep 1.
// Limits: at most 6 terms and 20 dice in all; N 1-20, S 1-100, K 1-N,
// numbers 0-100. Whitespace and case are ignored.
// A roll can come out to 0 (that drop did nothing this time; below 0 counts
// as 0), but its best roll must be at least 1.
export type DiceTerm =
  | { kind: "dice"; sign: 1 | -1; count: number; sides: number; keep?: { mode: "h" | "l"; n: number } }
  | { kind: "flat"; sign: 1 | -1; value: number };

export interface Dice {
  terms: DiceTerm[];
}

export const MAX_TERMS = 6;
export const MAX_DICE = 20;

const TERM = /^(?:(\d+)d(\d+)(?:k([hl])(\d+)?)?|(\d+))$/i;

export function parseDice(input: string): Dice | null {
  const text = input.replace(/\s+/g, "").toLowerCase();
  if (!text || !/^[0-9dkhl+-]+$/.test(text) || /^[+-]|[+-]$|[+-]{2}/.test(text)) return null;
  const parts = text.split(/(?=[+-])/);
  if (parts.length > MAX_TERMS) return null;
  const terms: DiceTerm[] = [];
  for (const part of parts) {
    const sign: 1 | -1 = part.startsWith("-") ? -1 : 1;
    const m = TERM.exec(part.replace(/^[+-]/, ""));
    if (!m) return null;
    if (m[5] !== undefined) {
      const value = Number(m[5]);
      if (value > 100) return null;
      terms.push({ kind: "flat", sign, value });
      continue;
    }
    const count = Number(m[1]);
    const sides = Number(m[2]);
    if (count < 1 || count > MAX_DICE || sides < 1 || sides > 100) return null;
    const term: DiceTerm = { kind: "dice", sign, count, sides };
    if (m[3]) {
      const n = m[4] === undefined ? 1 : Number(m[4]);
      if (n < 1 || n > count) return null;
      // Keeping all of them is just rolling them.
      if (n < count) term.keep = { mode: m[3] as "h" | "l", n };
    }
    terms.push(term);
  }
  if (terms.reduce((a, t) => a + (t.kind === "dice" ? t.count : 0), 0) > MAX_DICE) return null;
  const dice = { terms };
  // It must be able to do something: its best roll at least 1.
  return diceRange(dice).max >= 1 ? dice : null;
}

export function formatDice(d: Dice): string {
  return d.terms
    .map((t, i) => {
      const body = t.kind === "flat" ? String(t.value) : `${t.count}d${t.sides}${t.keep ? `k${t.keep.mode}${t.keep.n}` : ""}`;
      return t.sign < 0 ? `-${body}` : i === 0 ? body : `+${body}`;
    })
    .join("");
}

// Lowest and highest totals (the lowest never below 0).
export function diceRange(d: Dice): { min: number; max: number } {
  let lo = 0, hi = 0;
  for (const t of d.terms) {
    const [a, b] = t.kind === "flat" ? [t.value, t.value] : [t.keep?.n ?? t.count, (t.keep?.n ?? t.count) * t.sides];
    if (t.sign > 0) (lo += a), (hi += b);
    else (lo -= b), (hi -= a);
  }
  return { min: Math.max(0, lo), max: hi };
}

// All the dice in rolling order, as [term index, sides] per die.
export function diceOf(d: Dice): { term: number; sides: number }[] {
  return d.terms.flatMap((t, term) => (t.kind === "dice" ? Array.from({ length: t.count }, () => ({ term, sides: t.sides })) : []));
}

// rng() returns [0, 1). Injected so tests (and replays) are deterministic.
// `rolls`: every die, in order; `dropped`: indexes (into rolls) of the dice
// that didn't count (keep highest/lowest); on ties the later dice are dropped.
export function roll(d: Dice, rng: () => number = Math.random): { rolls: number[]; dropped: number[]; total: number } {
  const rolls: number[] = [];
  const dropped: number[] = [];
  let sum = 0;
  for (const t of d.terms) {
    if (t.kind === "flat") {
      sum += t.sign * t.value;
      continue;
    }
    const start = rolls.length;
    const mine = Array.from({ length: t.count }, () => 1 + Math.floor(rng() * t.sides));
    rolls.push(...mine);
    let out: number[] = [];
    if (t.keep) {
      const order = mine.map((v, i) => ({ v, i })).sort((a, b) => (t.keep!.mode === "h" ? b.v - a.v : a.v - b.v) || a.i - b.i);
      out = order.slice(t.keep.n).map((x) => x.i);
      dropped.push(...out.map((i) => start + i).sort((a, b) => a - b));
    }
    sum += t.sign * mine.reduce((a, v, i) => (out.includes(i) ? a : a + v), 0);
  }
  return { rolls, dropped, total: Math.max(0, sum) };
}
