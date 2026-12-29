// Damage expressions for tasks: "NdS", "NdS+M", "NdS-M" or a flat "M", and
// keep-highest / keep-lowest: "NdSkhK" rolls N dice and keeps the K highest
// ("2d20kh1": advantage), "NdSklK" the K lowest ("2d20kl1": disadvantage);
// "kh"/"kl" alone keep 1. N 1-20 dice, S 2-100 sides, M 0-100, K 1-N.
// A number minus dice, "M-NdS" ("19-10d2": 19 less ten d2s), also works.
// Whitespace and case are ignored. A roll can come out to 0 (that drop did
// nothing this time; below 0 counts as 0), but its best roll must be at least 1.
export interface Dice {
  count: number;
  sides: number;
  modifier: number;
  // Keep only the highest or lowest few of the dice rolled.
  keep?: { mode: "h" | "l"; n: number };
  // "M-NdS": the dice are taken off the modifier instead of added to it.
  subtract?: true;
}

const RE = /^(?:(\d+)d(\d+)(?:k([hl])(\d+)?)?(?:([+-])(\d+))?|(\d+))$/i;
const SUB = /^(\d+)-(\d+d\d+(?:k[hl]\d*)?)$/i;

export function parseDice(input: string): Dice | null {
  const text = input.replace(/\s+/g, "");
  const sub = SUB.exec(text);
  if (sub) {
    const base = Number(sub[1]);
    const d = parseDice(sub[2]!);
    if (!d || base > 100) return null;
    const out: Dice = { ...d, modifier: base, subtract: true };
    // Its best roll (the lowest dice) must still do at least 1.
    return diceRange(out).max >= 1 ? out : null;
  }
  const m = RE.exec(text);
  if (!m) return null;
  if (m[7] !== undefined) {
    const flat = Number(m[7]);
    return flat >= 1 && flat <= 100 ? { count: 0, sides: 0, modifier: flat } : null;
  }
  const count = Number(m[1]);
  const sides = Number(m[2]);
  const mod = m[6] === undefined ? 0 : Number(m[6]) * (m[5] === "-" ? -1 : 1);
  if (count < 1 || count > 20 || sides < 2 || sides > 100 || Math.abs(mod) > 100) return null;
  let keep: Dice["keep"];
  if (m[3]) {
    const n = m[4] === undefined ? 1 : Number(m[4]);
    if (n < 1 || n > count) return null;
    // Keeping all of them is just rolling them.
    if (n < count) keep = { mode: m[3].toLowerCase() as "h" | "l", n };
  }
  // It must be able to do something: its best roll at least 1.
  if ((keep?.n ?? count) * sides + mod < 1) return null;
  return keep ? { count, sides, modifier: mod, keep } : { count, sides, modifier: mod };
}

export function formatDice(d: Dice): string {
  if (d.count === 0) return String(d.modifier);
  if (d.subtract) return `${d.modifier}-${formatDice({ ...d, modifier: 0, subtract: undefined })}`;
  const mod = d.modifier === 0 ? "" : d.modifier > 0 ? `+${d.modifier}` : String(d.modifier);
  const keep = d.keep ? `k${d.keep.mode}${d.keep.n}` : "";
  return `${d.count}d${d.sides}${keep}${mod}`;
}

export function diceRange(d: Dice): { min: number; max: number } {
  const counted = d.keep?.n ?? d.count;
  if (d.subtract) return { min: Math.max(0, d.modifier - counted * d.sides), max: d.modifier - counted };
  return { min: Math.max(0, counted + d.modifier), max: counted * d.sides + d.modifier };
}

// rng() returns [0, 1). Injected so tests (and replays) are deterministic.
// `dropped`: indexes of the dice that didn't count (keep-highest/lowest);
// on ties the later dice are dropped.
export function roll(d: Dice, rng: () => number = Math.random): { rolls: number[]; dropped: number[]; total: number } {
  const rolls = Array.from({ length: d.count }, () => 1 + Math.floor(rng() * d.sides));
  let dropped: number[] = [];
  if (d.keep) {
    const order = rolls.map((v, i) => ({ v, i })).sort((a, b) => (d.keep!.mode === "h" ? b.v - a.v : a.v - b.v) || a.i - b.i);
    dropped = order
      .slice(d.keep.n)
      .map((x) => x.i)
      .sort((a, b) => a - b);
  }
  const kept = rolls.filter((_, i) => !dropped.includes(i));
  const sum = kept.reduce((a, b) => a + b, 0);
  return { rolls, dropped, total: Math.max(0, d.subtract ? d.modifier - sum : sum + d.modifier) };
}
