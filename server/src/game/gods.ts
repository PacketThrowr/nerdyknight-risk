// The gods a team can be aligned with, and the colour each suggests.
// Symbols (web/public/gods/<id>.png) are from the OSRS Wiki's Gods page; © Jagex.
export const GODS = {
  guthix: { name: "Guthix", color: "#3e9b4f" },
  saradomin: { name: "Saradomin", color: "#2f6fd6" },
  zamorak: { name: "Zamorak", color: "#c62828" },
  armadyl: { name: "Armadyl", color: "#e0b83a" },
  bandos: { name: "Bandos", color: "#8d6e3f" },
  zaros: { name: "Zaros", color: "#7b3fa6" },
  seren: { name: "Seren", color: "#5ec8d8" },
} as const;

export type God = keyof typeof GODS;
export const GOD_IDS = Object.keys(GODS) as [God, ...God[]];
