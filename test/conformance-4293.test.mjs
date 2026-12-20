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
import { randomBytes, randomUUID } from "node:crypto";

const SELF = fileURLToPath(import.meta.url);

if (process.argv[2] === "server") {
  const { app } = await import("../src/server.mjs");
  const recovery = await import("../src/recovery.mjs");
  let skew = Number(process.env.ROW_SKEW_MS || 0);
  recovery._setNow(() => Date.now() + skew);
  await recovery.reconcileStagedOnStartup();
  process.on("message", (m) => { skew = m.skew; process.send({ ack: m.skew }); });
  const s = app.listen(0, "127.0.0.1", () => process.send({ port: s.address().port }));
} else {
  await main();
}

async function main() {
  const A = 84532;
  const PAYER = "0x" + "22".repeat(20);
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
    landed: new Set(), settleCalls: 0, handlerRuns: 0, chainTime: Math.floor(Date.now() / 1000),
    facilitator: "ok", // ok | refuse | down | settle_fails | lose_landed | lose_pending
    chainDown: false, reads: [], holdHandler: null, holdSettle: null,
  });
  w = fresh();

  const facilitator = await listen(async (req, res, body) => {
    const { nonce, validBefore } = body.paymentPayload?.payload?.authorization ?? {};
    if (req.url.endsWith("/supported")) return json(res, { kinds: [
      { x402Version: 2, scheme: "exact", network: `eip155:${A}` },
      { x402Version: 2, scheme: "exact", network: "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1", extra: { feePayer: "11111111111111111111111111111111" } },
    ], extensions: [], signers: {} });
    if (w.facilitator === "down") return req.socket.destroy();
    if (req.url.endsWith("/verify")) {
      if (w.facilitator === "refuse") return json(res, { isValid: false, invalidReason: "insufficient_funds", payer: PAYER });
      if (w.landed.has(nonce)) return json(res, { isValid: false, invalidReason: "nonce_already_used", payer: PAYER });
      if (w.chainTime >= Number(validBefore)) return json(res, { isValid: false, invalidReason: "invalid_exact_evm_payload_authorization_valid_before", payer: PAYER });
      return json(res, { isValid: true, payer: PAYER });
    }
    w.settleCalls += 1;
    if (w.holdSettle) await w.holdSettle;
    if (w.facilitator === "settle_fails" || w.landed.has(nonce)) return json(res, { success: false, errorReason: "transaction_failed", transaction: "", network: `eip155:${A}`, payer: PAYER });
    if (w.facilitator !== "lose_pending") w.landed.add(nonce);
    if (w.facilitator.startsWith("lose")) return req.socket.destroy();
    return json(res, { success: true, transaction: "0x" + "77".repeat(32), network: `eip155:${A}`, payer: PAYER });
  });
  const engine = await listen(async (_req, res) => {
    w.handlerRuns += 1;
    if (w.holdHandler) await w.holdHandler;
    json(res, { ok: true, verdict: "no_edge", chainId: 1, blockNumber: 1, run: w.handlerRuns });
  });
  const rpc = (chain) => listen((_req, res, body) => {
    if (chain === A && w.chainDown) { w.reads.push(chain); return json(res, {}, 503); }
    const answer = (m) => {
      let result = "0x1";
      if (m.method === "eth_chainId") result = `0x${chain.toString(16)}`;
      if (m.method === "eth_call") {
        w.reads.push(chain);
        const used = chain !== A || w.landed.has("0x" + m.params[0].data.slice(-64));
        result = `0x${(used ? "1" : "0").padStart(64, "0")}`;
      }
      if (m.method === "eth_getBlockByNumber") result = { number: "0x10", hash: "0x" + "ab".repeat(32), timestamp: `0x${w.chainTime.toString(16)}`, transactions: [] };
      return { jsonrpc: "2.0", id: m.id, result };
    };
    json(res, Array.isArray(body) ? body.map(answer) : answer(body));
  });
  const env = {
    PATH: process.env.PATH, HOME: dir, NODE_OPTIONS: "--no-warnings",
    X402_MODE: "testnet", TESTNET_DEMO_ENABLED: "1", PREFLIGHT_SECRET: "test-only-secret-test-only-secret",
    RECOVERY_DB_PATH: join(dir, "recovery.sqlite"), FACILITATOR_URL: facilitator,
    VERIFY402_ENGINE_URL: engine, VERIFY402_ENGINE_TOKEN: "test-only",
    BASE_SEPOLIA_RPC_URL: await rpc(A), ETH_RPC_URL: await rpc(1),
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

  let BODY; // a new size per row, so no row is served from the measurement cache
  let size = 100000;
  async function post(headers = {}, body = BODY, opts = {}) {
    const r = await fetch(`${base}/verify`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body), ...opts });
    const text = await r.text();
    let b = {};
    try { b = JSON.parse(text); } catch { /* not JSON */ }
    return { status: r.status, b, text, ra: r.headers.get("retry-after"), required: r.headers.get("payment-required") };
  }
  let offer;
  async function pay(key = randomUUID(), validFor = 300) {
    offer ??= JSON.parse(Buffer.from((await post()).required, "base64")).accepts.find((a) => a.network === `eip155:${A}`);
    const validBefore = Math.floor(Date.now() / 1000) + validFor;
    const authorization = { from: PAYER, to: offer.payTo, value: offer.amount, validAfter: "0", validBefore: String(validBefore), nonce: "0x" + randomBytes(32).toString("hex") };
    const proof = Buffer.from(JSON.stringify({ x402Version: 2, accepted: offer, payload: { signature: "0x" + "22".repeat(65), authorization } })).toString("base64");
    const headers = { "payment-signature": proof };
    if (key) headers["x-idempotency-key"] = key;
    return { headers, key, validBefore, nonce: authorization.nonce };
  }
  const until = async (ok, what) => {
    for (let i = 0; i < 400; i += 1) { if (await ok()) return; await new Promise((r) => setTimeout(r, 10)); }
    throw new Error(`timed out: ${what}`);
  };
  // Follow 409 + Retry-After until the answer changes (test time, not real seconds).
  async function follow(headers, rounds = 100) {
    let r;
    for (let i = 0; i < rounds; i += 1) {
      r = await post(headers);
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

  await kill();
  rmSync(dir, { recursive: true, force: true });
  const failed = results.filter(Boolean).length;
  console.log(`\nx402 #4293 rows: ${results.length - failed} passed, ${failed} failed`);
  if (failed && process.env.ROW_LOG) console.log(log.slice(-6000));
  process.exit(failed ? 1 : 0);
}
