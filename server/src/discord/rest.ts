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
  components?: Record<string, unknown>[];
  allowed_mentions?: { parse?: string[]; users?: string[]; roles?: string[] };
  flags?: number;
  attachments?: unknown[];
}

// A channel permission overwrite: a role (type 0) or a member (type 1),
// with allow/deny permission bitfields as decimal strings.
export interface Overwrite {
  id: string;
  type: 0 | 1;
  allow: string;
  deny: string;
}

export interface FileUpload {
  name: string;
  data: Buffer;
  type: string;
}

export interface Role {
  id: string;
  name: string;
  color: number;
  position: number;
  managed: boolean;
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

  // A JSON request, or multipart when there are files (payload_json plus
  // files[n]; embeds show them as attachment://name).
  private async send<T>(method: string, path: string, payload: MessagePayload, files: FileUpload[] = [], auth = true): Promise<T> {
    if (!files.length) return this.call<T>(method, path, payload, auth);
    if (auth && !this.token) throw new DiscordApiError("The bot token isn't set (DISCORD_BOT_TOKEN).", 0);
    const form = new FormData();
    form.append("payload_json", JSON.stringify({ ...payload, attachments: files.map((f, id) => ({ id, filename: f.name })) }));
    files.forEach((f, i) => form.append(`files[${i}]`, new Blob([new Uint8Array(f.data)], { type: f.type }), f.name));
    const res = await this.fetchImpl(`${API}${path}`, { method, body: form, headers: auth ? { Authorization: `Bot ${this.token}` } : {} });
    const text = await res.text();
    if (!res.ok) throw new DiscordApiError(`Discord ${method} ${path}: ${res.status} ${text}`.slice(0, 300), res.status);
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

  async voiceChannels(guildId: string) {
    const all = await this.call<Channel[]>("GET", `/guilds/${guildId}/channels`);
    return all.filter((c) => c.type === 2).map((c) => ({ id: c.id, name: c.name }));
  }

  roles(guildId: string) {
    return this.call<Role[]>("GET", `/guilds/${guildId}/roles`);
  }

  createRole(guildId: string, body: { name: string; color?: number; mentionable?: boolean }) {
    return this.call<Role>("POST", `/guilds/${guildId}/roles`, body);
  }

  editRole(guildId: string, roleId: string, body: { name?: string; color?: number }) {
    return this.call<Role>("PATCH", `/guilds/${guildId}/roles/${roleId}`, body);
  }

  // Text (0), voice (2) or a category (4).
  createChannel(guildId: string, body: { name: string; type: 0 | 2 | 4; parent_id?: string | null; topic?: string; permission_overwrites?: Overwrite[] }) {
    return this.call<{ id: string; name: string; parent_id: string | null }>("POST", `/guilds/${guildId}/channels`, body);
  }

  // Overwrites given here replace all of the channel's.
  editChannel(channelId: string, body: { name?: string; topic?: string; parent_id?: string | null; permission_overwrites?: Overwrite[] }) {
    return this.call<{ id: string; name: string }>("PATCH", `/channels/${channelId}`, body);
  }

  channel(channelId: string) {
    return this.call<{ id: string; name: string; type: number; parent_id: string | null }>("GET", `/channels/${channelId}`);
  }

  postMessage(channelId: string, payload: MessagePayload, files: FileUpload[] = []) {
    return this.send<{ id: string; channel_id: string }>("POST", `/channels/${channelId}/messages`, payload, files);
  }

  editMessage(channelId: string, messageId: string, payload: MessagePayload) {
    return this.call<{ id: string }>("PATCH", `/channels/${channelId}/messages/${messageId}`, payload);
  }

  // A public thread on a message (the thread's id is the message's id in Discord, but use what it returns).
  startThread(channelId: string, messageId: string, name: string) {
    return this.call<{ id: string; name: string }>("POST", `/channels/${channelId}/messages/${messageId}/threads`, { name: name.slice(0, 100), auto_archive_duration: 10080 });
  }

  registerGuildCommands(guildId: string, commands: unknown[]) {
    return this.call<{ id: string; name: string }[]>("PUT", `/applications/${this.applicationId}/guilds/${guildId}/commands`, commands);
  }

  // Finish a deferred interaction reply (uses the interaction token, not the bot token).
  editOriginalResponse(interactionToken: string, payload: MessagePayload, files: FileUpload[] = []) {
    return this.send("PATCH", `/webhooks/${this.applicationId}/${interactionToken}/messages/@original`, payload, files, false);
  }

  // An extra message after the interaction's reply (e.g. an ephemeral error).
  followUp(interactionToken: string, payload: MessagePayload) {
    return this.send("POST", `/webhooks/${this.applicationId}/${interactionToken}`, payload, [], false);
  }

  async download(url: string, maxBytes: number): Promise<Buffer> {
    const res = await this.fetchImpl(url);
    if (!res.ok) throw new DiscordApiError(`Couldn't download the attachment (${res.status}).`, res.status);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > maxBytes) throw new DiscordApiError("The attachment is too large.", 413);
    return buf;
  }
}

// Invite link for the bot: Manage Channels (team and region channels),
// Manage Roles (team roles, and who sees which channel), View Channels, Send
// Messages, Embed Links, Attach Files, Read Message History, Create Public
// Threads and Send Messages in Threads (claim threads); plus slash commands.
// It also needs every permission it grants in channel overwrites (a bot can
// only allow what it has): Add Reactions, Stream, Connect, Speak, Use Voice
// Activity, Use Application Commands.
export const BOT_PERMISSIONS = [4n, 6n, 9n, 10n, 11n, 14n, 15n, 16n, 20n, 21n, 25n, 28n, 31n, 35n, 38n].reduce((a, b) => a | (1n << b), 0n);
export function inviteUrl(applicationId: string, guildId?: string) {
  const perms = BOT_PERMISSIONS;
  const q = new URLSearchParams({ client_id: applicationId, scope: "bot applications.commands", permissions: perms.toString() });
  if (guildId) q.set("guild_id", guildId);
  return `https://discord.com/oauth2/authorize?${q}`;
}
