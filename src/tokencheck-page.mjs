// Web pages for the token check: /token (form), /token/:chain/:address
// (result), /token/pro (upgrade). Server-rendered; the only script is the
// form's "checking…" state and the Pro page's payment poll + QR.

import { CHAIN_KEYS, explorerUrl, CHAINS_SHORT, CHAINS_COUNT, CHAIN_NAME as CHAIN_NAMES_ALL } from "./token-chains.mjs";
import { LEVEL_LABEL, CHAIN_NAME, FREE_DAILY, PRO_PRICE_USDC, PRO_DAYS, money, price, ago, botLink, BOT_USERNAME } from "./tokencheck.mjs";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (a) => (a && a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a ?? "");
// Block explorer links for every chain (token-chains.mjs); Blockscan finds an
// EVM address on chains whose own explorer we do not link.
const linkFor = (chain, kind) => (a) => explorerUrl(chain, a, kind) ?? `https://blockscan.com/address/${encodeURIComponent(a)}`;
const EXPLORER = Object.fromEntries(CHAIN_KEYS.map((c) => [c, linkFor(c, "account")]));
const SITE_HOST = (process.env.TOKENCHECK_SITE_URL || "https://vex402.online").replace("https://", "");

export const TOKEN_STYLE = `<style>
.tk-form { display: flex; gap: 10px; flex-wrap: wrap; margin-top: 30px; max-width: 760px; }
.tk-form input[type=text] { flex: 1 1 340px; min-height: 54px; padding: 0 16px; font: 500 16px/1 var(--mono); border: 1px solid rgba(239,239,236,.4); background: rgba(239,239,236,.06); color: var(--paper); }
.tk-form input[type=text]::placeholder { color: rgba(239,239,236,.5); }
.tk-form select { min-height: 54px; padding: 0 12px; font: 600 15px var(--sans); border: 1px solid rgba(239,239,236,.4); background: var(--ink); color: var(--paper); }
.tk-form .btn { min-height: 54px; }
.tk-form .btn[disabled] { opacity: .7; }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.tk-form.light input[type=text] { border-color: var(--line-strong); background: #fff; color: var(--ink); }
.tk-form.light input[type=text]::placeholder { color: var(--muted); }
.tk-form.light select { border-color: var(--line-strong); background: #fff; color: var(--ink); }
.tk-hint { margin-top: 12px; font-size: 14px; color: rgba(239,239,236,.62); }
.tk-verdict { border: 1px solid var(--line-strong); padding: clamp(20px, 3vw, 32px); display: grid; gap: 10px; }
.tk-verdict .lvl { display: inline-flex; align-items: center; gap: 10px; font: 800 clamp(26px, 3vw, 38px)/1 var(--display); letter-spacing: -.03em; }
.tk-verdict .dot { width: 16px; height: 16px; border-radius: 50%; flex: none; }
.tk-verdict p { font-size: 18px; max-width: 70ch; }
.lv-high_risk { background: var(--red-soft); } .lv-high_risk .dot { background: var(--red); } .lv-high_risk .lvl { color: var(--red); }
.lv-risky { background: #f6e3d3; } .lv-risky .dot { background: #b4521a; } .lv-risky .lvl { color: #9a4313; }
.lv-caution { background: var(--amber-soft); } .lv-caution .dot { background: var(--amber); } .lv-caution .lvl { color: var(--amber); }
.lv-no_major_flags { background: var(--green-soft); } .lv-no_major_flags .dot { background: var(--green); } .lv-no_major_flags .lvl { color: var(--green); }
.tk-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); border: 1px solid var(--line); margin-top: 18px; }
.tk-facts div { padding: 14px 16px; border-right: 1px solid var(--line); border-bottom: 1px solid var(--line); margin: 0 -1px -1px 0; }
.tk-facts b { display: block; font: 700 20px/1.1 var(--display); letter-spacing: -.02em; }
.tk-facts span { font-size: 13px; color: var(--muted); }
.tk-find { list-style: none; display: grid; gap: 0; margin-top: 18px; border-top: 1px solid var(--line); }
.tk-find li { display: grid; grid-template-columns: 96px 1fr; gap: 14px; padding: 14px 0; border-bottom: 1px solid var(--line); }
.tk-find .sev { font: 700 11px/1 var(--sans); letter-spacing: .06em; text-transform: uppercase; padding: 6px 8px; align-self: start; text-align: center; border: 1px solid currentColor; }
.tk-find h3 { font: 700 17px/1.3 var(--sans); letter-spacing: -.01em; }
.tk-find p { font-size: 15px; color: var(--ink-2); margin-top: 3px; }
.sev-critical { color: var(--red); background: var(--red-soft); } .sev-high { color: #9a4313; background: #f6e3d3; }
.sev-medium { color: var(--amber); background: var(--amber-soft); } .sev-low, .sev-info { color: var(--muted); }
.sev-good { color: var(--green); background: var(--green-soft); }
.tk-share { display: flex; align-items: center; justify-content: space-between; gap: 14px 24px; flex-wrap: wrap; padding: 14px 18px; border: 1px solid var(--line); background: #fff; font-size: 14px; color: var(--muted); }
.tk-lock { border: 1px dashed var(--line-strong); padding: 22px; margin-top: 18px; display: grid; gap: 12px; justify-items: start; }
.tk-grid2 { display: grid; grid-template-columns: 1fr 1fr; gap: clamp(24px, 4vw, 56px); }
.tk-grid2 h2 { font-size: clamp(26px, 2.6vw, 36px); }
.tk-addr { font: 500 13px var(--mono); white-space: nowrap; }
.tk-tag { font-size: 12px; color: var(--muted); }
.tk-plans { display: grid; grid-template-columns: 1fr 1fr; border: 1px solid var(--line); margin-top: 22px; }
.tk-plans > div { padding: 24px; display: grid; gap: 10px; align-content: start; }
.tk-plans > div + div { border-left: 1px solid var(--line); background: #fff; }
.tk-plans b.p { font: 800 34px/1 var(--display); }
.tk-plans ul { padding-left: 18px; display: grid; gap: 6px; font-size: 15px; }
.tk-pay { display: grid; grid-template-columns: 220px 1fr; gap: 28px; align-items: start; margin-top: 22px; }
.tk-qr { width: 220px; height: 220px; background: #fff; padding: 10px; border: 1px solid var(--line); }
.tk-qr svg, .tk-qr img { width: 100%; height: 100%; }
.tk-copy { font: 500 14px var(--mono); background: var(--soft); border: 1px solid var(--line); padding: 10px 12px; overflow-wrap: anywhere; user-select: all; }
.tk-status { font-weight: 600; }
@media (max-width: 760px) {
  .tk-grid2, .tk-plans, .tk-pay { grid-template-columns: 1fr; }
  .tk-plans > div + div { border-left: 0; border-top: 1px solid var(--line); }
  .tk-find li { grid-template-columns: 1fr; gap: 8px; }
  .tk-find .sev { justify-self: start; }
}
</style>`;

// Chain menu: the busiest chains first, then the rest A to Z.
const POPULAR = ["solana", "ethereum", "base", "bsc", "arbitrum", "polygon", "sui", "ton", "tron", "starknet"];
const CHAIN_OPTIONS = [...POPULAR, ...CHAIN_KEYS.filter((k) => !POPULAR.includes(k)).sort((a, b) => CHAIN_NAMES_ALL[a].localeCompare(CHAIN_NAMES_ALL[b]))].map((k) => [k, CHAIN_NAMES_ALL[k]]);
export function formHtml(value = "", chain = "", { light = false } = {}) {
  const opt = (v, t) => `<option value="${v}"${chain === v ? " selected" : ""}>${t}</option>`;
  return `<form class="tk-form${light ? " light" : ""}" id="top-form" action="/token/check" method="get">
      <label class="sr-only" for="tk-q">Token address or link</label>
      <input id="tk-q" type="text" name="q" value="${esc(value)}" placeholder="Paste a token address or a Dexscreener / pump.fun link" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" inputmode="text" required>
      <label class="sr-only" for="tk-c">Chain</label>
      <select id="tk-c" name="chain">${opt("", "Auto")}${CHAIN_OPTIONS.map(([k, n]) => opt(k, n)).join("")}</select>
      <button class="btn" type="submit">Check it free</button>
    </form>
    <p class="tk-hint"${light ? ' style="color:var(--muted)"' : ""}>Verdict and safety score free, no account. Full report ${esc(WEB_REPORT_PRICE)} in USDC, on Solana or Base, from your wallet.</p>`;
}

// ── website report: one paid check, plain words first ───────────────────
export const WEB_REPORT_PRICE = `$${Number(String(process.env.TOKEN_REPORT_PRICE || "$0.25").replace(/[^0-9.]/g, "")).toFixed(2)}`;

// The engine's four levels, told as the three words the rest of verify402 uses.
const WORD = {
  high_risk: { word: "AVOID", cls: "lv-high_risk" },
  risky: { word: "AVOID", cls: "lv-high_risk" },
  caution: { word: "CAUTION", cls: "lv-caution" },
  no_major_flags: { word: "TRUST", cls: "lv-no_major_flags" },
};
// What an owner can still do, in a few words each (finding code -> phrase).
const POWER = {
  mint: "print new tokens", freeze: "freeze your tokens", blacklist: "block wallets from selling",
  pausable: "pause all trading", balance_change: "change wallet balances", hidden_owner: "keep hidden control",
  take_back: "take back ownership", proxy: "replace the contract's code", selfdestruct: "destroy the contract",
};
// Cents under $1,000, so "$100 gets you $99.57" shows the real loss instead of rounding it away.
const usd = (n) => `$${Number(n).toLocaleString("en-US", n < 1000 ? { minimumFractionDigits: 2, maximumFractionDigits: 2 } : { maximumFractionDigits: 0 })}`;
const pctText = (n) => `${Number(n) >= 10 ? Math.round(n) : Number(n).toFixed(1).replace(/\.0$/, "")}%`;

/**
 * The top of the website report: one word, one sentence, and at most four
 * lines a non-technical buyer can act on. Every line comes from a measured
 * fact in the report below; anything not measured says so ("not checked").
 * state: ok | warn | bad | unknown
 */
