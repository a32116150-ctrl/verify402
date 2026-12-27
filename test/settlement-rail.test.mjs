// A lost settlement must be looked up on the chain the caller PAID on.
//
// The request's chainId is the chain being analysed, and it is often not the
// payment chain: the published /verify example asks about Ethereum and is paid
// on Base. Reading the analysed chain finds no such authorization, concludes
// "not settled", and lets the same operation be charged again.
//
// Real server app and real x402 middleware. Local stubs: a facilitator that
// settles and then hangs up, one RPC per chain, and the paid engine.

import assert from "node:assert/strict";
import http from "node:http";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const MODE = process.argv[2];

if (!MODE) {
  let failed = 0;
  for (const mode of ["testnet", "mainnet"]) {
    const dir = mkdtempSync(join(tmpdir(), "verify402-rail-"));
    const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), mode], {
      cwd: dir, encoding: "utf8", timeout: 60_000,
      env: { PATH: process.env.PATH, HOME: dir, NODE_OPTIONS: "--no-warnings", RAIL_TEST_DIR: dir },
    });
    rmSync(dir, { recursive: true, force: true });
    if (r.status === 0) console.log(`  ok - ${mode}: a lost settlement is resolved on the payment chain, or answered 503`);
    else { failed += 1; console.error(`  FAIL - ${mode}\n${r.stdout}\n${r.stderr}`); }
  }
  console.log(`\nsettlement rail: ${2 - failed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

const PAYER = "0x" + "22".repeat(20);
const AUTHORIZATION_USED = "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5";
const [EVM, SVM, RAIL_ENV, RAIL_CHAIN] = MODE === "mainnet"
  ? ["eip155:8453", "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", "BASE_RPC_URL", 8453]
  : ["eip155:84532", "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", "BASE_SEPOLIA_RPC_URL", 84532];

const listen = (handler) => new Promise((resolve) => {
  const s = http.createServer((req, res) => {
    let body = "";
    req.on("data", (d) => { body += d; });
    req.on("end", () => handler(req, res, body ? JSON.parse(body) : {}));
  });
  s.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${s.address().port}`));
});
const json = (res, value) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };

const reads = [];
let consumed = true;
let railDown = false;
let seenOnEthereum = false;
let chainTime = Math.floor(Date.now() / 1000); // the payment chain's own clock
const stateReadAt = [];
const rpc = (chainId, used) => listen((_req, res, body) => {
  if (railDown && chainId === RAIL_CHAIN) { reads.push(chainId); res.writeHead(503); return res.end(); }
  const answer = (m) => {
    let result = "0x1";
    if (m.method === "eth_chainId") result = `0x${chainId.toString(16)}`;
    if (m.method === "eth_call") { reads.push(chainId); stateReadAt.push(m.params[1]); result = `0x${(used() ? "1" : "0").padStart(64, "0")}`; }
    // A real token writes AuthorizationUsed in the block where it pays.
    if (m.method === "eth_getLogs") result = used() ? [{ topics: [AUTHORIZATION_USED, ...m.params[0].topics.slice(1)], transactionHash: "0x" + "77".repeat(32), blockNumber: "0x10", data: "0x" }] : [];
    if (m.method === "eth_getBlockByNumber") result = { number: "0x10", hash: "0x" + "ab".repeat(32), timestamp: `0x${chainTime.toString(16)}`, transactions: [] };
    return { jsonrpc: "2.0", id: m.id, result };
  };
  json(res, Array.isArray(body) ? body.map(answer) : answer(body));
});

let settles = 0;
let loseTheAnswer = true;
const facilitator = await listen((req, res) => {
  if (req.url.endsWith("/supported")) {
    return json(res, { kinds: [
      { x402Version: 2, scheme: "exact", network: EVM },
      { x402Version: 2, scheme: "exact", network: SVM, extra: { feePayer: "11111111111111111111111111111111" } },
    ], extensions: [], signers: {} });
  }
  if (req.url.endsWith("/verify")) return json(res, { isValid: true, payer: PAYER });
  settles += 1;
  if (!loseTheAnswer) return json(res, { success: true, transaction: "0x" + "77".repeat(32), network: EVM, payer: PAYER });
  req.socket.destroy(); // the answer is lost
});
const engine = await listen((_req, res) => json(res, { ok: true, verdict: "no_edge", chainId: 1, blockNumber: 1 }));

