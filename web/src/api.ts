export interface Me {
  id: string;
  discordId: string;
  name: string;
  avatar: string | null;
  isAdmin: boolean;
}

export async function fetchMe(): Promise<Me | null> {
  const res = await fetch("/api/me", { credentials: "same-origin" });
  if (res.status === 401) return null;
  if (!res.ok) throw new Error(`/api/me: ${res.status}`);
  return res.json();
}

export async function logout(): Promise<void> {
  await fetch("/api/auth/logout", { method: "POST", credentials: "same-origin" });
}

export const LOGIN_ERRORS: Record<string, string> = {
  cancelled: "Login was cancelled.",
  state: "That login link expired. Please try again.",
  not_member: "You need to be in the NerdyKnights Discord server to log in.",
  discord: "Discord didn't accept the login. Please try again.",
};