export function reportSummary(r) {
  const has = (code) => r.findings?.find((f) => f.code === code);
  const v = WORD[r.verdict?.level] ?? WORD.caution;
  const sentence = v.word === "TRUST"
    ? (r.known || r.verdict?.rules ? r.verdict?.headline : "No major red flags found. That is not a guarantee: tokens can still lose value.")
    : r.verdict?.headline ?? "";
  const lines = [];

  // 1. Can you sell it?
  const sell = r.sell ?? [];
  const s100 = sell.find((x) => x.usd === 100 && x.ok);
  const s1k = sell.find((x) => x.usd === 1000 && x.ok);
  const onCurve = r.launch?.curve && !r.launch.curve.complete;
  if (has("honeypot")) lines.push({ state: "bad", text: "You probably can't sell it: a test sale failed" });
  else if (has("honeypot_disputed")) lines.push({ state: "warn", text: "One scanner says you can't sell it, but test sales and real sales work: try a small amount first" });
  else if (has("no_sell_route")) lines.push({ state: "bad", text: "No way to sell it was found right now" });
  else if (has("cannot_sell_all")) lines.push({ state: "bad", text: "You may not be able to sell all of it" });
  else if (s1k && s1k.lossPct >= 15) lines.push({ state: "bad", text: `You can sell, but selling $1,000 loses ${pctText(s1k.lossPct)}: the market is thin` });
  else if (s1k && s1k.lossPct >= 5) lines.push({ state: "warn", text: `You can sell it, but selling $1,000 loses ${pctText(s1k.lossPct)}` });
  else if (s100) lines.push({ state: "ok", text: `You can sell it: selling $100 gets you about ${usd(s100.receiveUsd)} back` });
  else lines.push({ state: "unknown", text: onCurve ? "Selling not tested: it still trades on its launch curve" : "Selling was not tested this time" });

  // 2. Hidden tax (Base and BNB; Solana tokens have no buy/sell tax switch)
  if (r.evm) {
    const buy = r.evm.buyTaxPct, sellTax = r.evm.sellTaxPct;
    const top = Math.max(buy ?? 0, sellTax ?? 0);
    const raise = r.evm.taxChangeable ? ", and the owner can raise it" : "";
    if (buy == null && sellTax == null) lines.push({ state: r.evm.taxChangeable ? "bad" : "unknown", text: r.evm.taxChangeable ? "The owner can change the tax at any time" : "Tax was not measured this time" });
    else if (top === 0) lines.push({ state: r.evm.taxChangeable ? "bad" : "ok", text: `No tax when you buy or sell${raise}` });
    else {
      const which = (sellTax ?? 0) >= (buy ?? 0) ? `You pay ${pctText(sellTax)} tax when you sell` : `You pay ${pctText(buy)} tax when you buy`;
      lines.push({ state: top >= 10 || raise ? "bad" : "warn", text: `${which}${raise}` });
    }
  }

  // 3. What the owner can still do
  const powers = Object.keys(POWER).filter((code) => {
    const f = has(code);
    return f && ["critical", "high", "medium"].includes(f.severity);
  }).map((code) => POWER[code]);
  if (has("closed_source")) powers.push("hide what the code does");
  const issuer = has("issuer");
  if (issuer) {
    lines.push({ state: "warn", text: issuer.detail.split(". ")[0] });
  } else if (powers.length) {
    const list = powers.length > 3 ? `${powers.slice(0, 3).join(", ")} and more` : powers.join(", ").replace(/, ([^,]*)$/, " and $1");
    // Red only for serious powers; an established token's owner switches are a caution.
    const serious = Object.keys(POWER).some((code) => ["critical", "high"].includes(has(code)?.severity)) || has("closed_source");
    lines.push({ state: serious ? "bad" : "warn", text: `The owner can still ${list}` });
  } else if (r.permissions || (r.evm && r.evm.contractRead !== false)) {
    lines.push({ state: "ok", text: "No owner controls found that could hurt you" });
  } else {
    lines.push({ state: "unknown", text: "Owner controls were not checked this time" });
  }

  // 4. Who holds it
  const top10 = r.holders?.top10WalletPct;
  const dev = r.dev?.holdingPct;
  const devText = dev != null && dev >= 5 ? `; the creator holds ${pctText(dev)}` : "";
  if (top10 == null) lines.push({ state: "unknown", text: "Holder list was not available this time" });
  else if (top10 >= 30 && has("concentration")?.severity === "low") lines.push({ state: "warn", text: `10 wallets own ${pctText(top10)}, mostly treasury, team and exchange wallets as usual for an established token${devText}` });
  else if (top10 >= 50) lines.push({ state: "bad", text: `10 wallets own ${pctText(top10)}: they could crash the price${devText}` });
  else if (top10 >= 30 || devText) lines.push({ state: "warn", text: `10 wallets own ${pctText(top10)}${devText}` });
  else lines.push({ state: "ok", text: `Well spread: the top 10 wallets own ${pctText(top10)}` });

  return { word: v.word, cls: v.cls, sentence, lines };
}

const MARK = { ok: "✓", warn: "!", bad: "✗", unknown: "?" };
const MARK_LABEL = { ok: "Good", warn: "Careful", bad: "Problem", unknown: "Not checked" };
export const WEB_STYLE = `<style>
.tk-sum { border: 1px solid var(--line-strong); padding: clamp(22px, 3.4vw, 38px); display: grid; gap: 14px; }
.tk-sum .word { display: inline-flex; align-items: center; gap: 14px; font: 800 clamp(40px, 6vw, 68px)/.95 var(--display); letter-spacing: -.04em; }
.tk-sum .word .dot { width: 22px; height: 22px; border-radius: 50%; flex: none; }
.tk-sum > p { font-size: clamp(18px, 1.6vw, 21px); max-width: 60ch; font-weight: 500; }
.tk-lines { list-style: none; display: grid; gap: 0; margin-top: 6px; border-top: 1px solid rgba(17,17,14,.14); }
.tk-lines li { display: grid; grid-template-columns: 34px 1fr; gap: 12px; align-items: center; padding: 12px 0; border-bottom: 1px solid rgba(17,17,14,.14); font-size: 18px; font-weight: 500; }
.tk-lines .m { width: 30px; height: 30px; display: grid; place-items: center; font: 800 16px/1 var(--sans); border-radius: 50%; color: #fff; }
.tk-lines .m-ok { background: var(--green); } .tk-lines .m-warn { background: var(--amber); } .tk-lines .m-bad { background: var(--red); }
.tk-lines .m-unknown { background: transparent; color: var(--muted); border: 2px solid var(--line-strong); }
.tk-sum .when { font-size: 14px; color: var(--ink-2); }
.tk-pay-box { border: 1px solid var(--line-strong); background: #fff; padding: clamp(22px, 3vw, 34px); display: grid; gap: 16px; max-width: 760px; }
.tk-pay-box .price { font: 800 clamp(34px, 4vw, 48px)/1 var(--display); letter-spacing: -.03em; }
.tk-pay-box ul { padding-left: 18px; display: grid; gap: 6px; font-size: 16px; }
.tk-pay-box .btn { justify-self: start; min-height: 54px; font-size: 17px; }
.tk-pay-box .btn[disabled] { opacity: .6; cursor: progress; }
#tk-status { min-height: 1.5em; font-weight: 600; font-size: 16px; }
#tk-status[data-state="bad"] { color: var(--red); }
#tk-status[data-state="good"] { color: var(--green); }
.tk-safe { display: grid; grid-template-columns: 30px 1fr; gap: 10px; align-items: start; background: var(--green-soft); padding: 14px 16px; font-size: 15px; }
.tk-safe b { display: block; }
.chg { font-weight: 700; margin-left: 4px; }
.chg.up { color: #17733a; } .chg.down { color: #a3261a; }
.live-line { display: flex; align-items: center; gap: 8px; margin-top: -6px; font-size: 13px; color: var(--muted); }
.live-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: #1fa34a; animation: live 2s infinite; }
.live-line.stale .live-dot { background: #b0b0aa; animation: none; }
@keyframes live { 0% { box-shadow: 0 0 0 0 rgba(31,163,74,.5); } 70%, 100% { box-shadow: 0 0 0 7px rgba(31,163,74,0); } }
@media (prefers-reduced-motion: reduce) { .live-dot { animation: none; } }
.tk-pay-box .price small { display: block; margin-top: 6px; font: 600 14px var(--sans); letter-spacing: 0; color: var(--muted); }
@media (max-width: 760px) { .tk-lines li { font-size: 16px; } }
</style>`;

// A made-up token for the /token page, rendered by the same code as a real report.
const EXAMPLE_REPORT = {
  checkedAt: "", verdict: { level: "risky", headline: "Selling costs 12% in tax, plus other warning signs." },
  findings: [{ code: "blacklist", severity: "high" }, { code: "tax_changeable", severity: "high" }],
  sell: [{ usd: 100, ok: true, receiveUsd: 86.1, lossPct: 13.9 }, { usd: 1000, ok: true, receiveUsd: 812, lossPct: 18.8 }],
  evm: { buyTaxPct: 0, sellTaxPct: 12, taxChangeable: true },
  holders: { top10WalletPct: 58 }, dev: { holdingPct: 9 },
};

function summaryHtml(r, { example = false } = {}) {
  const s = reportSummary(r);
  return `<div class="tk-sum ${s.cls}">
      <span class="word"><span class="dot" aria-hidden="true"></span>${esc(s.word)}</span>
      <p>${esc(s.sentence)}</p>
      <ul class="tk-lines">${s.lines.map((l) => `<li><span class="m m-${l.state}" role="img" aria-label="${MARK_LABEL[l.state]}">${MARK[l.state]}</span><span>${esc(l.text)}</span></li>`).join("")}</ul>
      <p class="when">${example ? "Example with a made-up token: a real report shows the token's name, links and every detail underneath." : `Checked ${esc(r.checkedAt.slice(0, 16).replace("T", " "))} UTC. Prices and holders change: check again right before you trade. Every detail is below.`}</p>
    </div>`;
}

/**
 * The pay step, laid out like a trading screen rather than an article:
 * a token bar (identity + live numbers), the live chart and a locked preview
 * of the report on the left, and a sticky checkout card on the right with
 * the three steps, the guarantee and exactly what the wallet will sign.
 */
