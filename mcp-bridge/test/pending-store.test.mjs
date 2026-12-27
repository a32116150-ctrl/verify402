// A payment with no clear outcome survives a restart of the MCP server: a new
// process asks with the same key and the same signature. Real payer, local shop,
// a throwaway key, no network, no money.
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const SELF = fileURLToPath(import.meta.url);

if (process.argv[2] === "buy") {
  // One MCP server process: buy once, print what the agent would see.
  const { createBridgePaidClient, runPaidTool } = await import("../index.mjs");
  const client = await createBridgePaidClient();
  try {
    const r = await runPaidTool({ tool: "verify_arbitrage", client, body: { chainId: 1, size: Number(process.argv[3] ?? 1) } });
    process.stdout.write(`\nRESULT ${JSON.stringify({ ok: r.data.ok })}\n`);
  } catch (e) {
    process.stdout.write(`\nRESULT ${JSON.stringify({ code: e.code, message: e.message })}\n`);
  }
  process.exit(0);
}

const { decodePaymentSignatureHeader, encodePaymentRequiredHeader } = await import("../x402-client.mjs");
const { DEFAULT_PAY_TO, DEMO_NETWORK, DEMO_USDC } = await import("../payment-policy.mjs");
const { openPendingStore } = await import("../pending-store.mjs");
const { PaidOperation } = await import("../paid-call.mjs");

const dirs = [];
const freshDir = () => { const d = mkdtempSync(join(tmpdir(), "verify402-pending-")); dirs.push(d); return join(d, "pending"); };
test.after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }); });

