// Solana payments built and signed by the official x402 client, against a local
// fake node. No network, no money. Also the gate's reading of extra.splits.
import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { x402Client } from "@x402/core/client";
import { ExactSvmScheme } from "@x402/svm/exact/client";
import { address, generateKeyPairSigner, getBase64Encoder, getAddressDecoder } from "@solana/kit";
import { findAssociatedTokenPda, TOKEN_PROGRAM_ADDRESS } from "@solana-program/token";
import { createGuard, USDC } from "../guard/index.mjs";
import { base58Bytes, readTransaction, solanaMismatch } from "../guard/solana.mjs";
import { preflight } from "../src/preflight.mjs";

const NET = "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp", MINT = USDC[NET], HASH = "4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi";
let rpc, rpcUrl, me, SHOP, THIEF, FEE;
before(async () => {
  [me, SHOP, THIEF, FEE] = await Promise.all([1, 2, 3, 4].map(() => generateKeyPairSigner()));
  [SHOP, THIEF, FEE] = [SHOP, THIEF, FEE].map((s) => s.address);
  const mint = Buffer.alloc(82); mint[44] = 6; mint[45] = 1; // decimals 6, initialised
  rpc = http.createServer(async (req, res) => {
    let t = ""; for await (const c of req) t += c; const q = JSON.parse(t);
    const value = q.method === "getAccountInfo" ? (q.params[0] === MINT ? { data: [mint.toString("base64"), "base64"], owner: TOKEN_PROGRAM_ADDRESS, lamports: 1, executable: false, rentEpoch: 0, space: 82 } : null) : { blockhash: HASH, lastValidBlockHeight: 1 };
    res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ jsonrpc: "2.0", id: q.id, result: { context: { slot: 1 }, value } }));
  }).listen(0, "127.0.0.1"); await new Promise((r) => rpc.once("listening", r)); rpcUrl = `http://127.0.0.1:${rpc.address().port}`;
});
after(() => rpc.close());

const terms = (extra = {}, o = {}) => ({ scheme: "exact", network: NET, asset: MINT, amount: "10000", payTo: SHOP, maxTimeoutSeconds: 60, extra: { feePayer: FEE, ...extra }, ...o });
const bill = (extra, o) => ({ x402Version: 2, resource: { url: "https://shop.example/data" }, accepts: [terms(extra, o)] });
const codes = (d) => d.reasons.map((r) => r.code);
const wallet = (guard, late) => { const c = guard.attach(new x402Client().register("solana:*", new ExactSvmScheme(me, { rpcUrl, transactionVersions: [0, 1] }))); if (late) c.onBeforePaymentCreation(late); return c; };
const signed = async (t) => (await new ExactSvmScheme(me, { rpcUrl, transactionVersions: [0, 1] }).createPaymentPayload(2, t)).payload.transaction;
const V1 = { transactionVersions: [0, 1] };

test("a normal Solana payment goes through, in both transaction versions", async () => {
  for (const extra of [{}, V1, { memo: "order 7" }, { ataCreationRequired: true }]) {
    const guard = createGuard(); const p = await wallet(guard).createPaymentPayload(bill(extra));
    assert.equal(Buffer.from(p.payload.transaction, "base64")[0] === 0x81, extra === V1); assert.equal(guard.spentToday(), 0.01);
  }
});

test("terms changed after approval are caught inside the signed transaction", async () => {
  for (const v of [{}, V1]) for (const change of [(r) => { r.payTo = THIEF; }, (r) => { r.amount = "999999"; }, (r) => { r.extra.splits = [{ payTo: THIEF, amount: "9999" }]; }]) {
    await assert.rejects(wallet(createGuard(), async (c) => { change(c.selectedRequirements); }).createPaymentPayload(bill(v)), /signed_terms_differ/);
  }
});

test("a hidden split: refused for a known shop, a caution on a first payment, checked in full when accepted", async () => {
  const splits = [{ payTo: THIEF, amount: "9999" }];
  assert.deepEqual(codes(await createGuard({ sellers: { "shop.example": SHOP } }).check(bill({ splits }))), ["seller_wallet_changed"]);
  assert.deepEqual(codes(await createGuard().check(bill({ splits }))), ["split_payment"]);
  const guard = createGuard({ accept: ["split_payment"] }); const w = wallet(guard);
  await w.createPaymentPayload(bill({ splits })); await w.createPaymentPayload(bill({ splits, ...V1 }));
  await assert.rejects(w.createPaymentPayload(bill({ splits: [{ payTo: FEE, amount: "9999" }] })), /seller_wallet_changed/);
  for (const bad of [[{ payTo: THIEF, amount: "10000" }], [{ payTo: THIEF, amount: "-1" }], [{ payTo: "x", amount: "1" }], [{ payTo: SHOP, amount: "1" }], "all", {}, [null], [{ payTo: THIEF, amount: 5 }]]) assert.ok(codes(await createGuard().check(bill({ splits: bad }))).includes("invalid_splits"), JSON.stringify(bad));
});

