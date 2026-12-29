// Browser test of the game, Discord-first: starting land, the game started
// by an admin, a player's /submit arriving from Discord (a signed
// interaction, as Discord sends it) applied at once, admin confirm and deny
// on the site, live updates on an open public map and the public Teams page,
// and the map's team and territory panels.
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
await watcher.waitForSelector(".score-overlay .score-row");
const teamsPage = await page(null);
await teamsPage.goto(BASE + "/#/teams");
await teamsPage.waitForSelector(".team-card");

// The player, in Discord: autocomplete, then /submit with a screenshot.
const ac = await discord(interaction(4, "submit", [{ name: "target", type: 3, value: "", focused: true }]));
log("autocomplete targets:", ac.body.data.choices.map((c) => c.name));
const taskAc = await discord(interaction(4, "submit", [{ name: "task", type: 3, value: "whip", focused: true }]));
const target = ac.body.data.choices[0];
const submitOnce = () =>
  discord(interaction(2, "submit", [
    { name: "task", type: 3, value: taskAc.body.data.choices[0].value },
    { name: "target", type: 3, value: target.value },
    { name: "screenshot", type: 11, value: "a1" },
  ], { a1: { url: `http://localhost:8080${board0.map.previewUrl}`, size: 5000, filename: "drop.webp" } }));
const hpOf = async () => (await (await fetch(BASE + "/api/board")).json()).territories.find((t) => t.id === target.value).currentHp;
const hp0 = await hpOf();
const sub = await submitOnce();
log("discord /submit answered:", sub.status, "type", sub.body.type, "(5 = deferred)");
const waitHp = async (pred) => { for (let i = 0; i < 50; i++) { const hp = await hpOf(); if (pred(hp)) return hp; await new Promise((r) => setTimeout(r, 200)); } throw new Error("HP never changed"); };
const hp1 = await waitHp((hp) => hp !== hp0);
log(`applied at once: ${target.name.split(" — ")[0]} ${hp0} -> ${hp1} HP`);
const targets = await discord(interaction(2, "targets", []));
log("/targets:", targets.body.data.content.split("\n")[0]);

// The admin confirms it on the site.
await admin.goto(BASE + "/#/submissions");
await admin.waitForSelector(".subs tbody tr", { timeout: 10000 });
const shotOk = await admin.locator(".subs .thumb img").first().evaluate((img) => img.complete && img.naturalWidth > 0);
log("admin sees screenshot:", shotOk, "| row:", (await admin.locator(".subs tbody tr").first().innerText()).replace(/\s+/g, " "));
await admin.screenshot({ path: `${OUT}/submissions.png` });
await admin.click('.subs button:has-text("Confirm")');
await admin.waitForSelector("text=Nothing to confirm", { timeout: 8000 });

// A second claim, denied: its damage is undone.
await submitOnce();
const hp2 = await waitHp((hp) => hp !== hp1);
await admin.waitForSelector('.subs button:has-text("Deny")', { timeout: 8000 });
await admin.click('.subs button:has-text("Deny")');
await admin.fill('.subs input[placeholder^="Why"]', "Wrong item");
await admin.click('.subs button:has-text("Deny & undo")');
await admin.waitForSelector("text=Nothing to confirm", { timeout: 8000 });
log(`denied: ${hp1} -> ${hp2} -> ${await hpOf()} HP`);
await admin.click('[role=tab]:has-text("All")');
await admin.waitForSelector(".subs .badge-rejected");
log("all tab statuses:", await admin.locator(".subs tbody .badge").allInnerTexts());

// Both open public pages updated by themselves.
await watcher.waitForFunction(() => document.querySelectorAll(".feed li").length >= 3, null, { timeout: 8000 });
log("live feed:", (await watcher.locator(".feed li").allInnerTexts()).slice(0, 4).map((s) => s.replace(/\s+/g, " ")));
await watcher.waitForSelector(".terr-label-box img");
log("map labels:", (await watcher.locator(".terr-label-box").allInnerTexts()).map((s) => s.replace(/\s+/g, " ")), "| god symbols on map:", await watcher.locator(".terr-label-box img").count());
log("score overlay:", (await watcher.locator(".score-row").allInnerTexts()).map((s) => s.replace(/\s+/g, " ")));
await watcher.screenshot({ path: `${OUT}/public-live.png` });
await teamsPage.waitForFunction(() => /\d+\s*pts/.test(document.body.innerText) && !document.body.innerText.includes("0 pts"), null, { timeout: 8000 });
log("public Teams page:", (await teamsPage.locator(".team-card").first().innerText()).replace(/\s+/g, " ").slice(0, 160));
await teamsPage.screenshot({ path: `${OUT}/teams-public.png` });

// Clicking a team's score highlights its land and lists it in the side panel.
await watcher.click('.score-row:has-text("Red Knights")');
await watcher.waitForSelector(".detail h3:has-text('Red Knights')");
log("team panel:", (await watcher.locator(".detail h4").allInnerTexts()), "| rows:", (await watcher.locator(".detail .terr-list summary").allInnerTexts()).map((s) => s.replace(/\s+/g, " ")));
await watcher.locator(".detail .terr-list details").last().locator("summary").click({ position: { x: 4, y: 8 } });
await watcher.waitForTimeout(300);
await watcher.screenshot({ path: `${OUT}/public-team.png` });

// Clicking a territory shows who can attack it and which tasks count.
const wb = await (await fetch(BASE + "/api/board")).json();
const wcentres = await watcher.locator("path.leaflet-interactive").evaluateAll((els) =>
  els.map((e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }),
);
await watcher.click('.detail button[aria-label="Close"]');
await watcher.mouse.click(...wcentres[wb.territories.findIndex((t) => t.id === target.value)]);
await watcher.waitForSelector(".detail h4:has-text('Can be attacked by')");
log("territory panel:", (await watcher.locator(".detail").innerText()).replace(/\s+/g, " ").slice(0, 300));
log("attack lines on map:", await watcher.locator("path.attack-line").count());
await watcher.screenshot({ path: `${OUT}/public-territory.png` });

// Public Tasks page.
const tasksPage = await page(null);
await tasksPage.goto(BASE + "/#/tasks");
await tasksPage.waitForSelector("td.dice");
log("public Tasks:", (await tasksPage.locator(".panel-head").allInnerTexts()).map((x) => x.replace(/\s+/g, " ")), await tasksPage.locator("td.dice").allInnerTexts());

log("page errors:", errors.length ? errors : "none");
await browser.close();
