// Token check product layer: quota, Pro, payment matching, parsing, alerts. No network.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.TOKENCHECK_DB = join(mkdtempSync(join(tmpdir(), "tc-")), "t.sqlite");
process.env.PAY_TO_SVM = "PayeeWa11et1111111111111111111111111111111";
const tc = await import("../src/tokencheck.mjs");
const { USDC_SOLANA, PRO_PRICE_USDC, FREE_DAILY } = tc;

test("free quota: FREE_DAILY a day, then refused; Pro is unlimited", () => {
  const s = "ip:test-a";
  for (let i = 0; i < FREE_DAILY; i++) assert.equal(tc.takeQuota(s).allowed, true);
  const no = tc.takeQuota(s);
  assert.equal(no.allowed, false);
  assert.equal(no.left, 0);
  tc.grantPro(s, 1);
  const yes = tc.takeQuota(s);
  assert.equal(yes.allowed, true);
  assert.equal(yes.pro, true);
});

test("Pro time stacks when paid again", () => {
  const now = Date.parse("2026-12-01T00:00:00Z");
  const a = tc.grantPro("tg:1", 30, now);
  const b = tc.grantPro("tg:1", 30, now);
  assert.equal(b - a, 30 * 86_400_000);
});

test("extractToken reads addresses and links", () => {
  assert.deepEqual(tc.extractToken("https://pump.fun/coin/4YxqqeA5mHkGv16JhSECKTkTQsto4NfuY5QGv8Rrpump"), { chain: "solana", address: "4YxqqeA5mHkGv16JhSECKTkTQsto4NfuY5QGv8Rrpump", candidates: ["solana"], guessed: false });
  assert.equal(tc.extractToken("https://dexscreener.com/bsc/0xaCd01b442979Fa59Ff2Da7b0C35AB12eA7904444").chain, "bsc");
  assert.equal(tc.extractToken("bsc 0xaCd01b442979Fa59Ff2Da7b0C35AB12eA7904444").chain, "bsc");
  const plain = tc.extractToken("0x532f27101965dd16442E59d40670FaF5eBB142E4");
  // Many chains fit a bare 0x address; the server settles it by where the token trades.
  assert.ok(plain.candidates.includes("base") && plain.candidates.includes("ethereum"));
  assert.equal(plain.guessed, true);
  assert.equal(tc.extractToken("hello there"), null);
});

const tx = (amountUsdc, keys = [], blockTime = Math.floor(Date.now() / 1000)) => ({
  blockTime,
  transaction: { message: { accountKeys: keys.map((k) => ({ pubkey: k })) } },
  meta: {
    err: null,
    preTokenBalances: [{ mint: USDC_SOLANA, owner: process.env.PAY_TO_SVM, uiTokenAmount: { amount: "1000000" } }],
    postTokenBalances: [{ mint: USDC_SOLANA, owner: process.env.PAY_TO_SVM, uiTokenAmount: { amount: String(1000000 + Math.round(amountUsdc * 1e6)) } }],
  },
});

test("usdcReceived counts only USDC to the payee", () => {
  assert.equal(tc.usdcReceived(tx(9.5), process.env.PAY_TO_SVM), 9.5);
  assert.equal(tc.usdcReceived(tx(9.5), "someoneElse"), 0);
});

test("invoices: unique amounts, matched by exact amount or reference, never twice", async () => {
  const a = tc.createInvoice("key:v402_aaaaaaaaaaaaaaaaaaaaaa");
  const b = tc.createInvoice("tg:42");
  assert.notEqual(a.amountUsdc, b.amountUsdc);
  assert.ok(a.amountUsdc > PRO_PRICE_USDC && a.amountUsdc < PRO_PRICE_USDC + 0.01);
  assert.match(a.solanaPayUrl, /^solana:PayeeWa11et/);

  const txs = {
    sigWrong: tx(PRO_PRICE_USDC + 0.5),            // matches nothing
    sigA: tx(a.amountUsdc),                          // exact amount -> invoice a
    sigB: tx(PRO_PRICE_USDC + 1, [b.reference]),     // reference + enough -> invoice b
  };
  const rpc = async (method, params) => {
    if (method === "getTokenAccountsByOwner") return { value: [{ pubkey: "ATA111" }] };
    if (method === "getSignaturesForAddress") return [{ signature: "sigB" }, { signature: "sigA" }, { signature: "sigWrong" }];
    if (method === "getTransaction") return txs[params[0]];
    throw new Error(method);
  };
  const n = await tc.scanPayments({ rpc });
  assert.equal(n, 2);
  assert.equal(tc.getInvoice(a.id).status, "paid");
  assert.equal(tc.getInvoice(b.id).tx, "sigB");
  assert.ok(tc.proUntil("tg:42"));
  // the same signatures again change nothing
  assert.equal(await tc.scanPayments({ rpc }), 0);
});

