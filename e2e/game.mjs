// Browser test of the game, Discord-first: starting land, the game started
// by an admin, a player's /submit form arriving from a region's Discord
// channel (signed interactions, as Discord sends them), admin approve, deny
// and undo on the site, live updates on an open public map and the public
// Teams page, and the map's team and region panels.
import { chromium } from "playwright";
import { createPrivateKey, sign } from "node:crypto";
import { readFileSync } from "node:fs";
const BASE = "http://localhost:58091";
const OUT = process.env.OUT ?? "/out";
const ADMIN = "e2e-admin-token-0123456789abcdef";
const RED_CHANNEL = "500000000000000001";
const LUMBRIDGE_CHANNEL = "520000000000000001";
const RED_ROLE = "820000000000000001";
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
const interaction = (type, channel, data) => ({
  type, token: "e2e-" + Math.random().toString(36).slice(2), channel_id: channel, guild_id: "111111111111111111",
  member: { nick: null, roles: [RED_ROLE], user: { ...PLAYER, avatar: null } }, data,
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
await api(`/api/admin/teams/${red.id}`, { method: "PATCH", body: JSON.stringify({ discordChannelId: RED_CHANNEL, discordRoleId: RED_ROLE }) });
// Varrock gets an item of its own (a region needs items to be held); Quiet Isle has none.
{
  const b = await (await fetch(BASE + "/api/board")).json();
  const varrock = b.territories.find((t) => t.name === "Varrock");
  const g = await api("/api/admin/task-groups", { method: "POST", body: JSON.stringify({ name: "Varrock drops", territoryIds: [varrock.id] }) });
  await api("/api/admin/tasks", { method: "POST", body: JSON.stringify({ name: "Guard drop", damage: "1d4", groupId: g.id }) });
  await api("/api/admin/territories", { method: "POST", body: JSON.stringify({ name: "Quiet Isle", polygon: [[1500, 80], [1750, 80], [1750, 260], [1500, 260]] }) });
}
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

// Lumbridge's Discord channel.
const boardA = await (await fetch(BASE + "/api/board")).json();
const lumbridge = boardA.territories.find((t) => t.name === "Lumbridge");
await api(`/api/admin/territories/${lumbridge.id}`, { method: "PATCH", body: JSON.stringify({ discordChannelId: LUMBRIDGE_CHANNEL }) });

// The player, in Lumbridge's channel: /submit opens the form; they send it back.
const form = await discord(interaction(2, LUMBRIDGE_CHANNEL, { name: "submit" }));
log("/submit form:", form.body.type, form.body.data.title, "| items:", form.body.data.components[0].component.options.map((o) => `${o.label} (${o.description})`), "| screenshot required:", form.body.data.components[1].component.required);
const item = form.body.data.components[0].component.options[0].value;
const sendForm = () =>
  discord(interaction(5, LUMBRIDGE_CHANNEL, {
    custom_id: form.body.data.custom_id,
    components: [
      { type: 18, component: { type: 3, custom_id: "item", values: [item] } },
      { type: 18, component: { type: 19, custom_id: "screenshot", values: ["a1"] } },
      { type: 18, component: { type: 4, custom_id: "note", value: "gz" } },
    ],
    resolved: { attachments: { a1: { id: "a1", url: `http://localhost:8080${board0.map.previewUrl}`, size: 5000, filename: "drop.webp" } } },
  }));
const hpOf = async () => (await (await fetch(BASE + "/api/board")).json()).territories.find((t) => t.id === lumbridge.id).currentHp;
const sub = await sendForm();
log("form answered:", sub.status, "type", sub.body.type, "(5 = deferred)");
const waitPending = async (n) => { for (let i = 0; i < 50; i++) { const q = await api("/api/admin/submissions"); if (q.submissions.length >= n) return q.submissions; await new Promise((r) => setTimeout(r, 200)); } throw new Error("claim never arrived"); };
await waitPending(1);
const hp0 = await hpOf();
log("pending, board untouched:", hp0, "HP");
const targets = await discord(interaction(2, RED_CHANNEL, { name: "targets" }));
log("/targets:", targets.body.data.content.split("\n")[0]);

// The admin approves it on the site: the dice are rolled.
await admin.goto(BASE + "/#/submissions");
await admin.waitForSelector(".subs tbody tr", { timeout: 10000 });
const shotOk = await admin.locator(".subs .thumb img").first().evaluate((img) => img.complete && img.naturalWidth > 0);
log("admin sees screenshot:", shotOk, "| row:", (await admin.locator(".subs tbody tr").first().innerText()).replace(/\s+/g, " "));
await admin.screenshot({ path: `${OUT}/submissions.png` });
await admin.click('.subs button:has-text("Approve & roll")');
await admin.waitForSelector("text=Nothing to review", { timeout: 8000 });
const hp1 = await hpOf();
log(`approved: Lumbridge ${hp0} -> ${hp1} HP`);

// A second claim, denied: nothing changes.
await sendForm();
await admin.waitForSelector('.subs button:has-text("Deny")', { timeout: 8000 });
await admin.click('.subs button:has-text("Deny")');
await admin.fill('.subs input[placeholder^="Why"]', "Wrong item");
await admin.click('.subs button[type=submit]:has-text("Deny")');
await admin.waitForSelector("text=Nothing to review", { timeout: 8000 });
log(`denied: still ${await hpOf()} HP`);

// The approved roll undone from the All tab.
await admin.click('[role=tab]:has-text("All")');
await admin.waitForSelector('.subs button:has-text("Undo")');
await admin.click('.subs button:has-text("Undo")');
await admin.fill('.subs input[placeholder^="Why"]', "Wrong account");
await admin.click('.subs button:has-text("Undo roll")');
await admin.waitForFunction(() => document.querySelectorAll(".subs .badge-rejected").length === 2, null, { timeout: 8000 });
log(`undone: back to ${await hpOf()} HP | statuses:`, await admin.locator(".subs tbody .badge").allInnerTexts());

// One more, approved, so the public pages have something to show.
await sendForm();
await waitPending(1);
await api(`/api/admin/submissions/${(await api("/api/admin/submissions")).submissions[0].id}/approve`, { method: "POST", body: "{}" });

// Both open public pages updated by themselves.
// No side panel until something is clicked; the map updated by itself.
log("side panel before a click:", await watcher.locator("aside.side").count());
await watcher.waitForFunction(() => [...document.querySelectorAll(".terr-hp")].some((e) => !e.textContent.startsWith("10/")), null, { timeout: 8000 });
await watcher.waitForSelector(".terr-label-box img");
log("map labels:", (await watcher.locator(".terr-label-box").allInnerTexts()).map((s) => s.replace(/\s+/g, " ")), "| god symbols on map:", await watcher.locator(".terr-label-box img").count());
log("score overlay:", (await watcher.locator(".score-row").allInnerTexts()).map((s) => s.replace(/\s+/g, " ")));
await watcher.screenshot({ path: `${OUT}/public-live.png` });
await teamsPage.waitForFunction(() => /\b[1-9]\d*\s*pts/.test(document.body.innerText), null, { timeout: 8000 });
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
const lumbIndex = wb.territories.findIndex((t) => t.id === lumbridge.id);
const widthOf = () => watcher.locator("path.leaflet-interactive").nth(lumbIndex).evaluate((e) => e.getBoundingClientRect().width);
const before = await widthOf();
await watcher.mouse.click(...wcentres[lumbIndex]);
await watcher.waitForSelector(".detail h4:has-text('Can be attacked by')");
await watcher.waitForTimeout(1200);
log(`zoomed to the region: ${Math.round(before)}px -> ${Math.round(await widthOf())}px wide`);
log("territory panel:", (await watcher.locator(".detail").innerText()).replace(/\s+/g, " ").slice(0, 300));
log("attack lines on map:", await watcher.locator("path.attack-line").count());
await watcher.locator(".detail .info-tip-btn").first().hover();
log("item note on hover:", await watcher.locator(".detail .info-tip-text").first().innerText(), "| visible:", await watcher.locator(".detail .info-tip-text").first().isVisible());
await watcher.screenshot({ path: `${OUT}/public-item-note.png` });
await watcher.screenshot({ path: `${OUT}/public-territory.png` });

// A region with no items of its own: the gods' message, nothing else.
{
  await watcher.reload(); // the whole map in view again
  await watcher.waitForSelector("path.leaflet-interactive");
  await watcher.waitForTimeout(500);
  const b = await (await fetch(BASE + "/api/board")).json();
  const idx = b.territories.findIndex((t) => t.name === "Quiet Isle");
  const c = await watcher.locator("path.leaflet-interactive").nth(idx).evaluate((e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  await watcher.click('.detail button[aria-label="Close"]').catch(() => {});
  await watcher.mouse.click(...c);
  await watcher.waitForSelector(".gods-note");
  log("not needed panel:", (await watcher.locator(".detail").innerText()).replace(/\s+/g, " ").slice(0, 220), "| attack sections:", await watcher.locator(".detail h4").count());
  await watcher.waitForTimeout(900);
  await watcher.screenshot({ path: `${OUT}/public-not-needed.png` });
  // Back to Lumbridge for the cog below.
  await watcher.reload();
  await watcher.waitForSelector("path.leaflet-interactive");
  await watcher.waitForTimeout(500);
  const lc = await watcher.locator("path.leaflet-interactive").nth(lumbIndex).evaluate((e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
  await watcher.mouse.click(...lc);
  await watcher.waitForSelector(".detail h4:has-text('Can be attacked by')");
}

// The map's cog: region shading.
const fillOf = () => watcher.locator("path.leaflet-interactive").nth(lumbIndex).getAttribute("fill-opacity");
const shadeBefore = await fillOf();
await watcher.click('button[aria-label="Map settings"]');
await watcher.locator('input[aria-label="Region shading"]').fill("0.8");
await watcher.waitForTimeout(200);
log(`shading: ${shadeBefore} -> ${await fillOf()} | label:`, await watcher.locator(".map-settings-pop label").innerText());
await watcher.screenshot({ path: `${OUT}/public-cog.png` });
await watcher.reload();
await watcher.waitForSelector("path.leaflet-interactive");
log("shading remembered after reload:", await fillOf());

// Settings: deal the starting regions out at random (paused first).
await admin.goto(BASE + "/#/settings");
await admin.click('button:has-text("Pause the game")');
await admin.waitForSelector('button:has-text("Start the game")');
await admin.fill('input[type=number][max="50"]', "1");
admin.once("dialog", (d) => d.accept());
await admin.click('button:has-text("Randomize starting regions")');
await admin.waitForSelector("text=Regions dealt out");
log("dealt:", (await admin.locator(".push-list li").allInnerTexts()).filter((x) => x.includes("touching")));
await admin.screenshot({ path: `${OUT}/settings-deal.png` });

// Zooming out stops at the whole map fitting the panel.
await watcher.click('.detail button[aria-label="Close"]').catch(() => {});
await watcher.reload();
await watcher.waitForSelector("path.leaflet-interactive");
await watcher.waitForTimeout(500);
const mapBox = await watcher.locator(".map-canvas").boundingBox();
const shapeWidth = () => watcher.locator("path.leaflet-interactive").first().evaluate((e) => e.getBoundingClientRect().width);
const atFit = await shapeWidth();
await watcher.mouse.move(mapBox.x + mapBox.width / 2, mapBox.y + mapBox.height / 2);
for (let i = 0; i < 10; i++) {
  await watcher.mouse.wheel(0, 400);
  await watcher.waitForTimeout(120);
}
await watcher.waitForTimeout(500);
const afterOut = await shapeWidth();
await watcher.mouse.wheel(0, -400);
await watcher.waitForTimeout(700);
log(`zoom out limit: fitted ${Math.round(atFit)}px, after zooming out hard ${Math.round(afterOut)}px, zoomed in again ${Math.round(await shapeWidth())}px`);
await watcher.screenshot({ path: `${OUT}/public-zoomed-out.png` });

// Settings: event dates, hidden points, time notices.
await admin.goto(BASE + "/#/settings");
await admin.waitForSelector('input[aria-label="Event start"]');
const inTwoDays = new Date(Date.now() + 50 * 3600_000);
const local = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
await admin.fill('input[aria-label="Event start"]', local(new Date(Date.now() - 3600_000)));
await admin.fill('input[aria-label="Event end"]', local(inTwoDays));
await admin.check('text=Hide team points from players');
await admin.check('[aria-label="Which team chats"] label:has-text("Red Knights") input');
await admin.click('button:has-text("Save event settings")');
await admin.waitForSelector("text=Event settings saved");
const saved = await api("/api/admin/settings");
log("event saved:", JSON.stringify({ event: !!saved.event.endAt, hidePoints: saved.display.hidePoints, notify: saved.notify.teamIds.length }));
await admin.screenshot({ path: `${OUT}/settings-event.png`, fullPage: true });
await watcher.reload();
await watcher.waitForSelector(".score-row");
log("public scoreboard:", (await watcher.locator(".score-overlay").innerText()).replace(/\s+/g, " "));
await watcher.screenshot({ path: `${OUT}/public-hidden.png` });

// Public Tasks page.
const tasksPage = await page(null);
await tasksPage.goto(BASE + "/#/tasks");
await tasksPage.waitForSelector("td.dice");
log("public Tasks:", (await tasksPage.locator(".panel-head").allInnerTexts()).map((x) => x.replace(/\s+/g, " ")), await tasksPage.locator("td.dice").allInnerTexts());

log("page errors:", errors.length ? errors : "none");
await browser.close();