Object.assign(process.env, {
  X402_MODE: MODE,
  TESTNET_DEMO_ENABLED: "1",
  AGENT_URL: "https://verify402.example",
  PREFLIGHT_SECRET: "test-only-secret-test-only-secret",
  MAINNET_ALWAYS_ON_CONFIRMED: "yes",
  RECOVERY_DB_PATH: join(process.env.RAIL_TEST_DIR, "recovery.sqlite"),
  FACILITATOR_URL: facilitator,
  VERIFY402_ENGINE_URL: engine,
  VERIFY402_ENGINE_TOKEN: "test-only",
  ETH_RPC_URL: await rpc(1, () => seenOnEthereum), // the analysed chain, never the payment chain
  [RAIL_ENV]: await rpc(RAIL_CHAIN, () => consumed),
});

process.env.PAYMENT_LOG_RPC_URL = process.env[RAIL_ENV]; // offline: no public node
const { app } = await import("../src/server.mjs");
const { _setNow, IDEMPOTENCY_STAGE_TTL_MS } = await import("../src/recovery.mjs");
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
const url = `http://127.0.0.1:${server.address().port}/verify`;
const body = JSON.stringify({ chainId: 1, target: "WETH", base: "USDC", size: 100000 });
const post = async (headers = {}, path = "/verify", payload = body) => {
  const r = await fetch(url.replace("/verify", path), { method: "POST", headers: { "content-type": "application/json", ...headers }, body: payload });
  const text = await r.text();
  let parsed = {};
  try { parsed = JSON.parse(text); } catch { /* not JSON */ }
  return { status: r.status, headers: r.headers, body: parsed, text };
};

