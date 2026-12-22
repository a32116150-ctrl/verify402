// The installable guard, driven by the real x402 client and a real signature
// from a throwaway key. No network, no money.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { spawn } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { x402Client } from "@x402/core/client";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { createGuard, liveGate, USDC } from "../guard/index.mjs";
import { canonicalUsdc, preflight } from "../src/preflight.mjs";

const NET = "eip155:8453", SHOP = "0x" + "a1".repeat(20), THIEF = "0x" + "b2".repeat(20);
const terms = (o = {}) => ({ scheme: "exact", network: NET, asset: USDC[NET], amount: "10000", payTo: SHOP, maxTimeoutSeconds: 60, extra: { name: "USD Coin", version: "2" }, ...o });
const bill = (o = {}, url = "https://shop.example/data") => ({ x402Version: 2, resource: { url }, accepts: [terms(o)] });
const codes = (d) => d.reasons.map((r) => r.code);
const file = () => join(mkdtempSync(join(tmpdir(), "guard-")), "memory.json");

function wallet(guard, { after } = {}) {
  let signatures = 0;
  const account = privateKeyToAccount(generatePrivateKey());
  const signer = { address: account.address, signTypedData: (x) => { signatures++; return account.signTypedData(x); } };
  const client = new x402Client().register("eip155:*", new ExactEvmScheme(signer));
  guard?.attach(client);
  if (after) client.onBeforePaymentCreation(after);
  return { pay: (b) => client.createPaymentPayload(b), signed: () => signatures, client };
}

test("a normal payment is signed, with exactly the approved terms", async () => {
  const guard = createGuard(); const w = wallet(guard);
  const p = await w.pay(bill());
  assert.equal(p.payload.authorization.to.toLowerCase(), SHOP); assert.equal(p.payload.authorization.value, "10000");
  assert.equal(w.signed(), 1); assert.equal(guard.spentToday(), 0.01);
});

test("bad payments never reach the signer", async () => {
  const bad = {
    asset_not_usdc: { asset: "0x" + "c3".repeat(20) }, network_not_supported: { network: "eip155:999999" }, scheme_not_supported: { scheme: "upto" },
    over_payment_limit: { amount: "1000001" }, burn_address: { payTo: "0x" + "0".repeat(40) }, payee_is_token: { payTo: USDC[NET] }, invalid_payee: { payTo: "0x12" },
    invalid_amount: { amount: "0" }, long_timeout: { maxTimeoutSeconds: 86400 }, transfer_method: { extra: { name: "USD Coin", version: "2", assetTransferMethod: "permit2" } },
    payment_flow: { extra: { paymentFlow: "prepaid" } }, invalid_timeout: { maxTimeoutSeconds: -1 },
  };
  for (const [code, change] of Object.entries(bad)) {
    const guard = createGuard(); assert.ok(codes(await guard.check(bill(change))).includes(code), code);
    const w = wallet(guard); await assert.rejects(w.pay(bill(change)), undefined, code); assert.equal(w.signed(), 0, code); assert.equal(guard.spentToday(), 0, code);
  }
  for (const amount of ["1.5", "-1", "1e3", "0x10", "", null, " 5"]) assert.ok(codes(await createGuard().check(bill({ amount, maxAmountRequired: undefined }))).includes("invalid_amount"), String(amount));
  assert.ok(codes(await createGuard().check(bill({}, "http://shop.example/x"))).includes("not_https"));
});

test("a known shop that suddenly wants another wallet is refused until you confirm it", async () => {
  const guard = createGuard(); const w = wallet(guard);
  await w.pay(bill());
  await assert.rejects(w.pay(bill({ payTo: THIEF })), /seller_wallet_changed/); assert.equal(w.signed(), 1);
  await w.pay(bill({ payTo: "0x" + "A1".repeat(20) })); // same wallet, other spelling
  guard.acceptSeller("shop.example", NET, THIEF); await w.pay(bill({ payTo: THIEF })); assert.equal(w.signed(), 3);
});

