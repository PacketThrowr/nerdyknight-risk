# NerdyKnights Risk

A team territory-capture game for the NerdyKnights OSRS clan. Teams attack territories on a map. A player claims a drop or a completed task with `/submit` in their team's Discord channel. The server rolls the task's dice at once and applies them to the territory the player chose, and the bot replies with a roll card: each die, the damage (or healing), the HP left, and whether the territory fell. At 0 HP the attacking team takes it. Admins then confirm each roll on the site, or deny it, which undoes it. Everything shows live on the public site.

**Who uses what:** players use Discord only: their team channel for `/submit`, `/targets`, `/territories`, `/tasks` and `/standings`. The website is public and read-only for them (map, standings, feed, teams, tasks). Only admins log in to the site, to build the board, confirm or deny rolls and set the rules.

## Status

| Milestone | What | State |
|---|---|---|
| 1. Skeleton | Discord login (admins from a Discord role), database, health checks, empty map, container image, CI | **done** |
| 2. Map builder | Upload a map image (tiled on the server), draw territories, group them into regions, link neighbours; manage teams, players and tasks | **done** |
| 3. Game engine + Discord | Submissions via Discord slash commands, admin review on the site, dice damage, captures, HP regeneration and points (set in the admin GUI), event log, live site; results posted to team channels | **done** |
| 4. Polish | Team-role sync, standings history, timeline replay, stats | next |

### Game rules (decided)

- A team may only attack a territory **linked** to one it owns. Links are drawn in the map builder.
- A task in a region's group damages only territories in that region, and **heals** the team's own territories there (up to max HP).
- At 0 HP the attacker **takes the territory at half its base HP** (a setting: half, base or max).
- Rolls apply **immediately**; an admin confirms them, and a denied roll is undone (HP, capture and points).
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
7. **Manage tasks:** make task groups (e.g. "Corrupted Gauntlet"), each optionally tied to a map region, then add the tasks with their damage dice (`1d6`, `2d4+1`, `3`) and group. Tasks in a group with a region only damage territories in that region; others count anywhere.

### Setting up Discord (once)

1. **Developer Portal → General Information:** copy the **Public Key** into `DISCORD_PUBLIC_KEY` in the host's `.env`; the bot token goes in `DISCORD_BOT_TOKEN`. Restart the app.
2. **Site → Settings → Discord bot:** use **Invite the bot** to add it to the server, then **Register slash commands**.
3. **Developer Portal → General Information → Interactions Endpoint URL:** paste the URL shown in Settings (`https://<site>/api/discord/interactions`) and save; Discord checks it right away.
4. **Manage teams:** create each team with a name and its god (Guthix, Saradomin, Zamorak, Armadyl, Bandos, Zaros or Seren; the colour starts as the god's). The bot creates the team's channel in a "NerdyKnights Risk" category and links it; renaming the team renames the channel. The bot needs **Manage Channels** for this (the invite link asks for it). Control who sees which channel with the category's and channels' permissions in Discord.
5. **Settings → Discord channels:** optionally an announcements channel (captures, start/pause) and a review channel (each roll as it's applied, with a link to confirm it, for admins).

### Running the game (admins)

1. **Starting land:** in the Map builder, select each team's starting territory and set "Held by". A team can only attack territories linked to land it holds.
2. **Settings:** set HP regeneration, points and the HP after a capture; add the map credit.
3. **Start the game** in Settings. While paused, `/submit` is refused and nothing regenerates or earns holding points; resuming doesn't pay out the paused time.
4. **Players** use `/submit` in their team channel: the task and target come from autocomplete lists (only valid targets; their own land in the task's region shows as "yours: heal"), plus a screenshot. Posting in a team's channel puts them on that team. The roll is applied straight away and the bot replies with the roll card.
5. **Submissions** (site): each applied roll with the Discord user, team, territory, item, dice and HP before → after. Check the screenshot, then **Confirm**, or **Deny** with a reason: the damage or healing is reversed, a capture goes back to the previous owner, and the points are taken back. If the territory has changed hands since, its owner and HP are left alone (the points still go) and the row says so. The team's channel is told what was undone.
6. The public site updates live. On the map, click a team's score to highlight its land and list its territories (with heal tasks) and what it can attack (with the tasks that count); click a territory to see who can attack it, from where, and which tasks damage or heal it.

### Rules in detail

- Damage is the task's dice roll; only the HP actually left counts for damage points (no overkill points).
- A task whose group is tied to a region only damages territories in that region (still only ones next to the team's land); `/submit` only offers those targets and checks them. The same tasks heal the team's own territories in that region, capped at max HP; healing earns no points. Tasks in no region attack anywhere but never heal. Deleting the region makes the group count anywhere; deleting a group makes its tasks ungrouped.
- A capture sets the territory's owner to the attacking team and its HP to half its base HP, rounded up (or its base or max HP: a setting).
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
