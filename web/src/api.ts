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
}

export interface Team {
  id: string;
  name: string;
  color: string;
  members: number;
}

export interface Board {
  map: BoardMap | null;
  regions: Region[];
  territories: Territory[];
  links: [string, string][];
  teams: Team[];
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
  category: string | null;
  damage: string;
  notes: string | null;
  isActive: boolean;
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
  discord: "Discord didn't accept the login. Please try again.",
};
