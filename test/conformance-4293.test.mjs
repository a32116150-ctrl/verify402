// Rehearsal of the shared recovery rows agreed on x402 #4293, over HTTP,
// against the real server in its own process: it is really killed and started
// again. Offline: the facilitator, the private engine and both chains are stubs.
// Chain A is the one that is paid; chain B is the one the request asks about.
import http from "node:http";
import { fork } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes, randomUUID, generateKeyPairSync, sign as edSign } from "node:crypto";

const SELF = fileURLToPath(import.meta.url);
const { base58 } = await import("../src/solana-payment.mjs");

if (process.argv[2] === "server") {
  let skew = Number(process.env.ROW_SKEW_MS || 0);
  const realNow = Date.now;
  Date.now = () => realNow() + skew; // the whole server clock, both rails
  const { app } = await import("../src/server.mjs");
  const recovery = await import("../src/recovery.mjs");
  const transfer = await import("../src/transfer-pay.mjs");
  const { tokenDb } = await import("../src/tokencheck.mjs");
  await recovery.reconcileStagedOnStartup();
  process.on("message", async (m) => {
    if (!m.quote) { skew = m.skew; return process.send({ ack: m.skew }); }
    const q = await transfer.createQuote({ product: m.quote, priceUsd: "$0.05", chain: "solana", coin: "USDC" });
    tokenDb().prepare("UPDATE pay_quotes SET status = 'paid', paid_at = ? WHERE id = ?").run(Date.now(), q.id);
    return process.send({ quote: q.id });
  });
  const s = app.listen(0, "127.0.0.1", () => process.send({ port: s.address().port }));
} else {
  await main();
}

