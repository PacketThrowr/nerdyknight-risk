// Browser test of the public map and the admin pages (map builder, teams,
// tasks) against a running stack. Run it with ./e2e/run.sh, which builds the
// image, starts Postgres + the app, seeds an admin session and a map.
import { chromium } from "playwright";
const BASE = "http://localhost:58091";
const OUT = process.env.OUT ?? "/out";
const log = (...a) => console.log(...a);
const api = (p) => fetch(BASE + p, { headers: { cookie: "nkr_session=e2e-admin-token-0123456789abcdef" } }).then((r) => r.json());

const browser = await chromium.launch();
const ctx = await browser.newContext({ viewport: { width: 1400, height: 850 } });
const page = await ctx.newPage();
const errors = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(String(e)));

// 1. Visitor: public map with tiles, and a login button.
await page.goto(BASE + "/");
await page.waitForSelector(".leaflet-tile-loaded", { timeout: 15000 });
log("visitor: tiles loaded =", await page.locator(".leaflet-tile-loaded").count(), "| admin login button:", await page.locator("text=Admin login").count(), "| public nav:", await page.locator(".nav a").allInnerTexts());

// 2. Admin: builder.
await ctx.addCookies([{ name: "nkr_session", value: "e2e-admin-token-0123456789abcdef", url: BASE }]);
await page.goto(BASE + "/#/builder");
await page.reload();
await page.waitForSelector(".toolbar");
log("admin nav:", await page.locator(".nav a").allInnerTexts());

// A continent.
await page.fill('input[placeholder="New continent"]', "Misthalin");
await page.click('form.inline-form button:has-text("Add")');
await page.waitForSelector("text=Misthalin");

// Draw two territories by clicking corners on the map.
const box = await page.locator(".map-canvas").boundingBox();
async function draw(name, cx, cy) {
  await page.click('button:has-text("Draw territory")');
  const pts = [[-60, -50], [60, -50], [60, 50], [-60, 50]].map(([dx, dy]) => [box.x + cx + dx, box.y + cy + dy]);
  // Move like a hand does (Geoman places corners where its hint marker follows the mouse).
  for (const [x, y] of pts) { await page.mouse.move(x, y, { steps: 8 }); await page.waitForTimeout(60); await page.mouse.click(x, y); await page.waitForTimeout(150); }
  await page.locator(".marker-icon:not(.cursor-marker)").first().click(); // close on the first corner
  await page.waitForSelector("text=New territory", { timeout: 5000 });
  await page.fill(".panel input[required][maxlength='80']", name);
  await page.selectOption(".panel select", { label: "Misthalin" });
  await page.click('button:has-text("Add territory")');
  await page.waitForSelector(`.panel h3:has-text("${name}")`);
}
await draw("Varrock", box.width * 0.35, box.height * 0.45);
await draw("Lumbridge", box.width * 0.6, box.height * 0.55);
let board = await api("/api/board");
log("territories:", board.territories.map((t) => `${t.name} region=${t.regionId ? "yes" : "no"} pts=${t.polygon.length} first=${JSON.stringify(t.polygon[0])}`));
log("in bounds:", board.territories.every((t) => t.polygon.every(([x, y]) => x >= 0 && y >= 0 && x <= 2000 && y <= 1200)));
// Each drawn square must be axis-aligned: 2 distinct xs and 2 distinct ys.
log("shapes are the drawn rectangles:", board.territories.every((t) => new Set(t.polygon.map((p) => p[0])).size === 2 && new Set(t.polygon.map((p) => p[1])).size === 2));

// Link them: click A then B in link mode, where each is actually drawn.
await page.click('button:has-text("Link neighbours")');
const centres = await page.locator("path.leaflet-interactive").evaluateAll((els) =>
  els.map((e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }),
);
log("shapes on screen:", centres.length);
await page.mouse.click(...centres[0]);
await page.waitForTimeout(300);
await page.mouse.click(...centres[1]);
await page.waitForSelector("text=Linked", { timeout: 5000 });
board = await api("/api/board");
log("links:", board.links.length);

// Select Varrock: panel shows its neighbour.
await page.click('button:has-text("Select")');
await page.mouse.click(...centres[0]);
await page.waitForSelector('.panel h4:has-text("Neighbours (1)")', { timeout: 5000 });
log("selected:", await page.locator(".builder-side .panel h3").first().innerText());
log("selected panel neighbours:", await page.locator(".chips li").allInnerTexts());
await page.screenshot({ path: `${OUT}/builder.png` });

