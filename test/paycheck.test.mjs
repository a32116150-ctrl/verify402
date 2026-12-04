// /.well-known/paycheck.json: payout wallets plus known-answer tests that
// replay exactly the example each paid listing publishes.
//
//   TEST_OFFLINE=1 TESTNET_DEMO_ENABLED=1 VERIFY402_LICENSE_BYPASS=1 node --test test/paycheck.test.mjs

import test, { after } from "node:test";
import assert from "node:assert/strict";

process.env.X402_MODE = "testnet";
process.env.ADVISORY_DB_PATH = ":memory:";

const { app } = await import("../src/server.mjs");
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

const PAID = ["/verify", "/safety", "/route", "/depth", "/assure", "/quotecheck"];

async function listingExample(path) {
  const r = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  assert.equal(r.status, 402, `${path} answers 402 to an empty body`);
  const pr = JSON.parse(Buffer.from(r.headers.get("payment-required"), "base64").toString("utf8"));
  return pr.extensions.bazaar.info.input.body;
}

test("paycheck.json declares the payout wallets and a test per paid endpoint", async () => {
  const r = await fetch(`${base}/.well-known/paycheck.json`);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.payTo.length, 2);
  assert.ok(j.payTo.every((w) => typeof w === "string" && w.length >= 32));
  assert.deepEqual(Object.keys(j.tests).sort(), [...PAID].sort());
  for (const path of PAID) {
    const [t] = j.tests[path];
    assert.equal(t.method, "POST");
    assert.ok(t.expect.length >= 2, `${path} checks at least two facts`);
    for (const e of t.expect) {
      assert.match(e.path, /^\$\.[a-zA-Z.]+$/);
      assert.ok(["boolean", "number", "string"].includes(typeof e.equals), `${path} ${e.path} is an exact value`);
    }
    assert.deepEqual(t.body, await listingExample(path), `${path}: the test replays the listing example`);
  }
});

test("listing examples stay valid: the quote check example is a 1:1 stablecoin offer", async () => {
  const qc = await listingExample("/quotecheck");
  assert.equal(qc.tokenIn, "USDC");
  assert.equal(qc.tokenOut, "USDT");
  assert.equal(qc.quotedOut, qc.amountIn);
  const assure = await listingExample("/assure");
  assert.equal(assure.chainId, 1, "the bundle example runs on Ethereum, where its token exists");
  assert.equal(assure.quotecheck.tokenOut, "USDT");
});
