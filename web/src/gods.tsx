// The gods a team can be aligned with. Symbols from the OSRS Wiki's Gods page (© Jagex).
export type God = "guthix" | "saradomin" | "zamorak" | "armadyl" | "bandos" | "zaros" | "seren";

export const GODS: { id: God; name: string; color: string }[] = [
  { id: "guthix", name: "Guthix", color: "#3e9b4f" },
  { id: "saradomin", name: "Saradomin", color: "#2f6fd6" },
  { id: "zamorak", name: "Zamorak", color: "#c62828" },
  { id: "armadyl", name: "Armadyl", color: "#e0b83a" },
  { id: "bandos", name: "Bandos", color: "#8d6e3f" },
  { id: "zaros", name: "Zaros", color: "#7b3fa6" },
  { id: "seren", name: "Seren", color: "#5ec8d8" },
];

export const godImage = (god: string | null | undefined) => (god ? `/gods/${god}.png` : null);
export const godName = (god: string | null | undefined) => GODS.find((g) => g.id === god)?.name ?? "";

export function GodIcon({ god, size = 20 }: { god: string | null | undefined; size?: number }) {
  const src = godImage(god);
  return src ? <img className="god-icon" src={src} alt={godName(god)} title={godName(god)} style={{ width: size, height: size }} /> : null;
}
