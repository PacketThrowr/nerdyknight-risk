export interface TeamRef {
  id: string;
  name: string;
  color: string;
}

export interface Me {
  id: string;
  discordId: string;
  name: string;
  avatar: string | null;
  isAdmin: boolean;
}

export type Point = [number, number];

export interface BoardMap {
  id: string;
  name: string;
  width: number;
  height: number;
  maxZoom: number;
  status: string;
  tileUrl: string;
  blankTileUrl: string;
  previewUrl: string;
  credit: string | null;
}

export interface Region {
  id: string;
  name: string;
  color: string;
}

export interface Territory {
  id: string;
  name: string;
  regionId: string | null;
  polygon: Point[];
  baseHp: number;
  maxHp: number;
  currentHp: number;
  ownerTeamId: string | null;
  discordChannelId: string | null;
}

export interface Team {
  id: string;
  name: string;
  color: string;
  god: string;
  members: number;
  // null when an admin has hidden points (the site shows ???).
  points: number | null;
  held: number;
}

export interface Board {
  map: BoardMap | null;
  regions: Region[];
  territories: Territory[];
  links: [string, string][];
  teams: Team[];
  game: { running: boolean; startAt: string | null; endAt: string | null; pointsHidden: boolean };
  discordGuildId: string | null;
}

export interface MapRecord {
  id: string;
  name: string;
  width: number;
  height: number;
  maxZoom: number;
  status: "processing" | "ready" | "failed";
  error: string | null;
  isActive: boolean;
  createdAt: string;
}

export interface AdminUser {
  id: string;
  name: string;
  username: string;
  avatar: string | null;
  isAdmin: boolean;
  teamId: string | null;
}

export interface Task {
  id: string;
  name: string;
  groupId: string | null;
  damage: string;
  notes: string | null;
  isActive: boolean;
}

export interface GameEvent {
  id: number;
  type: string;
  teamId: string | null;
  territoryId: string | null;
  data: Record<string, unknown>;
  createdAt: string;
}

export interface SubmissionResult {
  dice: string;
  rolls: number[];
  // Indexes of dice that didn't count (keep highest/lowest).
  dropped?: number[];
  total: number;
  territoryId: string;
  kind: "attack" | "heal";
  amount: number;
  hpBefore: number;
  hpAfter: number;
  captured: boolean;
  previousOwnerTeamId: string | null;
}

export interface PublicTask {
  id: string;
  name: string;
  damage: string;
  notes: string | null;
  group: { id: string; name: string; notes: string | null } | null;
  // The map regions (territories) the item counts in, through its group; none: any region.
  territories: { id: string; name: string }[];
}

export interface TaskGroup {
  id: string;
  name: string;
  notes: string | null;
  // The regions its items count in; none: any region.
  territories: { id: string; name: string }[];
}

export interface AdminTeam {
  id: string;
  name: string;
  color: string;
  god: string;
  discordChannelId: string | null;
  discordVoiceChannelId: string | null;
  discordRoleId: string | null;
  discordDirty: boolean;
  discordError?: string | null;
}

export interface DiscordPending {
  teams: { id: string; name: string; isNew: boolean }[];
  regions: { id: string; name: string; isNew: boolean }[];
  regionsDirty: boolean;
  lastPushAt: string | null;
}

export interface DiscordStatus {
  tokenSet: boolean;
  publicKeySet: boolean;
  guildId: string | null;
  interactionsUrl: string;
  inviteUrl: string;
  bot: { id: string; username: string } | null;
  guild: { id: string; name: string } | null;
  channels: { id: string; name: string; category: string | null }[];
  roles: { id: string; name: string; color: string | null }[];
  voiceChannels?: { id: string; name: string }[];
  error: string | null;
}

export interface AdminSubmission {
  id: string;
  status: "applied" | "confirmed" | "rejected" | "pending" | "approved";
  source: string;
  note: string | null;
  createdAt: string;
  reviewedAt: string | null;
  rejectReason: string | null;
  revertNote: string | null;
  result: SubmissionResult | null;
  player: { id: string; name: string; username: string; avatar: string | null; discordId: string };
  team: TeamRef & { god: string };
  task: { id: string; name: string; damage: string; groupId: string | null };
  territory: { id: string; name: string; currentHp: number; maxHp: number; ownerTeamId: string | null } | null;
  reviewerName: string | null;
  screenshotUrl: string | null;
  threadUrl: string | null;
}

export interface GameSettings {
  running: boolean;
  regen: { enabled: boolean; amount: number; everyMinutes: number };
  points: { perCapture: number; perDamage: number; perTerritoryPerHour: number };
  capture: { hpAfterCapture: "half" | "base" | "max" };
  setup: { minConnected: number };
  display: { hidePoints: boolean };
  event: { startAt: string | null; endAt: string | null };
  notify: { teamIds: string[]; start: boolean; h48: boolean; h24: boolean; end: boolean };
  discord: {
    announceChannelId: string | null;
    reviewChannelId: string | null;
    teamCategoryId: string | null;
    staffRoleId: string | null;
    regionCategoryId: string | null;
  };
}

export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function request<T>(method: string, url: string, body?: unknown): Promise<T> {
  const init: RequestInit = { method, credentials: "same-origin" };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "Content-Type": "application/json" };
  }
  const res = await fetch(url, init);
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiError(data?.error ?? `${method} ${url} failed (${res.status})`, res.status);
  return data as T;
}

export const api = {
  get: <T>(url: string) => request<T>("GET", url),
  post: <T>(url: string, body?: unknown) => request<T>("POST", url, body),
  patch: <T>(url: string, body: unknown) => request<T>("PATCH", url, body),
  put: <T>(url: string, body?: unknown) => request<T>("PUT", url, body),
  del: <T>(url: string, body?: unknown) => request<T>("DELETE", url, body),
};

export async function fetchMe(): Promise<Me | null> {
  try {
    return await api.get<Me>("/api/me");
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return null;
    throw e;
  }
}

export const fetchBoard = () => api.get<Board>("/api/board");

export async function logout(): Promise<void> {
  await api.post("/api/auth/logout");
}

export const LOGIN_ERRORS: Record<string, string> = {
  cancelled: "Login was cancelled.",
  state: "That login link expired. Please try again.",
  not_member: "You need to be in the NerdyKnights Discord server to log in.",
  admins_only: "Only admins log in here. Players: claim items with /submit in each region's Discord channel.",
  discord: "Discord didn't accept the login. Please try again.",
};
