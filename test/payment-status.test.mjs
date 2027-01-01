// POST /payment/status: "is it safe to pay again?" Offline: both chains and the
// payment service are stubs; the server is the real one, in its own process.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { generateKeyPairSync, randomBytes, sign as edSign } from "node:crypto";

const SELF = fileURLToPath(import.meta.url);
if (process.argv[2] === "server") {
  const { app } = await import("../src/server.mjs");
  const s = app.listen(0, "127.0.0.1", () => process.send({ port: s.address().port }));
} else {
  const { paymentToCheck } = await import("../src/payment-status.mjs");
  const { AUTHORIZATION_USED, AUTHORIZATION_CANCELED } = await import("../src/evm-payment.mjs");
  const { base58 } = await import("../src/solana-payment.mjs");

  const EVM = "eip155:84532"; const SVM = "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1";
  const USDC = "0x036CbD53842c5426634e7929541eC2318f3dCF7e";
  const TX = "0x" + "77".repeat(32);
  const PAYER = "0x" + "22".repeat(20);
  const now = Math.floor(Date.now() / 1000);
  let w = {};

  const stub = (answer) => new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      let raw = ""; req.on("data", (d) => { raw += d; });
      req.on("end", () => { const [status, value] = answer(req, raw ? JSON.parse(raw) : {}); res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); });
    });
    test.after(() => { s.closeAllConnections(); s.close(); });
    s.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${s.address().port}`));
  });
  const evmRpc = await stub((_q, m) => {
    if (w.down) return [503, {}];
    let result = "0x14a34";
    if (m.method === "eth_call") result = `0x${(w.event ? "1" : "0").padStart(64, "0")}`;
    if (m.method === "eth_getBlockByNumber") result = { number: "0x10", hash: "0x" + "ab".repeat(32), timestamp: `0x${(m.params[0] === "0x1" ? now - 600 : now).toString(16)}`, transactions: [] };
    if (m.method === "eth_getLogs") result = w.event === "lost" ? [] : [{ topics: [w.event, m.params[0].topics[1], m.params[0].topics[2]], transactionHash: TX, blockNumber: w.fresh ? "0x10" : "0x1" }];
    return [200, { jsonrpc: "2.0", id: m.id, result }];
  });
  const solRpc = await stub((_q, m) => {
    let result = null;
    if (m.method === "getSlot") result = 777;
    if (m.method === "getBlockTime") result = now;
    if (m.method === "isBlockhashValid") result = { value: m.params[1].commitment === "finalized" ? !w.dead && !w.tooNew : !w.dead };
    if (m.method === "getSignaturesForAddress") result = w.sol ? [{ signature: "txid", blockTime: now }] : [];
    if (m.method === "getTransaction") result = { transaction: { signatures: ["fee", w.sig] }, meta: { err: w.sol === "err" ? { x: 1 } : null } };
    return [200, { jsonrpc: "2.0", id: m.id, result }];
  });
  const facilitator = await stub(() => [200, { kinds: [
    { x402Version: 2, scheme: "exact", network: EVM },
    { x402Version: 2, scheme: "exact", network: SVM, extra: { feePayer: "11111111111111111111111111111111" } },
  ], extensions: [], signers: {} }]);

  const servers = [];
  test.after(() => { for (const c of servers) c.kill("SIGKILL"); });
  async function start(env) {
    const child = fork(SELF, ["server"], { env: {
      PATH: process.env.PATH, HOME: process.env.HOME, NODE_OPTIONS: "--no-warnings", X402_MODE: "testnet", TESTNET_DEMO_ENABLED: "1",
      FACILITATOR_URL: facilitator, BASE_SEPOLIA_RPC_URL: evmRpc, PAYMENT_LOG_RPC_URL: evmRpc, SOLANA_RPC_URL: solRpc, ...env,
    }, stdio: ["ignore", "ignore", "ignore", "ipc"] });
    servers.push(child);
    const { port } = await new Promise((resolve, reject) => { child.once("message", resolve); child.once("exit", (c) => reject(new Error(`server exited ${c}`))); });
    return async (body) => {
      const r = await fetch(`http://127.0.0.1:${port}/payment/status`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
      const text = await r.text(); let b = {}; try { b = JSON.parse(text); } catch { /* HTML 404 */ }
      return { status: r.status, b, required: r.headers.get("payment-required") };
    };
  }
  const [off, walled, ask] = await Promise.all([
    start({}), start({ PAYMENT_STATUS_PRICE: "$0.01" }), start({ PAYMENT_STATUS_PRICE: "$0.01", BYPASS_PAYMENT: "1" }),
  ]);

  const authorization = (validBefore = now + 100) => ({ from: PAYER, to: "0x" + "33".repeat(20), value: "10000", validAfter: "0", validBefore: String(validBefore), nonce: "0x" + "44".repeat(32) });
  const proof = (extra = {}, accepted = {}) => Buffer.from(JSON.stringify({ x402Version: 2, accepted: { network: EVM, asset: USDC, ...accepted }, payload: { signature: "0x" + "55".repeat(65), authorization: authorization(), ...extra } })).toString("base64");
  const fields = (validBefore) => ({ network: EVM, payer: PAYER, nonce: "0x" + "44".repeat(32), validBefore });
  function solana() {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const payer = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
    const message = Buffer.concat([Buffer.from([0x80, 2, 0, 1, 3]), randomBytes(32), payer, randomBytes(32), randomBytes(32), Buffer.from([1, 2, 2, 0, 1, 4, 3, 1, 2, 3, 0])]);
    const signature = edSign(null, message, privateKey);
    w.sig = base58(signature);
    return Buffer.concat([Buffer.from([2]), Buffer.alloc(64), signature, message]).toString("base64");
  }

  test("without a price the route does not exist", async () => {
    assert.equal((await off({})).status, 404);
    assert.equal((await off({ payment: proof() })).status, 404);
  });

  test("with a price: 402 for that price; a payment we cannot look up is refused before it", async () => {
    const r = await walled({});
    assert.equal(r.status, 402);
    const c = JSON.parse(Buffer.from(r.required, "base64"));
    assert.ok(c.accepts.every((a) => a.amount === "10000"));
    assert.equal((await walled({ payment: proof() })).status, 402);
    for (const [body, code] of [
      [{ payment: "nonsense" }, "invalid_payment"],
      [{ ...fields(now), network: undefined }, "missing_network"],
      [{ payment: proof({}, { network: "eip155:137" }) }, "unsupported_network"],
      [{ payment: proof({}, { asset: "0x" + "99".repeat(20) }) }, "unsupported_asset"],
      [{ payment: proof({ authorization: undefined, permit2Authorization: {} }) }, "unsupported_payment"],
      [{ ...fields(undefined) }, "invalid_validBefore"],
      [{ ...fields(now), nonce: "0x12" }, "invalid_nonce"],
      [{ network: SVM, transaction: "AAAA", signedAt: now }, "invalid_transaction"],
    ]) {
      const bad = await walled(body);
      assert.equal(bad.status, 400, code); assert.equal(bad.b.code ?? bad.b.error, code);
    }
  });

  test("Base: paid, cancelled, still possible, out of time", async () => {
    w = { event: AUTHORIZATION_USED };
    const paid = await ask({ payment: proof() });
    assert.equal(paid.status, 200, JSON.stringify(paid.b));
    assert.deepEqual([paid.b.status, paid.b.safeToPayAgain, paid.b.transaction], ["paid", false, TX]);
    assert.equal(JSON.stringify(paid.b).includes("55".repeat(65)), false, "the signature is not echoed");
    w = { event: AUTHORIZATION_CANCELED };
    assert.deepEqual((({ status, safeToPayAgain, reason }) => [status, safeToPayAgain, reason])((await ask({ payment: proof() })).b), ["never_paid", true, "cancelled"]);
    w = { event: AUTHORIZATION_CANCELED, fresh: true };
    const { b: held } = await ask({ payment: proof() });
    assert.deepEqual([held.status, held.safeToPayAgain, held.reason, held.transaction], ["cancelled_not_final", false, "cancelled_not_final", TX]);
    assert.doesNotMatch(held.advice, /can still collect/, "a cancelled payment cannot be collected");
    w = {};
    const open = await ask(fields(now + 100));
    assert.deepEqual([open.b.status, open.b.safeToPayAgain], ["can_still_be_paid", false]);
    assert.equal((await ask(fields(now - 30))).b.status, "can_still_be_paid", "one minute of chain time after the deadline");
    const over = await ask(fields(now - 60));
    assert.deepEqual([over.b.status, over.b.safeToPayAgain, over.b.reason], ["never_paid", true, "expired"]);
    assert.ok(over.b.notChecked.length && over.b.signature);
  });

  test("Solana: paid, failed on chain, still possible, out of time; a blockhash too new for the finalized view is not dead", async () => {
    const transaction = solana(); const old = { network: SVM, transaction, signedAt: now - 600 };
    const say = async (state, body = old) => { w = { sig: w.sig, ...state }; const { b } = await ask(body); return [b.status, b.safeToPayAgain]; };
    assert.deepEqual(await say({ sol: "ok" }), ["paid", false]);
    assert.deepEqual(await say({ sol: "err" }), ["never_paid", true]);
    assert.deepEqual(await say({}), ["can_still_be_paid", false]);
    assert.deepEqual(await say({ dead: true }), ["never_paid", true]);
    assert.deepEqual(await say({ tooNew: true }), ["can_still_be_paid", false]);
    assert.deepEqual(await say({ dead: true }, { ...old, signedAt: now - 5 }), ["can_still_be_paid", false], "too soon to call it dead");
  });

  test("the chain cannot prove it: an error that says do not pay again, never an answer", async () => {
    for (const state of [{ down: true }, { event: "lost" }]) {
      w = state;
      const r = await ask({ payment: proof() });
      assert.equal(r.status, 503); assert.equal(r.b.error, "payment_unproven");
      assert.match(r.b.message, /no charge/); assert.equal(r.b.safeToPayAgain, undefined);
    }
  });

  test("with a price it is listed for agents, without one it is not", async () => {
    const { buildOpenapi } = await import("../src/openapi.mjs");
    const { buildServiceManifest } = await import("../src/manifest.mjs");
    const { PRICE_DEFAULTS } = await import("../src/contract.mjs");
    const listed = () => [Boolean(buildOpenapi(PRICE_DEFAULTS).paths["/payment/status"]), buildServiceManifest().paymentRequirements.pricing.paymentStatus?.priceUsd];
    assert.deepEqual(listed(), [false, undefined]);
    process.env.PAYMENT_STATUS_PRICE = "$0.01";
    try { assert.deepEqual(listed(), [true, 0.01]); } finally { delete process.env.PAYMENT_STATUS_PRICE; }
  });

  test("a payment object works like its base64 form", () => {
    const rail = { evmNetwork: EVM, svmNetwork: SVM, evmAsset: USDC };
    const asText = paymentToCheck({ payment: proof() }, rail);
    assert.deepEqual(paymentToCheck({ payment: JSON.parse(Buffer.from(proof(), "base64")) }, rail), asText);
  });
}
