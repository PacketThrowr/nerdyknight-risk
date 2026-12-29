import { afterEach, expect, test } from "vitest";
import { ADMIN_ROLE, APP_ID, fakeDiscord, login, setup, testConfig, type FakeDiscordUser } from "./helpers.js";

let ctx: Awaited<ReturnType<typeof setup>> | undefined;
afterEach(async () => {
  await ctx?.close();
  ctx = undefined;
});

const player: FakeDiscordUser = { id: "900", username: "knight", global_name: "Sir Knight", avatar: "abc", member: { roles: [], nick: "Knighty" } };
const admin: FakeDiscordUser = { ...player, member: { roles: [ADMIN_ROLE], nick: "Knighty" } };

async function start(user: FakeDiscordUser, overrides: Record<string, string> = {}, tokenOk = true) {
  const state = { user, tokenOk };
  ctx = await setup(testConfig(overrides), fakeDiscord(state));
  return { app: ctx.app, state };
}

test("login redirects to Discord with our client id, scopes, callback and a state cookie", async () => {
  const { app } = await start(player);
  const res = await app.inject("/api/auth/login");
  expect(res.statusCode).toBe(302);
  const url = new URL(String(res.headers.location));
  expect(url.origin).toBe("https://discord.com");
  expect(url.searchParams.get("client_id")).toBe(APP_ID);
  expect(url.searchParams.get("scope")).toBe("identify guilds.members.read");
  expect(url.searchParams.get("redirect_uri")).toBe("http://localhost:8080/api/auth/callback");
  const cookie = res.cookies.find((c) => c.name === "nkr_oauth_state");
  expect(cookie?.value).toBe(url.searchParams.get("state"));
  expect(cookie?.httpOnly).toBe(true);
});

test("a callback whose state doesn't match the cookie is refused", async () => {
  const { app } = await start(player);
  const res = await app.inject({ url: "/api/auth/callback?code=abc&state=forged", cookies: { nkr_oauth_state: "real" } });
  expect(res.headers.location).toBe("/?login_error=state");
  expect(res.cookies.find((c) => c.name === "nkr_session")).toBeUndefined();
});

test("an admin logs in, using their server nickname", async () => {
  const { app } = await start(admin);
  const { cb, session } = await login(app);
  expect(cb.headers.location).toBe("/");
  expect(session).toBeTruthy();
  const me = await app.inject({ url: "/api/me", cookies: { nkr_session: session! } });
  expect(me.json()).toMatchObject({ discordId: "900", name: "Knighty", isAdmin: true });
  expect(me.json().avatar).toBe("https://cdn.discordapp.com/avatars/900/abc.png?size=64");
});

test("players can't log in to the site: they use their team's Discord channel", async () => {
  const { app } = await start(player);
  const { cb, session } = await login(app);
  expect(cb.headers.location).toBe("/?login_error=admins_only");
  expect(session).toBeUndefined();
});

test("losing the admin role ends site access at the next login, including old sessions", async () => {
  const { app, state } = await start(admin);
  const first = await login(app);
  expect((await app.inject({ url: "/api/me", cookies: { nkr_session: first.session! } })).json().isAdmin).toBe(true);

  state.user = { ...player, member: { roles: [] } };
  const second = await login(app);
  expect(second.cb.headers.location).toBe("/?login_error=admins_only");
  expect((await app.inject({ url: "/api/me", cookies: { nkr_session: first.session! } })).statusCode).toBe(401);
});

test("ADMIN_DISCORD_IDS makes an admin without the role", async () => {
  const { app } = await start(player, { ADMIN_DISCORD_IDS: "123, 900" });
  const { session } = await login(app);
  expect((await app.inject({ url: "/api/me", cookies: { nkr_session: session! } })).json().isAdmin).toBe(true);
});

test("someone outside the clan's Discord server can't log in", async () => {
  const { app } = await start({ ...admin, member: null });
  const { cb, session } = await login(app);
  expect(cb.headers.location).toBe("/?login_error=not_member");
  expect(session).toBeUndefined();
});

test("a code Discord rejects ends in an error, not a session", async () => {
  const { app } = await start(admin, {}, false);
  const { cb, session } = await login(app);
  expect(cb.headers.location).toBe("/?login_error=discord");
  expect(session).toBeUndefined();
});

test("logout ends the session", async () => {
  const { app } = await start(admin);
  const { session } = await login(app);
  const out = await app.inject({ method: "POST", url: "/api/auth/logout", cookies: { nkr_session: session! } });
  expect(out.statusCode).toBe(200);
  expect((await app.inject({ url: "/api/me", cookies: { nkr_session: session! } })).statusCode).toBe(401);
});

test("no or unknown session cookie is 401", async () => {
  const { app } = await start(player);
  expect((await app.inject("/api/me")).statusCode).toBe(401);
  expect((await app.inject({ url: "/api/me", cookies: { nkr_session: "made-up" } })).statusCode).toBe(401);
});

test("cookies are Secure when the site is https", async () => {
  const { app } = await start(admin, { PUBLIC_URL: "https://risk.example.com" });
  const { session, cb } = await login(app);
  expect(session).toBeTruthy();
  expect(cb.cookies.find((c) => c.name === "nkr_session")?.secure).toBe(true);
});