export function renderTokenPay(chain, address, { preview = null, payTo = "", networkName = "Base", explorer = "https://basescan.org", payToSvm = "", svmName = "Solana", svmChain = "solana:mainnet", svmExplorer = "https://solscan.io/account/" } = {}) {
  // Pay on Solana by default for a Solana token, otherwise on Base; the buyer can switch.
  const rail0 = chain === "solana" && payToSvm ? "svm" : "evm";
  const p = preview;
  const sym = p?.symbol ? `$${p.symbol}` : null;
  const chainName = CHAIN_NAME[chain] ?? chain;
  const amount = WEB_REPORT_PRICE.replace("$", "");
  const logo = p?.icon
    ? `<img class="tp-logo" src="${esc(p.icon)}" alt="${esc(p.symbol ? `${p.symbol} token logo` : "Token logo")}" width="52" height="52" referrerpolicy="no-referrer">`
    : `<span class="tp-logo tp-logo-empty" aria-hidden="true">${esc((p?.symbol ?? "?").slice(0, 2))}</span>`;
  const stats = p
    ? `<div class="tp-stats" id="live-facts">
        <div class="tp-stat tp-stat-main"><span>Price</span><b data-live="price">${esc(price(p.priceUsd))}</b><em data-live="change5m">${chg(p.change5m)}</em></div>
        <div class="tp-stat"><span>Liquidity</span><b data-live="liquidity">${esc(money(p.liquidityUsd))}</b><em></em></div>
        <div class="tp-stat"><span>Market cap</span><b data-live="mcap">${esc(money(p.mcapUsd))}</b><em data-live="change1h">${chg(p.change1h, "1h")}</em></div>
      </div>`
    : `<div class="tp-stats"><p class="tp-nodata">No market data yet: very new, or not trading. You can still check it.</p></div>`;
  const chart = p?.pair
    ? `<figure class="tp-panel pay-chart" id="pay-chart" data-pool="${esc(p.pair)}">
        <div class="pc-top">
          <p class="tp-label">Price chart <span class="pc-chg" data-chart="change"></span></p>
          <div class="pc-ranges" role="group" aria-label="Chart range">
            <button type="button" data-range="1h" aria-pressed="true">1H</button><button type="button" data-range="6h" aria-pressed="false">6H</button><button type="button" data-range="24h" aria-pressed="false">24H</button><button type="button" data-range="7d" aria-pressed="false">7D</button>
          </div>
        </div>
        <div class="pc-plot" data-chart="plot" role="img" aria-label="Price chart of ${esc(sym ?? "this token")}"><p class="pc-wait">Loading the chart…</p></div>
        <figcaption><span class="pc-live"><span class="live-dot" aria-hidden="true"></span><span data-chart="status">Live</span></span><span data-chart="hover" class="pc-hover"></span></figcaption>
      </figure>`
    : "";
  const solana = chain === "solana";
  const tiles = [
    ["Can you sell it", "Selling $1,000 returns $•••"],
    solana ? ["Mint & freeze", "Authority: •••••"] : ["Buy & sell tax", "Buy ••% · Sell ••%"],
    ["Owner powers", "•• of 9 powers still on"],
    ["Who holds it", "Top 10 own ••%"],
    ["Market research", "Buyers ••% · turnover ••×"],
    ["Every finding", "•• warnings, •• good signs"],
  ];
  const lock = `<svg class="tp-lock" aria-hidden="true" width="14" height="14" viewBox="0 0 24 24"><path fill="currentColor" d="M12 2a5 5 0 0 0-5 5v3H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8a2 2 0 0 0-2-2h-1V7a5 5 0 0 0-5-5Zm-3 8V7a3 3 0 1 1 6 0v3H9Z"/></svg>`;
  return `${TOKEN_STYLE}${WEB_STYLE}${PAY_STYLE}<div class="tp"><div class="wrap">
  <nav class="tp-crumb" aria-label="Breadcrumb"><a href="/token">Token report</a><span aria-hidden="true">/</span><span>Check before you trade</span></nav>
  <header class="tp-bar">
    <div class="tp-id">
      ${logo}
      <div>
        <h1>${esc(p?.name ?? `${chainName} token`)} ${sym ? `<span>${esc(sym)}</span>` : ""}</h1>
        <p><span class="tp-chain">${esc(chainName)}</span><span class="mono tp-addr" title="${esc(address)}">${esc(short(address))}</span><button type="button" class="tp-copy" data-copy="${esc(address)}">Copy address</button></p>
      </div>
    </div>
    ${stats}
  </header>
  <div class="tp-grid">
    <div class="tp-main">
      <section class="tp-panel fv" id="free-verdict" aria-live="polite" data-chain="${esc(chain)}" data-address="${esc(address)}" data-sym="${esc(sym ?? "")}">
        <div class="tp-locked-head">
          <p class="tp-label">Free check</p>
          <p class="fv-tag">Verdict and safety score, free</p>
        </div>
        <div class="fv-body" data-fv="body"><p class="fv-wait"><span class="live-dot" aria-hidden="true"></span>Checking ${esc(sym ?? "this token")}: sell quotes, contract, holders, market. About 10 seconds…</p></div>
      </section>
      ${chart}
      <section class="tp-panel tp-locked" aria-label="What the full report adds">
        <div class="tp-locked-head">
          <p class="tp-label">In the full report</p>
          <p class="tp-unlock">${lock} Unlocks for ${esc(WEB_REPORT_PRICE)}</p>
        </div>
        <ul class="tp-tiles">${tiles.map(([h, v]) => `<li><span>${esc(h)}</span><b>${esc(v)}</b></li>`).join("")}</ul>
        <p class="tp-foot">The reasons behind each mark, real exit quotes, top holders, where it trades and a share image. The report link works for 14 days and re-checks the token each time it is opened.</p>
      </section>
    </div>
    <aside class="tp-side">
      <div class="tp-buy" id="tk-pay-box" data-chain="${esc(chain)}" data-address="${esc(address)}" data-network="${esc(networkName)}"
        data-rail="${rail0}" data-svm-name="${esc(svmName)}" data-svm-chain="${esc(svmChain)}"
        data-evm-to="${esc(payTo)}" data-evm-link="${esc(explorer)}/address/${esc(payTo)}" data-svm-to="${esc(payToSvm)}" data-svm-link="${esc(svmExplorer)}${esc(payToSvm)}">
        <p class="tp-label">Unlock the full report</p>
        <p class="tp-price">${esc(WEB_REPORT_PRICE)}<small><span data-rail-coin>USDC</span> on <span data-rail-name>${esc(rail0 === "svm" ? svmName : networkName)}</span></small></p>
        ${payToSvm ? `<div class="tp-rail" role="group" aria-label="Pay with">
          <span>Pay with</span>
          <button type="button" data-pick-rail="svm" aria-pressed="${rail0 === "svm"}">Solana <small>Phantom, Solflare</small></button>
          <button type="button" data-pick-rail="evm" aria-pressed="${rail0 === "evm"}">Base <small>MetaMask, Coinbase</small></button>
          <button type="button" data-pick-rail="other" aria-pressed="false" class="tp-rail-wide">Other coin or chain <small>USDT, USDC, PYUSD, DAI, USDG on Ethereum, Polygon, BNB, HyperEVM, Robinhood Chain, Arc, Solana</small></button>
        </div>
        <div class="tp-other" id="tk-other" hidden>
          <div class="tp-other-pick">
            <label>Chain<select data-other="chain"></select></label>
            <label>Coin<select data-other="coin"></select></label>
          </div>
          <div class="tp-other-pay" data-other="pay" hidden>
            <div class="tp-qr" data-other="qrbox" hidden>
              <a data-other="qrlink" href="#" aria-label="Open in your wallet app"><span data-other="qr"></span></a>
              <p><b>Scan with your phone wallet</b>, or tap the code on your phone. <span data-other="qrnote"></span></p>
            </div>
            <p>Send <b>exactly</b> this amount. The last digits identify your payment.</p>
            <div class="tp-other-row"><span>Amount</span><b class="mono" data-other="amount"></b><button type="button" data-other-copy="amount">Copy</button></div>
            <div class="tp-other-row"><span>To</span><b class="mono" data-other="to"></b><button type="button" data-other-copy="to">Copy</button></div>
            <p class="tp-other-note" data-other="note"></p>
            <button type="button" class="tp-other-send" data-other="send" hidden>Send with my wallet</button>
            <p class="tp-other-wait" data-other="wait" aria-live="polite">Waiting for your payment…</p>
            <form class="tp-ref-form" data-other="txform">
              <label for="tk-other-tx" class="sr-only">Transaction ID</label>
              <input id="tk-other-tx" type="text" autocomplete="off" spellcheck="false" placeholder="Already sent? Paste the transaction ID">
              <button type="submit">Check</button>
            </form>
          </div>
        </div>` : ""}
        <ol class="tp-steps" id="pay-steps" aria-label="Steps">
          <li data-step="1" class="on"><span>1</span>Connect your wallet</li>
          <li data-step="2"><span>2</span><em data-rail-step>Sign one ${esc(WEB_REPORT_PRICE)} payment</em></li>
          <li data-step="3"><span>3</span>Read your report, about 10 seconds</li>
        </ol>
        <button class="tp-pay" id="tk-pay" type="button" data-price="${esc(WEB_REPORT_PRICE)}">Unlock the full report · ${esc(WEB_REPORT_PRICE)}</button>
        <p id="tk-status" aria-live="polite"></p>
        <div class="tp-reward" id="tk-reward" hidden></div>
        <details class="tp-ref" id="tk-ref">
          <summary>Have a referral code?</summary>
          <form class="tp-ref-form" data-ref-form>
            <label for="tk-ref-code" class="sr-only">Referral code</label>
            <input id="tk-ref-code" name="code" type="text" inputmode="text" autocomplete="off" spellcheck="false" maxlength="80" placeholder="e.g. eftp538d or a link">
            <button type="submit">Apply</button>
          </form>
          <p class="tp-ref-msg" data-ref-msg aria-live="polite">The friend who gave you the code gets a free report when you buy. Your price stays the same.</p>
        </details>
        <p class="tp-guard"><b>✓</b>You only pay if the report is ready. If the check fails, nothing leaves your wallet.</p>
        <p class="tp-help">Paid but no report? Email <a href="mailto:a32116150@gmail.com?subject=verify402%20report%20payment">a32116150@gmail.com</a> with your transaction ID and we will unlock it for you.</p>
        <details class="tp-sign">
          <summary>What your wallet will ask you to sign</summary>
          <dl>
            <dt>Type</dt><dd>One USDC transfer. Not an approval: nothing else can be taken later.</dd>
            <dt>Amount</dt><dd>${esc(amount)} USDC, exactly</dd>
            <dt>To</dt><dd>verify402 <a class="mono" data-rail-to href="${esc(explorer)}/address/${esc(payTo)}" rel="noopener nofollow">${esc(short(payTo))}</a></dd>
            <dt>Network</dt><dd><span data-rail-name>${esc(networkName)}</span>, fee paid for you: no ETH or SOL needed</dd>
            <dt>Expires</dt><dd>After 5 minutes</dd>
          </dl>
        </details>
        <ul class="tp-never">
          <li>No seed phrase, ever</li>
          <li>No token approvals</li>
          <li>No account, no email</li>
        </ul>
      </div>
      <p class="tp-trust"><a href="/referral">Rewards: every 5th report free, and a free report for each friend who buys</a>.</p>
      <p class="tp-trust">Paid with <a href="https://www.x402.org" rel="noopener">x402</a>, the open payment standard. <a href="https://github.com/a32116150-ctrl/verify402" rel="noopener">Open code</a> · <a href="${esc(explorer)}/address/${esc(payTo)}" rel="noopener nofollow">public payout wallet</a>.</p>
    </aside>
  </div>
  </div></div>
  <script src="/assets/qrcode.js" defer></script>
  <script type="module" src="/assets/token-pay.js"></script>`;
}

