// Pay by stablecoin transfer: quotes, exact amounts, one use per payment. Offline.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TOKENCHECK_DB = join(mkdtempSync(join(tmpdir(), "tp-")), "t.sqlite");
const tp = await import("../src/transfer-pay.mjs");
const { tokenDb } = await import("../src/tokencheck.mjs");
tp.configure({ evm: "0xAeEF086DD4e436c69d6d0F684b4c9F43392df9cb", solana: "BdcsYodhwWUhLTuL5FJ3m8D4u4wVy8KMw7vAvPVucAbJ" });
const setStatus = (id, status, extra = "") => tokenDb().prepare(`UPDATE pay_quotes SET status = ?${extra} WHERE id = ?`).run(status, id);

test("every listed chain pays to our address; EVM chains share one address", () => {
  const opts = tp.payOptions();
  for (const k of ["ethereum", "base", "polygon", "bsc", "hyperevm", "robinhood", "arc", "solana"]) assert.ok(opts.find((o) => o.chain === k), k);
  assert.ok(opts.filter((o) => o.kind === "evm").every((o) => o.payTo === "0xAeEF086DD4e436c69d6d0F684b4c9F43392df9cb"));
  assert.equal(opts.find((o) => o.chain === "bsc").coins.find((c) => c.symbol === "USDT").decimals, 18);
  assert.equal(opts.find((o) => o.chain === "arbitrum"), undefined, "not offered: Phantom does not show Arbitrum");
  assert.equal(opts.find((o) => o.chain === "arc").addChain.nativeCurrency.symbol, "USDC");
});

test("quotes: price plus a few millionths, unique, right decimals", async () => {
  const seen = new Set();
  for (let i = 0; i < 30; i++) {
    const q = await tp.createQuote({ product: "POST /token/report", priceUsd: "$0.25", chain: "solana", coin: "usdt" });
    const n = Number(q.amount);
    assert.ok(n > 0.25 && n < 0.251, q.amount);
    assert.ok(!seen.has(q.amount)); seen.add(q.amount);
    assert.equal(q.coin, "USDT");
    assert.equal(q.status, "open");
  }
  assert.equal(tp.fmtAmount("250000000000000123", 18), "0.250000000000000123");
  assert.equal(tp.fmtAmount("250000", 6), "0.25");
  await assert.rejects(tp.createQuote({ product: "POST /safety", priceUsd: "$0.02", chain: "bitcoin", coin: "BTC" }), /chain/);
  await assert.rejects(tp.createQuote({ product: "POST /safety", priceUsd: "$0.02", chain: "solana", coin: "DOGE" }), /USDC, USDT, PYUSD/);
});

test("a paid quote is used once, by one request at a time, and only for its product", async () => {
  const q = await tp.createQuote({ product: "POST /safety", priceUsd: "$0.02", chain: "solana", coin: "USDC" });
  assert.equal((await tp.quoteForUse(q.id, "POST /verify")).error, "wrong_product");
  setStatus(q.id, "paid", ", paid_at = " + Date.now());
  const a = await tp.quoteForUse(q.id, "POST /safety");
  assert.equal(a.ok, true);
  assert.equal((await tp.quoteForUse(q.id, "POST /safety")).error, "quote_in_use", "two requests at once cannot both use it");
  tp.finishQuote(q.id, false);
  assert.equal(tp.quoteView(tp.getQuote(q.id)).status, "paid", "a failed call keeps the payment usable");
  assert.equal((await tp.quoteForUse(q.id, "POST /safety")).ok, true);
  tp.finishQuote(q.id, true);
  assert.equal((await tp.quoteForUse(q.id, "POST /safety")).error, "quote_used");
  assert.equal((await tp.quoteForUse("pq_nope", "POST /safety")).error, "unknown_quote");
});

test("unpaid quotes expire after 30 minutes", async () => {
  const q = await tp.createQuote({ product: "POST /safety", priceUsd: "$0.02", chain: "solana", coin: "USDC", now: Date.now() - 31 * 60_000 });
  assert.equal(tp.quoteView(tp.getQuote(q.id)).status, "expired");
  assert.equal((await tp.quoteForUse(q.id, "POST /safety")).error, "quote_expired");
});

test("a transaction id in the wrong format is refused before any chain read", async () => {
  const q = await tp.createQuote({ product: "POST /safety", priceUsd: "$0.02", chain: "solana", coin: "USDC" });
  assert.match((await tp.checkQuote(q.id, { tx: "0x1234" })).message, /does not look like a transaction id/);
});

test("checkout offers scan-to-pay: Solana Pay and EIP-681 links with the exact amount", async () => {
  const { readFileSync } = await import("node:fs");
  const js = readFileSync(new URL("../src/site/assets/token-pay.js", import.meta.url), "utf8");
  assert.match(js, /solana:\$\{v\.payTo\}\?amount=\$\{v\.amount\}&spl-token=\$\{v\.coinAddress\}/);
  assert.match(js, /ethereum:\$\{v\.coinAddress\}@\$\{v\.chainId\}\/transfer\?address=\$\{v\.payTo\}&uint256=\$\{v\.amountRaw\}/);
  const page = readFileSync(new URL("../src/tokencheck-page.mjs", import.meta.url), "utf8");
  assert.match(page, /<script src="\/assets\/qrcode\.js" defer><\/script>/);
  assert.match(page, /Scan with your phone wallet/);
});

