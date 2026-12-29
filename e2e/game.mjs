// Browser test of the game, Discord-first: starting land, the game started
// by an admin, a player's /submit arriving from Discord (a signed
// interaction, as Discord sends it), admin approval on the site, and live
// updates on an open public map and the public Teams page.
import { chromium } from "playwright";
import { createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
const BASE = "http://localhost:58091";
const OUT = process.env.OUT ?? "/out";
const ADMIN = "e2e-admin-token-0123456789abcdef";
const RED_CHANNEL = "500000000000000001";
const PLAYER = { id: "700000000000000002", username: "knight", global_name: "Knight Player" };
const key = createPrivateKey(readFileSync(process.env.DISCORD_KEY));
const log = (...a) => console.log(...a);
const api = (p, init = {}) =>
  fetch(BASE + p, { ...init, headers: { cookie: `nkr_session=${ADMIN}`, ...(init.body ? { "content-type": "application/json" } : {}), ...(init.headers ?? {}) } }).then((r) => r.json());

// What Discord sends for /submit in a team channel.
async function discord(body) {
  const raw = JSON.stringify(body);
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = sign(null, Buffer.concat([Buffer.from(ts), Buffer.from(raw)]), key).toString("hex");
  const res = await fetch(BASE + "/api/discord/interactions", { method: "POST", body: raw, headers: { "content-type": "application/json", "x-signature-ed25519": sig, "x-signature-timestamp": ts } });
  return { status: res.status, body: await res.json() };
}
const interaction = (type, name, options, attachments) => ({
  type, token: "e2e-" + Math.random().toString(36).slice(2), channel_id: RED_CHANNEL, guild_id: "111111111111111111",
  member: { nick: null, user: { ...PLAYER, avatar: null } }, data: { name, options, ...(attachments ? { resolved: { attachments } } : {}) },
});

const browser = await chromium.launch();
const errors = [];
async function page(token) {
  const ctx = await browser.newContext({ viewport: { width: 1400, height: 850 } });
  if (token) await ctx.addCookies([{ name: "nkr_session", value: token, url: BASE }]);
  const p = await ctx.newPage();
  p.on("pageerror", (e) => errors.push(String(e)));
  return p;
}

// Red's Discord channel, and its starting territory (Varrock) set in the builder.
const teams = await api("/api/admin/teams");
const red = teams.find((t) => t.name === "Red Knights");
await api(`/api/admin/teams/${red.id}`, { method: "PATCH", body: JSON.stringify({ discordChannelId: RED_CHANNEL }) });
const admin = await page(ADMIN);
await admin.goto(BASE + "/#/builder");
await admin.waitForSelector(".toolbar");
const centres = await admin.locator("path.leaflet-interactive").evaluateAll((els) =>
  els.map((e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }),
);
const board0 = await (await fetch(BASE + "/api/board")).json();
await admin.mouse.click(...centres[board0.territories.findIndex((t) => t.name === "Varrock")]);
await admin.waitForSelector('.builder-side .panel h3:has-text("Varrock")');
await admin.selectOption('label:has-text("Held by") select', { label: "Red Knights" });
await admin.click('button:has-text("Set owner / HP")');
await admin.waitForTimeout(600);
await admin.goto(BASE + "/#/settings");
await admin.click('button:has-text("Start the game")');
await admin.waitForSelector("text=Game started.");
log("game running:", (await (await fetch(BASE + "/api/board")).json()).game.running);

// A visitor keeps the public map open, another the Teams page.
const watcher = await page(null);
await watcher.goto(BASE + "/");
await watcher.waitForSelector(".standings");
const teamsPage = await page(null);
await teamsPage.goto(BASE + "/#/teams");
await teamsPage.waitForSelector(".team-card");

// The player, in Discord: autocomplete, then /submit with a screenshot.
const ac = await discord(interaction(4, "submit", [{ name: "target", type: 3, value: "", focused: true }]));
log("autocomplete targets:", ac.body.data.choices.map((c) => c.name));
const taskAc = await discord(interaction(4, "submit", [{ name: "task", type: 3, value: "whip", focused: true }]));
const sub = await discord(interaction(2, "submit", [
  { name: "task", type: 3, value: taskAc.body.data.choices[0].value },
  { name: "target", type: 3, value: ac.body.data.choices[0].value },
  { name: "screenshot", type: 11, value: "a1" },
], { a1: { url: `http://localhost:8080${board0.map.previewUrl}`, size: 5000, filename: "drop.webp" } }));
log("discord /submit answered:", sub.status, "type", sub.body.type, "(5 = deferred)");
const targets = await discord(interaction(2, "targets", []));
log("/targets:", targets.body.data.content.split("\n")[0]);

// The admin reviews it on the site.
await admin.goto(BASE + "/#/submissions");
await admin.waitForSelector(".review", { timeout: 10000 });
const shotOk = await admin.locator(".review .shot img").evaluate((img) => img.complete && img.naturalWidth > 0);
log("admin sees screenshot:", shotOk, "| player:", await admin.locator(".review-who strong").innerText());
await admin.click('button:has-text("Approve & roll")');
await admin.waitForSelector("text=Nothing waiting", { timeout: 8000 });
log("reviewed row:", (await admin.locator(".panel table tr").first().innerText()).replace(/\s+/g, " "));

// Both open public pages updated by themselves.
await watcher.waitForFunction(() => document.querySelectorAll(".feed li").length >= 3, null, { timeout: 8000 });
log("live feed:", (await watcher.locator(".feed li").allInnerTexts()).slice(0, 3).map((s) => s.replace(/\s+/g, " ")));
await watcher.waitForSelector(".terr-label-box img");
log("map labels:", (await watcher.locator(".terr-label-box").allInnerTexts()).map((s) => s.replace(/\s+/g, " ")), "| god symbols on map:", await watcher.locator(".terr-label-box img").count());
await watcher.screenshot({ path: `${OUT}/public-live.png` });
await teamsPage.waitForFunction(() => /\d+\s*pts/.test(document.body.innerText) && !document.body.innerText.includes("0 pts"), null, { timeout: 8000 });
log("public Teams page:", (await teamsPage.locator(".team-card").first().innerText()).replace(/\s+/g, " ").slice(0, 160));
await teamsPage.screenshot({ path: `${OUT}/teams-public.png` });

// Public Tasks page.
const tasksPage = await page(null);
await tasksPage.goto(BASE + "/#/tasks");
await tasksPage.waitForSelector("td.dice");
log("public Tasks:", (await tasksPage.locator(".panel-head").allInnerTexts()).map((x) => x.replace(/\s+/g, " ")), await tasksPage.locator("td.dice").allInnerTexts());

log("page errors:", errors.length ? errors : "none");
await browser.close();