export const PAY_STYLE = `<style>
.tp { background: var(--ink); color: var(--paper); padding: 20px 0 72px; --mut: rgba(239,239,236,.58); --edge: rgba(239,239,236,.12); --panel: rgba(239,239,236,.035); }
.tp a { color: inherit; }
.tp-crumb { display: flex; gap: 10px; font-size: 13px; color: var(--mut); margin-bottom: 18px; }
.tp-crumb a { text-decoration: none; } .tp-crumb a:hover { color: var(--paper); }
.tp-label { font: 700 12px var(--sans); letter-spacing: .08em; text-transform: uppercase; color: var(--mut); }
.tp-panel { margin: 0; border: 1px solid var(--edge); background: var(--panel); }
.tp-bar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 20px 40px; padding: 20px 24px; border: 1px solid var(--edge); background: var(--panel); }
.tp-id { display: flex; align-items: center; gap: 16px; min-width: 0; }
.tp-logo { width: 52px; height: 52px; border-radius: 50%; flex: none; object-fit: cover; border: 1px solid var(--edge); }
.tp-logo-empty { display: grid; place-items: center; font: 800 18px var(--display); background: rgba(239,239,236,.08); }
.tp-id h1 { font: 800 clamp(22px, 2.2vw, 30px)/1.1 var(--display); letter-spacing: -.02em; color: var(--paper); margin: 0; }
.tp-id h1 span { font: 600 .6em var(--sans); color: var(--mut); letter-spacing: 0; }
.tp-id p { display: flex; flex-wrap: wrap; align-items: center; gap: 10px; margin-top: 8px; font-size: 13px; color: var(--mut); }
.tp-chain { border: 1px solid var(--edge); padding: 2px 8px; font-weight: 700; color: var(--paper); }
.tp-copy { background: none; border: 0; padding: 0; color: var(--mut); font: 600 13px var(--sans); text-decoration: underline; text-underline-offset: 3px; cursor: pointer; }
.tp-copy:hover { color: var(--paper); }
.tp-stats { display: flex; flex-wrap: wrap; align-items: flex-start; gap: 14px 36px; min-width: 0; }
.tp-stat { display: grid; gap: 4px; }
.tp-stat span { font-size: 12px; color: var(--mut); text-transform: uppercase; letter-spacing: .06em; font-weight: 700; }
.tp-stat b { font: 800 20px/1 var(--display); color: var(--paper); font-variant-numeric: tabular-nums; transition: color .5s; }
.tp-stat-main b { font-size: clamp(26px, 2.6vw, 34px); }
.tp-stat b.up { color: #4fd17a; } .tp-stat b.down { color: #ff7a6b; }
.tp-stat em { font-style: normal; font-size: 13px; min-height: 1em; }
.tp .chg { margin: 0; } .tp .chg.up { color: #4fd17a; } .tp .chg.down { color: #ff7a6b; }
.tp-live { display: inline-flex; align-items: center; gap: 8px; font-size: 12px; color: var(--mut); align-self: center; }
.tp-live.stale .live-dot, .live-line.stale .live-dot { background: #8a8a84; animation: none; }
.tp-nodata { font-size: 14px; color: var(--mut); max-width: 340px; }
.tp-grid { display: grid; grid-template-columns: minmax(0, 1fr) 380px; gap: 20px; margin-top: 20px; align-items: start; }
.tp-main { display: grid; grid-template-columns: minmax(0, 1fr); gap: 20px; min-width: 0; }
.pc-top { display: flex; justify-content: space-between; align-items: center; gap: 16px; padding: 14px 18px 4px; flex-wrap: wrap; }
.pc-chg { margin-left: 8px; font-weight: 700; letter-spacing: 0; text-transform: none; font-size: 13px; }
.pc-chg.up { color: #4fd17a; } .pc-chg.down { color: #ff7a6b; }
.pc-ranges { display: flex; border: 1px solid rgba(239,239,236,.2); }
.pc-ranges button { background: none; border: 0; color: rgba(239,239,236,.7); font: 700 12px var(--sans); padding: 7px 12px; cursor: pointer; }
.pc-ranges button + button { border-left: 1px solid rgba(239,239,236,.2); }
.pc-ranges button[aria-pressed="true"] { background: var(--accent); color: var(--accent-ink); }
.pc-plot { position: relative; height: clamp(280px, 30vw, 380px); padding: 0 4px; }
.pc-plot svg { display: block; width: 100%; height: 100%; }
.pc-wait { position: absolute; inset: 0; display: grid; place-items: center; font-size: 14px; color: var(--mut); }
.pay-chart figcaption { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 8px 18px 12px; font-size: 12px; color: var(--mut); font-variant-numeric: tabular-nums; }
.pc-live { display: inline-flex; align-items: center; gap: 8px; }
.pc-hover { font-family: var(--mono); }
.tp-locked { padding: 18px; }
.fv { padding: 18px; }
.fv-tag { font-size: 13px; font-weight: 700; color: #4fd17a; }
.fv-wait { display: flex; align-items: center; gap: 10px; padding: 22px 0 8px; font-size: 15px; color: var(--mut); }
.fv-main { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 6px 24px; align-items: center; margin-top: 14px; padding: 18px 20px; border-left: 4px solid var(--vc, #ff7a6b); background: linear-gradient(90deg, color-mix(in srgb, var(--vc, #ff7a6b) 9%, transparent), transparent 70%); }
.fv-word { display: flex; align-items: center; gap: 12px; font: 800 clamp(40px, 5vw, 60px)/.95 var(--display); letter-spacing: -.04em; color: var(--vc); }
.fv-word i { width: 16px; height: 16px; border-radius: 50%; background: var(--vc); flex: none; }
.fv-sentence { grid-column: 1; font-size: 17px; font-weight: 500; color: var(--paper); }
.fv-score { grid-column: 2; grid-row: 1 / span 2; text-align: center; }
.fv-score b { display: block; font: 800 44px/1 var(--display); color: var(--paper); letter-spacing: -.03em; }
.fv-score span { font-size: 11px; font-weight: 700; color: var(--mut); text-transform: uppercase; letter-spacing: .06em; }
.fv-topics { list-style: none; display: grid; grid-template-columns: repeat(auto-fit, minmax(150px, 1fr)); gap: 1px; margin-top: 12px; background: var(--edge); border: 1px solid var(--edge); }
.fv-topics li { background: var(--ink); padding: 12px 14px; display: flex; align-items: center; gap: 10px; font-size: 14px; font-weight: 700; color: var(--paper); }
.fv-topics li > span { width: 24px; height: 24px; border-radius: 50%; display: grid; place-items: center; font: 800 13px/1 var(--sans); color: var(--ink); flex: none; }
.fv-topics .m-ok > span { background: #4fd17a; } .fv-topics .m-warn > span { background: #ffc44d; } .fv-topics .m-bad > span { background: #ff7a6b; }
.fv-topics .m-unknown > span { background: transparent; border: 2px solid var(--edge); color: var(--mut); }
.fv-why { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px 20px; margin-top: 14px; font-size: 14px; color: var(--mut); }
.fv-why b { color: var(--paper); }
.fv-why a { color: var(--paper); font-weight: 700; text-underline-offset: 3px; }
.fv-err { padding: 18px 0 6px; font-size: 15px; color: var(--mut); }
@media (max-width: 560px) { .fv-main { grid-template-columns: 1fr; } .fv-score { grid-column: 1; grid-row: auto; text-align: left; } }
.tp-locked-head { display: flex; justify-content: space-between; align-items: center; gap: 12px; }
.tp-unlock { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 700; color: var(--accent); }
.tp-verdict { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 12px; margin-top: 16px; padding: 16px; border: 1px solid var(--edge); }
.tp-verdict > span { font-size: 12px; font-weight: 700; text-transform: uppercase; letter-spacing: .06em; color: var(--mut); margin-right: 6px; }
.tp-verdict b { font: 800 18px var(--display); padding: 6px 12px; opacity: .35; filter: blur(.4px); }
.tp-verdict .v-t { background: rgba(79,209,122,.18); color: #4fd17a; }
.tp-verdict .v-c { background: rgba(255,196,77,.18); color: #ffc44d; }
.tp-verdict .v-a { background: rgba(255,122,107,.18); color: #ff7a6b; }
.tp-verdict i { font-style: normal; font-size: 13px; color: var(--mut); margin-left: auto; }
.tp-tiles { list-style: none; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 1px; margin-top: 12px; background: var(--edge); border: 1px solid var(--edge); }
.tp-tiles li { background: var(--ink); padding: 14px 16px; display: grid; gap: 8px; }
.tp-tiles span { font-size: 13px; font-weight: 700; color: var(--paper); }
.tp-tiles b { font: 600 14px var(--mono); color: var(--mut); filter: blur(3px); user-select: none; }
.tp-foot { margin-top: 12px; font-size: 13px; color: var(--mut); }
.tp-side { position: sticky; top: 96px; display: grid; gap: 14px; }
.tp-buy { background: var(--paper); color: var(--ink); padding: 22px; display: grid; gap: 16px; }
.tp-buy .tp-label { color: var(--muted); }
.tp-price { font: 800 48px/1 var(--display); letter-spacing: -.03em; }
.tp-price small { display: block; margin-top: 6px; font: 600 14px var(--sans); letter-spacing: 0; color: var(--muted); }
.tp-steps { list-style: none; display: grid; gap: 10px; padding: 14px 0; border-top: 1px solid var(--line); border-bottom: 1px solid var(--line); font-size: 15px; color: var(--muted); }
.tp-steps li { display: flex; align-items: center; gap: 12px; }
.tp-steps em { font-style: normal; }
.tp-steps li span { width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center; border: 1px solid var(--line-strong); font: 700 12px var(--sans); flex: none; }
.tp-steps li.on { color: var(--ink); font-weight: 700; }
.tp-steps li.on span { background: var(--ink); color: var(--accent); border-color: var(--ink); }
.tp-steps li.done { color: var(--ink); }
.tp-steps li.done span { background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
.tp-pay { width: 100%; min-height: 56px; border: 0; background: var(--accent); color: var(--accent-ink); font: 800 17px var(--sans); cursor: pointer; }
.tp-pay:hover { filter: brightness(.95); }
.tp-pay[disabled] { opacity: .6; cursor: progress; }
.tp #tk-status { font-size: 14px; margin-top: -6px; min-height: 0; }
.tp #tk-status:empty { display: none; }
.tp-reward { display: grid; gap: 8px; margin-top: -6px; padding: 12px; border: 1px solid var(--line); font-size: 14px; }
.tp-reward[hidden] { display: none; }
.tp-rail { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; margin-top: -4px; }
.tp-rail > span { grid-column: 1 / -1; font-size: 12px; font-weight: 700; letter-spacing: .08em; text-transform: uppercase; color: var(--muted); }
.tp-rail button { display: grid; gap: 2px; padding: 10px 12px; border: 1px solid var(--line); background: #fff; color: var(--ink); font: 700 15px var(--sans); text-align: left; cursor: pointer; }
.tp-rail button small { font: 500 12px var(--sans); color: var(--muted); }
.tp-rail button[aria-pressed="true"] { border: 2px solid var(--ink); padding: 9px 11px; background: #fff; box-shadow: inset 0 -3px 0 var(--accent); }
.tp-rail-wide { grid-column: 1 / -1; }
.tp-other { display: grid; gap: 10px; }
.tp-other[hidden], .tp-other [hidden] { display: none !important; }
.tp-other-pick { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.tp-other-pick label { display: grid; gap: 4px; font-size: 12px; font-weight: 700; letter-spacing: .06em; text-transform: uppercase; color: var(--muted); }
.tp-other-pick select { min-height: 42px; padding: 0 10px; border: 1px solid var(--ink); background: #fff; font: 600 15px var(--sans); color: var(--ink); }
.tp-other-pay { display: grid; gap: 8px; padding: 12px; border: 1px solid var(--line); background: #fff; font-size: 14px; }
.tp-other-row { display: grid; grid-template-columns: 58px 1fr auto; gap: 8px; align-items: center; }
.tp-other-row span { font-size: 12px; color: var(--muted); }
.tp-other-row b { font-size: 14px; overflow-wrap: anywhere; }
.tp-other-row button, .tp-other-send { padding: 6px 10px; border: 1px solid var(--ink); background: #fff; font: 700 13px var(--sans); cursor: pointer; }
.tp-other-send { padding: 12px; background: var(--ink); color: var(--paper); font-size: 15px; }
.tp-qr { display: grid; grid-template-columns: 132px 1fr; gap: 12px; align-items: center; padding-bottom: 10px; border-bottom: 1px solid var(--line); }
.tp-qr a { display: block; width: 132px; height: 132px; padding: 8px; background: #fff; border: 1px solid var(--line); }
.tp-qr svg { display: block; width: 100%; height: 100%; }
.tp-qr p { font-size: 13px; color: var(--muted); }
.tp-qr p b { color: var(--ink); }
.tp-other-note { font-size: 13px; color: var(--muted); }
.tp-other-wait { font-weight: 600; }
.tp-other-wait.good { color: var(--green); }
.tp-other-wait.bad { color: var(--red, #b42318); }
.tp-sol-pick { display: grid; gap: 6px; margin-top: 8px; }
.tp-sol-pick button { display: flex; align-items: center; gap: 10px; padding: 10px 12px; border: 1px solid var(--ink); background: #fff; font: 700 15px var(--sans); cursor: pointer; }
.tp-sol-pick img { width: 22px; height: 22px; }
.tp-reward.has { border-color: var(--green); background: #e2efdf; }
.tp-reward b { font-weight: 800; }
.tp-reward .dots { display: flex; gap: 5px; }
.tp-reward .dots i { flex: 1; height: 6px; background: var(--line); }
.tp-reward .dots i.on { background: var(--ink); }
.tp-reward .dots i.free { background: var(--accent); }
.tp-reward a { color: var(--ink); font-weight: 700; text-underline-offset: 3px; }
.tp-ref { font-size: 14px; }
.tp-ref summary { cursor: pointer; color: var(--muted); text-decoration: underline; text-underline-offset: 3px; width: fit-content; }
.tp-ref[open] summary { color: var(--ink); margin-bottom: 8px; }
.tp-ref-form { display: grid; grid-template-columns: 1fr auto; gap: 6px; }
.tp-ref-form input { min-height: 42px; padding: 0 12px; border: 1px solid var(--line); background: #fff; font: 500 15px var(--mono, ui-monospace, monospace); }
.tp-ref-form input:focus { outline: 2px solid var(--ink); outline-offset: 0; }
.tp-ref-form button { min-height: 42px; padding: 0 16px; border: 1px solid var(--ink); background: var(--ink); color: var(--paper); font: 700 14px var(--sans); cursor: pointer; }
.tp-ref-msg { margin-top: 6px; font-size: 13px; color: var(--muted); }
.tp-ref-msg.good { color: var(--green); font-weight: 600; }
.tp-ref-msg.bad { color: var(--red, #b42318); }
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.tp-guard { display: grid; grid-template-columns: 22px 1fr; gap: 8px; font-size: 14px; background: #e2efdf; padding: 12px; }
.tp-guard b { color: var(--green); }
.tp-help { font-size: 13px; color: var(--muted); margin: 8px 0 0; }
.tp-help a { color: inherit; text-decoration: underline; }
.tp-sign { font-size: 14px; border: 1px solid var(--line); }
.tp-sign summary { cursor: pointer; padding: 12px 14px; font-weight: 700; }
.tp-sign dl { display: grid; grid-template-columns: 76px 1fr; gap: 8px 12px; padding: 0 14px 14px; margin: 0; }
.tp-sign dt { color: var(--muted); } .tp-sign dd { margin: 0; }
.tp-never { list-style: none; display: flex; flex-wrap: wrap; gap: 6px 14px; font-size: 13px; color: var(--muted); }
.tp-never li::before { content: "✗ "; color: var(--red); font-weight: 800; }
.tp-trust { font-size: 13px; color: var(--mut); }
.tp-trust a { text-underline-offset: 3px; }
.tp-side, .tp-bar, .tp-id > div { min-width: 0; }
.tp-id h1 { overflow-wrap: anywhere; }
@media (max-width: 1000px) {
  .tp-grid { grid-template-columns: minmax(0, 1fr); }
  .tp-side { position: static; order: -1; }
  /* Token page on a phone: free verdict first, then the checkout, then the rest. */
  .tp-grid:has(#free-verdict) > .tp-main { display: contents; }
  .tp-grid:has(#free-verdict) #free-verdict { order: -2; }
  .tp-tiles { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 560px) { .tp-tiles { grid-template-columns: 1fr; } .tp-verdict i { margin-left: 0; } .tp-bar { padding: 16px; } .tp-stats { gap: 14px 24px; } .tp-buy { padding: 18px; } .tp-verdict b { font-size: 15px; padding: 5px 9px; } }
</style>`;

