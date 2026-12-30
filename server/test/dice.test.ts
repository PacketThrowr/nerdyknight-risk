import { expect, test } from "vitest";
import { diceRange, formatDice, parseDice, roll, type DiceTerm } from "../src/game/dice.js";

// Terms, for expectations: a dice term and a number.
const d = (count: number, sides: number, sign: 1 | -1 = 1, keep?: { mode: "h" | "l"; n: number }): DiceTerm =>
  keep ? { kind: "dice", sign, count, sides, keep } : { kind: "dice", sign, count, sides };
const f = (value: number, sign: 1 | -1 = 1): DiceTerm => ({ kind: "flat", sign, value });
const terms = (...t: DiceTerm[]) => ({ terms: t });

test.each([
  ["1d6", terms(d(1, 6))],
  ["2d4+1", terms(d(2, 4), f(1))],
  [" 3D8 - 2 ", terms(d(3, 8), f(2, -1))],
  ["5", terms(f(5))],
])("parses %s", (input, expected) => {
  expect(parseDice(input)).toEqual(expected);
});

test.each(["", "d6", "1d0", "0d6", "21d6", "1d101", "1d6+", "1d6*2", "abc", "+1d6", "-1d6", "1d6++1", "1d6+-1", "1d4+1d4+1d4+1d4+1d4+1d4+1", "11d6+10d6", "0", "1d2-2", "1d6-6", "101", "1d6+101"])(
  "rejects %j",
  (input) => {
    expect(parseDice(input)).toBeNull();
  },
);

test("formats back to the canonical form", () => {
  expect(formatDice(parseDice(" 2D4 + 1")!)).toBe("2d4+1");
  expect(formatDice(parseDice("3d8-2")!)).toBe("3d8-2");
  expect(formatDice(parseDice("7")!)).toBe("7");
});

test("range is min..max", () => {
  expect(diceRange(parseDice("2d6+1")!)).toEqual({ min: 3, max: 13 });
  expect(diceRange(parseDice("4")!)).toEqual({ min: 4, max: 4 });
});

test("rolls stay in range and use the rng", () => {
  const d = parseDice("3d6+2")!;
  expect(roll(d, () => 0)).toEqual({ rolls: [1, 1, 1], dropped: [], total: 5 });
  expect(roll(d, () => 0.9999)).toEqual({ rolls: [6, 6, 6], dropped: [], total: 20 });
  for (let i = 0; i < 500; i++) {
    const { total } = roll(d);
    expect(total).toBeGreaterThanOrEqual(5);
    expect(total).toBeLessThanOrEqual(20);
  }
});

// ------------------------------------------------- keep highest / lowest

test.each([
  ["2d3kh1", terms(d(2, 3, 1, { mode: "h", n: 1 }))],
  ["2D20KL1", terms(d(2, 20, 1, { mode: "l", n: 1 }))],
  ["2d20kh", terms(d(2, 20, 1, { mode: "h", n: 1 }))], // kh alone keeps 1
  ["4d6kh3+2", terms(d(4, 6, 1, { mode: "h", n: 3 }), f(2))],
  [" 3d8 kl2 - 1 ", terms(d(3, 8, 1, { mode: "l", n: 2 }), f(1, -1))],
  ["2d6kh2", terms(d(2, 6))], // keeping them all is a plain roll
])("parses %s", (input, expected) => {
  expect(parseDice(input)).toEqual(expected);
});

test.each(["2d6kh3", "2d6kh0", "2d6kx1", "2d6k1", "2d6kh1kh1", "1d6+1kh1", "2d3kh1-3"])("rejects %j", (input) => {
  expect(parseDice(input)).toBeNull();
});

test("keep highest/lowest: canonical form and range", () => {
  expect(formatDice(parseDice("2D3 KH1")!)).toBe("2d3kh1");
  expect(formatDice(parseDice("4d6kh3+2")!)).toBe("4d6kh3+2");
  expect(formatDice(parseDice("2d20kl")!)).toBe("2d20kl1");
  expect(diceRange(parseDice("2d3kh1")!)).toEqual({ min: 1, max: 3 });
  expect(diceRange(parseDice("4d6kh3+2")!)).toEqual({ min: 5, max: 20 });
});

// An rng that returns these values in turn.
const seq = (...xs: number[]) => {
  let i = 0;
  return () => xs[i++ % xs.length]!;
};

test("keep highest keeps the best, keep lowest the worst; the rest are dropped", () => {
  // d3: 0 -> 1, 0.5 -> 2, 0.9 -> 3
  expect(roll(parseDice("2d3kh1")!, seq(0, 0.9))).toEqual({ rolls: [1, 3], dropped: [0], total: 3 });
  expect(roll(parseDice("2d3kl1")!, seq(0, 0.9))).toEqual({ rolls: [1, 3], dropped: [1], total: 1 });
  expect(roll(parseDice("4d6kh3+2")!, seq(0.5, 0, 0.99, 0.5))).toEqual({ rolls: [4, 1, 6, 4], dropped: [1], total: 16 });
  // Ties: the later die is dropped.
  expect(roll(parseDice("2d3kh1")!, seq(0.5, 0.5))).toEqual({ rolls: [2, 2], dropped: [1], total: 2 });
  // Without keep, nothing is dropped.
  expect(roll(parseDice("2d6")!, seq(0, 0))).toEqual({ rolls: [1, 1], dropped: [], total: 2 });
  // Advantage really is better on average.
  const avg = (expr: string) => {
    let sum = 0;
    for (let i = 0; i < 4000; i++) sum += roll(parseDice(expr)!).total;
    return sum / 4000;
  };
  expect(avg("2d20kh1")).toBeGreaterThan(avg("1d20") + 2);
  expect(avg("2d20kl1")).toBeLessThan(avg("1d20") - 2);
});

