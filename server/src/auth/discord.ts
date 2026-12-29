// Discord OAuth2 (authorization-code flow). Scopes: identify (who you are) and
// guilds.members.read (your roles in the clan's server, to decide admin).
const API = "https://discord.com/api/v10";

export type FetchLike = typeof fetch;

export interface DiscordUser {
  id: string;
  username: string;
  global_name: string | null;
  avatar: string | null;
}

export interface DiscordMember {
  roles: string[];
  nick: string | null;
}

export const SCOPES = ["identify", "guilds.members.read"];

export function authorizeUrl(clientId: string, redirectUri: string, state: string): string {
  const q = new URLSearchParams({
    response_type: "code",
    client_id: clientId,
    scope: SCOPES.join(" "),
    redirect_uri: redirectUri,
    state,
    prompt: "none",
  });
  return `https://discord.com/oauth2/authorize?${q}`;
}

export class DiscordError extends Error {
  constructor(message: string, readonly status?: number) {
    super(message);
  }
}

export class DiscordClient {
  constructor(
    private readonly clientId: string,
    private readonly clientSecret: string,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  async exchangeCode(code: string, redirectUri: string): Promise<string> {
    const res = await this.fetchImpl(`${API}/oauth2/token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        client_id: this.clientId,
        client_secret: this.clientSecret,
      }),
    });
    if (!res.ok) throw new DiscordError("Discord rejected the login code", res.status);
    const body = (await res.json()) as { access_token?: string };
    if (!body.access_token) throw new DiscordError("Discord returned no access token");
    return body.access_token;
  }

  async me(token: string): Promise<DiscordUser> {
    const res = await this.fetchImpl(`${API}/users/@me`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new DiscordError("Couldn't read the Discord profile", res.status);
    return (await res.json()) as DiscordUser;
  }

  // null when the user isn't a member of that server.
  async member(token: string, guildId: string): Promise<DiscordMember | null> {
    const res = await this.fetchImpl(`${API}/users/@me/guilds/${guildId}/member`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new DiscordError("Couldn't read the Discord server membership", res.status);
    return (await res.json()) as DiscordMember;
  }
}

export function avatarUrl(user: { id: string; avatar: string | null }): string | null {
  return user.avatar ? `https://cdn.discordapp.com/avatars/${user.id}/${user.avatar}.png?size=64` : null;
}