test("only looking does not teach the guard a wallet or use the budget", async () => {
  const guard = createGuard(); await guard.check(bill({ payTo: THIEF })); assert.equal(guard.spentToday(), 0);
  assert.equal((await guard.check(bill())).verdict, "PASS");
});

test("wallets you fix in advance, known sellers only, and rotating sellers", async () => {
  const fixed = createGuard({ sellers: { "shop.example": SHOP }, onlyKnownSellers: true });
  assert.equal((await fixed.check(bill())).verdict, "PASS");
  assert.deepEqual(codes(await fixed.check(bill({ payTo: THIEF }))), ["seller_wallet_changed"]);
  assert.deepEqual(codes(await fixed.check(bill({}, "https://other.example/"))), ["seller_not_known"]);
  const rot = createGuard({ rotatingSellers: ["shop.example"] }); const w = wallet(rot);
  await w.pay(bill()); await w.pay(bill({ payTo: THIEF })); assert.equal(w.signed(), 2);
});

test("ten payments at once cannot pass a budget for three", async () => {
  const guard = createGuard({ maxPerDayUsd: 0.03 }); const w = wallet(guard);
  const r = await Promise.allSettled(Array.from({ length: 10 }, () => w.pay(bill())));
  assert.equal(r.filter((x) => x.status === "fulfilled").length, 3); assert.equal(w.signed(), 3);
});

test("two first payments at once cannot go to two wallets; a failed one teaches nothing", async () => {
  const guard = createGuard(); const w = wallet(guard);
  const r = await Promise.allSettled([w.pay(bill()), w.pay(bill({ payTo: THIEF }))]);
  assert.equal(r.filter((x) => x.status === "fulfilled").length, 1); assert.equal(w.signed(), 1);
  const fresh = createGuard();
  await assert.rejects(fresh.attach(new x402Client().register("eip155:*", new ExactEvmScheme({ address: SHOP, signTypedData: async () => { throw new Error("locked"); } }))).createPaymentPayload(bill({ payTo: THIEF })));
  assert.equal((await fresh.check(bill())).verdict, "PASS");
});

test("changing web addresses do not make the memory grow without end, or hide a price jump", async () => {
  const path = file(), guard = createGuard({ file: path }); const w = wallet(guard);
  for (let i = 0; i < 20; i++) await w.pay(bill({}, `https://shop.example/data?q=${i}`));
  assert.equal(Object.keys(JSON.parse(readFileSync(path, "utf8")).prices).length, 1);
  await assert.rejects(w.pay(bill({ amount: "900000" }, "https://shop.example/data?q=new")), /price_jump/);
});

test("the day limit frees up after 24 hours", async () => {
  let t = Date.now(); const guard = createGuard({ maxPerDayUsd: 0.01, now: () => t }); const w = wallet(guard);
  await w.pay(bill()); await assert.rejects(w.pay(bill()), /over_day_limit/); t += 86_400_001; await w.pay(bill()); assert.equal(w.signed(), 2);
});

test("terms changed after approval: the signature is never handed out", async () => {
  for (const change of [{ payTo: THIEF }, { amount: "999999" }]) {
    const guard = createGuard(); const w = wallet(guard, { after: async (c) => { Object.assign(c.selectedRequirements, change); } });
    await assert.rejects(w.pay(bill()), /signed_terms_differ/);
  }
});