// Reshape the selected region: drag its corner onto the neighbour's corner.
// Letting go over the neighbour must not select it; the corner snaps to it.
const selName = await page.locator(".builder-side .panel h3").first().innerText();
const names = board.territories.map((t) => t.name);
const other = board.territories.find((t) => t.name !== selName);
const otherRect = await page.locator("path.leaflet-interactive").nth(names.indexOf(other.name)).evaluate((e) => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; });
await page.click('button:has-text("Edit shape")');
await page.waitForSelector('button:has-text("Save shape")');
const corners = await page.locator(".marker-icon:not(.marker-icon-middle):not(.cursor-marker)").evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; }));
// The selected region's corner nearest the neighbour, and the neighbour's corner nearest that.
const otherCorners = [[otherRect.l, otherRect.t], [otherRect.r, otherRect.t], [otherRect.r, otherRect.b], [otherRect.l, otherRect.b]];
let best = null;
for (const c of corners) for (const o of otherCorners) { const d = Math.hypot(c[0] - o[0], c[1] - o[1]); if (!best || d < best.d) best = { c, o, d }; }
await page.mouse.move(...best.c, { steps: 4 });
await page.mouse.down();
await page.mouse.move(best.o[0] + 5, best.o[1] + 4, { steps: 15 }); // close: it should snap
await page.mouse.up();
await page.waitForTimeout(400);
log("after the drag, still selected:", await page.locator(".builder-side .panel h3").first().innerText(), "| still editing:", await page.locator('button:has-text("Save shape")').count());
await page.click('button:has-text("Save shape")');
await page.waitForTimeout(600);
board = await api("/api/board");
const mine = board.territories.find((t) => t.name === selName).polygon;
const theirs = board.territories.find((t) => t.name === other.name).polygon;
log("corner snapped onto the neighbour's corner:", mine.some(([x, y]) => theirs.some(([a, b]) => a === x && b === y)));
await page.screenshot({ path: `${OUT}/builder-reshaped.png` });

// Draw a region right against an existing one: two corners on its border.
// Clicks there must place corners, not hit the existing region.
{
  const names2 = board.territories.map((t) => t.name);
  const lr = await page.locator("path.leaflet-interactive").nth(names2.indexOf("Lumbridge")).evaluate((e) => { const r = e.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; });
  await page.click('button:has-text("Draw territory")');
  const x0 = lr.r - 1, x1 = lr.r + 90, y0 = lr.t + (lr.b - lr.t) * 0.3, y1 = lr.b - 6;
  const pts = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  for (const [x, y] of pts) { await page.mouse.move(x, y, { steps: 8 }); await page.waitForTimeout(60); await page.mouse.click(x, y); await page.waitForTimeout(150); }
  const placed = await page.locator(".marker-icon:not(.cursor-marker):not(.marker-icon-middle)").count();
  log("corners placed against the neighbour:", placed, "of 4");
  await page.screenshot({ path: `${OUT}/builder-draw-edge.png` });
  if (placed >= 3) {
    await page.locator(".marker-icon:not(.cursor-marker)").first().click();
    await page.waitForSelector("text=New territory", { timeout: 5000 });
    await page.fill(".panel input[required][maxlength='80']", "Edge test");
    await page.click('button:has-text("Add territory")');
    await page.waitForSelector('.panel h3:has-text("Edge test")');
    const b2 = await api("/api/board");
    const edge = b2.territories.find((t) => t.name === "Edge test");
    log("drawn against the neighbour:", edge ? `${edge.polygon.length} corners` : "missing");
    if (edge) {
      const lum = b2.territories.find((t) => t.name === "Lumbridge").polygon;
      const onBorder = edge.polygon.filter(([x, y]) => lum.some(([a, b], i) => {
        const [c, d] = lum[(i + 1) % lum.length];
        const len = Math.hypot(c - a, d - b) || 1;
        return Math.abs((c - a) * (b - y) - (a - x) * (d - b)) / len < 1.5 && x >= Math.min(a, c) - 1.5 && x <= Math.max(a, c) + 1.5 && y >= Math.min(b, d) - 1.5 && y <= Math.max(b, d) + 1.5;
      })).length;
      log("corners lined up on the neighbour's border:", onBorder);
    }
    if (edge) await api(`/api/admin/territories/${edge.id}`, { method: "DELETE" });
  }
  await page.keyboard.press("Escape");
  await page.click('button:has-text("Select")');
}

