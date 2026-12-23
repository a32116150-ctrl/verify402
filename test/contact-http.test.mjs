// The contact route on the real app. No request here reaches a mail server:
// each one is refused or ignored before that.
import { test, after } from "node:test";
import assert from "node:assert/strict";

process.env.CONTACT_SMTP_USER = "desk@example.com";
process.env.CONTACT_SMTP_PASS = "not-a-real-password";
const { app } = await import("../src/server.mjs");
const server = app.listen(0, "127.0.0.1");
await new Promise((ok) => server.once("listening", ok));
after(() => { server.close(); server.closeAllConnections(); setTimeout(() => process.exit(process.exitCode || 0), 50).unref(); });

const send = async (body) => {
  const r = await fetch(`http://127.0.0.1:${server.address().port}/contact/send`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  return { status: r.status, cache: r.headers.get("cache-control"), ...(await r.json()) };
};

test("contact route: free, says what is wrong, and stops a burst", async () => {
  const bad = await send({ topic: "question", email: "nope", body: "hello" });
  assert.deepEqual([bad.status, bad.code, bad.cache], [400, "invalid_email", "no-store"]);
  assert.equal((await send({ topic: "x", email: "a@b.co", body: "hello" })).code, "invalid_topic");
  assert.equal((await send({ topic: "question", email: "a@b.co", body: "" })).code, "empty_message");
  assert.deepEqual((await send({ website: "x" })).delivered, true);
  await send({});
  const burst = await send({ topic: "question", email: "a@b.co", body: "hello" });
  assert.deepEqual([burst.status, burst.error], [429, "rate_limited"]);
});