test("one purchase is paid once: at the same time, afterwards, and while the outcome is unknown", async () => {
  let t = Date.now(); const guard = createGuard({ now: () => t }); const w = wallet(guard);
  const reply = (headers) => async () => { await w.pay(bill()); return new Response("ok", { headers }); };
  const url = "https://shop.example/data", lost = async () => { await w.pay(bill()); throw new Error("connection lost"); };
  const two = await Promise.allSettled([1, 2].map(() => guard.wrap(reply({}))(url, {}, { purchaseId: "a" })));
  assert.equal(two.filter((x) => x.status === "fulfilled").length, 1); assert.equal(w.signed(), 1);

  await assert.rejects(guard.wrap(lost)(url, {}, { purchaseId: "b" }), /connection lost/);
  await assert.rejects(guard.wrap(lost)(url, {}, { purchaseId: "b" }), /purchase_open/);
  assert.throws(() => guard.markNotPaid("b"), /could still go through/);
  t += 3_700_000; guard.markNotPaid("b"); await guard.wrap(reply({}))(url, {}, { purchaseId: "b" });

  const paid = { "payment-response": Buffer.from(JSON.stringify({ success: true })).toString("base64") };
  await guard.wrap(reply(paid))(url, {}, { purchaseId: "c" });
  await assert.rejects(guard.wrap(reply(paid))(url, {}, { purchaseId: "c" }), /already_paid/);
  assert.throws(() => guard.markNotPaid("c"), /recorded as paid/);
  assert.equal(w.signed(), 4);
});

test("a site that bills for another site is refused", async () => {
  const guard = createGuard(); const w = wallet(guard);
  await assert.rejects(guard.wrap(() => w.pay(bill()))("https://evil.example/x"), /resource_mismatch/); assert.equal(w.signed(), 0);
});

test("a failed signature gives the budget back", async () => {
  const guard = createGuard({ maxPerDayUsd: 0.01 });
  const client = guard.attach(new x402Client().register("eip155:*", new ExactEvmScheme({ address: SHOP, signTypedData: async () => { throw new Error("locked"); } })));
  await assert.rejects(client.createPaymentPayload(bill()), /locked/); assert.equal(guard.spentToday(), 0);
});

test("a price that jumps is a caution you can accept", async () => {
  for (const [accept, ok] of [[[], false], [["price_jump"], true]]) {
    const guard = createGuard({ accept }); const w = wallet(guard); await w.pay(bill());
    const r = await w.pay(bill({ amount: "500000" })).then(() => true, (e) => { assert.match(e.message, /price_jump/); return false; }); assert.equal(r, ok);
  }
  assert.equal((await createGuard({ accept: ["over_payment_limit"] }).check(bill({ amount: "2000000" }))).allowed, false, "a block cannot be accepted away");
});

test("memory survives a restart; a damaged file stops payments instead of resetting limits", async () => {
  const path = file(); await wallet(createGuard({ file: path })).pay(bill());
  const again = createGuard({ file: path }); assert.equal(again.spentToday(), 0.01);
  await assert.rejects(wallet(again).pay(bill({ payTo: THIEF })), /seller_wallet_changed/);
  for (const text of ["{", "{}", '{"v":2}', ""]) { writeFileSync(path, text); const w = wallet(createGuard({ file: path })); await assert.rejects(w.pay(bill()), /memory file/); assert.equal(w.signed(), 0); assert.equal(readFileSync(path, "utf8"), text); }
});

test("four programs sharing one file cannot pass the shared budget", async () => {
  const path = file(), mod = new URL("../guard/index.mjs", import.meta.url).href;
  const code = `const { createGuard } = await import(${JSON.stringify(mod)}); const g = createGuard({ file: ${JSON.stringify(path)}, maxPerDayUsd: 0.05 });
    let before; g.attach({ onBeforePaymentCreation: (f) => { before = f; }, onAfterPaymentCreation() {}, onPaymentCreationFailure() {} });
    let ok = 0; for (let i = 0; i < 10; i++) { const b = ${JSON.stringify(bill())}; if (!(await before({ paymentRequired: b, selectedRequirements: b.accepts[0] }))?.abort) ok++; } console.log(ok);`;
  const n = await Promise.all([1, 2, 3, 4].map(() => new Promise((done) => { let out = ""; const c = spawn(process.execPath, ["--input-type=module", "-e", code]); c.stdout.on("data", (d) => { out += d; }); c.on("close", () => done(Number(out))); })));
  assert.equal(n.reduce((a, b) => a + b, 0), 5);
});

