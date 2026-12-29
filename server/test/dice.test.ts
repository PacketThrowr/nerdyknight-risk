import { expect, test } from "vitest";
import { diceRange, formatDice, parseDice, roll } from "../src/game/dice.js";

test.each([
  ["1d6", { count: 1, sides: 6, modifier: 0 }],
  ["2d4+1", { count: 2, sides: 4, modifier: 1 }],
  [" 3D8 - 2 ", { count: 3, sides: 8, modifier: -2 }],
  ["5", { count: 0, sides: 0, modifier: 5 }],
])("parses %s", (input, expected) => {
  expect(parseDice(input)).toEqual(expected);
});

test.each(["", "d6", "1d1", "0d6", "21d6", "1d101", "1d6+", "1d6*2", "abc", "0", "1d6-1", "101", "1d6+101"])(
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
  expect(roll(d, () => 0)).toEqual({ rolls: [1, 1, 1], total: 5 });
  expect(roll(d, () => 0.9999)).toEqual({ rolls: [6, 6, 6], total: 20 });
  for (let i = 0; i < 500; i++) {
    const { total } = roll(d);
    expect(total).toBeGreaterThanOrEqual(5);
    expect(total).toBeLessThanOrEqual(20);
  }
});
