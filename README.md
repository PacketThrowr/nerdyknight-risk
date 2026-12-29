# NerdyKnights Risk

A team territory-capture game for the NerdyKnights OSRS clan. Teams fight over regions on a map. Each region has its own Discord channel, shared by every team. A player who gets one of a region's items uses `/submit` there: a form opens with the region's items, they pick theirs, attach a screenshot (required) and send it. The bot opens a thread with the claim and **Approve** / **Deny** buttons for staff. On approval the bot rolls the item's dice and posts a roll card in the thread: each die, the damage (or healing), the HP left, and whether the region fell. At 0 HP the attacking team takes it. Everything shows live on the public site.

**Who uses what:** players use Discord only: `/submit` in a region's channel to claim, and `/targets`, `/territories`, `/tasks` and `/standings` anywhere (answered privately). Their team is the team role they have in Discord. Staff (the `staff` role, or the role picked in Settings) approve or deny claims in the claim's thread. The website is public and read-only for players (map, standings, feed, teams, items). Only admins log in to the site, to build the board, review claims and set the rules.

## Status

| Milestone | What | State |
|---|---|---|
| 1. Skeleton | Discord login (admins from a Discord role), database, health checks, empty map, container image, CI | **done** |
| 2. Map builder | Upload a map image (tiled on the server), draw territories, group them into regions, link neighbours; manage teams, players and tasks | **done** |
| 3. Game engine + Discord | Submissions via Discord slash commands, admin review on the site, dice damage, captures, HP regeneration and points (set in the admin GUI), event log, live site; results posted to team channels | **done** |
| 4. Polish | Team-role sync, standings history, timeline replay, stats | next |

### Game rules (decided)

- A team may only attack a region **linked** to one it holds (links are drawn in the map builder). A team that holds **nothing** may attack **any** region, to get back in.
- Each region has its own items (item groups belong to a region). They damage that region, or **heal** it for the team that holds it (up to max HP). Items in no region count against any region a team can attack, but never heal.
- Claims are rolled only when **staff approve** them. At 0 HP the attacker **takes the region at half its base HP** (a setting: half, base or max).
- Captured territories **regain HP** over time. The rate and cap are set in the admin GUI.
- **Points** (for holding territory, captures and so on) are set in the admin GUI.

## Layout

```
server/   Fastify API (TypeScript): Discord OAuth, sessions, game logic; serves the built web app
  src/db/schema.ts   Drizzle schema; migrations in server/drizzle (applied at startup)
web/      React + Vite + Leaflet (flat-map CRS, for an uploaded image)
scripts/test.sh      typecheck + tests + build in containers (Postgres 18, Node 24)
e2e/run.sh           browser test (Playwright): builder, admin pages, and a full round with signed Discord interactions
Dockerfile           one image for the web app and API
.github/workflows/image.yml   tests, then pushes ghcr.io/packetthrowr/nerdyknight-risk:<sha> and :main
```

## Develop

Nothing needs installing locally except Docker:

```bash
./scripts/test.sh            # typecheck, tests against a throwaway Postgres, production build
./e2e/run.sh                 # full stack + Chromium: draws territories, links them, etc.; screenshots in e2e/out/
```

### Using the map builder (admins)

1. **Map builder → Map image:** upload the map (PNG, JPEG or WebP, up to 16384 px a side). It's cut into tiles in the background; the first map becomes the board.
2. **Regions:** add the regions (name and colour).
3. **Draw territory:** click the corners on the map, then click the first corner again to finish. Name it, pick its region and HP.
4. **Link neighbours:** click a territory, then each of its neighbours. Clicking an existing neighbour unlinks it. A territory without links can't be attacked.
5. **Select:** click a territory to rename it, change its region or HP, reshape it ("Edit shape"), or remove links.
6. **Teams:** create teams and pick each player's team (players appear after their first login).
7. **Manage tasks:** make item groups (e.g. "Corrupted Gauntlet"), each belonging to a map region, then add the items with their dice (`1d6`, `2d4+1`, `3`) and group. The `/submit` form lists at most 25 items per region.