test("alerts describe real changes only", () => {
  const prev = { level: "caution", liquidityUsd: 50_000, devPct: 10, top10: 20, priceUsd: 1, honeypot: false, curveComplete: false };
  assert.deepEqual(tc.alertChanges(prev, { ...prev }), []);
  const ch = tc.alertChanges(prev, { ...prev, level: "high_risk", liquidityUsd: 10_000, devPct: 1, curveComplete: true });
  assert.equal(ch.length, 4);
  assert.match(ch.join(" "), /creator sold/i);
});

test("telegram text: free shows top warnings and the Pro hint; escapes names", () => {
  const r = {
    ok: true, chain: "solana", address: "Mint111", checkedAt: new Date().toISOString(),
    token: { symbol: "<b>X", ageMinutes: 30 }, market: { priceUsd: 0.0000123, mcapUsd: 12000, liquidityUsd: 5000, dexUrl: "https://dexscreener.com/solana/Mint111" },
    verdict: { level: "risky", headline: "Selling $1,000 loses 30%, plus other warning signs." },
    findings: [
      { severity: "high", title: "Selling $1,000 loses 30%" }, { severity: "medium", title: "Brand new" },
      { severity: "good", title: "No one can print more tokens" },
    ],
  };
  const free = tc.telegramText(r, { full: false });
  assert.match(free, /Risky/);
  assert.match(free, /Full report/);
  assert.ok(!free.includes("No one can print"));
  assert.ok(free.includes("&lt;b&gt;X"));
  assert.match(tc.telegramText(r, { full: true }), /No one can print/);
});

test("pasted addresses survive invisible characters added by phones and apps", () => {
  const a = "HnRPNwcYZFhsuRg5ChqdBEUR7DLx1XrGXdYkuSBqpump";
  for (const q of [`${a.slice(0, 20)}​${a.slice(20)}`, ` ${a}⁠`, `${a.slice(0, 10)}­${a.slice(10)}`, `﻿${a}\n`]) {
    assert.equal(tc.extractToken(q)?.address, a, JSON.stringify(q));
  }
});

test("Telegram deep links round-trip through /start", () => {
  const sol = "HnRPNwcYZFhsuRg5ChqdBEUR7DLx1XrGXdYkuSBqpump";
  const evm = "0xaCd01b442979Fa59Ff2Da7b0C35AB12eA7904444";
  for (const [c, a] of [["solana", sol], ["bsc", evm], ["base", evm]]) {
    const payload = new URL(tc.botLink(c, a)).searchParams.get("start");
    assert.ok(payload.length <= 64 && /^[A-Za-z0-9_-]+$/.test(payload));
    assert.deepEqual(tc.parseStartPayload(payload), { chain: c, address: a });
  }
  assert.deepEqual(tc.parseStartPayload("pro"), { pro: true });
  assert.equal(tc.parseStartPayload("hello"), null);
});

