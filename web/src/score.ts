import type { Board, Team } from "./api";

// Points as shown: ??? when hidden from players; admins still see them, locked.
export function pointsText(board: Board, t: Team) {
  if (t.points === null) return "???";
  return board.game.pointsHidden ? `🔒 ${t.points}` : String(t.points);
}

// Ranking: by points, unless they're hidden (then by regions held, so the
// order gives nothing away).
export function rankTeams(board: Board) {
  const hidden = board.game.pointsHidden;
  return [...board.teams].sort((a, b) => (hidden ? b.held - a.held || a.name.localeCompare(b.name) : (b.points ?? 0) - (a.points ?? 0) || b.held - a.held));
}

// "2d 4h", "3h 12m", "8m": time until a moment.
export function timeLeft(iso: string, now = Date.now()) {
  const ms = new Date(iso).getTime() - now;
  if (ms <= 0) return null;
  const m = Math.floor(ms / 60_000);
  const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60), mm = m % 60;
  return d ? `${d}d ${h}h` : h ? `${h}h ${mm}m` : `${Math.max(1, mm)}m`;
}

// The event's state for the scoreboard: "Starts in…", "Ends in…", "Ended".
export function eventLabel(board: Board, now = Date.now()) {
  const { startAt, endAt } = board.game;
  if (startAt && new Date(startAt).getTime() > now) return `Starts in ${timeLeft(startAt, now)}`;
  if (endAt) return new Date(endAt).getTime() > now ? `Ends in ${timeLeft(endAt, now)}` : "Event over";
  return null;
}