const TG_ICON = `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" style="margin-right:8px;vertical-align:-3px"><path fill="currentColor" d="M21.9 4.3 18.7 19.4c-.2 1.1-.9 1.3-1.8.8l-4.9-3.6-2.4 2.3c-.3.3-.5.5-1 .5l.4-5 9.1-8.2c.4-.4-.1-.6-.6-.2L6.2 13.1l-4.8-1.5c-1-.3-1.1-1 .2-1.5L20.5 2.9c.9-.3 1.6.2 1.4 1.4z"/></svg>`;

const head = (title, lead, extra = "") => `<div class="wrap page-head">
    <p class="eyebrow">Token check</p>
    <h1>${title}</h1>
    <p class="lead">${lead}</p>${extra}
  </div>`;

/**
 * /token: the same trading-screen shell as the pay step that follows it
 * (dark panels on the left, the white checkout card on the right), so
 * pasting an address feels like one screen filling in, not a new page.
 */
// Well-known tokens to try, so it is clear the check is not only for memecoins.
const TRY = [
  ["USDC · Base", "base", "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913"],
  ["WETH · Base", "base", "0x4200000000000000000000000000000000000006"],
  ["JUP · Solana", "solana", "JUPyiwrYJFskUPiHa7hkeR8VUtAeFoSYbKedZNsDvCN"],
  ["CAKE · BNB Chain", "bsc", "0x0e09fabb73bd3ade0a17ecc321fd13a19e81ce82"],
];