// The paid twin of the free gate sits behind the same paywall, at $0.01.
const gate = await fetch(url.replace("/verify", "/preflight/paid"), { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
assert.equal(gate.status, 402);
const gateOffers = JSON.parse(Buffer.from(gate.headers.get("payment-required"), "base64").toString("utf8")).accepts;
assert.deepEqual(gateOffers.map((o) => [o.network, o.amount]), [[EVM, "10000"], [SVM, "10000"]]);

const start = Date.now();
async function paymentHeaders(nonceByte, ...target) {
  const key = randomUUID();
  const challenge = await post({}, ...target);
  assert.equal(challenge.status, 402, challenge.text);
  const accepted = JSON.parse(Buffer.from(challenge.headers.get("payment-required"), "base64").toString("utf8"))
    .accepts.find((a) => a.network === EVM);
  const proof = Buffer.from(JSON.stringify({
    x402Version: 2, accepted,
    payload: {
      signature: "0x" + "22".repeat(65),
      authorization: {
        from: PAYER, to: accepted.payTo, value: accepted.amount, validAfter: "0",
        validBefore: String(Math.floor(start / 1000) + 60), nonce: "0x" + nonceByte.repeat(32),
      },
    },
  })).toString("base64");
  return { "x-idempotency-key": key, "payment-signature": proof };
}
async function payAndLoseTheAnswer(nonceByte) {
  const headers = await paymentHeaders(nonceByte);
  const key = headers["x-idempotency-key"];
  const lost = await post(headers);
  assert.ok(lost.status >= 500, `the caller gets an error, not a verdict: ${lost.status} ${lost.text}`);
  assert.equal((await post(headers)).status, 409, "inside the stage window the key is in flight");
  return key;
}
async function retryUntilResolved(key) {
  let r;
  for (let i = 0; i < 50; i += 1) {
    r = await post({ "x-idempotency-key": key });
    if (r.status !== 409) return r;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return r;
}
const pastStageWindow = () => _setNow(() => Date.now() + IDEMPOTENCY_STAGE_TTL_MS + 1000);

// 0. Nothing is lost: a retry gets the paid answer at once, with no second
// settlement and no chain read. The sent answer is signed and has empty fields
// removed; it must still match the saved record.
loseTheAnswer = false;
const signIn = JSON.stringify({
  kind: "sign-in",
  message: `example.com wants you to sign in with your Ethereum account:\n0x9a48474B06554c25258B4bc3Def5A637cBF5AD4b\n\nURI: https://example.com\nVersion: 1\nChain ID: 1\nNonce: abcdef123456\nIssued At: 2026-12-18T00:00:00Z`,
});
const misses = [];
for (const [nonceByte, path, payload] of [["11", "/verify", body], ["12", "/preflight/paid", signIn]]) {
  const headers = await paymentHeaders(nonceByte, path, payload);
  const paid = await post(headers, path, payload);
  assert.equal(paid.status, 200, paid.text);
  const again = await post({ "x-idempotency-key": headers["x-idempotency-key"] }, path, payload);
  if (again.status !== 200 || again.body.recovery?.replayed !== true || again.body.verdict !== paid.body.verdict) misses.push(`${path}: ${again.status}`);
}
assert.deepEqual(misses, [], "a retry right after a settled payment returns the paid answer");
assert.equal(settles, 2);
assert.deepEqual(reads, []);
settles = 0;
loseTheAnswer = true;

// 1. The payment moved: the stored verdict must come back, never a new 402.
const paidKey = await payAndLoseTheAnswer("33");
assert.equal(settles, 1);
pastStageWindow();
const recovered = await retryUntilResolved(paidKey);
assert.equal(recovered.status, 200, `a settled payment was answered ${recovered.status}: the caller would pay twice (chains read: ${reads})`);
assert.equal(recovered.body.recovery?.replayed, true);
assert.deepEqual([...new Set(reads)], [RAIL_CHAIN], "only the payment chain is asked");

// 2. The payment never moved and can no longer move: a new 402 is correct.
// The mirror row: the analysed chain reports the same authorization as used.
// That is not evidence for a purchase paid on another chain.
_setNow(() => Date.now());
consumed = false;
seenOnEthereum = true;
const unpaidKey = await payAndLoseTheAnswer("44");
pastStageWindow();
// Our clock is past the deadline, the chain's is not: a late block, a lagging
// RPC node or a fast server clock. The payment can still land, so the key must
// stay blocked. Only a block at or past validBefore proves it never will.
chainTime = Math.floor(start / 1000) + 59;
for (let i = 0; i < 3; i += 1) {
  const early = await retryThroughOneRead(unpaidKey);
  assert.equal(early.status, 409, `the payment can still land, but the caller was answered ${early.status}`);
}
await new Promise((resolve) => setTimeout(resolve, 100));
assert.equal((await post({ "x-idempotency-key": unpaidKey })).status, 409, "a payment that can still land must not be asked for twice");
chainTime += 1; // the first second at which the token contract refuses it
assert.equal((await retryUntilResolved(unpaidKey)).status, 402, "an authorization that expired unused is payable again");
assert.equal(settles, 2, "retries never reach the facilitator");
assert.deepEqual([...new Set(reads)], [RAIL_CHAIN], "a record on the analysed chain is never consulted");
seenOnEthereum = false;
assert.ok(stateReadAt.at(-1) === "0x10", "the authorization is read at the same block that proves the deadline");

// Wait for one more chain read to finish, retrying the same key meanwhile.
async function retryThroughOneRead(key) {
  const before = reads.length;
  for (let i = 0; i < 100; i += 1) {
    const r = await post({ "x-idempotency-key": key });
    if (r.status !== 409) return r;
    await new Promise((resolve) => setTimeout(resolve, 20));
    if (reads.length > before) return r;
  }
  assert.fail("a failed chain read was never retried: the key would answer 409 forever");
}

// 3. The chain cannot be read at first, then recovers: the verdict comes back.
_setNow(() => Date.now());
consumed = true;
railDown = true;
const flakyKey = await payAndLoseTheAnswer("55");
pastStageWindow();
assert.equal((await retryThroughOneRead(flakyKey)).status, 409, "one failed read is still resolvable");
railDown = false;
assert.equal((await retryUntilResolved(flakyKey)).status, 200, "a recovered chain read must release the verdict");

// 4. The chain stays unreadable: 503, no Retry-After, and the key stays blocked.
_setNow(() => Date.now());
railDown = true;
const stuckKey = await payAndLoseTheAnswer("66");
pastStageWindow();
assert.equal((await retryThroughOneRead(stuckKey)).status, 409);
assert.equal((await retryThroughOneRead(stuckKey)).status, 409);
_setNow(() => Date.now() + 2 * IDEMPOTENCY_STAGE_TTL_MS + 5000);
const stuck = await retryUntilResolved(stuckKey);
assert.equal(stuck.status, 503, stuck.text);
assert.equal(stuck.body.code, "payment_unresolved");
assert.equal(stuck.headers.get("retry-after"), null, "the block is not time-based");
assert.equal(settles, 4, "one settlement per purchase, never one for a retry");
process.exit(0);
