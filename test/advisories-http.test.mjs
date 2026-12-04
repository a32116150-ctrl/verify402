// Emergency stop over HTTP: public list, operator and owner keys, scoping,
// and the gate answering BLOCK right after a flag.
//
//   TEST_OFFLINE=1 node --test test/advisories-http.test.mjs

import test, { after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID, createHash } from "node:crypto";
import { mkdtempSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { encodeFunctionData, parseAbi } from "viem";

const ROUTER = "0x2626664c2603336e57b271c5c0b26f421741e481";
const OTHER = "0x00000000000000000000000000000000000bad00";
const OPERATOR = randomUUID();
const OWNER = randomUUID();

process.env.X402_MODE = "testnet";
process.env.BYPASS_PAYMENT = "1";
process.env.ETH_RPC_URL = "http://127.0.0.1:1/closed";
process.env.TEST_OFFLINE_RPC_URL = "http://127.0.0.1:1/closed";
process.env.ADVISORY_DB_PATH = ":memory:";
process.env.VERIFY402_ADVISORY_TOKEN = OPERATOR;
const dir = mkdtempSync(join(tmpdir(), "v402-adv-"));
const keysFile = join(dir, "keys.json");
writeFileSync(keysFile, JSON.stringify([
  { name: "Example DEX", tokenSha256: createHash("sha256").update(OWNER).digest("hex"), contracts: [{ chainId: 8453, address: ROUTER }] },
]));
process.env.VERIFY402_ADVISORY_KEYS = keysFile;

const { app } = await import("../src/server.mjs");
const server = await new Promise((resolve) => { const s = app.listen(0, "127.0.0.1", () => resolve(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

const post = (path, body, key) => fetch(`${base}${path}`, {
  method: "POST",
  headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
  body: JSON.stringify(body),
});

test("GET /advisories is public and starts empty", async () => {
  const r = await fetch(`${base}/advisories`);
  assert.equal(r.status, 200);
  const j = await r.json();
  assert.equal(j.spec, "verify402/advisory@1");
  assert.deepEqual(j.active, []);
});

test("writes need a key; an owner key is limited to its own contracts", async () => {
  assert.equal((await post("/advisories", { chainId: 8453, address: ROUTER, reason: "x" })).status, 401);
  assert.equal((await post("/advisories", { chainId: 8453, address: ROUTER, reason: "x" }, "nope")).status, 401);
  const notMine = await post("/advisories", { chainId: 8453, address: OTHER, reason: "x" }, OWNER);
  assert.equal(notMine.status, 403);
  assert.equal((await notMine.json()).error, "not_your_contract");
  const badChain = await post("/advisories", { chainId: 999999, address: ROUTER, reason: "x" }, OPERATOR);
  assert.equal(badChain.status, 400);
  const noReason = await post("/advisories", { chainId: 8453, address: ROUTER }, OWNER);
  assert.equal(noReason.status, 400);
  assert.equal((await noReason.json()).error, "missing_reason");
});

test("owner flags its router, the gate blocks at once, the owner lifts it", async () => {
  const flagged = await post("/advisories", { chainId: 8453, address: ROUTER, reason: "router exploit under investigation" }, OWNER);
  assert.equal(flagged.status, 201);
  const fj = await flagged.json();
  assert.equal(fj.advisory.flaggedBy, "Example DEX (contract owner)");

  const list = await (await fetch(`${base}/advisories`)).json();
  assert.deepEqual(list.active.map((a) => a.address), [ROUTER]);

  // Approving the flagged router: BLOCK before any chain read is needed.
  const data = encodeFunctionData({ abi: parseAbi(["function approve(address,uint256)"]), functionName: "approve", args: [ROUTER, 1n] });
  const gate = await (await post("/preflight", { kind: "transaction", transaction: { chainId: 8453, to: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", data, value: "0" } })).json();
  assert.equal(gate.verdict, "BLOCK", JSON.stringify(gate));
  assert.ok(gate.reasons.some((r) => r.code === "contract_flagged_unsafe"));

  const lifted = await post("/advisories/lift", { chainId: 8453, address: ROUTER }, OWNER);
  assert.equal((await lifted.json()).lifted, true);
  const after2 = await (await fetch(`${base}/advisories`)).json();
  assert.equal(after2.active.length, 0);
  assert.equal(after2.recentlyLifted[0].liftedBy, "Example DEX (contract owner)");
});

test("the operator can flag any contract", async () => {
  const r = await post("/advisories", { chainId: 8453, address: OTHER, reason: "known drainer" }, OPERATOR);
  assert.equal(r.status, 201);
  assert.equal((await r.json()).advisory.flaggedBy, "verify402");
  await post("/advisories/lift", { chainId: 8453, address: OTHER }, OPERATOR);
});
