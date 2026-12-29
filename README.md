# NerdyKnights Risk

A team territory-capture game for the NerdyKnights OSRS clan. Teams attack territories on a map. A player posts a drop or a completed task in Discord, and an admin approves it. The server then rolls the task's damage dice against a territory the team is attacking. At 0 HP the territory changes hands. Everything shows live on a public map.

## Status

| Milestone | What | State |
|---|---|---|
| 1. Skeleton | Discord login (admins from a Discord role), database, health checks, empty map, container image, CI | **done** |
| 2. Map builder | Upload a map image (tiled on the server), draw territories, group them into regions, link neighbours; manage teams, players and tasks | **done** |
| 3. Game engine | Submissions, approval, dice damage, captures, HP regeneration and points (both set in the admin GUI), event log, live map updates | next |
| 4. Discord bot | Submissions from a channel, capture announcements, team-role sync | |
| 5. Polish | Standings, timeline replay, stats | |

### Game rules (decided)

- A team may only attack a territory **linked** to one it owns. Links are drawn in the map builder.
- Captured territories **regain HP** over time. The rate and cap are set in the admin GUI.
- **Points** (for holding territory, captures and so on) are set in the admin GUI.

## Layout

```
server/   Fastify API (TypeScript): Discord OAuth, sessions, game logic; serves the built web app
  src/db/schema.ts   Drizzle schema; migrations in server/drizzle (applied at startup)
web/      React + Vite + Leaflet (flat-map CRS, for an uploaded image)
scripts/test.sh      typecheck + tests + build in containers (Postgres 18, Node 24)
e2e/run.sh           browser test (Playwright) of the map, builder, teams and tasks pages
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
7. **Tasks:** list the tasks and their damage dice (`1d6`, `2d4+1`, `3`).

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
| `DISCORD_ADMIN_ROLE_ID` | no | Members with this role are admins (re-checked at every login) |
| `ADMIN_DISCORD_IDS` | no | Comma-separated Discord user IDs that are always admins |
| `SESSION_TTL_DAYS` | no | Login lifetime, default 30 |
| `DATA_DIR` | no | Uploaded maps and tiles, default `/data` (`/appdata/nerdyknight-risk/data` on the host) |
| `PORT` | no | Default 8080 |

## Map art

Admins upload the map image in the map builder (milestone 2). The OSRS world map belongs to Jagex: use art you're allowed to use for a non-commercial clan event, and credit it on the map.
