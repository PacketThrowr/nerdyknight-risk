import type { FetchLike } from "../auth/discord.js";

const API = "https://discord.com/api/v10";

export class DiscordApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

export interface Channel {
  id: string;
  name: string;
  type: number;
  parent_id: string | null;
  position: number;
}

export interface MessagePayload {
  content?: string | null;
  embeds?: Record<string, unknown>[];
  allowed_mentions?: { parse?: string[]; users?: string[] };
}

// The bot's side of Discord's HTTP API: posting messages, listing the
// server's channels, finishing deferred slash-command replies.
export class DiscordBot {
  constructor(
    private readonly token: string | undefined,
    private readonly applicationId: string,
    private readonly fetchImpl: FetchLike = fetch,
  ) {}

  get configured() {
    return !!this.token;
  }

  private async call<T>(method: string, path: string, body?: unknown, auth = true): Promise<T> {
    if (auth && !this.token) throw new DiscordApiError("The bot token isn't set (DISCORD_BOT_TOKEN).", 0);
    const res = await this.fetchImpl(`${API}${path}`, {
      method,
      headers: {
        ...(auth ? { Authorization: `Bot ${this.token}` } : {}),
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await res.text();
    if (!res.ok) {
      let msg = text;
      try {
        msg = JSON.parse(text).message ?? text;
      } catch {}
      throw new DiscordApiError(`Discord ${method} ${path}: ${res.status} ${msg}`.slice(0, 300), res.status);
    }
    return (text ? JSON.parse(text) : null) as T;
  }

  me() {
    return this.call<{ id: string; username: string }>("GET", "/users/@me");
  }

  guild(guildId: string) {
    return this.call<{ id: string; name: string }>("GET", `/guilds/${guildId}`);
  }

  // Text channels (type 0) and announcement channels (type 5), with their
  // category names, in Discord's order.
  async textChannels(guildId: string) {
    const all = await this.call<Channel[]>("GET", `/guilds/${guildId}/channels`);
    const categories = new Map(all.filter((c) => c.type === 4).map((c) => [c.id, c]));
    return all
      .filter((c) => c.type === 0 || c.type === 5)
      .sort((a, b) => {
        const pa = a.parent_id ? (categories.get(a.parent_id)?.position ?? 0) : -1;
        const pb = b.parent_id ? (categories.get(b.parent_id)?.position ?? 0) : -1;
        return pa - pb || a.position - b.position;
      })
      .map((c) => ({ id: c.id, name: c.name, category: c.parent_id ? (categories.get(c.parent_id)?.name ?? null) : null }));
  }

  createChannel(guildId: string, body: { name: string; type: 0 | 4; parent_id?: string | null; topic?: string }) {
    return this.call<{ id: string; name: string; parent_id: string | null }>("POST", `/guilds/${guildId}/channels`, body);
  }

  editChannel(channelId: string, body: { name?: string; topic?: string }) {
    return this.call<{ id: string; name: string }>("PATCH", `/channels/${channelId}`, body);
  }

  channel(channelId: string) {
    return this.call<{ id: string; name: string; type: number; parent_id: string | null }>("GET", `/channels/${channelId}`);
  }

  postMessage(channelId: string, payload: MessagePayload) {
    return this.call<{ id: string }>("POST", `/channels/${channelId}/messages`, payload);
  }

  registerGuildCommands(guildId: string, commands: unknown[]) {
    return this.call<{ id: string; name: string }[]>("PUT", `/applications/${this.applicationId}/guilds/${guildId}/commands`, commands);
  }

  // Finish a deferred slash-command reply (uses the interaction token, not the
  // bot token), optionally with files the embeds can show as attachment://name.
  async editOriginalResponse(interactionToken: string, payload: MessagePayload & { attachments?: unknown[] }, files: { name: string; data: Buffer; type: string }[] = []) {
    const path = `/webhooks/${this.applicationId}/${interactionToken}/messages/@original`;
    if (!files.length) return this.call("PATCH", path, payload, false);
    const form = new FormData();
    form.append("payload_json", JSON.stringify({ ...payload, attachments: files.map((f, id) => ({ id, filename: f.name })) }));
    files.forEach((f, i) => form.append(`files[${i}]`, new Blob([new Uint8Array(f.data)], { type: f.type }), f.name));
    const res = await this.fetchImpl(`${API}${path}`, { method: "PATCH", body: form });
    if (!res.ok) throw new DiscordApiError(`Discord PATCH ${path}: ${res.status} ${(await res.text()).slice(0, 200)}`, res.status);
    return res.json();
  }

  async download(url: string, maxBytes: number): Promise<Buffer> {
    const res = await this.fetchImpl(url);
    if (!res.ok) throw new DiscordApiError(`Couldn't download the attachment (${res.status}).`, res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new DiscordApiError("The attachment is too large.", 413);
    return buf;
  }
}

// Invite link for the bot: Manage Channels (to create team channels), View
// Channels, Send Messages, Embed Links, Attach Files, Read Message History;
// plus slash commands.
export function inviteUrl(applicationId: string, guildId?: string) {
  const perms = (1n << 4n) | (1n << 10n) | (1n << 11n) | (1n << 14n) | (1n << 15n) | (1n << 16n);
  const q = new URLSearchParams({ client_id: applicationId, scope: "bot applications.commands", permissions: perms.toString() });
  if (guildId) q.set("guild_id", guildId);
  return `https://discord.com/oauth2/authorize?${q}`;
}
