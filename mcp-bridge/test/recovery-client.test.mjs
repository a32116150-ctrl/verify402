// The real payer (axios, policy, guard, EIP-712 signature) against a local shop
// that loses answers. A throwaway key, no network, no money.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { decodePaymentSignatureHeader, encodePaymentRequiredHeader } from "../x402-client.mjs";
import { DEFAULT_PAY_TO, DEMO_NETWORK, DEMO_USDC } from "../payment-policy.mjs";

let script = []; // what the shop does with each request, in order
let seen = [];
let timeoutSeconds = 300;
const server = http.createServer((req, res) => {
  const header = req.headers["payment-signature"];
  const nonce = header ? decodePaymentSignatureHeader(header).payload.authorization.nonce : null;
  seen.push({ key: req.headers["x-idempotency-key"], nonce });
  const step = script.shift();
  if (step === "drop") return req.socket.destroy();
  if (step === "402") {
    res.setHeader("PAYMENT-REQUIRED", encodePaymentRequiredHeader({
      x402Version: 2,
      resource: { url: `${process.env.VERIFY402_URL}/verify` },
      accepts: [{ scheme: "exact", network: DEMO_NETWORK, amount: "50000", asset: DEMO_USDC, payTo: DEFAULT_PAY_TO, maxTimeoutSeconds: timeoutSeconds, extra: { name: "USDC", version: "2" } }],
    }));
    res.statusCode = 402;
    return res.end("{}");
  }
  res.setHeader("content-type", "application/json");
  if (step === "409") {
    res.statusCode = 409;
    res.setHeader("Retry-After", "1");
    return res.end(JSON.stringify({ code: "settlement_pending", conflict: "operation_in_flight" }));
  }
  return res.end(JSON.stringify({ ok: true }));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
test.after(() => server.close());

process.env.EVM_PRIVATE_KEY = "0x" + "11".repeat(32);
process.env.VERIFY402_URL = `http://127.0.0.1:${server.address().port}`;
process.env.VERIFY402_NETWORKS = DEMO_NETWORK;
const { createBridgePaidClient, runPaidTool } = await import("../index.mjs");

const nonces = () => [...new Set(seen.map((s) => s.nonce).filter(Boolean))];
const keys = () => new Set(seen.map((s) => s.key)).size;
async function play(steps) {
  script = steps;
  seen = [];
  const client = await createBridgePaidClient();
  return () => runPaidTool({ tool: "verify_arbitrage", client, body: { chainId: 1 } });
}

test("paid, answer lost, 409, answer: one key, one signature", async () => {
  const buy = await play(["402", "drop", "409", "200"]);
  assert.equal((await buy()).data.ok, true);
  assert.equal(keys(), 1);
  assert.equal(nonces().length, 1);
});

test("the paid request never arrived: the SAME signature is sent again", async () => {
  const buy = await play(["402", "drop", "402", "200"]);
  assert.equal((await buy()).data.ok, true);
  assert.equal(seen.filter((s) => s.nonce).length, 2);
  assert.equal(nonces().length, 1, "a second signature could be a second charge");
});

test("the next tool call continues an unclear payment", async () => {
  const buy = await play(["402", "drop", "drop", "drop", "409", "200"]);
  await assert.rejects(buy, /DO NOT PAY AGAIN/);
  assert.equal((await buy()).data.ok, true);
  assert.equal(keys(), 1);
  assert.equal(nonces().length, 1);
});

test("an expired signature is not replaced by a new one without telling anybody", async () => {
  timeoutSeconds = 5;
  const buy = await play(["402", "drop", "402", "402", "200"]);
  await assert.rejects(buy, /STOP: check the wallet/);
  assert.equal(nonces().length, 1);
  timeoutSeconds = 300;
  assert.equal((await buy()).data.ok, true, "the next call is a new purchase");
  assert.equal(nonces().length, 2);
  assert.equal(keys(), 2);
});
