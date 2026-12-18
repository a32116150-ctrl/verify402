// Ten free checks a day, then a paid twin of the same gate. Receipt checks,
// emergency-stop calls and failed requests never use up the free checks.
import assert from "node:assert/strict";
import { test, after } from "node:test";

Object.assign(process.env, { TEST_OFFLINE: "1", TESTNET_DEMO_ENABLED: "1", X402_MODE: "testnet", BYPASS_PAYMENT: "1" });
delete process.env.FREE_GATE_DAILY_LIMIT;
const { app } = await import("../src/server.mjs");
const { canonicalStable, projectionCore, sha256Hex } = await import("../src/recovery.mjs");
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
after(() => { server.close(); setTimeout(() => process.exit(), 50).unref(); });
const post = async (path, body) => {
  const r = await fetch(`http://127.0.0.1:${server.address().port}${path}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
  });
  return { status: r.status, retryAfter: Number(r.headers.get("retry-after")), body: await r.json() };
};
const intent = {
  kind: "sign-in",
  message: "example.com wants you to sign in with your Ethereum account:\n0x9a48474B06554c25258B4bc3Def5A637cBF5AD4b\n\nURI: https://example.com\nVersion: 1\nChain ID: 1\nNonce: abcdef123456\nIssued At: 2026-12-18T00:00:00Z",
};

test("ten free checks, then 429 that names the paid twin", async () => {
  assert.equal((await post("/preflight", {})).status, 400, "a malformed request gets no verdict");
  let first;
  for (let i = 1; i <= 10; i += 1) {
    const r = await post("/preflight", intent);
    assert.equal(r.status, 200, `free check ${i}: ${JSON.stringify(r.body)}`);
    first ??= r;
  }
  const limited = await post("/preflight", intent);
  assert.equal(limited.status, 429);
  assert.equal(limited.body.code, "free_gate_daily_limit");
  assert.deepEqual(limited.body.paid, { method: "POST", path: "/preflight/paid", price: "$0.01" });
  assert.ok(limited.retryAfter > 0 && limited.retryAfter <= 86400);

  assert.equal((await post("/preflight/verify", { receipt: first.body.receipt })).status, 200, "receipts still verify");
  assert.equal((await post("/advisories", {})).status, 401, "emergency stop is not rate limited by free checks");

  const paid = await post("/preflight/paid", intent);
  assert.equal(paid.status, 200, JSON.stringify(paid.body));
  assert.equal(paid.body.verdict, first.body.verdict);
  assert.equal((await post("/preflight/verify", { receipt: paid.body.receipt })).status, 200, "a paid receipt verifies too");
  assert.equal((await post("/preflight/paid", {})).status, 400, "no verdict, no charge");
  // A settled payment is matched to its saved answer by this hash. If the sent
  // JSON does not hash to it, a retry of the paid call never gets its answer.
  assert.equal(sha256Hex(canonicalStable(projectionCore(paid.body))), paid.body.evidence_bundle.responseHash, "the sent answer matches the saved one");
});