test("a roll can come out to 0 (never below): 1d3-2 deals 0, 0 or 1", () => {
  expect(parseDice("1d3-2")).toEqual(terms(d(1, 3), f(2, -1)));
  expect(formatDice(parseDice(" 1D3 - 2 ")!)).toBe("1d3-2");
  expect(diceRange(parseDice("1d3-2")!)).toEqual({ min: 0, max: 1 });
  const dice = parseDice("1d3-2")!;
  expect([0, 0.5, 0.9].map((x) => roll(dice, () => x))).toEqual([
    { rolls: [1], dropped: [], total: 0 }, // -1 counts as 0
    { rolls: [2], dropped: [], total: 0 },
    { rolls: [3], dropped: [], total: 1 },
  ]);
  expect(parseDice("2d3kh1-2")).toEqual(terms(d(2, 3, 1, { mode: "h", n: 1 }), f(2, -1)));
});

test("a number minus dice: 19-10d2", () => {
  const dice = parseDice("19-10d2")!;
  expect(dice).toEqual(terms(f(19), d(10, 2, -1)));
  expect(formatDice(parseDice(" 19 - 10D2 ")!)).toBe("19-10d2");
  expect(diceRange(dice)).toEqual({ min: 0, max: 9 });
  // All 1s: 19 - 10 = 9; all 2s: 19 - 20 is below 0, so 0.
  expect(roll(dice, () => 0)).toEqual({ rolls: Array(10).fill(1), dropped: [], total: 9 });
  expect(roll(dice, () => 0.99)).toEqual({ rolls: Array(10).fill(2), dropped: [], total: 0 });
  expect(roll(parseDice("20-10d2")!, () => 0.5).total).toBe(0);
  expect(roll(parseDice("10-2d6kh1")!, () => 0.99)).toEqual({ rolls: [6, 6], dropped: [1], total: 4 });
  expect(formatDice(parseDice("10-2d6kh1")!)).toBe("10-2d6kh1");
  // It must be able to do at least 1.
  expect(parseDice("10-10d2")).toBeNull();
  expect(parseDice("101-1d2")).toBeNull();
  expect(formatDice(parseDice("19-10d2+1")!)).toBe("19-10d2+1");
});

test("one-sided dice: 1d1 always rolls 1", () => {
  expect(parseDice("1d1")).toEqual(terms(d(1, 1)));
  expect(formatDice(parseDice("1D1")!)).toBe("1d1");
  expect(diceRange(parseDice("3d1+2")!)).toEqual({ min: 5, max: 5 });
  expect(roll(parseDice("1d1")!, () => 0.99)).toEqual({ rolls: [1], dropped: [], total: 1 });
  expect(roll(parseDice("5-3d1")!, () => 0.5).total).toBe(2);
  expect(parseDice("1d1-1")).toBeNull();
});

test("several terms: 1d8+1d4-1", () => {
  const dice = parseDice(" 1D8 + 1d4 - 1 ")!;
  expect(dice).toEqual(terms(d(1, 8), d(1, 4), f(1, -1)));
  expect(formatDice(dice)).toBe("1d8+1d4-1");
  expect(diceRange(dice)).toEqual({ min: 1, max: 11 });
  // Dice roll in the order written: the d8 first, then the d4.
  expect(roll(dice, seq(0.99, 0))).toEqual({ rolls: [8, 1], dropped: [], total: 8 });
  expect(roll(dice, () => 0)).toEqual({ rolls: [1, 1], dropped: [], total: 1 });
  for (let i = 0; i < 500; i++) {
    const { total } = roll(dice);
    expect(total).toBeGreaterThanOrEqual(1);
    expect(total).toBeLessThanOrEqual(11);
  }
  // Mixed signs, constants anywhere, keep on any term; dropped indexes count across terms.
  expect(formatDice(parseDice("2+1d6-1d4+3")!)).toBe("2+1d6-1d4+3");
  expect(diceRange(parseDice("2+1d6-1d4+3")!)).toEqual({ min: 2, max: 10 });
  const adv = parseDice("1d4+2d20kh1")!;
  expect(roll(adv, seq(0.5, 0.1, 0.9))).toEqual({ rolls: [3, 3, 19], dropped: [1], total: 22 });
  expect(diceRange(parseDice("1d6-1d6")!)).toEqual({ min: 0, max: 5 });
  // 20 dice in all is the limit; 6 terms too.
  expect(parseDice("10d6+10d4")).not.toBeNull();
  expect(parseDice("1d4+1d4+1d4+1d4+1d4+1")).not.toBeNull();
  // Best roll at least 1.
  expect(parseDice("1d4-1d4-3")).toBeNull();
});
