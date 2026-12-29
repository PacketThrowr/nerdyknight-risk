import { loadConfig } from "./config.js";
import { createDb, runMigrations } from "./db/client.js";
import { deleteExpiredSessions } from "./auth/session.js";
import { buildApp } from "./app.js";

const config = loadConfig();
const { db, sql } = createDb(config.DATABASE_URL);
await runMigrations(db);

const app = await buildApp({ config, db, sql });
const cleanup = setInterval(() => void deleteExpiredSessions(db).catch(() => {}), 3_600_000);

const shutdown = async () => {
  clearInterval(cleanup);
  await app.close();
  await sql.end({ timeout: 5 });
  process.exit(0);
};
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);

await app.listen({ host: "0.0.0.0", port: config.PORT });