let script = []; let seen = []; let onRequest = null;
const server = http.createServer((req, res) => {
  const header = req.headers["payment-signature"];
  seen.push({ key: req.headers["x-idempotency-key"], nonce: header ? decodePaymentSignatureHeader(header).payload.authorization.nonce : null });
  const step = script.shift();
  onRequest?.(step);
  if (step === "hold") return undefined;
  if (step === "drop") return req.socket.destroy();
  if (step === "402" || step?.alreadyPaid) {
    res.setHeader("PAYMENT-REQUIRED", encodePaymentRequiredHeader({
      x402Version: 2,
      resource: { url: `${url}/verify` },
      accepts: [{ scheme: "exact", network: DEMO_NETWORK, amount: "50000", asset: DEMO_USDC, payTo: DEFAULT_PAY_TO, maxTimeoutSeconds: 300, extra: { name: "USDC", version: "2" } }],
    }));
    res.setHeader("content-type", "application/json");
    res.statusCode = 402;
    return res.end(JSON.stringify(step === "402" ? {} : step));
  }
  res.setHeader("content-type", "application/json");
  return res.end(JSON.stringify({ ok: true }));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}`;
test.after(() => { server.closeAllConnections(); server.close(); });

const { PATH } = process.env;
const envFor = (dir, extra = {}) => ({
  PATH, HOME: join(dir, ".."), EVM_PRIVATE_KEY: "0x" + "11".repeat(32),
  VERIFY402_URL: url, VERIFY402_NETWORKS: DEMO_NETWORK, PENDING_PAYMENTS_DIR: dir, ...extra,
});
const start = (dir, size = 1, extra = {}) => spawn(process.execPath, [SELF, "buy", String(size)], { env: envFor(dir, extra), stdio: ["ignore", "pipe", "pipe"] });
async function buy(dir, size = 1, extra = {}) {
  const child = start(dir, size, extra);
  let out = "";
  child.stdout.on("data", (d) => { out += d; }); child.stderr.on("data", (d) => { out += d; });
  await new Promise((r) => child.once("close", r));
  const line = out.split("\n").find((l) => l.startsWith("RESULT "));
  assert.ok(line, out);
  return { ...JSON.parse(line.slice(7)), out };
}
const nonces = () => [...new Set(seen.map((s) => s.nonce).filter(Boolean))];
const keys = () => [...new Set(seen.map((s) => s.key))];
const play = (steps) => { script = steps; seen = []; onRequest = null; };

test("paid, answer lost, server restarted: same key, same signature, and the file is gone after the answer", async () => {
  const dir = freshDir();
  play(["402", "drop", "drop", "drop", "402", "200"]);
  const first = await buy(dir);
  assert.equal(first.code, "payment_pending");
  assert.match(first.message, /DO NOT PAY AGAIN/);
  assert.match(first.message, /saved on this computer/);
  assert.equal(readdirSync(dir).length, 1);
  assert.equal((await buy(dir)).ok, true);
  assert.equal(keys().length, 1); assert.equal(nonces().length, 1);
  assert.equal(readdirSync(dir).length, 0);
});

test("killed while the paid request is on its way: the payment was already saved", async () => {
  const dir = freshDir();
  play(["402", "hold", "200"]);
  const child = start(dir);
  await new Promise((r) => { onRequest = (step) => { if (step === "hold") r(); }; });
  child.kill("SIGKILL");
  await new Promise((r) => child.once("close", r));
  assert.equal(readdirSync(dir).length, 1);
  assert.equal((await buy(dir)).ok, true);
  assert.equal(keys().length, 1); assert.equal(nonces().length, 1);
});

test("the file is private and neither its key nor its signature is printed", async () => {
  const dir = freshDir();
  play(["402", "drop", "drop", "drop"]);
  const r = await buy(dir);
  const file = join(dir, readdirSync(dir)[0]);
  if (process.platform !== "win32") {
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(statSync(dir).mode & 0o777, 0o700);
  }
  const saved = JSON.parse(readFileSync(file, "utf8"));
  assert.equal(r.out.includes(saved.idempotencyKey), false);
  assert.equal(r.out.includes(saved.signed.header), false);
});

test("another question, or another server, does not get this payment", async () => {
  const dir = freshDir();
  play(["402", "drop", "drop", "drop", "402", "200"]);
  await buy(dir, 1);
  assert.equal((await buy(dir, 2)).ok, true);
  assert.equal(keys().length, 2); assert.equal(nonces().length, 2);
  const id = "/verify {}";
  const op = new PaidOperation(); op.signed = { header: "h", authorization: {} };
  openPendingStore({ dir, scope: "https://a.example" }).save(id, op);
  assert.equal(openPendingStore({ dir, scope: "https://b.example" }).load(id), null);
  assert.equal(openPendingStore({ dir, scope: "https://a.example" }).load(id).idempotencyKey, op.idempotencyKey);
});

test("the server says it was already paid: the agent hears that, with the transaction", async () => {
  const dir = freshDir();
  const tx = "0x" + "77".repeat(32);
  const notice = { code: "already_paid", alreadyPaid: { reason: "window_expired", transaction: tx } };
  play(["402", "drop", "drop", "drop", notice, notice]);
  await buy(dir);
  const r = await buy(dir);
  assert.equal(r.code, "payment_answer_gone");
  assert.match(r.message, new RegExp(tx));
  assert.match(r.message, /next call is a NEW purchase/);
  assert.equal(nonces().length, 1);
  assert.equal(readdirSync(dir).length, 0);
});

test("a damaged or week-old file is dropped; a folder that cannot be written never stops a call", async () => {
  const dir = freshDir();
  const store = openPendingStore({ dir, scope: "s" });
  const op = new PaidOperation(); op.signed = { header: "h", authorization: {} };
  assert.equal(store.save("a", op), true);
  const file = join(dir, readdirSync(dir)[0]);
  writeFileSync(file, "{broken");
  assert.equal(store.load("a"), null); assert.equal(readdirSync(dir).length, 0);
  store.save("a", op);
  assert.equal(openPendingStore({ dir, scope: "s", now: () => Date.now() + 8 * 86_400_000 }).load("a"), null);
  assert.equal(readdirSync(dir).length, 0);
  const blocked = join(dir, "file"); writeFileSync(blocked, "");
  play(["402", "200"]);
  const r = await buy(join(blocked, "x"));
  assert.equal(r.ok, true);
  assert.match(r.out, /could not be saved/);
});

test("PENDING_PAYMENTS_DIR=off keeps everything in memory", async () => {
  const dir = freshDir();
  play(["402", "drop", "drop", "drop"]);
  const r = await buy(dir, 1, { PENDING_PAYMENTS_DIR: "off" });
  assert.match(r.message, /only while this MCP server keeps running/);
});
