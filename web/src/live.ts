import { useEffect, useRef } from "react";
import type { GameEvent } from "./api";

// Live updates from /api/stream (Server-Sent Events). The browser reconnects
// by itself; onBoard is also called after a reconnect, to catch up.
export function useLive(handlers: { onBoard?: () => void; onEvent?: (e: GameEvent) => void }) {
  const ref = useRef(handlers);
  ref.current = handlers;
  useEffect(() => {
    const es = new EventSource("/api/stream");
    let opened = false;
    es.onopen = () => {
      if (opened) ref.current.onBoard?.();
      opened = true;
    };
    es.addEventListener("board", () => ref.current.onBoard?.());
    es.addEventListener("event", (m) => ref.current.onEvent?.(JSON.parse((m as MessageEvent).data)));
    return () => es.close();
  }, []);
}

// One line of the feed, in words.
// "4+2" for the dice that counted, "(dropped 1)" for keep-highest/lowest.
function rollsText(d: Record<string, unknown>) {
  const rolls = Array.isArray(d.rolls) ? (d.rolls as number[]) : [];
  if (!rolls.length) return "";
  const dropped = Array.isArray(d.dropped) ? (d.dropped as number[]) : [];
  const kept = rolls.filter((_, i) => !dropped.includes(i));
  const gone = rolls.filter((_, i) => dropped.includes(i));
  return `: ${kept.join("+")}${gone.length ? `, dropped ${gone.join(", ")}` : ""}`;
}

export function describeEvent(e: GameEvent): string {
  const d = e.data as Record<string, string | number | null | number[]>;
  switch (e.type) {
    case "submitted":
      return `${d.player} (${d.team}) claims ${d.task} against ${d.territory}, waiting for staff`;
    case "attack":
      return `${d.team} hits ${d.territory} for ${d.dealt} (${d.dice}${rollsText(d)}) — ${d.hpAfter} HP left · ${d.player}'s ${d.task}`;
    case "capture":
      return `${d.team} captured ${d.territory}${d.from ? ` from ${d.from}` : ""}!`;
    case "heal":
      return `${d.team} healed ${d.territory} +${d.healed} (${d.dice}${rollsText(d)}) — ${d.hpAfter}/${d.maxHp} HP · ${d.player}'s ${d.task}`;
    case "rejected":
      return d.undone ? `${d.player}'s ${d.task} roll was undone by staff: ${d.reason}` : `${d.player}'s ${d.task} claim was denied: ${d.reason}`;
    case "regen":
      return `${d.territories} held territories regenerated ${d.hp} HP`;
    case "dealt":
      return `The ${d.regions} regions were dealt out to ${d.teams} teams`;
    case "game_started":
      return "The game is running";
    case "game_paused":
      return "The game is paused";
    case "admin_owner":
      return d.team ? `${d.territory} was given to ${d.team} by an admin` : `${d.territory} was made unclaimed by an admin`;
    case "admin_hp":
      return `${d.territory}'s HP was set from ${d.from} to ${d.to} by an admin`;
    default:
      return e.type;
  }
}

export function timeAgo(iso: string): string {
  const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