async function main() {
  const A = 84532;
  const PAYER = "0x" + "22".repeat(20);
  const TX = "0x" + "77".repeat(32);
  // keccak256 of AuthorizationUsed(address,bytes32) and AuthorizationCanceled(address,bytes32)
  const AUTHORIZATION_USED = "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5";
  const AUTHORIZATION_CANCELED = "0x1cdd46ff242716cdaa72d159d339a485b3438398348d68f09d7c8c0a59353d81";
  const dir = mkdtempSync(join(tmpdir(), "verify402-4293-"));
  const listen = (handler) => new Promise((resolve) => {
    const s = http.createServer((req, res) => {
      let body = "";
      req.on("data", (d) => { body += d; });
      req.on("end", () => handler(req, res, body ? JSON.parse(body) : {}));
    });
    s.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${s.address().port}`));
  });
  const json = (res, value, status = 200) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(value)); };

  // World state, reset for every row.
  let w;
  const fresh = () => ({
    landed: new Set(), cancelled: new Set(), logsDown: false, settleCalls: 0, handlerRuns: 0, chainTime: Math.floor(Date.now() / 1000),
    facilitator: "ok", // ok | refuse | down | settle_fails | lose_landed | lose_pending
    chainDown: false, reads: [], holdHandler: null, holdSettle: null,
    modeOf: null, // per payment, for the crowd row
    sol: { sig: null, landed: null, blockhashValid: true, down: false },
  });
  w = fresh();

  const facilitator = await listen(async (req, res, body) => {
    const payload = body.paymentPayload?.payload ?? {};
    const network = body.paymentRequirements?.network;
    const nonce = payload.authorization?.nonce ?? payload.transaction;
    const validBefore = payload.authorization?.validBefore ?? Infinity;
    const mode = w.modeOf?.(nonce) ?? w.facilitator;
    if (req.url.endsWith("/supported")) return json(res, { kinds: [
      { x402Version: 2, scheme: "exact", network: `eip155:${A}` },
      { x402Version: 2, scheme: "exact", network: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", extra: { feePayer: "11111111111111111111111111111111" } },
    ], extensions: [], signers: {} });
    if (mode === "down") return req.socket.destroy();
    if (req.url.endsWith("/verify")) {
      if (mode === "verify_garbage") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<html>gateway</html>"); }
      if (mode === "refuse") return json(res, { isValid: false, invalidReason: "insufficient_funds", payer: PAYER });
      if (w.landed.has(nonce) || (payload.transaction && (w.sol.landed || !w.sol.blockhashValid))) return json(res, { isValid: false, invalidReason: "nonce_already_used", payer: PAYER });
      if (w.chainTime >= Number(validBefore)) return json(res, { isValid: false, invalidReason: "invalid_exact_evm_payload_authorization_valid_before", payer: PAYER });
      return json(res, { isValid: true, payer: PAYER });
    }
    w.settleCalls += 1;
    if (w.holdSettle) await w.holdSettle;
    if (mode === "settle_fails" || w.landed.has(nonce)) return json(res, { success: false, errorReason: "transaction_failed", transaction: "", network: network, payer: PAYER });
    const failedOnChain = mode === "reverted";
    if (mode !== "lose_pending" && !failedOnChain) { w.landed.add(nonce); if (payload.transaction) w.sol.landed = "ok"; }
    if (mode === "garbage_landed") { res.writeHead(200, { "content-type": "text/html" }); return res.end("<html>gateway</html>"); }
    if (mode === "error_landed") return json(res, { error: "internal" }, 500);
    if (mode === "pending_landed") return json(res, { success: false, errorReason: "settlement_pending", transaction: "0x" + "77".repeat(32), network, payer: PAYER });
    if (failedOnChain) return json(res, { success: false, errorReason: "transaction_failed", transaction: "0x" + "77".repeat(32), network, payer: PAYER });
    if (mode.startsWith("lose")) return req.socket.destroy();
    return json(res, { success: true, transaction: "0x" + "77".repeat(32), network: network, payer: PAYER });
  });
  const engine = await listen(async (_req, res) => {
    w.handlerRuns += 1;
    if (w.holdHandler) await w.holdHandler;
    json(res, { ok: true, verdict: "no_edge", chainId: 1, blockNumber: 1, run: w.handlerRuns, quoted: [{ venue: "uniswap-v3", kind: "v3", amountOut: "123" }], unavailable: [], impactPct: 0 });
  });
  const solanaRpc = await listen((_req, res, m) => {
    if (w.sol.down) return json(res, {}, 503);
    let result = null;
    if (m.method === "getSlot") result = 777;
    if (m.method === "getBlockTime") result = Math.floor(Date.now() / 1000) + (w.sol.blockhashValid ? 0 : 600); // a dead blockhash is an old one
    if (m.method === "isBlockhashValid") result = { value: w.sol.blockhashValid };
    if (m.method === "getSignaturesForAddress") result = w.sol.landed ? [{ signature: "txid", blockTime: Math.floor(Date.now() / 1000) }] : [];
    if (m.method === "getTransaction") result = { transaction: { signatures: ["feePayer", w.sol.sig] }, meta: { err: w.sol.landed === "err" ? { InstructionError: [0, "x"] } : null } };
    return json(res, { jsonrpc: "2.0", id: m.id, result });
  });
  const rpc = (chain) => listen((_req, res, body) => {
    if (chain === A && w.chainDown) { w.reads.push(chain); return json(res, {}, 503); }
    const answer = (m) => {
      let result = "0x1";
      if (m.method === "eth_chainId") result = `0x${chain.toString(16)}`;
      if (m.method === "eth_call") {
        w.reads.push(chain);
        const nonce = "0x" + m.params[0].data.slice(-64);
        const used = chain !== A || w.landed.has(nonce) || w.cancelled.has(nonce);
        result = `0x${(used ? "1" : "0").padStart(64, "0")}`;
      }
      if (m.method === "eth_getLogs") {
        if (w.logsDown) return { jsonrpc: "2.0", id: m.id, error: { code: -32011, message: "request limit reached" } };
        const nonce = m.params[0].topics[2];
        const topic = w.landed.has(nonce) ? AUTHORIZATION_USED : w.cancelled.has(nonce) ? AUTHORIZATION_CANCELED : null;
        result = topic ? [{ topics: [topic, m.params[0].topics[1], nonce], transactionHash: TX, blockNumber: "0x1", data: "0x" }] : [];
      }
      if (m.method === "eth_getBlockByNumber") result = { number: "0x10", hash: "0x" + "ab".repeat(32), timestamp: `0x${(w.chainTime - (m.params[0] === "0x1" ? 600 : 0)).toString(16)}`, transactions: [] };
      return { jsonrpc: "2.0", id: m.id, result };
    };
    json(res, Array.isArray(body) ? body.map(answer) : answer(body));
  });
  const env = {
    PATH: process.env.PATH, HOME: dir, NODE_OPTIONS: "--no-warnings",
    PAYMENT_LOG_RPC_URL: await rpc(A), X402_MODE: "testnet", TESTNET_DEMO_ENABLED: "1", PREFLIGHT_SECRET: "test-only-secret-test-only-secret",
    RECOVERY_DB_PATH: join(dir, "recovery.sqlite"), FACILITATOR_URL: facilitator,
    VERIFY402_ENGINE_URL: engine, VERIFY402_ENGINE_TOKEN: "test-only",
    BASE_SEPOLIA_RPC_URL: await rpc(A), ETH_RPC_URL: await rpc(1), BASE_RPC_URL: await rpc(8453),
    SOLANA_RPC_URL: solanaRpc, TOKENCHECK_DB: join(dir, "token.sqlite"),
  };

  let child; let base; let log = "";
  async function start(skew = 0) {
    child = fork(SELF, ["server"], { env: { ...env, ROW_SKEW_MS: String(skew) }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    child.stdout.on("data", (d) => { log += d; });
    child.stderr.on("data", (d) => { log += d; });
    const port = await new Promise((resolve, reject) => {
      child.once("message", (m) => resolve(m.port));
      child.once("exit", (c) => reject(new Error(`server exited ${c}\n${log}`)));
    });
    base = `http://127.0.0.1:${port}`;
  }
  const kill = () => new Promise((resolve) => { child.removeAllListeners("exit"); child.once("exit", resolve); child.kill("SIGKILL"); });
  const restart = async (skew = 0) => { await kill(); await start(skew); };
  const clock = (skew) => new Promise((resolve) => { child.once("message", resolve); child.send({ skew }); });
  const paidQuote = (product) => new Promise((resolve) => { child.once("message", (m) => resolve(m.quote)); child.send({ quote: product }); });

  let BODY; // a new size per row, so no row is served from the measurement cache
  let size = 100000;
  async function post(headers = {}, body = BODY, { path = "/verify", ...opts } = {}) {
    const r = await fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), ...opts });
    const text = await r.text();
    let b = {};
    try { b = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, b, text, ra: r.headers.get("retry-after"), required: r.headers.get("payment-required") };
  }
  const offers = {};
  async function offerFor(path, network, body = BODY) {
    return offers[path + network] ??= JSON.parse(Buffer.from((await post({}, body, { path })).required, "base64")).accepts.find((a) => a.network.startsWith(network));
  }
  const envelope = (accepted, payload, key) => ({
    "payment-signature": Buffer.from(JSON.stringify({ x402Version: 2, accepted, payload })).toString("base64"),
    ...(key ? { "x-idempotency-key": key } : {}),
  });
  async function pay(key = randomUUID(), validFor = 300, path = "/verify", body = BODY) {
    const offer = await offerFor(path, "eip155:", body);
    const validBefore = Math.floor(Date.now() / 1000) + validFor;
    const authorization = { from: PAYER, to: offer.payTo, value: offer.amount, validAfter: "0", validBefore: String(validBefore), nonce: "0x" + randomBytes(32).toString("hex") };
    return { headers: envelope(offer, { signature: "0x" + "22".repeat(65), authorization }, key), key, validBefore, nonce: authorization.nonce };
  }
  // x402 exact on Solana: fee payer unsigned in slot 0, the payer signed in slot 1.
  async function paySolana(key = randomUUID()) {
    const { publicKey, privateKey } = generateKeyPairSync("ed25519");
    const payer = publicKey.export({ format: "der", type: "spki" }).subarray(-32);
    const message = Buffer.concat([Buffer.from([0x80, 2, 0, 1, 3]), randomBytes(32), payer, randomBytes(32), randomBytes(32), Buffer.from([1, 2, 2, 0, 1, 4, 3, 1, 2, 3, 0])]);
    const signature = edSign(null, message, privateKey);
    const transaction = Buffer.concat([Buffer.from([2]), Buffer.alloc(64), signature, message]).toString("base64");
    w.sol.sig = base58(signature);
    return { headers: envelope(await offerFor("/verify", "solana:"), { transaction }, key), key };
  }
  const until = async (ok, what) => {
    for (let i = 0; i < 400; i += 1) { if (await ok()) return; await new Promise((r) => setTimeout(r, 10)); }
    throw new Error(`timed out: ${what}`);
  };
  // Follow 409 + Retry-After until the answer changes (test time, not real seconds).
  async function follow(headers, rounds = 100, body = BODY, opts = {}) {
    let r;
    for (let i = 0; i < rounds; i += 1) {
      r = await post(headers, body, opts);
      if (r.status !== 409) return r;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    return r;
  }

  const results = [];
  async function row(name, run) {
    await clock(0);
    w = fresh();
    BODY = { chainId: 1, target: "WETH", base: "USDC", size: size += 1 };
    const bad = [];
    const eq = (label, got, want) => { if (got !== want) bad.push(`${label}: expected ${want}, got ${got}`); };
    try { await run(eq); } catch (e) { bad.push(e.message.split("\n")[0]); }
    results.push(bad.length);
    console.log(bad.length ? `  FAIL - ${name}\n         ${bad.join("\n         ")}` : `  ok - ${name}`);
  }
  const inFlight = (eq, label, r) => {
    eq(`${label} status`, r.status, 409); eq(`${label} conflict`, r.b.conflict, "operation_in_flight"); eq(`${label} Retry-After`, r.ra, "1");
  };
  const MIN = 60_000;

  await start();

  await row("known outcome: replays 1 to 3 return the paid answer, replay 4 is a fresh 402", async (eq) => {
    const p = await pay();
    const first = await post(p.headers);
    eq("paid call", first.status, 200);
    for (let i = 1; i <= 3; i += 1) {
      const r = await post(p.headers);
      eq(`replay ${i}`, r.status, 200); eq(`replay ${i} flag`, r.b.recovery?.replayed, true); eq(`replay ${i} answer`, r.b.run, first.b.run);
    }
    eq("replay 4", (await post(p.headers)).status, 402);
    eq("settle calls", w.settleCalls, 1); eq("handler runs", w.handlerRuns, 1);
  });

  await row("spent proof: no key and a never-used key both get a fresh 402, with no second charge", async (eq) => {
    const p = await pay();
    await post(p.headers);
    const proof = { "payment-signature": p.headers["payment-signature"] };
    eq("no key", (await post(proof)).status, 402);
    eq("never-used key", (await post({ ...proof, "x-idempotency-key": randomUUID() })).status, 402);
    eq("used key", (await post(p.headers)).status, 200);
    eq("settle calls", w.settleCalls, 1);
  });

  await row("same key: another body is refused, the same body in another field order is replayed", async (eq) => {
    const p = await pay();
    await post(p.headers);
    const other = await post(p.headers, { ...BODY, size: 5 });
    eq("other body", other.status, 409); eq("conflict", other.b.conflict, "request_mismatch");
    eq("reordered body", (await post(p.headers, Object.fromEntries(Object.entries(BODY).reverse()))).status, 200);
  });

  await row("window: minute 9.9 replays, minute 11 is a fresh 402, paying again says remeasured", async (eq) => {
    const p = await pay();
    await post(p.headers);
    await clock(9.9 * MIN);
    eq("minute 9.9", (await post(p.headers)).status, 200);
    await clock(11 * MIN);
    eq("minute 11", (await post(p.headers)).status, 402);
    const again = await post((await pay(p.key)).headers);
    eq("paid again", again.status, 200); eq("remeasured", again.b.recovery?.remeasured, true);
  });

  for (const [name, sameProof] of [["same payment", true], ["two different payments", false]]) {
    await row(`two calls at once, one key, ${name}: one settles, the other gets 409`, async (eq) => {
      const p = await pay();
      const q = sameProof ? p : await pay(p.key);
      let go; w.holdHandler = new Promise((r) => { go = r; });
      const first = post(p.headers);
      await until(() => w.handlerRuns === 1, "handler start");
      inFlight(eq, "second call", await post(q.headers));
      go();
      eq("first call", (await first).status, 200);
      eq("retry of the second", (await post(q.headers)).b.recovery?.replayed, true);
      eq("settle calls", w.settleCalls, 1); eq("handler runs", w.handlerRuns, 1);
    });
  }

  await row("buyer disconnects while the answer is computed, then retries: one run, one charge", async (eq) => {
    const p = await pay();
    let go; w.holdHandler = new Promise((r) => { go = r; });
    const cut = new AbortController();
    const dropped = post(p.headers, BODY, { signal: cut.signal }).catch(() => "dropped");
    await until(() => w.handlerRuns === 1, "handler start");
    cut.abort(); await dropped;
    await new Promise((r) => setTimeout(r, 100));
    const retry = post(p.headers);
    const early = await Promise.race([retry, new Promise((r) => setTimeout(() => r(null), 300))]);
    go();
    if (early) inFlight(eq, "retry during the run", early); else eq("retry during the run", "started a second run", "409");
    await retry;
    const last = await follow(p.headers);
    eq("final answer", last.status, 200); eq("replayed", last.b.recovery?.replayed, true);
    eq("handler runs", w.handlerRuns, 1); eq("settle calls", w.settleCalls, 1);
  });

  await row("buyer disconnects and retries with a NEW signature: still one charge", async (eq) => {
    const p = await pay();
    let go; w.holdHandler = new Promise((r) => { go = r; });
    const cut = new AbortController();
    const dropped = post(p.headers, BODY, { signal: cut.signal }).catch(() => "dropped");
    await until(() => w.handlerRuns === 1, "handler start");
    cut.abort(); await dropped;
    await new Promise((r) => setTimeout(r, 100));
    const retry = post((await pay(p.key)).headers);
    await new Promise((r) => setTimeout(r, 300));
    go(); await retry;
    await until(async () => (await post(p.headers)).status !== 409, "answer");
    eq("payments landed", w.landed.size, 1);
  });

  await row("buyer disconnects while the payment settles, then retries: one charge", async (eq) => {
    const p = await pay();
    let go; w.holdSettle = new Promise((r) => { go = r; });
    const cut = new AbortController();
    const dropped = post(p.headers, BODY, { signal: cut.signal }).catch(() => "dropped");
    await until(() => w.settleCalls === 1, "settle start");
    cut.abort(); await dropped;
    inFlight(eq, "retry during settlement", await post(p.headers));
    go();
    const last = await follow(p.headers);
    eq("final answer", last.status, 200); eq("settle calls", w.settleCalls, 1); eq("handler runs", w.handlerRuns, 1);
  });

  await row("control 11: paid on A, asked about B, answer lost, restart: A's payment is found", async (eq) => {
    const p = await pay();
    w.facilitator = "lose_landed";
    eq("lost call is an error", (await post(p.headers)).status >= 500, true);
    inFlight(eq, "retry before the restart", await post(p.headers));
    await restart(3 * MIN);
    const r = await follow(p.headers);
    eq("after restart", r.status, 200); eq("replayed", r.b.recovery?.replayed, true);
    eq("B was asked", w.reads.includes(1), false); eq("settle calls", w.settleCalls, 1); eq("handler runs", w.handlerRuns, 1);
  });

  await row("mirror: A expired unused, B says used, restart: fresh 402, and the key works again", async (eq) => {
    const p = await pay();
    w.facilitator = "lose_pending";
    await post(p.headers);
    w.chainTime = p.validBefore;
    await restart(3 * MIN);
    eq("after restart", (await follow(p.headers)).status, 402);
    eq("B was asked", w.reads.includes(1), false);
    w.facilitator = "ok"; w.chainTime = p.validBefore - 100;
    const q = await pay(p.key);
    eq("new payment, same key", (await post(q.headers)).status, 200);
    eq("retry replays", (await post(q.headers)).b.recovery?.replayed, true);
    eq("payments landed", w.landed.size, 1);
  });

  await row("fast server clock, A still open: 409 and never 402; then A closes and 402 is right", async (eq) => {
    const p = await pay();
    w.facilitator = "lose_pending";
    await post(p.headers);
    w.chainTime = p.validBefore - 1;
    await restart(20 * MIN);
    for (let i = 0; i < 5; i += 1) {
      inFlight(eq, `retry ${i + 1}`, await post(p.headers));
      await new Promise((r) => setTimeout(r, 40));
    }
    w.chainTime = p.validBefore;
    eq("after the window", (await follow(p.headers)).status, 402);
    eq("settle calls", w.settleCalls, 1); eq("handler runs", w.handlerRuns, 1);
  });

  await row("the payment lands late, no restart: 409 first, then the paid answer", async (eq) => {
    const p = await pay();
    w.facilitator = "lose_pending";
    await post(p.headers);
    inFlight(eq, "inside the first 5 minutes", await post(p.headers));
    await clock(5.1 * MIN);
    await post(p.headers);
    w.landed.add(p.nonce);
    eq("after it landed", (await follow(p.headers)).status, 200);
    eq("settle calls", w.settleCalls, 1);
  });

  await row("A unreadable, B says used, restart: 409 while unproven, then 503 with no Retry-After, key blocked", async (eq) => {
    const p = await pay();
    w.facilitator = "lose_pending"; w.chainDown = true;
    await post(p.headers);
    await restart(3 * MIN);
    inFlight(eq, "after restart", await post(p.headers));
    for (let t = 3; t <= 12; t += 0.5) {
      await clock(t * MIN);
      const r = await post(p.headers);
      if (r.status === 503) break;
      eq(`minute ${t}`, r.status, 409);
      await new Promise((res) => setTimeout(res, 40));
    }
    for (const [label, h] of [["same payment", p.headers], ["key only", { "x-idempotency-key": p.key }], ["new payment", (await pay(p.key)).headers]]) {
      const r = await post(h);
      eq(label, r.status, 503); eq(`${label} code`, r.b.code, "payment_unresolved"); eq(`${label} Retry-After`, r.ra, null);
    }
    eq("B was asked", w.reads.includes(1), false); eq("settle calls", w.settleCalls, 1);
  });

  await row("unresolved: the 503 says since when and for what; the chain comes back and the paid answer returns", async (eq) => {
    const p = await pay(); const opts = { path: "/Verify/" };
    w.facilitator = "lose_landed"; w.chainDown = true;
    await post(p.headers, BODY, opts);
    let r;
    for (let t = 5.5; t <= 12; t += 0.5) {
      await clock(t * MIN); r = await post(p.headers, BODY, opts);
      if (r.status === 503) break;
      await new Promise((res) => setTimeout(res, 40));
    }
    eq("status", r.status, 503);
    const u = r.b.unresolved ?? {};
    const waited = (Date.parse(u.unresolvedAt) - Date.parse(u.stagedAt)) / 1000;
    eq("crossed no earlier than the declared bound", waited >= 600, true);
    eq("resource", u.resource, "/verify"); eq("operationId", typeof u.operationId, "string");
    await restart(13 * MIN);
    eq("the crossing time survives a restart", (await post(p.headers)).b.unresolved?.unresolvedAt, u.unresolvedAt);
    w.chainDown = false;
    await clock(14 * MIN);
    for (let i = 0; i < 100 && (r = await post(p.headers)).status === 503; i += 1) await new Promise((res) => setTimeout(res, 10));
    eq("after the chain answers", r.status, 200); eq("handler runs", w.handlerRuns, 1); eq("settle calls", w.settleCalls, 1);
  });

  await row("unresolved: the 503 says when the chain was last asked and what it said; the crossing does not move", async (eq) => {
    const p = await pay();
    w.facilitator = "lose_pending"; w.chainDown = true;
    await post(p.headers);
    let r;
    for (let t = 5.5; t <= 12; t += 0.5) {
      await clock(t * MIN); r = await post(p.headers);
      if (r.status === 503) break;
      await new Promise((res) => setTimeout(res, 40));
    }
    const first = r.b.unresolved ?? {};
    eq("first result", first.lastCheckResult, "unreadable");
    eq("an unreadable check covered nothing", first.lookupCoveredThrough, null);
    eq("the crossing was itself a check", Date.parse(first.unresolvedAt) - Date.parse(first.lastCheckedAt) < 1000, true);
    // Each retry answers from the record and asks again; read the next answer.
    const recheck = async (t) => {
      await clock(t * MIN); await post(p.headers); await new Promise((res) => setTimeout(res, 150));
      return (await post(p.headers)).b.unresolved ?? {};
    };
    const second = await recheck(14);
    eq("still unreadable", second.lastCheckResult, "unreadable");
    eq("check number moved", second.lastCheckNumber > first.lastCheckNumber, true);
    eq("last check moved", Date.parse(second.lastCheckedAt) > Date.parse(first.lastCheckedAt), true);
    w.chainDown = false;
    const third = await recheck(16);
    eq("read, not settled", third.lastCheckResult, "not_settled");
    eq("read up to the chain's own time", third.lookupCoveredThrough, new Date(w.chainTime * 1000).toISOString());
    eq("check number moved again", third.lastCheckNumber > second.lastCheckNumber, true);
    const back = await recheck(15); // the server clock steps back a minute
    eq("the last check never goes back", Date.parse(back.lastCheckedAt) >= Date.parse(third.lastCheckedAt), true);
    eq("last check moved again", Date.parse(third.lastCheckedAt) > Date.parse(second.lastCheckedAt), true);
    eq("crossing unchanged", third.unresolvedAt, first.unresolvedAt);
    await restart(16.2 * MIN);
    eq("survives a restart", (await post(p.headers)).b.unresolved?.lastCheckResult, "not_settled");
    w.landed.add(p.nonce);
    await clock(18 * MIN); await post(p.headers); await new Promise((res) => setTimeout(res, 150));
    eq("then it lands", (await post(p.headers)).status, 200); eq("settle calls", w.settleCalls, 1); eq("handler runs", w.handlerRuns, 1);
  });

  await row("the record names the canonical resource, whatever spelling was paid", async (eq) => {
    const challenge = JSON.parse(Buffer.from((await post({}, BODY, { path: "/Verify/" })).required, "base64"));
    eq("402 resource", new URL(challenge.resource.url).pathname, "/verify");
    eq("paid record", (await post((await pay()).headers, BODY, { path: "/Verify/" })).b.evidence_bundle?.route, "/verify");
  });

  await row("one failed chain read, then the chain is back: the paid answer returns", async (eq) => {
    const p = await pay();
    w.facilitator = "lose_landed"; w.chainDown = true;
    await post(p.headers);
    await restart(6 * MIN);
    await post(p.headers);
    w.chainDown = false;
    eq("final answer", (await follow(p.headers)).status, 200);
  });

  await row("killed before anything was charged: the same payment works after the restart, once", async (eq) => {
    const p = await pay();
    w.holdHandler = new Promise(() => {});
    const lost = post(p.headers).catch(() => "lost");
    await until(() => w.handlerRuns === 1, "handler start");
    await restart(); await lost;
    w.holdHandler = null;
    eq("retry", (await post(p.headers)).status, 200); eq("settle calls", w.settleCalls, 1);
  });

  await row("refused payment: 402 naming the reason, nothing run, key not blocked", async (eq) => {
    const p = await pay();
    w.facilitator = "refuse";
    const r = await post(p.headers);
    eq("status", r.status, 402); eq("handler runs", w.handlerRuns, 0); eq("settle calls", w.settleCalls, 0);
    eq("reason named", JSON.parse(Buffer.from(r.required || "e30=", "base64")).error, "insufficient_funds");
    w.facilitator = "ok";
    eq("same key later", (await post(p.headers)).status, 200);
  });

  await row("settlement refused for certain: not delivered, not charged, key not blocked", async (eq) => {
    const p = await pay();
    w.facilitator = "settle_fails";
    const r = await post(p.headers);
    eq("status", r.status, 402); eq("no verdict leaked", r.b.verdict, undefined);
    w.facilitator = "ok";
    eq("same key later", (await post((await pay(p.key)).headers)).status, 200);
    eq("payments landed", w.landed.size, 1);
  });

  await row("payment service down before anything happened: 503 with Retry-After, nothing run, nothing charged", async (eq) => {
    const p = await pay();
    w.facilitator = "down";
    const r = await post(p.headers);
    eq("status", r.status, 503); eq("Retry-After present", r.ra !== null, true); eq("fresh challenge", r.required, null);
    eq("handler runs", w.handlerRuns, 0); eq("settle calls", w.settleCalls, 0);
    w.facilitator = "ok";
    eq("same payment later", (await post(p.headers)).status, 200); eq("settle calls after", w.settleCalls, 1);
  });

  await row("a tester who follows Retry-After: 1 for 10 minutes is never rate limited", async (eq) => {
    const p = await pay();
    w.facilitator = "lose_pending";
    await post(p.headers);
    const seen = new Set();
    for (let i = 0; i < 600; i += 1) seen.add((await post(p.headers)).status);
    eq("answers", [...seen].join(), "409");
  });

  // ---- Solana, end to end ----------------------------------------------------
  await row("Solana: paid answer replays, then a fresh 402", async (eq) => {
    const p = await paySolana();
    eq("paid call", (await post(p.headers)).status, 200);
    for (let i = 1; i <= 3; i += 1) eq(`replay ${i}`, (await post(p.headers)).b.recovery?.replayed, true);
    eq("replay 4", (await post(p.headers)).status, 402); eq("settle calls", w.settleCalls, 1);
  });
  for (const [name, landed, want] of [["landed", "ok", 200], ["landed but failed on chain", "err", 402], ["never landed, blockhash expired", null, 402]]) {
    await row(`Solana: answer lost, ${name}, restart: ${want}`, async (eq) => {
      const p = await paySolana();
      w.facilitator = "lose_pending";
      await post(p.headers);
      inFlight(eq, "before the restart", await post(p.headers));
      w.sol.landed = landed; w.sol.blockhashValid = false;
      await restart(4 * MIN);
      eq("after restart", (await follow(p.headers)).status, want);
      eq("settle calls", w.settleCalls, 1); eq("handler runs", w.handlerRuns, 1);
      if (want === 402) {
        w.facilitator = "ok"; w.sol.landed = null; w.sol.blockhashValid = true;
        eq("new payment, same key", (await post((await paySolana(p.key)).headers)).status, 200);
      }
    });
  }
  await row("Solana: blockhash still valid: 409 and never 402; a late landing returns the answer", async (eq) => {
    const p = await paySolana();
    w.facilitator = "lose_pending";
    await post(p.headers);
    await restart(4 * MIN);
    for (let i = 0; i < 5; i += 1) { inFlight(eq, `retry ${i + 1}`, await post(p.headers)); await new Promise((r) => setTimeout(r, 40)); }
    w.sol.landed = "ok"; await clock(5.1 * MIN);
    eq("after it landed", (await follow(p.headers)).status, 200);
  });
  await row("Solana: chain unreadable: 409, then 503 with no Retry-After", async (eq) => {
    const p = await paySolana();
    w.facilitator = "lose_pending"; w.sol.down = true;
    await post(p.headers);
    await restart(3 * MIN);
    let r;
    for (let t = 3; t <= 12; t += 0.5) {
      await clock(t * MIN); r = await post(p.headers);
      if (r.status === 503) break;
      eq(`minute ${t}`, r.status, 409); await new Promise((res) => setTimeout(res, 40));
    }
    eq("status", r.status, 503); eq("code", r.b.code, "payment_unresolved"); eq("Retry-After", r.ra, null);
    eq("covered nothing", r.b.unresolved?.lookupCoveredThrough, null);
    w.sol.down = false;
    await clock(14 * MIN); await post(p.headers); await new Promise((res) => setTimeout(res, 150));
    const u = (await post(p.headers)).b.unresolved ?? {};
    eq("chain back", u.lastCheckResult, "not_settled"); eq("covered through chain time", Math.abs(Date.parse(u.lookupCoveredThrough) - Date.now()) < 60_000, true);
  });

  // ---- every paid tool --------------------------------------------------------
  const USDC = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  const SHIB = "0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE";
  const bodies = {
    "/safety": (n) => ({ chainId: 1, tokenAddress: SHIB, intendedUsd: n }),
    "/route": (n) => ({ chainId: 1, tokenIn: "USDC", tokenOut: "WETH", amountIn: `${n}000000` }),
    "/depth": (n) => ({ chainId: 1, tokenAddress: "WETH", baseSymbol: "USDC", sizesUsd: [100, n] }),
    "/quotecheck": (n) => ({ chainId: 1, tokenIn: "USDC", tokenOut: "USDT", amountIn: `${n}000000`, quotedOut: `${n - 1}000000` }),
    "/assure": (n) => ({ chainId: 1, safety: { tokenAddress: SHIB, intendedUsd: n }, route: { tokenIn: "USDC", tokenOut: "WETH", amountIn: `${n}000000` }, quotecheck: { tokenIn: "USDC", tokenOut: "USDT", amountIn: `${n}000000`, quotedOut: `${n - 1}000000` }, depth: { tokenAddress: SHIB, sizesUsd: [100, n] } }),
    "/preflight/paid": (n) => ({ kind: "transaction", chainId: 8453, from: PAYER, to: USDC, data: `0x095ea7b3${"0".repeat(24)}000000000022d473030f116ddee9f6b43ac78ba3${n.toString(16).padStart(64, "0")}`, value: "0" }),
    "/watch": (n) => ({ chainId: 1, address: SHIB, webhookUrl: "https://8.8.8.8/hook", label: `row ${n}` }),
    "/token/report": (n) => ({ chain: "base", address: `0x${n.toString(16).padStart(40, "a")}` }),
  };
  for (const [path, make] of Object.entries(bodies)) {
    await row(`${path}: replay, dropped connection with a new signature, and a lost answer`, async (eq) => {
      const opts = { path };
      const one = make(size += 1);
      const p = await pay(randomUUID(), 300, path, one);
      const first = await post(p.headers, one, opts);
      eq("paid call", first.status, 200);
      if (first.status !== 200) eq("why", first.text.slice(0, 200), "");
      eq("replay", (await post(p.headers, one, opts)).b.recovery?.replayed, true);
      eq("settle calls", w.settleCalls, 1);

      const two = make(size += 1);
      const q = await pay(randomUUID(), 300, path, two);
      const landedBefore = w.landed.size; const runs = w.handlerRuns;
      let go; const hold = new Promise((r) => { go = r; });
      if (["/preflight/paid", "/watch"].includes(path)) w.holdSettle = hold; else w.holdHandler = hold;
      const cut = new AbortController();
      const dropped = post(q.headers, two, { ...opts, signal: cut.signal }).catch(() => "dropped");
      await until(() => w.handlerRuns > runs || w.settleCalls > 1, "work start");
      cut.abort(); await dropped; await new Promise((r) => setTimeout(r, 50));
      const retry = post((await pay(q.key, 300, path, two)).headers, two, opts);
      await new Promise((r) => setTimeout(r, 100)); go(); await retry;
      eq("dropped: final answer", (await follow(q.headers, 200, two, opts)).status, 200);
      eq("dropped: payments landed", w.landed.size - landedBefore, 1);

      w.holdHandler = null; w.holdSettle = null; w.facilitator = "lose_landed";
      const three = make(size += 1);
      const l = await pay(randomUUID(), 300, path, three);
      await post(l.headers, three, opts);
      await restart(3 * MIN);
      eq("lost answer", (await follow(l.headers, 100, three, opts)).status, 200);
    });
  }
  await row("/watch: the answer is lost but the payment landed: the recovered watch is switched on", async (eq) => {
    const opts = { path: "/watch" }; const body = bodies["/watch"](size += 1);
    const p = await pay(randomUUID(), 300, "/watch", body);
    w.facilitator = "lose_landed";
    await post(p.headers, body, opts);
    await restart(3 * MIN);
    const r = await follow(p.headers, 100, body, opts);
    const status = await (await fetch(`${base}/watch/${r.b.watchId}`)).json();
    eq("watch status", status.status ?? status.watch?.status, "active");
  });
  for (const path of ["/verify/", "/Verify", "/VERIFY", "//verify", "/verify?x=1"]) {
    await row(`the same paid call spelled ${path}: the key still protects it`, async (eq) => {
      const opts = { path };
      const p = await pay();
      eq("paid call", (await post(p.headers, BODY, opts)).status, 200);
      eq("retry, same spelling", (await post(p.headers, BODY, opts)).b.recovery?.replayed, true);
      eq("retry, plain spelling", (await post(p.headers)).b.recovery?.replayed, true);
      await post((await pay(p.key)).headers, BODY, opts);
      eq("payments landed", w.landed.size, 1);
    });
  }

  await row("/Assure/ is protected like /assure", async (eq) => {
    const body = bodies["/assure"](size += 1); const opts = { path: "/Assure/" };
    const p = await pay(randomUUID(), 300, "/assure", body);
    eq("paid call", (await post(p.headers, body, opts)).status, 200);
    eq("retry", (await post(p.headers, body, opts)).b.recovery?.replayed, true);
    eq("payments landed", w.landed.size, 1);
  });

  await row("one payment sent under two keys at once: one answer, one charge", async (eq) => {
    const p = await pay();
    let go; w.holdHandler = new Promise((r) => { go = r; });
    const other = { ...p.headers, "x-idempotency-key": randomUUID() };
    const both = [post(p.headers), post(other)];
    await until(() => w.handlerRuns === 2, "both started"); go();
    const got = (await Promise.all(both)).map((r) => r.status).sort().join();
    eq("answers", got, "200,409"); eq("payments landed", w.landed.size, 1);
    await clock(5.1 * MIN);
    const later = [await follow(p.headers), await follow(other)].map((r) => r.status).sort().join();
    eq("later: the other key still has no answer", later, "200,402");
  });

  const challengeOf = (r) => JSON.parse(Buffer.from(r.required, "base64"));
  const says = (eq, label, r, reason) => {
    eq(`${label} status`, r.status, 402);
    eq(`${label} body`, r.b.alreadyPaid?.reason, reason);
    eq(`${label} transaction`, r.b.alreadyPaid?.transaction, TX);
    const c = challengeOf(r);
    eq(`${label} header`, c.extensions?.recovery?.alreadyPaid?.reason, reason);
    eq(`${label} header sentence`, /already/.test(c.error ?? ""), true);
    eq(`${label} terms unchanged`, c.extensions?.recovery?.info?.maxReplays, 3);
  };

  await row("a replay names the original payment", async (eq) => {
    const p = await pay();
    const first = await post(p.headers);
    const r = await post(p.headers);
    eq("replayed", r.b.recovery?.replayed, true);
    eq("transaction", r.b.recovery?.settlement?.transaction, TX);
    eq("network", r.b.recovery?.settlement?.network, `eip155:${A}`);
    eq("answer hash", r.b.evidence_bundle?.responseHash, first.b.evidence_bundle?.responseHash);
  });

  await row("already paid, three replays used: the next 402 says so before anything is signed, also after a restart", async (eq) => {
    const p = await pay();
    for (let i = 0; i < 4; i += 1) await post(p.headers);
    const unsigned = { "x-idempotency-key": p.key };
    says(eq, "replay 4", await post(unsigned), "replays_used");
    await restart();
    says(eq, "after a restart", await post(unsigned), "replays_used");
    eq("another question under that key", (await post(unsigned, { ...BODY, size: 7 })).b.alreadyPaid, undefined);
    const again = await post((await pay(p.key)).headers);
    eq("buying again", again.status, 200); eq("remeasured", again.b.recovery?.remeasured, true);
    eq("settle calls", w.settleCalls, 2);
  });

  await row("already paid, window over: the next 402 says so; a client that echoes it can still buy again", async (eq) => {
    const p = await pay();
    await post(p.headers);
    await clock(11 * MIN);
    const refused = await post({ "x-idempotency-key": p.key });
    says(eq, "minute 11", refused, "window_expired");
    const q = await pay(p.key);
    const env = { ...JSON.parse(Buffer.from(q.headers["payment-signature"], "base64")), extensions: challengeOf(refused).extensions };
    const again = await post({ ...q.headers, "payment-signature": Buffer.from(JSON.stringify(env)).toString("base64") });
    eq("buying again", again.status, 200);
  });

  await row("already paid, then a second payment fails: the first one is still named", async (eq) => {
    const p = await pay();
    await post(p.headers);
    await clock(11 * MIN);
    await post(p.headers);
    w.facilitator = "settle_fails";
    await post((await pay(p.key)).headers);
    w.facilitator = "ok";
    says(eq, "after the failure", await post({ "x-idempotency-key": p.key }), "window_expired");
  });

  await row("a spent payment under another key: the 402 says it was used, never whose key it was", async (eq) => {
    const p = await pay();
    await post(p.headers);
    const other = { ...p.headers, "x-idempotency-key": randomUUID() };
    const live = await post(other);
    says(eq, "answer still stored", live, "payment_already_used");
    eq("no key in it", live.text.includes(p.key) || JSON.stringify(challengeOf(live)).includes(p.key), false);
    eq("no answer hash in it", live.b.alreadyPaid?.previousResponseHash, undefined);
    eq("no key sent", (await post({ "payment-signature": p.headers["payment-signature"] })).b.alreadyPaid?.reason, "payment_already_used");
    await clock(11 * MIN);
    await post(p.headers);
    says(eq, "answer gone", await post(other), "payment_already_used");
    eq("a new buyer sees nothing", (await post({ "x-idempotency-key": randomUUID() })).b.alreadyPaid, undefined);
    eq("settle calls", w.settleCalls, 1);
  });

  await row("lost answer, buyer cancelled the payment: no free answer, a fresh 402", async (eq) => {
    const p = await pay();
    w.facilitator = "lose_pending";
    await post(p.headers);
    w.cancelled.add(p.nonce);
    w.facilitator = "refuse";
    await clock(5.1 * MIN);
    eq("after the chain read", (await follow(p.headers)).status, 402);
    eq("payments landed", w.landed.size, 0);
  });

  await row("used or cancelled cannot be told apart yet: 409, then the paid answer with its transaction", async (eq) => {
    const p = await pay();
    w.facilitator = "lose_landed";
    await post(p.headers);
    w.logsDown = true;
    await clock(5.1 * MIN);
    inFlight(eq, "logs unreadable", await follow(p.headers, 5));
    w.logsDown = false;
    const r = await follow(p.headers);
    eq("paid answer", r.status, 200); eq("transaction", r.b.recovery?.settlement?.transaction, TX);
  });

  await row("the waiting window is stated in the 402, before any payment, and an echo of it is accepted", async (eq) => {
    const challenge = JSON.parse(Buffer.from((await post()).required, "base64"));
    const terms = challenge.extensions?.recovery?.info;
    eq("first chain read", terms?.firstChainReadAfterSeconds, 300);
    eq("unprovable", terms?.unprovable?.notBeforeSeconds, 600);
    eq("replays", terms?.maxReplays, 3); eq("replay window", terms?.replayWindowSeconds, 600);
    const p = await pay();
    const envelopeWith = (extensions) => ({ ...p.headers, "payment-signature": Buffer.from(JSON.stringify({ ...JSON.parse(Buffer.from(p.headers["payment-signature"], "base64")), extensions })).toString("base64") });
    const changed = structuredClone(challenge.extensions); changed.recovery.info.firstChainReadAfterSeconds = 1;
    eq("changed terms are refused", (await post(envelopeWith(changed))).status, 402);
    eq("settle calls", w.settleCalls, 0);
    eq("echoed terms are accepted", (await post(envelopeWith(challenge.extensions))).status, 200);
  });

  // ---- killed at the worst moments ---------------------------------------------
  for (const [name, lands, want] of [["and it never lands", false, 402], ["and it lands after the kill", true, 200]]) {
    await row(`killed while the payment is being sent, ${name}: ${want}, one charge at most`, async (eq) => {
      const p = await pay();
      w.holdSettle = new Promise(() => {});
      const lost = post(p.headers).catch(() => "lost");
      await until(() => w.settleCalls === 1, "settle start");
      await restart(); await lost;
      inFlight(eq, "right after the restart", await post(p.headers));
      if (lands) w.landed.add(p.nonce); else w.chainTime = p.validBefore;
      await clock(5.1 * MIN);
      eq("final answer", (await follow(p.headers)).status, want); eq("settle calls", w.settleCalls, 1);
    });
  }
  await row("killed right after the paid answer was sent: it still replays", async (eq) => {
    const p = await pay();
    const first = await post(p.headers);
    await restart();
    const r = await post(p.headers);
    eq("replayed", r.b.recovery?.replayed, true); eq("same answer", r.b.run, first.b.run); eq("settle calls", w.settleCalls, 1);
  });

  // ---- unclear answers from the payment service ----------------------------------
  for (const mode of ["garbage_landed", "error_landed", "pending_landed"]) {
    await row(`payment service ${mode.replace("_", ", but it ")}: 409, then the paid answer, one charge`, async (eq) => {
      const p = await pay();
      w.facilitator = mode;
      const r = await post(p.headers);
      eq("no verdict before proof", r.b.verdict, undefined);
      inFlight(eq, "retry", await post(p.headers));
      inFlight(eq, "new signature", await post((await pay(p.key)).headers));
      await clock(5.1 * MIN);
      eq("final answer", (await follow(p.headers)).status, 200); eq("payments landed", w.landed.size, 1);
    });
  }
  await row("Base transaction reverted: 409 while the signature can still be used, then 402", async (eq) => {
    const p = await pay();
    w.facilitator = "reverted";
    await post(p.headers);
    inFlight(eq, "retry", await post(p.headers));
    w.chainTime = p.validBefore; await clock(5.1 * MIN);
    eq("after the window", (await follow(p.headers)).status, 402); eq("payments landed", w.landed.size, 0);
  });
  await row("payment check returns garbage: 503 with Retry-After, nothing run", async (eq) => {
    const p = await pay();
    w.facilitator = "verify_garbage";
    const r = await post(p.headers);
    eq("status", r.status, 503); eq("Retry-After present", r.ra !== null, true); eq("handler runs", w.handlerRuns, 0);
    w.facilitator = "ok"; eq("same payment later", (await post(p.headers)).status, 200);
  });

  // ---- a crowd ---------------------------------------------------------------------
  await row("40 buyers, 5 calls each at once, dropped connections and lost answers: nobody pays twice", async (eq) => {
    const modes = ["ok", "ok", "lose_landed", "garbage_landed", "settle_fails"];
    const modeOf = new Map(); w.modeOf = (n) => modeOf.get(n);
    let tick; w.holdHandler = new Promise((r) => { tick = r; });
    const buyers = [];
    for (let i = 0; i < 40; i += 1) {
      const body = { ...BODY, size: size += 1 }; const key = randomUUID(); const proofs = [];
      for (let j = 0; j < 3; j += 1) { const p = await pay(key); proofs.push(p); modeOf.set(p.nonce, modes[i % modes.length]); }
      buyers.push({ body, proofs });
    }
    const calls = buyers.flatMap(({ body, proofs }, i) => [0, 1, 2, 0, 1].map((j, n) => {
      const cut = new AbortController();
      if ((i + n) % 3 === 0) setTimeout(() => cut.abort(), 30 + n * 15);
      return post(proofs[j].headers, body, { signal: cut.signal }).catch(() => null);
    }));
    setTimeout(tick, 250);
    const answers = (await Promise.all(calls)).filter(Boolean);
    eq("unexpected answers", answers.filter((a) => ![200, 402, 409, 502].includes(a.status)).map((a) => `${a.status} ${a.b.code ?? a.b.error}`).slice(0, 3).join(), "");
    await clock(5.1 * MIN);
    for (const [i, { body, proofs }] of buyers.entries()) {
      const charged = proofs.filter((p) => w.landed.has(p.nonce)).length;
      const failing = modes[i % modes.length] === "settle_fails";
      const r = await follow(proofs[0].headers, 100, body);
      const now = proofs.filter((p) => w.landed.has(p.nonce)).length;
      if (charged > 1 || now > 1 || (!failing && r.status !== 200 && !(charged === 0 && r.status === 402))) eq(`buyer ${i} (${modes[i % modes.length]})`, `${now} charges, answer ${r.status}`, "1 charge, answer 200");
    }
  });

  // ---- paid by stablecoin transfer ------------------------------------------------
  await row("transfer payment, connection dropped: one run at a time, and the payment is not lost", async (eq) => {
    const h = { "x-payment-quote": await paidQuote("POST /verify") };
    let go; w.holdHandler = new Promise((r) => { go = r; });
    const cut = new AbortController();
    const dropped = post(h, BODY, { signal: cut.signal }).catch(() => "dropped");
    await until(() => w.handlerRuns === 1, "handler start");
    cut.abort(); await dropped; await new Promise((r) => setTimeout(r, 100));
    const retry = post(h, { ...BODY, size: size += 1 });
    const early = await Promise.race([retry, new Promise((r) => setTimeout(() => r(null), 300))]);
    go(); await retry;
    eq("retry during the run", early?.b.error ?? "started a second run", "quote_in_use");
    const last = await post(h);
    eq("undelivered answer can still be collected", last.status, 200);
    eq("then it is used up", (await post(h)).b.error, "quote_used");
  });

  await row("transfer payment with a key: the answer replays, is never stuck, and buys one answer", async (eq) => {
    const h = { "x-payment-quote": await paidQuote("POST /verify"), "x-idempotency-key": randomUUID() };
    eq("paid call", (await post(h)).status, 200);
    eq("retry", (await post(h)).b.recovery?.replayed, true);
    await clock(6 * MIN);
    eq("retry at minute 6", (await post(h)).status, 200);
    eq("handler runs", w.handlerRuns, 1);

    const two = { "x-payment-quote": await paidQuote("POST /verify"), "x-idempotency-key": randomUUID() };
    const body = { ...BODY, size: size += 1 };
    let go; w.holdHandler = new Promise((r) => { go = r; });
    const cut = new AbortController();
    const dropped = post(two, body, { signal: cut.signal }).catch(() => "dropped");
    await until(() => w.handlerRuns === 2, "handler start");
    cut.abort(); await dropped; await new Promise((r) => setTimeout(r, 50)); go();
    eq("dropped: the answer is collected", (await follow(two, 100, body)).status, 200);
    eq("dropped: the payment buys no second answer", (await post({ "x-payment-quote": two["x-payment-quote"] }, { ...body, size: size += 1 })).b.error, "quote_used");
    eq("dropped: handler runs", w.handlerRuns, 2);
  });

  await kill();
  rmSync(dir, { recursive: true, force: true });
  const failed = results.filter(Boolean).length;
  console.log(`\nx402 #4293 rows: ${results.length - failed} passed, ${failed} failed`);
  if (failed && process.env.ROW_LOG) console.log(log.slice(-6000));
  process.exit(failed ? 1 : 0);
}