test("report links: signed per token and plan, expire, cannot be upgraded or moved", () => {
  const a = "HnRPNwcYZFhsuRg5ChqdBEUR7DLx1XrGXdYkuSBqpump";
  const now = Date.parse("2026-12-01T00:00:00Z");
  const free = new URL(tc.reportUrl("solana", a, { now })).searchParams.get("r");
  const pro = new URL(tc.reportUrl("solana", a, { pro: true, now })).searchParams.get("r");
  const web = new URL(tc.reportUrl("solana", a, { web: true, now })).searchParams.get("r");
  assert.deepEqual(tc.checkReportSig("solana", a, free, now), { pro: false, web: false });
  assert.deepEqual(tc.checkReportSig("solana", a, pro, now), { pro: true, web: false });
  assert.deepEqual(tc.checkReportSig("solana", a, web, now), { pro: true, web: true });
  const [exp, , sig] = free.split(".");
  assert.equal(tc.checkReportSig("solana", a, `${exp}.p.${sig}`, now), null); // free link edited to Pro
  assert.equal(tc.checkReportSig("solana", a, `${exp}.w.${sig}`, now), null); // free link edited to a paid web report
  assert.equal(tc.checkReportSig("solana", "So11111111111111111111111111111111111111112", free, now), null); // other token
  assert.equal(tc.checkReportSig("solana", a, free, now + 15 * 86_400_000), null); // expired
  assert.equal(tc.checkReportSig("solana", a, undefined, now), null);
});

test("users: lifetime checks are counted per Telegram account", () => {
  tc.recordUser("900", { username: "alice" });
  tc.recordUser("900", { checked: true });
  tc.recordUser("900", { checked: true, pro: true });
  const u = tc.tokenDb().prepare("SELECT * FROM users WHERE chat = '900'").get();
  assert.equal(u.username, "alice");
  assert.equal(u.checks_total, 2);
  assert.equal(u.checks_pro, 1);
});

test("start links can carry a traffic source, recorded once per user", () => {
  assert.deepEqual(tc.parseStartPayload("src_x"), { source: "x" });
  assert.deepEqual(tc.parseStartPayload("src_Reddit"), { source: "reddit" });
  tc.recordUser("901", { source: "x" });
  tc.recordUser("901", { source: "reddit" });
  assert.equal(tc.tokenDb().prepare("SELECT source FROM users WHERE chat = '901'").get().source, "x");
});

// ── website report: plain-words summary ───────────────────────────────────
const page = await import("../src/tokencheck-page.mjs");
const evmReport = (over = {}) => ({
  ok: true, chain: "base", address: "0x532f27101965dd16442e59d40670faf5ebb142e4", checkedAt: "2026-12-05T12:00:00.000Z",
  token: { name: "Test", symbol: "TST", ageMinutes: 600 }, market: { dexUrl: "https://dexscreener.com/base/x" },
  verdict: { level: "no_major_flags", headline: "x" }, findings: [],
  sell: [{ usd: 100, ok: true, receiveUsd: 98.2, lossPct: 1.8 }, { usd: 1000, ok: true, receiveUsd: 975, lossPct: 2.5 }],
  evm: { buyTaxPct: 0, sellTaxPct: 0, taxChangeable: false },
  holders: { top: [], top10WalletPct: 18 }, dev: null, sources: ["GoPlus"], notChecked: [], disclaimer: "d",
  ...over,
});

test("summary: TRUST with four plain lines, no jargon", () => {
  const s = page.reportSummary(evmReport());
  assert.equal(s.word, "TRUST");
  assert.equal(s.lines.length, 4);
  assert.deepEqual(s.lines.map((l) => l.state), ["ok", "ok", "ok", "ok"]);
  assert.match(s.lines[0].text, /selling \$100 gets you about \$98\.20 back/);
  assert.match(s.lines[1].text, /No tax/);
  assert.match(s.sentence, /not a guarantee/);
});

test("summary: the engine's levels become AVOID / CAUTION, problems become ✗ lines", () => {
  const s = page.reportSummary(evmReport({
    verdict: { level: "risky", headline: "Selling costs 12% in tax, plus other warning signs." },
    findings: [{ code: "blacklist", severity: "high" }, { code: "pausable", severity: "high" }],
    evm: { buyTaxPct: 0, sellTaxPct: 12, taxChangeable: true },
    holders: { top10WalletPct: 64 },
    sell: [{ usd: 100, ok: true, receiveUsd: 80, lossPct: 20 }, { usd: 1000, ok: true, receiveUsd: 700, lossPct: 30 }],
  }));
  assert.equal(s.word, "AVOID");
  assert.equal(s.sentence, "Selling costs 12% in tax, plus other warning signs.");
  assert.deepEqual(s.lines.map((l) => l.state), ["bad", "bad", "bad", "bad"]);
  assert.match(s.lines[1].text, /12% tax when you sell, and the owner can raise it/);
  assert.match(s.lines[2].text, /block wallets from selling and pause all trading/);
  assert.equal(page.reportSummary(evmReport({ verdict: { level: "caution", headline: "h" } })).word, "CAUTION");
  assert.equal(page.reportSummary(evmReport({ verdict: { level: "high_risk", headline: "h" } })).word, "AVOID");
});

