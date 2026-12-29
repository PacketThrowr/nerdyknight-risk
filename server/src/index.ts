import { loadConfig } from "./config.js";
import { createDb, runMigrations } from "./db/client.js";
import { deleteExpiredSessions } from "./auth/session.js";
import { buildApp } from "./app.js";
import { LiveBus } from "./game/bus.js";
import { tick } from "./game/engine.js";

const config = loadConfig();
const { db, sql } = createDb(config.DATABASE_URL);
await runMigrations(db);

const bus = new LiveBus();
const app = await buildApp({ config, db, sql, bus });
const cleanup = setInterval(() => void deleteExpiredSessions(db).catch(() => {}), 3_600_000);
// HP regeneration and holding points: whole intervals, so checking every
// minute is enough and missed minutes (restarts) catch up.
const ticker = setInterval(() => void tick(db, new Date(), bus).catch((err) => app.log.error({ err }, "game tick failed")), 60_000);

const shutdown = async () => {
  clearInterval(cleanup);
  clearInterval(ticker);
  await app.close();
  await sql.end({ timeout: 5 });
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

await app.listen({ host: "0.0.0.0", port: config.PORT });
