// Damage expressions for tasks: "NdS", "NdS+M", "NdS-M" or a flat "M".
// N 1-20 dice, S 2-100 sides, M 0-100. Whitespace is ignored.
export interface Dice {
  count: number;
  sides: number;
  modifier: number;
}

const RE = /^(?:(\d+)d(\d+)(?:([+-])(\d+))?|(\d+))$/i;

export function parseDice(input: string): Dice | null {
  const m = RE.exec(input.replace(/\s+/g, ""));
  if (!m) return null;
  if (m[5] !== undefined) {
    const flat = Number(m[5]);
    return flat >= 1 && flat <= 100 ? { count: 0, sides: 0, modifier: flat } : null;
  }
  const count = Number(m[1]);
  const sides = Number(m[2]);
  const mod = m[4] === undefined ? 0 : Number(m[4]) * (m[3] === "-" ? -1 : 1);
  if (count < 1 || count > 20 || sides < 2 || sides > 100 || Math.abs(mod) > 100) return null;
  // A roll must always deal at least 1 damage.
  if (count + mod < 1) return null;
  return { count, sides, modifier: mod };
}

export function formatDice(d: Dice): string {
  if (d.count === 0) return String(d.modifier);
  const mod = d.modifier === 0 ? "" : d.modifier > 0 ? `+${d.modifier}` : String(d.modifier);
  return `${d.count}d${d.sides}${mod}`;
}

export function diceRange(d: Dice): { min: number; max: number } {
  return { min: d.count + d.modifier, max: d.count * d.sides + d.modifier };
}

// rng() returns [0, 1). Injected so tests (and replays) are deterministic.
export function roll(d: Dice, rng: () => number = Math.random): { rolls: number[]; total: number } {
  const rolls = Array.from({ length: d.count }, () => 1 + Math.floor(rng() * d.sides));
  return { rolls, total: Math.max(1, rolls.reduce((a, b) => a + b, 0) + d.modifier) };
}