// The public rulebook: the same four questions and the same word rules for
// every token on every chain (the checker's verify402/rules@1).
export function renderTokenRules() {
  const q = [
    ["1. Can you sell it?", "A real sell quote for $1,000 loses under 5%", "It loses 5–15%, or it still trades on its launch curve", "No sale goes through, it cannot all be sold, or $1,000 loses 15% or more"],
    ["2. Is there a hidden tax?", "0% when you buy and sell", "A tax of 1–9%", "A tax of 10% or more, or the owner can raise it"],
    ["3. Who controls it?", "Nobody can print more, freeze wallets, block sellers, pause trading or change the code", "Someone keeps a power that is limited or common for its kind of token", "The owner can print, freeze, block, take tokens back or hide what the code does"],
    ["4. Who holds it?", "The 10 biggest wallets hold under 30%, pools and burns left out", "30–50%, or the creator still holds a large share", "Over 50%, a single wallet holds a very large share, or the launch was bought up by linked wallets"],
  ];
  const cell = (t, c) => `<td style="padding:10px 12px;border-top:1px solid rgba(239,239,236,.12);vertical-align:top"><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:${c};margin-right:8px"></span>${esc(t)}</td>`;
  const rows = q.map(([h, g, c, b]) => `<tr><th scope="row" style="text-align:left;padding:10px 12px;border-top:1px solid rgba(239,239,236,.12);vertical-align:top">${esc(h)}</th>${cell(g, "#4fd17a")}${cell(c, "#ffc44d")}${cell(b, "#ff7a6b")}</tr>`).join("");
  return `${TOKEN_STYLE}${WEB_STYLE}${PAY_STYLE}${HOME_STYLE}<div class="tp"><div class="wrap">
  <nav class="tp-crumb" aria-label="Breadcrumb"><a href="/token">Token report</a><span aria-hidden="true">/</span><span>How we judge a token</span></nav>
  <header class="tp-bar th-search"><div class="th-intro">
    <h1>How we judge a token</h1>
    <p>Every token on every chain gets the same four questions and the same rules. The verdict comes from the answers, never from the chain, the name or who asks.</p>
  </div></header>
  <section class="tp-panel" aria-labelledby="r-q" style="overflow-x:auto">
    <h2 class="tp-label" id="r-q">The four questions</h2>
    <p class="tp-foot" style="margin-top:6px">Each answer is good, careful or bad. When a chain has no data for a question, the answer is <b>not checked</b>, and we say so.</p>
    <table style="width:100%;border-collapse:collapse;margin-top:12px;font-size:15px"><thead><tr><th></th><th style="text-align:left;padding:8px 12px">Good</th><th style="text-align:left;padding:8px 12px">Careful</th><th style="text-align:left;padding:8px 12px">Bad</th></tr></thead><tbody>${rows}</tbody></table>
  </section>
  <section class="tp-panel" aria-labelledby="r-w">
    <h2 class="tp-label" id="r-w">From answers to a verdict</h2>
    <ul class="tp-tiles th-checks">
      <li><span>AVOID</span><p>Any answer is bad.</p></li>
      <li><span>CAUTION</span><p>Any answer is careful or not checked, or the token is unproven: under 30 days old, under $100k in its pools, or its price moved more than 100% in a day.</p></li>
      <li><span>TRUST</span><p>All four answers are good on a proven token, or it is a known or long-established token (years of trading, deep liquidity, many holders) with no bad answer.</p></li>
    </ul>
    <p class="tp-foot">The 0–100 safety score ranks tokens within the same verdict. Market signs such as thin trading or a violent price move lower the score.</p>
  </section>
  <section class="tp-panel" aria-labelledby="r-k">
    <h2 class="tp-label" id="r-k">Keeping ourselves honest</h2>
    <p class="tp-foot" style="margin-top:6px">Every verdict is looked up again 7 and 30 days later to see what really happened to the token: did its pools empty, did the price collapse? We use those results to test and tune these rules, and we will publish them once there are enough.</p>
    <p class="tp-foot">TRUST means no major red flags were found, not that a token is safe or will go up. We never tell you to buy.</p>
    <p style="margin-top:14px"><a class="textlink" href="/token">Check a token free</a></p>
  </section>
</div></div>`;
}

export function renderTokenHome() {
  const checks = [
    ["Can you sell it", "Real sell quotes at $100, $1,000 and $5,000, and what thin liquidity costs you. Honeypots and sell tax simulated on Base and BNB."],
    ["Who controls it", "What the owner, creator or issuer can still do: print tokens, freeze wallets, change taxes, pause trading or upgrade the code. Stablecoin issuers are named, not flagged as scams."],
    ["Who holds it", "Top wallets with pools and burns taken out, the creator's share, and wallets that bought in the first blocks."],
    ["Market research", "Price moves from 5 minutes to 24 hours, volume, buyers against sellers, turnover, supply still to come and where it trades."],
    ["Creator and launch", "The creator's earlier tokens and honeypots; for new tokens, the pump.fun or four.meme curve and the first buyers."],
    ["A score you can share", "A 0–100 safety score with the verdict, a share image and a link that re-checks the token each time it is opened, for 14 days."],
  ];
  return `${TOKEN_STYLE}${WEB_STYLE}${PAY_STYLE}${HOME_STYLE}<div class="tp"><div class="wrap">
  <nav class="tp-crumb" aria-label="Breadcrumb"><span>Token report</span><span aria-hidden="true">/</span><span>Check before you trade</span></nav>
  <header class="tp-bar th-search">
    <div class="th-intro">
      <h1>Check any token before you trade it. Free.</h1>
      <p>New memecoins, stablecoins, DeFi and established tokens on ${CHAINS_COUNT} chains: ${CHAINS_SHORT} and more. Get the verdict, TRUST, CAUTION or AVOID, and a 0–100 safety score free. The full report with the reasons and market research is ${esc(WEB_REPORT_PRICE)}.</p>
    </div>
    ${formHtml()}
    <p class="th-try"><span>Try:</span>${TRY.map(([label, chain, addr]) => `<a href="/token/pay/${chain}/${addr}">${esc(label)}</a>`).join("")}</p>
  </header>
  <div class="tp-grid">
    <div class="tp-main">
      <section class="tp-panel th-ex" aria-label="Example report">
        <div class="tp-locked-head">
          <p class="tp-label">Example report</p>
          <p class="th-note">Made-up token</p>
        </div>
        ${summaryHtml(EXAMPLE_REPORT, { example: true })}
      </section>
      <section class="tp-panel tp-locked" aria-label="What the report checks">
        <div class="tp-locked-head"><p class="tp-label">What it checks</p></div>
        <ul class="tp-tiles th-checks">${checks.map(([h, t]) => `<li><span>${esc(h)}</span><p>${esc(t)}</p></li>`).join("")}</ul>
        <p class="tp-foot">It reports facts and risk signals from the chain and public data. It never tells you to buy. TRUST means no major red flags were found, not that a token is safe. <a class="textlink" href="/token/rules">How we judge a token</a></p>
      </section>
    </div>
    <aside class="tp-side">
      <div class="tp-buy">
        <p class="tp-label">Pricing</p>
        <dl class="th-price">
          <div><dt>Free</dt><dd>Verdict, 0–100 safety score and a good or bad mark for each check</dd></div>
          <div><dt>${esc(WEB_REPORT_PRICE)}</dt><dd>Full report: every reason, exit quotes, market research, holders, pools and a share image</dd></div>
        </dl>
        <ol class="tp-steps" aria-label="Steps">
          <li class="on"><span>1</span>Paste a token address</li>
          <li><span>2</span>See the verdict and score, free</li>
          <li><span>3</span>Unlock the reasons for ${esc(WEB_REPORT_PRICE)} if you want them</li>
        </ol>
        <button class="tp-pay" type="submit" form="top-form">Check a token free</button>
        <p class="tp-guard"><b>✓</b>You only pay if the report is ready. If the check fails, nothing leaves your wallet.</p>
        <p class="tp-help">Paid but no report? Email <a href="mailto:a32116150@gmail.com?subject=verify402%20report%20payment">a32116150@gmail.com</a> with your transaction ID and we will unlock it for you.</p>
        <ul class="tp-never">
          <li>No seed phrase, ever</li>
          <li>No token approvals</li>
          <li>No account, no email</li>
        </ul>
      </div>
      <p class="tp-trust">Tokens on ${CHAINS_COUNT} chains. Pay in USDC on Solana (Phantom, Solflare, Backpack) or Base (MetaMask, Coinbase Wallet, Rabby). Paid with <a href="https://www.x402.org" rel="noopener">x402</a> · <a href="https://github.com/a32116150-ctrl/verify402" rel="noopener">open code</a>.</p>
    </aside>
  </div>
  </div></div>`;
}

const HOME_STYLE = `<style>
.th-search { display: grid; grid-template-columns: minmax(0, 1fr); gap: 18px; padding: 24px; }
.th-intro h1 { font: 800 clamp(26px, 2.6vw, 36px)/1.05 var(--display); letter-spacing: -.03em; color: var(--paper); margin: 0; }
.th-intro p { margin-top: 8px; font-size: 15px; color: var(--mut); }
.th-search .tk-form { margin-top: 0; max-width: none; }
.th-search .tk-form .btn { min-width: 210px; background: var(--accent); border-color: var(--accent); color: var(--accent-ink); font-weight: 800; }
.th-search .tk-form .btn:hover { filter: brightness(.95); }
.th-search .tk-hint { margin-top: -6px; font-size: 13px; color: var(--mut); }
.th-note { font-size: 13px; color: var(--mut); }
.th-price { display: grid; gap: 0; margin: 0; border-top: 1px solid var(--line); }
.th-price div { display: grid; grid-template-columns: 64px 1fr; gap: 12px; padding: 12px 0; border-bottom: 1px solid var(--line); }
.th-price dt { font: 800 22px/1 var(--display); letter-spacing: -.02em; }
.th-price div:first-child dt { color: var(--green); }
.th-price dd { margin: 0; font-size: 14px; color: var(--ink-2); }
.th-try { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: -4px; font-size: 13px; color: var(--mut); }
.th-try span { margin-right: 4px; }
.th-try a { color: var(--paper); text-decoration: none; border: 1px solid var(--edge); padding: 5px 10px; font-weight: 600; }
.th-try a:hover { border-color: var(--accent); color: var(--accent); }
.th-ex { padding: 18px; }
.th-ex .tk-sum { margin-top: 14px; border: 1px solid var(--edge); background: rgba(255,122,107,.07); border-left: 3px solid #ff7a6b; padding: 22px; }
.th-ex .tk-sum .word { color: #ff7a6b; font-size: clamp(34px, 4vw, 52px); }
.th-ex .tk-sum .word .dot { background: #ff7a6b; width: 18px; height: 18px; }
.th-ex .tk-sum > p { color: var(--paper); font-size: 18px; }
.th-ex .tk-lines { border-top-color: var(--edge); }
.th-ex .tk-lines li { border-bottom-color: var(--edge); color: var(--paper); font-size: 16px; padding: 10px 0; }
.th-ex .tk-lines .m-unknown { color: var(--mut); border-color: var(--edge); }
.th-ex .tk-sum .when { color: var(--mut); font-size: 13px; }
.th-checks li { align-content: start; }
.th-checks li p { font-size: 14px; line-height: 1.5; color: var(--mut); }
@media (max-width: 1000px) { .tp-side .tp-pay[form] { display: none; } }
</style>`;

const SEV_TEXT = { critical: "Danger", high: "Warning", medium: "Caution", low: "Note", info: "Info", good: "Good" };