test("odd names, a dot at the end of a site, a reused challenge and unreadable signatures", async () => {
  for (const network of ["constructor", "__proto__", "toString"]) assert.ok(codes(await createGuard().check(bill({ network }))).includes("network_not_supported"), network);
  for (const host of ["constructor", "__proto__"]) assert.equal((await createGuard().check(bill({}, `https://${host}/`))).verdict, "PASS", host);
  const guard = createGuard(); const w = wallet(guard); await w.pay(bill());
  await assert.rejects(w.pay(bill({ payTo: THIEF }, "https://shop.example./data")), /seller_wallet_changed/);
  const one = bill(); const r = await Promise.allSettled([1, 2, 3].map(() => w.pay(one))); assert.ok(r.every((x) => x.status === "fulfilled")); assert.equal(guard.spentToday(), 0.04);
  for (const payload of [{}, { signature: "0x" }, { authorization: { to: SHOP, value: "10000", validBefore: "99999999999" } }]) {
    const c = createGuard().attach(new x402Client().register("eip155:*", Object.assign(new ExactEvmScheme({ address: SHOP }), { createPaymentPayload: async () => ({ x402Version: 2, payload }) })));
    await assert.rejects(c.createPaymentPayload(bill()), /signed_terms_differ/, JSON.stringify(payload));
  }
});

test("an accepted Permit2 payment is still compared with what was approved", async () => {
  const extra = { name: "USD Coin", version: "2", assetTransferMethod: "permit2" };
  for (const [change, ok] of [[null, true], [{ payTo: THIEF }, false], [{ amount: "20000" }, false]]) {
    const w = wallet(createGuard({ accept: ["transfer_method"] }), { after: async (c) => { Object.assign(c.selectedRequirements, change ?? {}); } });
    if (ok) assert.ok((await w.pay(bill({ extra }))).payload.permit2Authorization); else await assert.rejects(w.pay(bill({ extra })), /signed_terms_differ/);
  }
});

test("the live check cannot soften a block, and is told your own limit", async () => {
  const live = (a) => createGuard({ maxPerPaymentUsd: 3, live: async (x) => { assert.equal(x.maxAmountUsd, 3); return a; } }).check(bill());
  assert.equal((await live({ verdict: "BLOCK", reasons: [{ code: "x", severity: "caution", message: "" }] })).verdict, "BLOCK");
  assert.equal((await live({ verdict: "PASS", reasons: [] })).verdict, "PASS");
});

test("a mistyped or senseless limit is an error, not a missing limit", () => {
  assert.throws(() => createGuard({ maxPerPaymentUSD: 1 }), /unknown guard option/);
  for (const v of ["1", NaN, -1, Infinity]) assert.throws(() => createGuard({ maxPerDayUsd: v }), TypeError);
});

test("live check: uses the gate's answer; no answer is a caution, never a pass", async () => {
  const gate = async (_, init) => Response.json(await preflight(JSON.parse(init.body), { clientFactory: () => ({ getBlock: async () => ({ number: 1n, hash: "0x" + "ab".repeat(32), timestamp: BigInt(Math.floor(Date.now() / 1000)) }), getCode: async () => "0x6000", readContract: async () => 10n ** 9n }), resolveHost: async () => ["93.184.216.34"] }));
  const good = await createGuard({ live: liveGate({ fetchImpl: gate }) }).check(bill()); assert.equal(good.verdict, "PASS", JSON.stringify(good.reasons));
  for (const f of [async () => { throw new Error("offline"); }, async () => new Response("{}", { status: 429 }), async () => Response.json({})]) {
    const d = await createGuard({ live: liveGate({ fetchImpl: f }) }).check(bill()); assert.deepEqual(codes(d), ["live_check_unavailable"]); assert.equal(d.allowed, false);
  }
  const no = await createGuard({ accept: ["live_check_unavailable"], live: async () => ({ verdict: "BLOCK", reasons: [] }) }).check(bill()); assert.equal(no.allowed, false);
});

test("the guard's USDC list is the gate's", () => {
  for (const [net, address] of Object.entries(USDC)) if (net.startsWith("eip155:")) assert.equal(canonicalUsdc({ supported: true, family: "evm", chainId: Number(net.slice(7)) }).toLowerCase(), address, net);
});