// 3. Teams: create one with a god (no bot here, so the channel can't be made:
// the team is still created and the page says why), put the player on it.
await page.goto(BASE + "/#/manage-teams");
await page.fill('input[placeholder^="e.g."]', "Red Knights");
await page.click('button.god-choice:has-text("Zamorak")');
log("colour from god:", await page.locator('.color-field input[type="color"]').inputValue());
await page.click('form button:has-text("Create team")');
await page.waitForSelector('button[aria-label="Rename Red Knights"]');
log("created notice:", (await page.locator(".notice").first().innerText()).slice(0, 90), "| push panel:", (await page.locator(".push-panel").innerText()).replace(/\s+/g, " ").slice(0, 160));
// Rename it, then back (its role and channels would follow; no bot here).
await page.click('button[aria-label="Rename Red Knights"]');
await page.fill('input[aria-label="New name for Red Knights"]', "Red Horde");
await page.click('.table button:has-text("Save")');
await page.waitForSelector('button[aria-label="Rename Red Horde"]');
log("renamed:", (await api("/api/admin/teams")).map((t) => t.name));
await page.click('button[aria-label="Rename Red Horde"]');
await page.fill('input[aria-label="New name for Red Horde"]', "Red Knights");
await page.click('.table button:has-text("Save")');
await page.waitForSelector('button[aria-label="Rename Red Knights"]');
await page.selectOption('select[aria-label="Knight Player\'s team"]', { label: "Red Knights" });
await page.waitForTimeout(500);
log("team members:", (await (await fetch(BASE + "/api/board")).json()).teams.map((t) => `${t.name}:${t.god}:${t.members}`));
await page.screenshot({ path: `${OUT}/teams.png` });

// 4. Items: a group belonging to the Lumbridge map region, an item in it, and a bad one.
await page.goto(BASE + "/#/manage-tasks");
await page.fill('input[placeholder^="New group"]', "Slayer");
await page.selectOption('select[aria-label="New group: add region"]', { label: "Lumbridge" });
await page.click('button:has-text("Add group")');
await page.waitForSelector('input[aria-label="Slayer name"]');
// A group can belong to several regions: add a second one, then take it off again.
const second = await page.$$eval('select[aria-label="Slayer: add region"] option', (os) => os.map((o) => o.textContent).filter((t) => t && !t.startsWith("+"))[0]);
await page.selectOption('select[aria-label="Slayer: add region"]', { label: second });
await page.waitForSelector(`button[aria-label="Remove ${second} from Slayer"]`);
log("two regions:", (await api("/api/admin/task-groups")).map((g) => `${g.name}→${g.territories.map((t) => t.name).join("+")}`));
await page.screenshot({ path: `${OUT}/tasks-two-regions.png` });
await page.click(`button[aria-label="Remove ${second} from Slayer"]`);
await page.waitForSelector(`button[aria-label="Remove ${second} from Slayer"]`, { state: "detached" });
await page.fill('input[placeholder^="Task"]', "Abyssal whip drop");
await page.selectOption('select[aria-label="Group"]', { label: "Slayer" });
await page.fill('input[placeholder="Damage"]', " 2D6 + 1 ");
await page.fill('input[aria-label="Note"]', "Must be a tradeable drop, not a reclaim");
await page.click('button:has-text("Add task")');
await page.waitForSelector("text=Abyssal whip drop");
await page.fill('input[placeholder^="Task"]', "Bad dice");
await page.fill('input[placeholder="Damage"]', "lots");
await page.click('button:has-text("Add task")');
await page.waitForSelector(".notice", { timeout: 5000 });
log("task error shown:", await page.locator(".notice").innerText());
log("groups:", (await api("/api/admin/task-groups")).map((g) => `${g.name}→${g.territories.map((t) => t.name).join("+")}`), "| tasks:", (await api("/api/admin/tasks")).map((t) => `${t.name}=${t.damage}`));
await page.screenshot({ path: `${OUT}/tasks.png` });

// 5. Public map now shows territories and the team legend.
await page.goto(BASE + "/");
await page.waitForSelector("path.leaflet-interactive");
log("public: territory shapes =", await page.locator("path.leaflet-interactive").count(), "| legend:", await page.locator(".legend li").allInnerTexts());
await page.screenshot({ path: `${OUT}/public.png` });

log("browser errors:", errors.length ? errors : "none");
await browser.close();
