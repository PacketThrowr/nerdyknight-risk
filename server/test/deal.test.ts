import { expect, test } from "vitest";
import { dealRegions, DealError, largestGroup } from "../src/game/deal.js";

// A seeded rng, so failures can be replayed.
function seeded(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

// A w×h grid of regions, each linked to its right and lower neighbours.
function grid(w: number, h: number) {
  const ids: string[] = [];
  const links: [string, string][] = [];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      ids.push(`${x},${y}`);
      if (x + 1 < w) links.push([`${x},${y}`, `${x + 1},${y}`]);
      if (y + 1 < h) links.push([`${x},${y}`, `${x},${y + 1}`]);
    }
  return { ids, links };
}

test("every region is dealt, counts are even, and every team has its touching group", () => {
  for (let seed = 1; seed <= 200; seed++) {
    const rng = seeded(seed);
    const { ids, links } = grid(4 + (seed % 4), 3 + (seed % 3));
    const teams = Array.from({ length: 2 + (seed % 4) }, (_, i) => `team${i}`);
    const minConnected = 1 + (seed % 3);
    const dealt = dealRegions({ regionIds: ids, links, teamIds: teams, minConnected, rng });
    const all = [...dealt.values()].flat();
    expect(all.sort()).toEqual([...ids].sort()); // each region exactly once
    const counts = [...dealt.values()].map((l) => l.length);
    expect(Math.max(...counts) - Math.min(...counts)).toBeLessThanOrEqual(1);
    for (const list of dealt.values()) expect(largestGroup(list, links)).toBeGreaterThanOrEqual(minConnected);
  }
});

test("it's random: different seeds deal differently", () => {
  const { ids, links } = grid(5, 4);
  const deal = (seed: number) => JSON.stringify([...dealRegions({ regionIds: ids, links, teamIds: ["a", "b"], minConnected: 3, rng: seeded(seed) }).entries()]);
  expect(new Set([1, 2, 3, 4, 5].map(deal)).size).toBeGreaterThan(1);
});

test("impossible deals say why", () => {
  const { ids, links } = grid(3, 2); // 6 regions
  expect(() => dealRegions({ regionIds: ids, links, teamIds: ["a", "b", "c"], minConnected: 3 })).toThrow(/needs 9 regions; the map has 6/);
  // Enough regions, but no links: nobody can have 2 touching.
  expect(() => dealRegions({ regionIds: ids, links: [], teamIds: ["a", "b"], minConnected: 2, attempts: 20 })).toThrow(/regions that touch each other/);
  expect(() => dealRegions({ regionIds: ids, links, teamIds: [], minConnected: 1 })).toThrow(DealError);
  expect(() => dealRegions({ regionIds: [], links: [], teamIds: ["a"], minConnected: 1 })).toThrow(/no regions/);
  // No links but a minimum of 1: fine.
  expect([...dealRegions({ regionIds: ids, links: [], teamIds: ["a", "b"], minConnected: 1 }).values()].map((l) => l.length)).toEqual([3, 3]);
});

test("largestGroup counts only the team's own touching regions", () => {
  const links: [string, string][] = [["a", "b"], ["b", "c"], ["d", "e"]];
  expect(largestGroup(["a", "b", "c", "e"], links)).toBe(3);
  expect(largestGroup(["a", "c", "e"], links)).toBe(1);
  expect(largestGroup([], links)).toBe(0);
});
