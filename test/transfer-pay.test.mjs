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
