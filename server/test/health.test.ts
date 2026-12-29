import { afterAll, beforeAll, expect, test } from "vitest";
import { fakeDiscord, setup, testConfig } from "./helpers.js";

let ctx: Awaited<ReturnType<typeof setup>>;
beforeAll(async () => {
  ctx = await setup(testConfig(), fakeDiscord({ user: { id: "1", username: "a", member: null } }));
});
afterAll(() => ctx.close());

test("liveness and readiness", async () => {
  expect((await ctx.app.inject("/api/health")).json()).toEqual({ status: "ok" });
  const ready = await ctx.app.inject("/api/health/ready");
  expect(ready.statusCode).toBe(200);
  expect(ready.json().checks.database).toBe("ok");
});

test("unknown API paths are JSON 404s", async () => {
  const res = await ctx.app.inject("/api/nope");
  expect(res.statusCode).toBe(404);
  expect(res.json()).toEqual({ error: "not_found" });
});