test("summary: honeypot and unmeasured facts say so plainly", () => {
  const hp = page.reportSummary(evmReport({ verdict: { level: "high_risk", headline: "h" }, findings: [{ code: "honeypot", severity: "critical" }] }));
  assert.equal(hp.lines[0].state, "bad");
  assert.match(hp.lines[0].text, /can't sell/);
  const sol = page.reportSummary(evmReport({ chain: "solana", evm: undefined, permissions: {}, sell: [], holders: null }));
  assert.equal(sol.lines.length, 3, "Solana has no tax line");
  assert.deepEqual(sol.lines.map((l) => l.state), ["unknown", "ok", "unknown"]);
});

test("website report page: summary on top, paid wording, escaped", () => {
  const html = page.renderTokenResult(evmReport({ token: { name: "<b>x</b>", symbol: "T" } }), { full: true, web: true });
  assert.match(html, /class="tk-sum lv-no_major_flags"/);
  assert.match(html, />TRUST</);
  assert.match(html, /Your paid report/);
  assert.match(html, /Every detail we found/);
  assert.ok(!html.includes("<b>x</b>"));
  const bot = page.renderTokenResult(evmReport(), { full: true });
  assert.ok(!bot.includes("tk-sum"), "bot reports keep their own look");
});

test("pay page: price, the one-signature promise and the wallet script", () => {
  const html = page.renderTokenPay("base", "0x532f27101965dd16442e59d40670faf5ebb142e4");
  assert.match(html, /\$0\.25/);
  assert.match(html, /Not an approval/);
  assert.match(html, /No seed phrase, ever/);
  assert.match(html, /Unlocks for \$0\.25/);
  assert.match(html, /id="free-verdict"[^>]*data-chain="base"/, "the free check runs on the pay page");
  assert.match(html, /Unlock the full report · \$0\.25/);
  assert.match(html, /src="\/assets\/token-pay\.js"/);
  assert.match(html, /data-chain="base"/);
  assert.match(html, /No market data yet/, "no preview: says so, still lets them check");
});

test("pay page: token preview shows name, logo and market facts; only Dexscreener logos", () => {
  const preview = { name: "Brett", symbol: "BRETT", icon: "https://cdn.dexscreener.com/x.png", priceUsd: 0.0001425, change5m: 4.24, change1h: -12, liquidityUsd: 29138, mcapUsd: 138675, url: "https://dexscreener.com/base/0xabc" };
  const html = page.renderTokenPay("base", "0x532f27101965dd16442e59d40670faf5ebb142e4", { preview, payTo: "0xAeEF086DD4e436c69d6d0F684b4c9F43392df9cb" });
  assert.match(html, /<h1>Brett <span>\$BRETT<\/span><\/h1>/);
  assert.match(html, /src="https:\/\/cdn\.dexscreener\.com\/x\.png"/);
  assert.match(html, /\$29\.1k/);
  assert.match(html, /data-live="price"/);
  assert.doesNotMatch(html, /id="live-line"/, "no live-price status line");
  assert.doesNotMatch(html, /id="pay-chart"/, "no pair address: no chart");
  const withChart = page.renderTokenPay("base", "0x532f27101965dd16442e59d40670faf5ebb142e4", { preview: { ...preview, pair: "0x76bf0abd20f1e0155ce40a62615a90a709a6c3d8" } });
  assert.match(withChart, /id="pay-chart" data-pool="0x76bf0abd20f1e0155ce40a62615a90a709a6c3d8"/);
  assert.doesNotMatch(withChart, /href="https:\/\/dexscreener\.com|<iframe/, "our own chart: no embed, no link away");
  assert.match(html, /class="chg up">\+4\.2% 5m/);
  assert.match(html, /class="chg down">-12\.0% 1h/);
  assert.match(html, /basescan\.org\/address\/0xAeEF086DD4e436c69d6d0F684b4c9F43392df9cb/);
});

test("token candles: sorted oldest first, bad pool or range refused, outage is null", async () => {
  const list = [[200, 2, 3, 1, 2.5, 10], [100, 1, 2, 0.5, 2, 5]];
  const fetchImpl = async (url) => {
    assert.match(url, /networks\/base\/pools\/0x76bf0abd20f1e0155ce40a62615a90a709a6c3d8\/ohlcv\/minute\?aggregate=5&limit=72/);
    return { ok: true, json: async () => ({ data: { attributes: { ohlcv_list: list } } }) };
  };
  const c = await tc.tokenCandles("base", "0x76bf0abd20f1e0155ce40a62615a90a709a6c3d8", "6h", { fetchImpl, now: 1 });
  assert.deepEqual(c.candles.map((k) => k[0]), [100, 200]);
  assert.equal(c.step, 300);
  assert.equal(await tc.tokenCandles("base", "../x", "1h", { fetchImpl }), null);
  assert.equal(await tc.tokenCandles("base", "0x76bf0abd20f1e0155ce40a62615a90a709a6c3d8", "1y", { fetchImpl }), null);
  assert.equal(await tc.tokenCandles("solana", "8ymFvPheU5TEyd7bqsDFJQKGVMrZUv4WnHPeTTNTBaSn", "1h", { fetchImpl: async () => { throw new Error("down"); }, now: 1 }), null);
});

test("token preview: picks the deepest pair of this token, drops foreign logo hosts", async () => {
  const pairs = [
    { baseToken: { address: "0xAbC", name: "A", symbol: "A" }, liquidity: { usd: 10 }, priceUsd: "1", info: { imageUrl: "https://cdn.dexscreener.com/a.png" } },
    { baseToken: { address: "0xabc", name: "A", symbol: "A" }, liquidity: { usd: 900 }, priceUsd: "2", info: { imageUrl: "https://evil.example/a.png" } },
    { baseToken: { address: "0xother" }, liquidity: { usd: 99999 } },
  ];
  const fetchImpl = async () => ({ ok: true, json: async () => pairs });
  const p = await tc.tokenPreview("base", "0xabc", { fetchImpl, now: 1 });
  assert.equal(p.priceUsd, 2);
  assert.equal(p.icon, null);
  const none = await tc.tokenPreview("base", "0xdef", { fetchImpl: async () => { throw new Error("down"); }, now: 1 });
  assert.equal(none, null);
});

test("website report (v2): verdict, score ring, research, exit depth, share card; no Dexscreener link, no Telegram", async () => {
  const { renderTokenReport, shareText } = await import("../src/token-report-page.mjs");
  const r = {
    ok: true, chain: "base", address: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913", checkedAt: "2026-12-05T19:05:00.000Z",
    token: { name: "USD Coin", symbol: "USDC", icon: "https://cdn.dexscreener.com/u.png", ageMinutes: 1187 * 1440, socials: { website: "https://circle.com" } },
    known: { symbol: "USDC", issuer: "Circle", kind: "stablecoin", what: "A regulated US-dollar stablecoin issued by Circle" },
    market: { priceUsd: 1.0003, liquidityUsd: 281_900, mcapUsd: 68.4e9, priceChange1h: -0.002, priceChange24h: 0.4, pairAddress: "0xpool", dexUrl: "https://dexscreener.com/base/0xpool",
      buys24h: 6459, sells24h: 5300, pools: [{ dex: "uniswap", quote: "WETH", liquidityUsd: 200_000, volume24hUsd: 900_000 }] },
    evm: { proxy: true, sellTaxPct: 0, buyTaxPct: 0 },
    holders: { top10WalletPct: 21, top: [{ address: "0x1111111111111111111111111111111111111111", pct: 9 }] },
    sell: [{ usd: 100, ok: true, receiveUsd: 99.94, lossPct: 0.06 }, { usd: 1000, ok: true, receiveUsd: 999.4, lossPct: 0.06 }, { usd: 5000, ok: true, receiveUsd: 4997, lossPct: 0.06 }],
    verdict: { level: "no_major_flags", headline: "A regulated US-dollar stablecoin issued by Circle. Circle controls it." },
    findings: [{ code: "issuer", severity: "info", title: "Circle controls this token", detail: "Circle can upgrade the contract. That is normal for a company-issued token." }, { code: "known", severity: "good", title: "Recognised", detail: "x" }],
    score: 100, research: { buyShare: 0.55, trades24h: 11759, liquidityToMcap: 0.000004, insights: [{ tone: "up", text: "It is holding its $1 peg (1.0003)." }] },
    sources: ["GoPlus", "Dexscreener"], notChecked: [], disclaimer: "Facts and risk signals from public data, not financial advice.",
  };
  const html = renderTokenReport(r, { url: "https://vex402.online/token/base/0x8335?r=abc" });
  assert.match(html, />TRUST</);
  assert.match(html, /Safety score 100 out of 100/);
  assert.match(html, /A regulated US-dollar stablecoin issued by Circle\. Circle controls it\./);
  assert.match(html, /Circle can upgrade the contract/);
  assert.match(html, /It is holding its \$1 peg/);
  assert.match(html, /Buys 55%/);
  assert.match(html, /&lt;0\.1%/);
  assert.match(html, /Can you get out\?/);
  assert.match(html, /data-pool="0xpool"/);
  assert.match(html, /id="rp-card"/);
  assert.match(html, /x\.com\/intent\/post/);
  assert.doesNotMatch(html, /href="https:\/\/dexscreener/);
  assert.doesNotMatch(html, /telegram|t\.me\//i);
  assert.equal(shareText(r), "$USDC: TRUST · safety 100/100. A regulated US-dollar stablecoin issued by Circle. Circle controls it.");
});

test("free verdict: word, score, sentence and a mark per topic, never the reasons", async () => {
  const { freeVerdict } = await import("../src/token-report-page.mjs");
  const r = {
    ok: true, chain: "base", token: { symbol: "X" }, score: 23,
    evm: { buyTaxPct: 0, sellTaxPct: 12, taxChangeable: true, blacklist: true },
    verdict: { level: "risky", headline: "Selling costs 12% in tax, plus other warning signs." },
    findings: [{ code: "blacklist", severity: "high", title: "The owner can block wallets", detail: "secret reason" }, { code: "renounced", severity: "good" }],
    holders: { top10WalletPct: 58 }, sell: [{ usd: 100, ok: true, receiveUsd: 86, lossPct: 14 }, { usd: 1000, ok: true, receiveUsd: 812, lossPct: 18.8 }],
    research: { insights: [{ tone: "warn", text: "x" }] },
  };
  const v = freeVerdict(r);
  assert.equal(v.word, "AVOID");
  assert.equal(v.score, 23);
  assert.deepEqual(v.topics.map((t) => t.topic), ["Can you sell it", "Hidden tax", "Who controls it", "Who holds it"]);
  assert.deepEqual(v.topics.map((t) => t.state), ["bad", "bad", "bad", "bad"]);
  assert.equal(v.warnings, 1);
  assert.equal(v.goodSigns, 1);
  const json = JSON.stringify(v);
  assert.doesNotMatch(json, /secret reason|block wallets|12% tax when you sell/, "reasons stay in the paid report");
});

test("token home: free first, paid full report second", () => {
  const html = page.renderTokenHome();
  assert.match(html, /Check any token before you trade it\. Free\./);
  assert.match(html, />Check it free</);
  assert.match(html, /Full report: every reason/);
  assert.match(html, /href="\/token\/pay\/base\/0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"/);
});

test("topic marks follow severity: medium owner powers and established holders are yellow, not red", async () => {
  const { reportSummary: rs } = await import("../src/tokencheck-page.mjs");
  const cake = rs({ verdict: { level: "no_major_flags" }, evm: { buyTaxPct: 0, sellTaxPct: 0 },
    findings: [{ code: "mint", severity: "medium", title: "The owner can create more tokens" }],
    holders: { top10WalletPct: 2 } });
  assert.equal(cake.lines[2].state, "warn");
  const scam = rs({ verdict: { level: "risky" }, evm: { buyTaxPct: 0, sellTaxPct: 0 },
    findings: [{ code: "mint", severity: "high", title: "The owner can create more tokens" }], holders: { top10WalletPct: 2 } });
  assert.equal(scam.lines[2].state, "bad");
  const jup = rs({ verdict: { level: "no_major_flags" }, permissions: { reasons: [] },
    findings: [{ code: "concentration", severity: "low", title: "Top 10 wallets hold 64%" }], holders: { top10WalletPct: 64 } });
  assert.equal(jup.lines.at(-1).state, "warn");
  assert.match(jup.lines.at(-1).text, /established token/);
});

test("every chain's address is read whole and sent to the right chain", async () => {
  const { extractToken, detectChain } = await import("../src/tokencheck.mjs");
  const stark = extractToken("https://pump.fun/coin/0x010a6fbba46f86e9aa2490b2f8df4715f147986fc545787657c05e1082334564");
  assert.equal(stark.chain, "starknet");
  assert.equal(stark.address, "0x010a6fbba46f86e9aa2490b2f8df4715f147986fc545787657c05e1082334564");
  assert.equal(extractToken("https://suiscan.xyz/mainnet/coin/0xdeeb7a4662eec9f2f3def03fb937a663dddaa2e215b8078a284d026b7946c270::deep::DEEP").chain, "sui");
  assert.equal(extractToken("EQAvlWFDxGF2lXm67y4yzC17wYKD9A0guwPkMs1gOsM__NOT").chain, "ton");
  assert.equal(extractToken("https://tronscan.org/#/token20/TSSMHYeV2uE9qYH95DqyoCuNCzEL1NvU3S").chain, "tron");
  assert.equal(extractToken("https://dexscreener.com/arbitrum/0x912ce59144191c1204e64559fe8253a0e49e6548").chain, "arbitrum");
  // A bare 0x address fits many chains: the server asks where it trades.
  const bare = extractToken("0x6982508145454ce325ddbe47a25d4ec3d2311933");
  assert.equal(bare.guessed, true);
  assert.ok(bare.candidates.includes("ethereum") && bare.candidates.includes("base"));
  assert.equal(detectChain("0x6982508145454ce325ddbe47a25d4ec3d2311933", "eth"), "ethereum");
  assert.deepEqual(extractToken("https://dexscreener.com/base/0x4200000000000000000000000000000000000006").chain, "base");
  assert.equal(extractToken("https://pump.fun/coin/ANvsL4A6tJKAXJsPg7XVSHQA7KYmFcpW42jPuhVtpump").chain, "solana");
});

test("the chain of a bare address comes from where it trades", async () => {
  const { resolveTokenChain, findTokenAddress, normalizeTokenAddress, explorerUrl } = await import("../src/token-chains.mjs");
  const found = findTokenAddress("0x6982508145454ce325ddbe47a25d4ec3d2311933");
  const fakeFetch = async () => ({ ok: true, json: async () => ({ pairs: [
    { chainId: "base", baseToken: { address: "0x6982508145454ce325ddbe47a25d4ec3d2311933" }, liquidity: { usd: 5000 } },
    { chainId: "ethereum", baseToken: { address: "0x6982508145454Ce325dDbE47a25d4ec3d2311933" }, liquidity: { usd: 9000000 } },
  ] }) });
  assert.equal(await resolveTokenChain(found, { fetchImpl: fakeFetch }), "ethereum");
  assert.equal(await resolveTokenChain(found, { chosen: "base", fetchImpl: fakeFetch }), "base");
  // Trades only on a chain we do not check (SOLVE on Elysium): no guessed chain.
  const { resolveTokenChainDetail } = await import("../src/token-chains.mjs");
  const onlyElsewhere = async () => ({ ok: true, json: async () => ({ pairs: [
    { chainId: "elysium", baseToken: { address: "0x649607c1D577D9C963e978CbCc7734c16B2320e7" }, liquidity: { usd: 52000 } },
  ] }) });
  const solve = findTokenAddress("0x649607c1d577d9c963e978cbcc7734c16b2320e7");
  assert.deepEqual(await resolveTokenChainDetail(solve, { fetchImpl: onlyElsewhere }), { chain: null, elsewhere: ["elysium"] });
  assert.deepEqual(await resolveTokenChainDetail(solve, { chosen: "base", fetchImpl: onlyElsewhere }), { chain: "base", elsewhere: [] });
  assert.deepEqual(await resolveTokenChainDetail(found, { fetchImpl: fakeFetch }), { chain: "ethereum", elsewhere: [] });
});

test("a pay page is offered only where the token really is", async () => {
  const { tokenWhere, normalizeTokenAddress, explorerUrl } = await import("../src/token-chains.mjs");
  const SOLVE = "0x649607c1d577d9c963e978cbcc7734c16b2320e7";
  // pairs: Dexscreener answer; code: what eth_getCode returns (null = RPC down)
  const fake = ({ pairs = [], code = "0x", dexDown = false }) => async (url, opts) => {
    if (String(url).includes("dexscreener")) {
      if (dexDown) throw new Error("timeout");
      return { ok: true, json: async () => ({ pairs }) };
    }
    if (code === null) throw new Error("rpc down");
    return { ok: true, json: async () => ({ result: code }) };
  };
  const pair = (chainId, usd = 1000, address = SOLVE) => ({ chainId, baseToken: { address }, liquidity: { usd } });
  const rpcUrl = "https://rpc.example";
  // The case that happened: SOLVE trades only on Elysium, nothing on Ethereum.
  assert.deepEqual(await tokenWhere("ethereum", SOLVE, { fetchImpl: fake({ pairs: [pair("elysium", 52000)] }), rpcUrl }), { status: "elsewhere", chains: ["elysium"] });
  // Same, on a chain we cannot read: still caught by the market data.
  assert.deepEqual(await tokenWhere("sonic", SOLVE, { fetchImpl: fake({ pairs: [pair("elysium")] }) }), { status: "elsewhere", chains: ["elysium"] });
  // Trades on another chain we check: send the visitor there.
  assert.deepEqual(await tokenWhere("ethereum", SOLVE, { fetchImpl: fake({ pairs: [pair("base", 9000), pair("bsc", 10)] }), rpcUrl }), { status: "moved", chain: "base" });
  // Trades here: fine.
  assert.deepEqual(await tokenWhere("ethereum", SOLVE, { fetchImpl: fake({ pairs: [pair("ethereum"), pair("base", 9e9)] }), rpcUrl }), { status: "ok" });
  // A contract exists here (same address on several chains): the link is respected.
  assert.deepEqual(await tokenWhere("ethereum", SOLVE, { fetchImpl: fake({ pairs: [pair("elysium")], code: "0x6080" }), rpcUrl }), { status: "ok" });
  // No market anywhere and no code here.
  assert.deepEqual(await tokenWhere("ethereum", SOLVE, { fetchImpl: fake({ pairs: [] }), rpcUrl }), { status: "no_contract" });
  // No market anywhere, brand-new token with code: fine (the page says "no market data yet").
  assert.deepEqual(await tokenWhere("ethereum", SOLVE, { fetchImpl: fake({ pairs: [], code: "0x6080" }), rpcUrl }), { status: "ok" });
  // Outages never block a real token.
  assert.deepEqual(await tokenWhere("ethereum", SOLVE, { fetchImpl: fake({ dexDown: true }), rpcUrl }), { status: "ok" });
  assert.deepEqual(await tokenWhere("ethereum", SOLVE, { fetchImpl: fake({ pairs: [], code: null }), rpcUrl }), { status: "ok" });
  // Pairs for a different token that only quotes ours do not count.
  assert.deepEqual(await tokenWhere("ethereum", SOLVE, { fetchImpl: fake({ pairs: [pair("elysium", 1, "0x0000000000000000000000000000000000000001")], code: "0x6080" }), rpcUrl }), { status: "ok" });
  // Not EVM: untouched.
  assert.deepEqual(await tokenWhere("solana", "So11111111111111111111111111111111111111112", { fetchImpl: fake({}) }), { status: "ok" });
  assert.equal(normalizeTokenAddress("starknet", "0x10a6"), "0x00000000000000000000000000000000000000000000000000000000000010a6");
  assert.equal(normalizeTokenAddress("ethereum", "0x010a6fbba46f86e9aa2490b2f8df4715f147986fc545787657c05e1082334564"), null);
  assert.equal(explorerUrl("tron", "TSSMHYeV2uE9qYH95DqyoCuNCzEL1NvU3S", "token"), "https://tronscan.org/#/token20/TSSMHYeV2uE9qYH95DqyoCuNCzEL1NvU3S");
  assert.equal(explorerUrl("arc", "0xabc"), null);
});