### Setting up Discord (once)

1. **Developer Portal → General Information:** copy the **Public Key** into `DISCORD_PUBLIC_KEY` in the host's `.env`; the bot token goes in `DISCORD_BOT_TOKEN`. Restart the app.
2. **Site → Settings → Discord bot:** use **Invite the bot** to add it to the server, then **Register slash commands**.
3. **Developer Portal → General Information → Interactions Endpoint URL:** paste the URL shown in Settings (`https://<site>/api/discord/interactions`) and save; Discord checks it right away.
4. **Manage teams:** create all the teams with a name and god each (Guthix, Saradomin, Zamorak, Armadyl, Bandos, Zaros or Seren; the colour starts as the god's). Nothing happens in Discord until you press **Push to Discord** (on Manage teams or in Settings), which sets them all up at once, and later renames or recolours: each team gets a **role** (give it to the team's players: it decides their team), and a team **chat** and **voice** channel in the "NerdyKnights Risk — Teams" category, which only that role and staff can see. **Rename** renames the role and both channels at the next push; the page lists what the next push will do, and pushing again is always safe. The bot needs everything the invite link asks for (if it was invited before, use the link again: a bot can only grant permissions it has), and its own role must sit above the team roles.
5. **Continents and region channels:** in the Map builder, group map regions into **continents** (e.g. Misthalin); each continent is a Discord category named after it. At the push, every map region without a channel gets one in its continent's category ("NerdyKnights Risk — Regions" if it has none), and renamed regions, moved regions and renamed or deleted continents follow. Region channels are seen only by team roles and staff (not even readable by anyone else). Team, region and continent edits all wait for **Push to Discord** (on Manage teams, the Map builder and Settings, which lists what it will do); pushing again is always safe and recreates anything deleted in Discord.
6. **Settings → Discord:** the staff role (default: a role named "staff"; changing it applies at once to every team and region channel, without pushing anything else), and optionally an announcements channel (captures, start/pause) and a review channel (a link to each new claim's thread).

### Running the game (admins)

1. **Starting land:** in Settings, set **touching regions per team** and press **Randomize starting regions** (while paused): every region on the map is dealt out to the teams as evenly as possible, each team getting at least that many regions that touch each other, the rest anywhere, all at base HP. Deal again until you like it. Or set owners one by one in the Map builder ("Held by").
2. **Settings:** set HP regeneration, points and the HP after a capture; add the map credit.
3. **Event dates and notices** (Settings → Game): set the start and end; the game starts itself at the start and stops at the end, and the map shows a countdown. Pick which team chats get time notices and which ones (start, 48 hours left, 24 hours left, end; the end notice lists the final standings unless points are hidden). Each notice goes out once; a time more than 3 hours past isn't acted on (except stopping at the end). **Hide team points** shows ??? to players on the map, the Teams page and /standings (and leaves points out of the public API); admins still see them, marked 🔒.
4. **Start the game** in Settings (or let the start time do it). While paused, `/submit` is refused and nothing regenerates or earns holding points; resuming doesn't pay out the paused time.
4. **Players** use `/submit` in a region's channel. The form lists the items their team can use there (to attack, or to heal if they hold it); it isn't offered if the region isn't next to their land. They pick the item, attach a screenshot and send it; the bot opens a thread on the region channel with the claim, the screenshot and the buttons (pinging the staff role if one is set).
5. **Staff** press **Approve & roll** (the dice are rolled, the roll card is posted in the thread, the buttons go, the thread is marked ✅) or **Deny** (they're asked why; the player is told in the thread; marked ❌). Only the staff role can press them. The same can be done on the site's **Submissions** page, which also lists every claim with the Discord user, team, region, item, dice and HP, and can **Undo** an approved roll: the damage or healing is reversed, a capture goes back to the previous owner, and the points are taken back (if the region has changed hands since, its owner and HP are left alone and the row says so).
7. The public site updates live. The ⚙ on the map sets how strongly regions are shaded (remembered per browser); clicking a region zooms to it. On the map, click a team's score to highlight its land and list its regions (with heal items) and what it can attack (with the items that count); click a region to see who can attack it, from where, which items damage or heal it, and a link to its Discord channel.

### Rules in detail

- Dice: `1d6`, `2d4+1`, `3d8-2`, a flat number, or keep highest/lowest: `2d3kh1` rolls two d3s and keeps the higher (advantage), `2d3kl1` the lower (disadvantage), `4d6kh3+2` keeps the best three plus 2. The roll card shows every die, the dropped ones crossed out. A roll can come out to 0 (`1d3-2` deals 0, 0 or 1; anything below 0 counts as 0), but an item's best roll must be at least 1.
- Damage is the task's dice roll; only the HP actually left counts for damage points (no overkill points).
- A region with no active items of its own is **not needed by the gods**: it can't be dealt, given to a team ("Held by"), or attacked (even by a team with no land), and the map's side panel says so. Give it items to bring it into play.
- A region's items only count against that region; they heal it (capped at max HP, no points) when the claiming team holds it. Deleting the region makes its group count anywhere; deleting a group makes its items ungrouped.
- A capture sets the region's owner to the attacking team and its HP to half its base HP, rounded up (or its base or max HP: a setting). A team that loses its last region is told in its channel that it can now attack anywhere.
- Rules are checked when the claim is made and again when it's approved (the board may have changed in between); two approvals against one region apply one after the other.
- Regeneration and holding points are applied in whole intervals by a ticker every minute; missed minutes (restarts) catch up, paused time doesn't.
- Every change is in the event log (the public feed), and every point is in the points ledger, so totals can be traced.

After changing `server/src/db/schema.ts`, generate a migration (inside Node 24), then commit the new file in `server/drizzle/`:

```bash
docker run --rm -u $(id -u):$(id -g) -e HOME=/tmp -v "$PWD":/app -w /app/server \
  node:24.24.0-trixie-slim npx drizzle-kit generate --name <what-changed>
```

## Deployment

Runs with Docker Compose on dmz-host (10.1.40.40): the app, Postgres 18 and a nightly `pg_dump`. The stack is in the `iac` repo at `docker/nerdyknight-risk/` and is copied to `/appdata/nerdyknight-risk/` on the host, with secrets in a `.env` beside it there only (template: `.env.example`).

## Configuration

All configuration comes from the environment (the host's `.env`), never git.

| Variable | Required | Meaning |
|---|---|---|
| `PUBLIC_URL` | yes | Public address, e.g. `https://risk.gudnetworks.com`. The Discord redirect is `PUBLIC_URL/api/auth/callback`, which must be added in the Discord Developer Portal (OAuth2 → Redirects) |
| `DATABASE_URL` | yes | Postgres URL (built by the compose file from `POSTGRES_PASSWORD`) |
| `DISCORD_CLIENT_ID` | yes | Discord application ID |
| `DISCORD_CLIENT_SECRET` | yes | Discord OAuth2 client secret |
| `DISCORD_GUILD_ID` | no | The clan's Discord server: only its members can log in |
| `DISCORD_ADMIN_ROLE_ID` | no | Members with this role are admins (re-checked at every login; only admins can log in) |
| `DISCORD_PUBLIC_KEY` | for the bot | Discord app's public key: verifies slash commands sent to `/api/discord/interactions` |
| `DISCORD_BOT_TOKEN` | for the bot | Lets the bot post results and list the server's channels |
| `ADMIN_DISCORD_IDS` | no | Comma-separated Discord user IDs that are always admins |
| `SESSION_TTL_DAYS` | no | Login lifetime, default 30 |
| `DATA_DIR` | no | Uploaded maps and tiles, default `/data` (`/appdata/nerdyknight-risk/data` on the host) |
| `PORT` | no | Default 8080 |

## Art

God symbols (`web/public/gods/`) are from the OSRS Wiki's [Gods](https://oldschool.runescape.wiki/w/Gods) page, © Jagex.

## Map art

Admins upload the map image in the map builder (milestone 2). The OSRS world map belongs to Jagex: use art you're allowed to use for a non-commercial clan event, and credit it on the map.