// ── background sweep, payment watch, operator alert ────────────────────────
const TRANSFER = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
const topic = (a) => "0x" + a.toLowerCase().replace(/^0x/, "").padStart(64, "0");
function fakeChain({ payments = [], latest = 1000 } = {}) {
  const calls = [];
  const fake = async (_url, init) => {
    const { method, params } = JSON.parse(init.body);
    calls.push(method);
    let result = null;
    if (method === "eth_blockNumber") result = "0x" + latest.toString(16);
    else if (method === "eth_getLogs") {
      const [f] = params;
      result = payments.filter((p) => p.coin.toLowerCase() === f.address.toLowerCase()).map((p) => ({
        address: p.coin, topics: [TRANSFER, topic(p.from), topic(p.to)], data: "0x" + BigInt(p.amount).toString(16), transactionHash: p.tx,
      }));
    } else if (method === "getTokenAccountsByOwner") result = { value: [] };
    return { json: async () => ({ jsonrpc: "2.0", id: 1, result }) };
  };
  return { fake, calls };
}

test("sweep: a transfer made after the buyer closed the tab (and after 30 min) is still matched", async () => {
  const real = globalThis.fetch;
  const usdt = tp.payOptions().find((o) => o.chain === "polygon").coins.find((c) => c.symbol === "USDT").address;
  const chainA = fakeChain();
  globalThis.fetch = chainA.fake;
  try {
    const q = await tp.createQuote({ product: "POST /token/report", priceUsd: "$0.25", chain: "polygon", coin: "USDT", now: Date.now() - 40 * 60_000 });
    assert.equal(tp.quoteView(tp.getQuote(q.id)).status, "expired", "past the 30-minute window");
    const chainB = fakeChain({ payments: [{ coin: usdt, from: "0x1111111111111111111111111111111111111111", to: q.payTo, amount: q.amountRaw, tx: "0x" + "ab".repeat(32) }], latest: 1200 });
    globalThis.fetch = chainB.fake;
    const found = await tp.sweepOpenQuotes();
    const mine = found.find((f) => f.id === q.id);
    assert.ok(mine, "found by the sweep with nobody polling");
    assert.equal(mine.late, true);
    const v = tp.quoteView(tp.getQuote(q.id));
    assert.equal(v.status, "paid", "the buyer can still use it");
    assert.equal(v.tx, "0x" + "ab".repeat(32));
    const before = chainB.calls.length;
    await tp.sweepOpenQuotes();
    assert.equal(chainB.calls.length, before, "a paid quote is not scanned again");
  } finally { globalThis.fetch = real; }
});

test("sweep: quotes older than 48 hours are left alone, and a wrong amount never matches", async () => {
  const real = globalThis.fetch;
  const usdt = tp.payOptions().find((o) => o.chain === "polygon").coins.find((c) => c.symbol === "USDT").address;
  globalThis.fetch = fakeChain().fake;
  try {
    const old = await tp.createQuote({ product: "POST /token/report", priceUsd: "$0.25", chain: "polygon", coin: "USDT", now: Date.now() - 49 * 3600_000 });
    const wrong = await tp.createQuote({ product: "POST /token/report", priceUsd: "$0.25", chain: "polygon", coin: "USDT", now: Date.now() - 31 * 60_000 });
    const pay = (q, amount) => ({ coin: usdt, from: "0x2222222222222222222222222222222222222222", to: q.payTo, amount, tx: "0x" + Math.random().toString(16).slice(2).padEnd(64, "0") });
    globalThis.fetch = fakeChain({ payments: [pay(old, old.amountRaw), pay(wrong, "250000")], latest: 1200 }).fake;
    const found = await tp.sweepOpenQuotes();
    assert.ok(!found.some((f) => f.id === old.id), "too old to sweep");
    assert.ok(!found.some((f) => f.id === wrong.id), "0.25 is not the quoted exact amount");
  } finally { globalThis.fetch = real; }
});

test("payment watch: paid but unused for 15 minutes needs action; used ones do not", async () => {
  const q = await tp.createQuote({ product: "POST /token/report", priceUsd: "$0.25", chain: "solana", coin: "USDC" });
  const done = await tp.createQuote({ product: "POST /token/report", priceUsd: "$0.25", chain: "solana", coin: "USDC" });
  setStatus(q.id, "paid", `, paid_at = ${Date.now() - 20 * 60_000}, tx = '5xTestSig'`);
  setStatus(done.id, "used", `, paid_at = ${Date.now() - 20 * 60_000}, used_at = ${Date.now()}`);
  const a = tp.paymentAttention();
  const item = a.needsAction.find((p) => p.id === q.id);
  assert.ok(item, "flagged");
  assert.equal(item.status, "paid_not_used");
  assert.equal(item.amount, q.amount);
  assert.match(item.txUrl, /5xTestSig$/);
  assert.ok(!a.needsAction.some((p) => p.id === done.id));
  assert.ok(a.used >= 1);
});

test("operator alert: one POST per new problem, nothing without a URL", async () => {
  const a = { needsAction: [{ id: "pq_alert1", status: "paid_not_used", price: "$0.25", product: "POST /token/report", amount: "0.250123", coin: "USDC", chain: "solana", txUrl: "https://solscan.io/tx/x" }] };
  const posts = [];
  const fetchImpl = async (url, init) => { posts.push([url, init.body]); return { ok: true }; };
  assert.equal(await tp.alertPaymentProblems(a, { url: "", fetchImpl }), 0);
  assert.equal(await tp.alertPaymentProblems(a, { url: "https://ntfy.sh/test", fetchImpl }), 1);
  assert.match(posts[0][1], /paid but report not delivered.*0\.250123 USDC on solana.*pq_alert1/);
  assert.equal(await tp.alertPaymentProblems(a, { url: "https://ntfy.sh/test", fetchImpl }), 0, "not repeated");
});