export function renderTokenResult(r, { full = false, web = false, input = "", addressHint = true } = {}) {
  if (!r?.ok) {
    const got = String(input ?? "").slice(0, 200);
    const seen = got && addressHint ?`<p class="small" style="margin-top:14px;color:rgba(239,239,236,.7)">We received: <span class="mono" style="overflow-wrap:anywhere">${esc(got)}</span> (${got.length} characters). A Solana address is 32 to 44 letters and digits; an EVM address is 0x followed by 40.</p>` : "";
    return `${TOKEN_STYLE}${head("We could not check that token.", esc(r?.error ?? "Unknown error."), seen + formHtml(got))}`;
  }
  const t = r.token ?? {};
  const m = r.market ?? {};
  const name = `${esc(t.name ?? "Unknown token")}${t.symbol ? ` <span style="opacity:.6">$${esc(t.symbol)}</span>` : ""}`;
  const warnings = r.findings.filter((f) => !["good", "info", "low"].includes(f.severity));
  const findings = full ? r.findings : [...warnings.slice(0, 3), ...r.findings.filter((f) => f.severity === "good")].slice(0, 3);
  const hidden = r.findings.length - findings.length;
  const links = [
    `<a class="textlink" href="${esc(m.dexUrl)}" rel="noopener nofollow">Chart</a>`,
    `<a class="textlink" href="${EXPLORER[r.chain](r.address)}" rel="noopener nofollow">Explorer</a>`,
    ...Object.entries(t.socials ?? {}).filter(([k, u]) => /^https:\/\//.test(u) && ["twitter", "telegram", "website", "discord"].includes(k)).map(([k, u]) => `<a class="textlink" href="${esc(u)}" rel="noopener nofollow ugc">${esc(k[0].toUpperCase() + k.slice(1))}</a>`),
  ].join(" · ");

  const fact = (v, l) => `<div><b>${esc(v)}</b><span>${esc(l)}</span></div>`;
  const sellRows = (r.sell ?? []).map((s) => `<tr><td class="mono">$${s.usd.toLocaleString("en-US")}</td><td class="mono">${s.ok ? `$${s.receiveUsd.toLocaleString("en-US", { maximumFractionDigits: 2 })}` : "no route"}</td><td class="mono ${s.ok ? (s.lossPct >= 15 ? "sev-critical" : s.lossPct >= 5 ? "sev-medium" : "") : "sev-critical"}" style="background:none">${s.ok ? `${s.lossPct.toFixed(1)}%` : "—"}</td></tr>`).join("");
  const holderRows = (r.holders?.top ?? []).slice(0, 10).map((h) => `<tr><td><a class="tk-addr textlink" href="${EXPLORER[r.chain](h.address)}" rel="noopener nofollow">${esc(short(h.address))}</a>${r.dev?.address === h.address ? ' <span class="tk-tag">creator</span>' : ""}</td><td class="mono">${h.pct == null ? "?" : `${h.pct.toFixed(2)}%`}</td><td class="tk-tag">${esc(h.label ?? "wallet")}</td></tr>`).join("");
  const early = r.launch?.early;
  const curve = r.launch?.curve;

  const detail = full ? `
  <section class="tight"><div class="wrap tk-grid2">
    <div>
      <h2>If you sell</h2>
      <p class="small muted" style="margin:10px 0 14px">Real quotes right now from ${r.chain === "solana" ? "Jupiter" : "KyberSwap"}, before gas. Loss = what thin liquidity costs you.</p>
      ${sellRows ? `<div class="table-wrap"><table class="table"><thead><tr><th>You sell</th><th>You get</th><th>Loss</th></tr></thead><tbody>${sellRows}</tbody></table></div>` : `<p class="muted">No sell quote this time${curve && !curve.complete ? ": it still trades on its launch curve" : ""}.</p>`}
      <h2 style="margin-top:36px">Creator</h2>
      ${r.dev ? `<dl class="kv" style="margin-top:14px"><dt>Wallet</dt><dd><a class="textlink" href="${EXPLORER[r.chain](r.dev.address)}" rel="noopener nofollow">${esc(short(r.dev.address))}</a></dd><dt>Holds now</dt><dd>${r.dev.holdingPct == null ? "unknown" : `${r.dev.holdingPct.toFixed(2)}%`}</dd>${r.dev.tokensLaunched != null ? `<dt>Tokens launched</dt><dd>${esc(r.dev.tokensLaunched)}</dd>` : ""}</dl>` : `<p class="muted" style="margin-top:12px">Creator not identified.</p>`}
      <h2 style="margin-top:36px">Launch</h2>
      <dl class="kv" style="margin-top:14px">
        <dt>Age</dt><dd>${esc(ago(t.ageMinutes))}</dd>
        ${t.launchpad ? `<dt>Launchpad</dt><dd>${esc(t.launchpad)}</dd>` : ""}
        ${curve ? `<dt>Launch curve</dt><dd>${curve.complete ? "finished (graduated)" : `in progress${curve.progressPct != null ? `, ${curve.progressPct.toFixed(1)}% filled` : ""}`}</dd>` : ""}
        ${early?.status === "ok" ? `<dt>First 2 blocks</dt><dd>${esc(early.wallets)} wallets bought ${early.pctOfSupply == null ? "?" : `${early.pctOfSupply.toFixed(1)}%`} of supply</dd>` : early?.reason ? `<dt>First blocks</dt><dd>not checked: ${esc(early.reason)}</dd>` : ""}
      </dl>
    </div>
    <div>
      <h2>Top holders</h2>
      <p class="small muted" style="margin:10px 0 14px">Pools, launch curves and burns are labelled and left out of the top-10 share.</p>
      ${holderRows ? `<div class="table-wrap"><table class="table"><thead><tr><th>Wallet</th><th>Share</th><th>Type</th></tr></thead><tbody>${holderRows}</tbody></table></div>` : `<p class="muted">Holder list not available this time.</p>`}
    </div>
  </div></section>` : `
  <section class="tight"><div class="wrap">
    <div class="tk-lock">
      <h3 style="font:700 20px/1.2 var(--display)">${hidden > 0 ? `${hidden} more finding${hidden === 1 ? "" : "s"}, ` : ""}sell losses, top holders, creator and launch buyers are in the full report.</h3>
      <p class="small muted">Pro: unlimited full reports and alerts, $${PRO_PRICE_USDC.toFixed(2)} for ${PRO_DAYS} days, in the Telegram bot.</p>
      <a class="btn sm" href="${esc(botLink("pro"))}" rel="noopener">${TG_ICON}Get Pro in Telegram</a>
    </div>
  </div></section>`;

  return `${TOKEN_STYLE}${web ? WEB_STYLE : ""}${head(name,
    `${esc(CHAIN_NAME[r.chain])} · <span class="mono" style="font-size:.8em">${esc(short(r.address))}</span> · checked ${esc(r.checkedAt.slice(11, 16))} UTC`,
    `<p class="small" style="margin-top:18px">${links}</p>`)}
  <section class="tight" style="padding-bottom:0"><div class="wrap">
    ${web
      ? `<div class="tk-share"><span>Your paid report · this link works for 14 days and re-checks the token each time you open it: save it or share it.</span><a class="btn sm" href="#another">Check another token</a></div>`
      : `<div class="tk-share"><span>Report from the verify402 Telegram bot · ${full ? "Pro" : "Free"} · checked ${esc(r.checkedAt.slice(0, 16).replace("T", " "))} UTC. Prices move: re-check before you trade.</span><a class="btn sm" href="${esc(botLink(r.chain, r.address))}" rel="noopener">${TG_ICON}Re-check in Telegram</a></div>`}
  </div></section>
  <section class="tight"><div class="wrap">
    ${web ? summaryHtml(r) : `<div class="tk-verdict lv-${esc(r.verdict.level)}">
      <span class="lvl"><span class="dot" aria-hidden="true"></span>${esc(LEVEL_LABEL[r.verdict.level])}</span>
      <p>${esc(r.verdict.headline)}</p>
    </div>`}
    <div class="tk-facts">
      ${fact(price(m.priceUsd), "Price")}${fact(money(m.mcapUsd), "Market cap")}${fact(money(m.liquidityUsd), "Liquidity")}
      ${fact(money(m.volume24hUsd), "Volume 24h")}${fact(m.holderCount ? Number(m.holderCount).toLocaleString("en-US") : "?", "Holders")}${fact(ago(t.ageMinutes), "Age")}
    </div>
    <div class="sec-head" style="margin-top:40px"><h2>${web ? "Every detail we found." : full ? "Everything we found." : warnings.length ? "Top warnings." : "What we found."}</h2></div>
    <ul class="tk-find">
      ${findings.length ? findings.map((f) => `<li><span class="sev sev-${esc(f.severity)}">${esc(SEV_TEXT[f.severity] ?? f.severity)}</span><div><h3>${esc(f.title)}</h3><p>${esc(f.detail)}</p></div></li>`).join("") : `<li><span class="sev sev-good">Good</span><div><h3>No warnings</h3><p>Nothing above "note" level was found.</p></div></li>`}
    </ul>
  </div></section>
  ${detail}
  <section class="soft"><div class="wrap">
    <p class="small"><b>Sources:</b> ${esc(r.sources.join(", "))}.${r.notChecked?.length ? ` <b>Not checked this time:</b> ${esc(r.notChecked.join("; "))}.` : ""}</p>
    <p class="small muted" style="margin-top:10px">${esc(r.disclaimer)}</p>
    <h2 id="another" style="margin-top:40px;font-size:clamp(24px,2.4vw,32px)">Check another token</h2>
    <p class="small muted" style="margin-top:8px">${web ? `Paste an address: the full report here for ${esc(WEB_REPORT_PRICE)}, or a free check in Telegram.` : "Checks run in the Telegram bot: paste an address here and it opens with the token loaded."}</p>
    ${formHtml("", "", { light: true })}
  </div></section>`;
}

/** "+4.2% 5m" in green or red; empty when unknown. */
function chg(n, span = "5m") {
  if (n == null || !Number.isFinite(Number(n))) return "";
  const v = Number(n);
  return `<span class="${v > 0 ? "chg up" : v < 0 ? "chg down" : "chg"}">${v > 0 ? "+" : ""}${esc(v.toFixed(1))}% ${span}</span>`;
}
const CHECKOUT_STYLE = `<style>
.co { display: grid; grid-template-columns: minmax(0, 5fr) minmax(0, 7fr); border: 1px solid var(--line-strong); background: #fff; margin-top: 8px; }
.co-sum { padding: clamp(22px, 3vw, 36px); background: var(--soft); border-right: 1px solid var(--line); display: grid; gap: 18px; align-content: start; }
.co-pay { padding: clamp(22px, 3vw, 36px); display: grid; gap: 22px; align-content: start; }
.co-kicker { font: 700 11px/1 var(--sans); letter-spacing: .09em; text-transform: uppercase; color: var(--muted); }
.co-plan { font: 800 26px/1.1 var(--display); letter-spacing: -.02em; }
.co-list { list-style: none; display: grid; gap: 9px; font-size: 15px; }
.co-list li { display: grid; grid-template-columns: 18px 1fr; gap: 8px; }
.co-list li::before { content: "✓"; color: var(--green); font-weight: 700; }
.co-total { display: flex; justify-content: space-between; align-items: baseline; border-top: 1px solid var(--line); padding-top: 16px; }
.co-total b { font: 800 30px/1 var(--display); }
.co-steps { list-style: none; counter-reset: st; display: grid; gap: 14px; font-size: 15px; }
.co-steps li { counter-increment: st; display: grid; grid-template-columns: 28px 1fr; gap: 12px; align-items: start; }
.co-steps li::before { content: counter(st); width: 28px; height: 28px; display: grid; place-items: center; border: 1px solid var(--line-strong); font: 700 13px var(--sans); }
.co-fine { font-size: 13px; color: var(--muted); line-height: 1.5; }
.co-row { display: grid; grid-template-columns: 172px 1fr; gap: 24px; align-items: center; }
.co-qr { width: 172px; height: 172px; padding: 8px; border: 1px solid var(--line); background: #fff; }
.co-qr svg { width: 100%; height: 100%; display: block; }
.co-btn { display: flex; align-items: center; justify-content: center; gap: 10px; min-height: 54px; background: var(--ink); color: var(--paper); font: 700 16px var(--sans); text-decoration: none; border: 0; cursor: pointer; width: 100%; }
.co-btn:hover { background: #000; }
.co-btn[disabled] { opacity: .6; cursor: wait; }
.co-field { display: grid; gap: 6px; }
.co-field span { font-size: 12px; color: var(--muted); font-weight: 600; letter-spacing: .02em; }
.co-val { display: flex; border: 1px solid var(--line); background: var(--soft); }
.co-val code { flex: 1; padding: 11px 12px; font: 500 13.5px var(--mono); overflow-wrap: anywhere; }
.co-val button { border: 0; border-left: 1px solid var(--line); background: #fff; padding: 0 14px; font: 600 13px var(--sans); cursor: pointer; }
.co-val button:hover { background: var(--soft); }
.co-status { display: flex; align-items: center; gap: 12px; padding: 14px 16px; border: 1px solid var(--line); font-weight: 600; }
.co-status .sp { width: 14px; height: 14px; border: 2px solid var(--line-strong); border-top-color: var(--ink); border-radius: 50%; animation: cospin 1s linear infinite; flex: none; }
.co-status.ok { background: var(--green-soft); border-color: var(--green); color: var(--green); }
.co-status.ok .sp { animation: none; border-color: var(--green); background: var(--green); }
.co-status.bad { background: var(--amber-soft); color: var(--amber); }
.co-status.bad .sp { animation: none; }
@keyframes cospin { to { transform: rotate(360deg); } }
.co-trust { display: grid; gap: 8px; padding: 14px 16px; border-left: 3px solid var(--green); background: var(--green-soft); font-size: 14px; }
.co-trust b { font-weight: 700; }
.co details summary { cursor: pointer; font-weight: 600; font-size: 15px; }
.co details[open] summary { margin-bottom: 14px; }
.co-meta { display: flex; flex-wrap: wrap; gap: 6px 18px; font-size: 12.5px; color: var(--muted); }
.co-meta code { font-family: var(--mono); }
@media (max-width: 820px) {
  .co { grid-template-columns: 1fr; }
  .co-sum { border-right: 0; border-bottom: 1px solid var(--line); }
  .co-row { grid-template-columns: 1fr; justify-items: center; text-align: center; }
}
</style>`;

const short6 = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-6)}` : "");

function orderSummary(priceText) {
  return `<aside class="co-sum">
      <span class="co-kicker">Order summary</span>
      <div><div class="co-plan">verify402 Pro</div><p class="small muted" style="margin-top:6px">${PRO_DAYS}-day pass · token checks</p></div>
      <ul class="co-list">
        <li>Unlimited checks on ${CHAINS_COUNT} chains</li>
        <li>Full reports: sell losses, holders, creator record, launch buyers</li>
        <li>Telegram alerts on up to 20 watched tokens</li>
        <li>Tied to your Telegram account in @${esc(BOT_USERNAME)}</li>
      </ul>
      <div class="co-total"><span>Total</span><b>${priceText}</b></div>
      <p class="co-fine">One-time payment in USDC on Solana. No account, no card, no subscription: it does not renew by itself. Paying again adds ${PRO_DAYS} days.</p>
    </aside>`;
}

export function renderTokenPro() {
  return `${TOKEN_STYLE}${CHECKOUT_STYLE}${head("verify402 Pro.",
    `Unlimited memecoin checks, full reports and alerts. $${PRO_PRICE_USDC.toFixed(2)} for ${PRO_DAYS} days, paid once in USDC.`)}
  <section class="tight"><div class="wrap">
    <div class="co">
      ${orderSummary(`$${PRO_PRICE_USDC.toFixed(2)}`)}
      <div class="co-pay">
        <span class="co-kicker">How to get Pro</span>
        <ol class="co-steps">
          <li><span><b>Open @${esc(BOT_USERNAME)}</b> in Telegram. Pro is tied to your Telegram account, so there is no password or key to lose.</span></li>
          <li><span><b>Tap Upgrade to Pro.</b> The bot opens a secure checkout page here on ${esc(SITE_HOST)}.</span></li>
          <li><span><b>Pay $${PRO_PRICE_USDC.toFixed(2)} in USDC</b> from any Solana wallet or exchange. Pro switches on automatically and the bot sends you a receipt.</span></li>
        </ol>
        <a class="co-btn" href="${esc(botLink("pro"))}" rel="noopener">${TG_ICON}Get Pro in Telegram</a>
        <div class="co-trust"><span><b>Paid directly to verify402's wallet</b> on Solana, the same address published on <a class="textlink" href="/donate">our donate page</a>. We never ask for your seed phrase, never ask you to connect or sign anything else, and never message you first.</span></div>
      </div>
    </div>
  </div></section>`;
}

/** The hosted payment page for one invoice (from the web or from Telegram). */
export function renderInvoicePage(inv) {
  const telegram = true;
  const paid = inv.status === "paid";
  const expired = inv.status === "expired";
  return `${TOKEN_STYLE}${CHECKOUT_STYLE}${head(paid ? "Payment received." : "Complete your payment.",
    paid ? (telegram ? "Pro is active on your Telegram account. Go back to the bot and paste any token." : "Pro is active in this browser.")
      : `Payment request <span class="mono" style="font-size:.85em">${esc(inv.id)}</span> · $${inv.priceUsdc.toFixed(2)} USDC on Solana`)}
  <section class="tight"><div class="wrap">
    <div class="co">
      ${orderSummary(`$${inv.priceUsdc.toFixed(2)}`)}
      <div class="co-pay">
        <div class="co-status${paid ? " ok" : expired ? " bad" : ""}" id="co-status" role="status" aria-live="polite"><span class="sp"></span><span id="co-status-t">${paid ? "Paid. Pro is active." : expired ? "This payment request has expired. Create a new one." : "Waiting for your payment. This page updates by itself."}</span></div>
        <div id="co-paybox"${paid || expired ? " hidden" : ""}>
          <div class="co-row">
            <div class="co-qr" id="co-qr" aria-label="Solana Pay QR code"></div>
            <div style="display:grid;gap:12px;width:100%">
              <a class="co-btn" href="${esc(inv.solanaPayUrl)}">Pay $${inv.priceUsdc.toFixed(2)} with a Solana wallet</a>
              <p class="co-fine">On your phone, tap the button to open Phantom, Solflare or Backpack with everything filled in. On a computer, scan the code with your wallet app.</p>
            </div>
          </div>
          <details style="margin-top:22px">
            <summary>Paying from an exchange or typing it in by hand?</summary>
            <div style="display:grid;gap:14px">
              <div class="co-field"><span>Network</span><div class="co-val"><code>Solana (SPL), token USDC</code></div></div>
              <div class="co-field"><span>Send to</span><div class="co-val"><code id="co-to">${esc(inv.payTo)}</code><button type="button" data-copy="${esc(inv.payTo)}">Copy</button></div></div>
              <div class="co-field"><span>Exact amount (USDC)</span><div class="co-val"><code>${inv.amountUsdc.toFixed(6)}</code><button type="button" data-copy="${inv.amountUsdc.toFixed(6)}">Copy</button></div></div>
              <p class="co-fine">Without the wallet button there is no reference attached, so we match your payment by this exact amount: the last digits are unique to your request. Send it in a single transfer. Some exchanges round amounts; if yours does, use a wallet instead.</p>
            </div>
          </details>
        </div>
        <div class="co-trust"><span><b>Check before you pay:</b> the recipient is <span class="mono">${esc(short6(inv.payTo))}</span>, verify402's wallet, the same one published on <a class="textlink" href="/donate">vex402.online/donate</a>. If a page or message shows any other address, do not pay it.</span></div>
        <div id="co-done" hidden></div>
        <div class="co-meta"><span>Request <code>${esc(inv.id)}</code></span><span>Valid until ${esc(inv.expiresAt.slice(0, 16).replace("T", " "))} UTC</span><span>Questions: <a class="textlink" href="${esc(botLink())}">@${esc(BOT_USERNAME)}</a></span></div>
      </div>
    </div>
  </div></section>
  <script src="/assets/qrcode.js"></script>
  <script>
  (function () {
    var url = ${JSON.stringify(inv.solanaPayUrl)}, id = ${JSON.stringify(inv.id)}, tg = ${telegram ? "true" : "false"};
    try { var q = qrcode(0, "M"); q.addData(url); q.make(); document.getElementById("co-qr").innerHTML = q.createSvgTag({ scalable: true, margin: 0 }); } catch (e) {}
    document.querySelectorAll("[data-copy]").forEach(function (b) {
      b.addEventListener("click", function () { navigator.clipboard.writeText(b.getAttribute("data-copy")).then(function () { b.textContent = "Copied"; setTimeout(function () { b.textContent = "Copy"; }, 1500); }); });
    });
    if (${paid || expired ? "true" : "false"}) return;
    var st = document.getElementById("co-status"), t = document.getElementById("co-status-t"), tries = 0;
    (function poll() {
      fetch("/token/pro/invoice/" + id, { cache: "no-store" }).then(function (r) { return r.json(); }).then(function (s) {
        if (s.status === "paid") {
          st.className = "co-status ok"; t.textContent = "Payment confirmed. Pro is active.";
          document.getElementById("co-paybox").hidden = true;
          var d = document.getElementById("co-done"); d.hidden = false;
          d.innerHTML = '<p class="lead">Pro is on for your Telegram account and the bot has sent you a receipt. You can close this page.</p><a class="co-btn" href="' + ${JSON.stringify(botLink())} + '" style="margin-top:14px">Back to the bot</a>';
          return;
        }
        if (s.status === "expired") { st.className = "co-status bad"; t.textContent = "This payment request has expired."; return; }
        if (++tries < 500) setTimeout(poll, 8000);
      }).catch(function () { setTimeout(poll, 15000); });
    })();
  })();
  </script>`;
}
