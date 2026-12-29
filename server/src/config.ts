import { z } from "zod";

// All settings come from the environment (Kubernetes Secrets/ConfigMap in the
// cluster). Nothing sensitive has a default.
const csv = z
  .string()
  .optional()
  .transform((v) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : []));

const schema = z.object({
  NODE_ENV: z.string().default("production"),
  PORT: z.coerce.number().int().default(8080),
  // Public address of the site, e.g. https://risk.gudnetworks.com. Used for the
  // Discord redirect URL and to decide whether cookies are Secure.
  PUBLIC_URL: z.string().url(),
  DATABASE_URL: z.string().min(1),
  DISCORD_CLIENT_ID: z.string().min(1),
  DISCORD_CLIENT_SECRET: z.string().min(1),
  // The clan's Discord server. When set, only its members can log in, and
  // members with DISCORD_ADMIN_ROLE_ID are admins.
  DISCORD_GUILD_ID: z.string().optional(),
  DISCORD_ADMIN_ROLE_ID: z.string().optional(),
  // Discord user IDs that are always admins (bootstrap, before roles exist).
  ADMIN_DISCORD_IDS: csv,
  // The bot. The public key verifies the slash-command requests Discord sends
  // to /api/discord/interactions; the token lets the bot post messages.
  DISCORD_PUBLIC_KEY: z.string().regex(/^[0-9a-f]{64}$/i).optional(),
  DISCORD_BOT_TOKEN: z.string().optional(),
  SESSION_TTL_DAYS: z.coerce.number().int().positive().default(30),
  // Where uploaded maps and their tiles are stored (a PVC in the cluster).
  DATA_DIR: z.string().default("/data"),
  // Built frontend, served by the API process.
  WEB_DIR: z.string().optional(),
});

export type Config = z.infer<typeof schema>;

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  // An empty variable means "not set" (Compose passes unset ${VAR:-} as "").
  const cleaned = Object.fromEntries(Object.entries(env).filter(([, v]) => v !== undefined && v !== ""));
  const parsed = schema.safeParse(cleaned);
  if (!parsed.success) {
    const problems = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`);
    throw new Error(`Invalid configuration:\n  ${problems.join("\n  ")}`);
  }
  return parsed.data;
}