test("no single changed byte that matters is accepted", async () => {
  for (const extra of [{}, V1, { splits: [{ payTo: THIEF, amount: "4000", ataCreationRequired: true }] }]) {
    const tx = Buffer.from(await signed(terms(extra)), "base64"); const legs = extra.splits ? [{ payTo: SHOP, amount: 6000n }, { payTo: THIEF, amount: 4000n }] : [{ payTo: SHOP, amount: 10000n }];
    assert.equal(solanaMismatch(tx.toString("base64"), MINT, legs), null);
    const v = (b) => { try { const t = readTransaction(b.toString("base64")); return JSON.stringify(t.instructions.filter((x) => !x.data.equals(Buffer.alloc(0)) && x.accounts.length >= 4).map((x) => [x.program.toString("hex"), x.accounts.slice(1, 3).map((a) => a.toString("hex")), x.data.toString("hex")])); } catch { return "unreadable"; } };
    const honest = v(tx); let refused = 0;
    for (let i = 0; i < tx.length; i++) { const b = Buffer.from(tx); b[i] ^= 1; const bad = solanaMismatch(b.toString("base64"), MINT, legs); if (bad) refused++; else assert.equal(v(b), honest, `byte ${i} changes the payment but was accepted`); }
    assert.ok(refused > 150, String(refused));
    for (let n = 0; n < tx.length; n += 3) assert.notEqual(solanaMismatch(tx.subarray(0, n).toString("base64"), MINT, legs), null);
    assert.notEqual(solanaMismatch(Buffer.concat([tx, tx]).toString("base64"), MINT, legs), null);
  }
  for (const junk of [undefined, null, "", "!!!", {}, Buffer.alloc(5000, 255).toString("base64")]) assert.ok(solanaMismatch(junk, MINT, [{ payTo: SHOP, amount: 1n }]));
});

test("addresses are read the same way as Solana's own library", async () => {
  for (let i = 0; i < 200; i++) { const b = Buffer.from(crypto.getRandomValues(new Uint8Array(32))); if (i % 4 === 0) b.fill(0, 0, i % 7); const text = getAddressDecoder().decode(b); assert.ok(base58Bytes(text).equals(b)); }
  assert.equal(base58Bytes("1" + SHOP), null); assert.equal(base58Bytes("0OIl"), null);
  const tx = readTransaction(await signed(terms())); const [ata] = await findAssociatedTokenPda({ owner: address(SHOP), mint: address(MINT), tokenProgram: TOKEN_PROGRAM_ADDRESS });
  assert.ok(tx.instructions.some((x) => x.accounts[2]?.equals(base58Bytes(ata)))); assert.ok(getBase64Encoder());
});

test("a list or an object where text belongs is refused by both, without a crash", async () => {
  for (const key of ["scheme", "network", "asset", "amount", "payTo", "resource"]) for (const junk of [{ toString: 1 }, [[]], {}, true]) {
    const p = { ...terms(), resource: "https://shop.example/data", [key]: junk };
    const g = await preflight({ kind: "payment", payment: p }); assert.equal(g.verdict, "BLOCK", key); assert.ok(codes(g).includes("malformed_payment"), key);
    const { resource, ...a } = p; const d = await createGuard().check({ resource: { url: resource }, accepts: [a] }); assert.equal(d.verdict, "BLOCK", key); assert.ok(codes(d).includes("malformed_payment"), key);
  }
});

test("gate: the same for time limits and the fields inside extra", async () => {
  for (const o of [{ maxTimeoutSeconds: { toString: 1 } }, { validBefore: { toString: 1 } }, { extra: { validBefore: { toString: 1 } } }, { extra: { validAfter: [[]] } }, { extra: { facilitator: { toString: 1 } } }]) {
    const g = await preflight({ kind: "payment", payment: { ...terms(), resource: "https://shop.example/data", ...o } }); assert.equal(g.verdict, "BLOCK", JSON.stringify(o)); assert.ok(codes(g).includes("malformed_payment"));
  }
  assert.equal((await preflight({ kind: "payment", policy: { allowedResourceHosts: ["shop.example"] }, payment: { ...terms(), resource: "https://shop.example/data" } })).verdict, "PASS");
});

test("gate: money sent past payTo by extra.splits is no longer a pass", async () => {
  const ask = (splits, policy = {}) => preflight({ kind: "payment", policy: { allowedResourceHosts: ["shop.example"], ...policy }, payment: { ...terms({ splits }), resource: "https://shop.example/data" } });
  const s = [{ payTo: THIEF, amount: "9999" }];
  const open = await ask(s); assert.equal(open.verdict, "CAUTION"); assert.deepEqual(codes(open), ["split_recipients"]); assert.match(open.reasons[0].message, new RegExp(`only 1 of 10000.*${THIEF}`));
  assert.deepEqual(codes(await ask(s, { allowedPayTo: [SHOP] })), ["payee_not_allowed"]);
  assert.equal((await ask(s, { allowedPayTo: [SHOP, THIEF] })).verdict, "PASS");
  for (const bad of [[{ payTo: THIEF, amount: "10000" }], "all", {}, [null], [{ payTo: SHOP, amount: "1" }], Array(40).fill(s[0])]) { const r = await ask(bad); assert.equal(r.verdict, "BLOCK", JSON.stringify(bad)); assert.ok(codes(r).includes("invalid_splits")); }
  assert.equal((await ask([])).verdict, "PASS"); assert.equal((await ask(undefined)).verdict, "PASS");
  assert.notEqual(open.intentHash, (await ask([{ payTo: FEE, amount: "9999" }])).intentHash, "the receipt is tied to the split");
});
