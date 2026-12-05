// Web pages for the token check: /token (form), /token/:chain/:address
// (result), /token/pro (upgrade). Server-rendered; the only script is the
// form's "checking…" state and the Pro page's payment poll + QR.

import { LEVEL_LABEL, CHAIN_NAME, FREE_DAILY, PRO_PRICE_USDC, PRO_DAYS, money, price, ago, botLink, BOT_USERNAME } from "./tokencheck.mjs";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (a) => (a && a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a ?? "");
const EXPLORER = {
  solana: (a) => `https://solscan.io/account/${a}`,
  base: (a) => `https://basescan.org/address/${a}`,
  bsc: (a) => `https://bscscan.com/address/${a}`,
};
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

function formHtml(value = "", chain = "", { light = false } = {}) {
  const opt = (v, t) => `<option value="${v}"${chain === v ? " selected" : ""}>${t}</option>`;
  return `<form class="tk-form${light ? " light" : ""}" id="top-form" action="/token/check" method="get">
      <label class="sr-only" for="tk-q">Token address or link</label>
      <input id="tk-q" type="text" name="q" value="${esc(value)}" placeholder="Paste a token address or a Dexscreener / pump.fun link" autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" inputmode="text" required>
      <label class="sr-only" for="tk-c">Chain</label>
      <select id="tk-c" name="chain">${opt("", "Auto")}${opt("solana", "Solana")}${opt("base", "Base")}${opt("bsc", "BNB Chain")}</select>
      <button class="btn" type="submit">Get the report · ${esc(WEB_REPORT_PRICE)}</button>
    </form>
    <p class="tk-hint"${light ? ' style="color:var(--muted)"' : ""}>${esc(WEB_REPORT_PRICE)} in USDC from your wallet, no account. Tokens on Solana, Base and BNB Chain.</p>`;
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
    ? "No major red flags found. That is not a guarantee: tokens can still lose value."
    : r.verdict?.headline ?? "";
  const lines = [];

  // 1. Can you sell it?
  const sell = r.sell ?? [];
  const s100 = sell.find((x) => x.usd === 100 && x.ok);
  const s1k = sell.find((x) => x.usd === 1000 && x.ok);
  const onCurve = r.launch?.curve && !r.launch.curve.complete;
  if (has("honeypot")) lines.push({ state: "bad", text: "You probably can't sell it: a test sale failed" });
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
  if (powers.length) {
    const list = powers.length > 3 ? `${powers.slice(0, 3).join(", ")} and more` : powers.join(", ").replace(/, ([^,]*)$/, " and $1");
    lines.push({ state: "bad", text: `The owner can still ${list}` });
  } else if (r.evm || r.permissions) {
    lines.push({ state: "ok", text: "No owner controls found that could hurt you" });
  } else {
    lines.push({ state: "unknown", text: "Owner controls were not checked this time" });
  }

  // 4. Who holds it
  const top10 = r.holders?.top10WalletPct;
  const dev = r.dev?.holdingPct;
  const devText = dev != null && dev >= 5 ? `; the creator holds ${pctText(dev)}` : "";
  if (top10 == null) lines.push({ state: "unknown", text: "Holder list was not available this time" });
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
.pay-head h1 { font-size: clamp(36px, 5vw, 64px); }
.pay-head.has-chart { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.15fr); gap: clamp(24px, 4vw, 56px); align-items: center; max-width: none; }
.pay-head.has-chart h1 { font-size: clamp(34px, 4.2vw, 56px); }
.pay-chart { margin: 0; border: 1px solid rgba(239,239,236,.16); background: rgba(239,239,236,.03); color: var(--paper); }
.pc-top { display: flex; justify-content: space-between; align-items: flex-start; gap: 16px; padding: 18px 20px 6px; flex-wrap: wrap; }
.pc-name { display: flex; align-items: center; gap: 8px; font-size: 14px; color: rgba(239,239,236,.65); }
.pc-name img { border-radius: 50%; }
.pc-price { display: inline-block; margin-top: 6px; font: 800 clamp(28px, 3vw, 38px)/1 var(--display); letter-spacing: -.02em; transition: color .5s; }
.pc-price.up { color: #4fd17a; } .pc-price.down { color: #ff7a6b; }
.pc-chg { margin-left: 10px; font-weight: 700; font-size: 15px; }
.pc-chg.up { color: #4fd17a; } .pc-chg.down { color: #ff7a6b; }
.pc-ranges { display: flex; border: 1px solid rgba(239,239,236,.2); }
.pc-ranges button { background: none; border: 0; color: rgba(239,239,236,.7); font: 700 13px var(--sans); padding: 8px 12px; cursor: pointer; }
.pc-ranges button + button { border-left: 1px solid rgba(239,239,236,.2); }
.pc-ranges button[aria-pressed="true"] { background: var(--accent); color: var(--accent-ink); }
.pc-plot { position: relative; height: clamp(260px, 26vw, 340px); padding: 0 4px; }
.pc-plot svg { display: block; width: 100%; height: 100%; }
.pc-wait { position: absolute; inset: 0; display: grid; place-items: center; font-size: 14px; color: rgba(239,239,236,.5); }
.pay-chart figcaption { display: flex; justify-content: space-between; align-items: center; gap: 12px; padding: 10px 20px 14px; font-size: 12px; color: rgba(239,239,236,.6); font-variant-numeric: tabular-nums; }
.pc-live { display: inline-flex; align-items: center; gap: 8px; }
.pc-hover { font-family: var(--mono); }
@media (max-width: 900px) { .pay-head.has-chart { grid-template-columns: 1fr; } }
.pay-steps { list-style: none; display: flex; flex-wrap: wrap; gap: 10px 28px; margin-top: 28px; font-size: 15px; color: rgba(239,239,236,.55); }
.pay-steps li { display: inline-flex; align-items: center; gap: 10px; }
.pay-steps li span { width: 28px; height: 28px; border-radius: 50%; display: grid; place-items: center; border: 1px solid rgba(239,239,236,.35); font: 700 13px var(--sans); }
.pay-steps li.on { color: var(--paper); font-weight: 600; }
.pay-steps li.on span { background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
.pay-steps li.done span { background: rgba(239,239,236,.15); color: var(--paper); }
.pay-grid { display: grid; grid-template-columns: minmax(0, 1.15fr) minmax(0, 1fr); gap: clamp(24px, 4vw, 56px); align-items: start; }
.pay-grid .tk-pay-box { max-width: none; }
.pay-token { display: flex; gap: 16px; align-items: center; }
.pay-token img, .pay-ico { width: 56px; height: 56px; border-radius: 50%; flex: none; object-fit: cover; background: var(--soft); border: 1px solid var(--line); }
.pay-ico { display: grid; place-items: center; font: 800 18px var(--display); }
.pay-token b { font: 800 24px/1.15 var(--display); letter-spacing: -.02em; }
.pay-addr { display: block; margin-top: 4px; font-size: 14px; color: var(--muted); overflow-wrap: anywhere; }
.pay-facts { margin-top: 0; }
.pay-facts b { transition: background-color .6s, color .6s; padding: 0 3px; margin-left: -3px; }
.pay-facts b.up { background: #dff3e4; color: #17733a; }
.pay-facts b.down { background: #f8dcd8; color: #a3261a; }
.pay-facts em { font-style: normal; }
.chg { font-weight: 700; margin-left: 4px; }
.chg.up { color: #17733a; } .chg.down { color: #a3261a; }
.live-line { display: flex; align-items: center; gap: 8px; margin-top: -6px; font-size: 13px; color: var(--muted); }
.live-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: #1fa34a; animation: live 2s infinite; }
.live-line.stale .live-dot { background: #b0b0aa; animation: none; }
@keyframes live { 0% { box-shadow: 0 0 0 0 rgba(31,163,74,.5); } 70%, 100% { box-shadow: 0 0 0 7px rgba(31,163,74,0); } }
@media (prefers-reduced-motion: reduce) { .live-dot { animation: none; } }
.pay-cta { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 14px; }
.tk-pay-box .price small { display: block; margin-top: 6px; font: 600 14px var(--sans); letter-spacing: 0; color: var(--muted); }
.pay-sign { border: 1px solid var(--line); padding: 16px 18px; background: var(--soft); }
.pay-sign .kv { margin-top: 10px; font-size: 14px; }
.pay-sign .kv dd { font-family: var(--sans); font-size: 15px; }
.pay-sign .kv dd .mono, .pay-sign .kv dd.mono { font-family: var(--mono); }
.pay-never { background: var(--ink); color: var(--paper); padding: clamp(20px, 3vw, 30px); }
.pay-never h2 { font-size: clamp(22px, 2.2vw, 28px); color: var(--paper); }
.pay-never ul { list-style: none; display: grid; gap: 10px; margin: 16px 0 14px; font-size: 16px; }
.pay-never li { display: grid; grid-template-columns: 24px 1fr; gap: 10px; }
.pay-never li::before { content: "✗"; color: #ff8a7a; font-weight: 800; }
.pay-never .small { color: rgba(239,239,236,.7); }
.pay-trust { margin-top: 30px; border-top: 1px solid var(--line); padding-top: 18px; font-size: 15px; }
.pay-trust ul { padding-left: 18px; display: grid; gap: 8px; margin-top: 10px; }
@media (max-width: 900px) { .pay-grid { grid-template-columns: 1fr; } }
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
 * The pay step: one USDC payment from the visitor's own wallet, then the report.
 * Everything a careful buyer wants to see before signing is on the page: which
 * token (free preview), the three steps, exactly what the wallet will ask them
 * to sign, and what we never ask for.
 */
export function renderTokenPay(chain, address, { preview = null, payTo = "", networkName = "Base", explorer = "https://basescan.org" } = {}) {
  const p = preview;
  const sym = p?.symbol ? `$${p.symbol}` : null;
  const title = sym ? `Check ${esc(sym)} before you trade it.` : "Check this token before you trade it.";
  const tokenCard = p
    ? `<div class="pay-token">
        ${p.icon ? `<img src="${esc(p.icon)}" alt="" width="56" height="56" loading="eager" referrerpolicy="no-referrer">` : `<span class="pay-ico" aria-hidden="true">${esc((p.symbol ?? "?").slice(0, 2))}</span>`}
        <div><b>${esc(p.name ?? "Unknown token")}</b> <span class="muted">${esc(sym ?? "")}</span>
          <span class="pay-addr">${esc(CHAIN_NAME[chain] ?? chain)} · <span class="mono">${esc(short(address))}</span></span></div>
      </div>
      <div class="tk-facts pay-facts" id="live-facts">
        <div><b data-live="price">${esc(price(p.priceUsd))}</b><span>Price now <em data-live="change5m">${chg(p.change5m)}</em></span></div>
        <div><b data-live="liquidity">${esc(money(p.liquidityUsd))}</b><span>Liquidity</span></div>
        <div><b data-live="mcap">${esc(money(p.mcapUsd))}</b><span>Market cap <em data-live="change1h">${chg(p.change1h, "1h")}</em></span></div>
      </div>
      <p class="live-line" id="live-line"><span class="live-dot" aria-hidden="true"></span><span data-live="status">Live price · refreshes every 5 seconds</span></p>
      <p class="small muted">Is this the token you meant? If not, <a class="textlink" href="/token">go back and paste the right address</a>. Nothing has been charged.</p>`
    : `<div class="pay-token"><span class="pay-ico" aria-hidden="true">?</span>
        <div><b>${esc(CHAIN_NAME[chain] ?? chain)} token</b><span class="pay-addr mono">${esc(address)}</span></div></div>
      <p class="small muted">We found no market data for this token yet (very new, or not trading). You can still check it: the report says what could be read and what could not.</p>`;
  // Our own live chart: candles drawn by /assets/token-pay.js from
  // /token/candles, the last candle moved by the 5-second live price.
  const chart = p?.pair
    ? `<figure class="pay-chart" id="pay-chart" data-pool="${esc(p.pair)}">
        <div class="pc-top">
          <div>
            <span class="pc-name">${p.icon ? `<img src="${esc(p.icon)}" alt="" width="22" height="22" referrerpolicy="no-referrer">` : ""}${esc(sym ?? "Token")} / USD</span>
            <b class="pc-price" data-chart="price">${esc(price(p.priceUsd))}</b>
            <span class="pc-chg" data-chart="change"></span>
          </div>
          <div class="pc-ranges" role="group" aria-label="Chart range">
            <button type="button" data-range="1h" aria-pressed="true">1H</button><button type="button" data-range="6h" aria-pressed="false">6H</button><button type="button" data-range="24h" aria-pressed="false">24H</button><button type="button" data-range="7d" aria-pressed="false">7D</button>
          </div>
        </div>
        <div class="pc-plot" data-chart="plot" role="img" aria-label="Price chart of ${esc(sym ?? "this token")}"><p class="pc-wait">Loading the chart…</p></div>
        <figcaption><span class="pc-live"><span class="live-dot" aria-hidden="true"></span><span data-chart="status">Live</span></span><span data-chart="hover" class="pc-hover"></span></figcaption>
      </figure>`
    : "";
  return `${TOKEN_STYLE}${WEB_STYLE}<div class="wrap page-head pay-head${chart ? " has-chart" : ""}"><div class="pay-head-text">
    <p class="eyebrow">Token report · ${esc(WEB_REPORT_PRICE)}</p>
    <h1>${title}</h1>
    <p class="lead">Sign one ${esc(WEB_REPORT_PRICE)} payment and get one plain answer, TRUST, CAUTION or AVOID, with every detail. Your report opens in about 10 seconds.</p>
    <ol class="pay-steps" id="pay-steps" aria-label="Steps">
      <li data-step="1" class="on"><span>1</span>Connect your wallet</li>
      <li data-step="2"><span>2</span>Sign ${esc(WEB_REPORT_PRICE)} in USDC</li>
      <li data-step="3"><span>3</span>Read your report</li>
    </ol>
  </div>${chart}</div>
  <section class="tight"><div class="wrap pay-grid">
    <div class="tk-pay-box" id="tk-pay-box" data-chain="${esc(chain)}" data-address="${esc(address)}" data-network="${esc(networkName)}">
      <p class="eyebrow" style="color:var(--muted)">You are checking</p>
      ${tokenCard}
      <hr class="divider">
      <div class="pay-cta">
        <span class="price">${esc(WEB_REPORT_PRICE)}<small>USDC on ${esc(networkName)} · one report</small></span>
        <button class="btn" id="tk-pay" type="button" data-price="${esc(WEB_REPORT_PRICE)}">Connect wallet and pay ${esc(WEB_REPORT_PRICE)}</button>
      </div>
      <p id="tk-status" aria-live="polite"></p>
      <div class="pay-sign">
        <p><b>What your wallet will ask you to sign</b></p>
        <dl class="kv">
          <dt>Type</dt><dd>One USDC transfer ("TransferWithAuthorization"). It is not an approval: nothing else can be taken later.</dd>
          <dt>Amount</dt><dd class="mono">${esc(WEB_REPORT_PRICE.replace("$", ""))} USDC, exactly</dd>
          <dt>To</dt><dd>verify402's payout wallet <a class="textlink mono" href="${esc(explorer)}/address/${esc(payTo)}" rel="noopener nofollow">${esc(short(payTo))}</a></dd>
          <dt>Network</dt><dd>${esc(networkName)}. No ETH needed: the network fee is paid for you.</dd>
          <dt>Valid for</dt><dd>5 minutes, then the signature is useless.</dd>
        </dl>
      </div>
      <div class="tk-safe"><span aria-hidden="true">✓</span><div><b>You only pay if your report is ready.</b>The payment is collected after the check finishes. If the check cannot run, your signature is never used and nothing leaves your wallet.</div></div>
    </div>
    <div class="pay-side">
      <div class="pay-never">
        <h2>We never ask you to</h2>
        <ul>
          <li>share your seed phrase or private key</li>
          <li>approve tokens or NFTs ("approve", "setApprovalForAll", "permit")</li>
          <li>move anything except this one ${esc(WEB_REPORT_PRICE)} payment</li>
          <li>create an account or give an email</li>
        </ul>
        <p class="small">If a page claiming to be verify402 asks for any of these, close it.</p>
      </div>
      <h2 style="font-size:clamp(24px,2.4vw,32px);margin-top:34px">What you get.</h2>
      <ul class="tk-find">
        <li><span class="sev sev-good">Verdict</span><div><h3>TRUST, CAUTION or AVOID</h3><p>One word, one sentence, four plain lines: can you sell it, hidden tax, what the owner can still do, who holds it.</p></div></li>
        <li><span class="sev sev-good">Exit</span><div><h3>What selling really pays</h3><p>Live sell quotes at $100, $1,000 and $5,000 and what thin liquidity costs you.</p></div></li>
        <li><span class="sev sev-good">Details</span><div><h3>Every finding, in plain words</h3><p>Contract controls, top holders, the creator's wallet and the launch, with links to check each one yourself.</p></div></li>
        <li><span class="sev sev-good">Share</span><div><h3>A link that works for 14 days</h3><p>It checks the token again each time it is opened.</p></div></li>
      </ul>
      <div class="pay-trust">
        <p><b>Why you can check us</b></p>
        <ul>
          <li>Payments use <a class="textlink" href="https://www.x402.org" rel="noopener">x402</a>, the open payment standard started by Coinbase: your wallet signs, a public facilitator settles it on-chain.</li>
          <li>Our code is open: <a class="textlink" href="https://github.com/a32116150-ctrl/verify402" rel="noopener">github.com/a32116150-ctrl/verify402</a>.</li>
          <li>Our payout wallet is public: every payment we receive can be seen on <a class="textlink" href="${esc(explorer)}/address/${esc(payTo)}" rel="noopener nofollow">the block explorer</a>.</li>
        </ul>
      </div>
    </div>
  </div></section>
  <script type="module" src="/assets/token-pay.js"></script>`;
}

const TG_ICON = `<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" style="margin-right:8px;vertical-align:-3px"><path fill="currentColor" d="M21.9 4.3 18.7 19.4c-.2 1.1-.9 1.3-1.8.8l-4.9-3.6-2.4 2.3c-.3.3-.5.5-1 .5l.4-5 9.1-8.2c.4-.4-.1-.6-.6-.2L6.2 13.1l-4.8-1.5c-1-.3-1.1-1 .2-1.5L20.5 2.9c.9-.3 1.6.2 1.4 1.4z"/></svg>`;

const head = (title, lead, extra = "") => `<div class="wrap page-head">
    <p class="eyebrow">Token check</p>
    <h1>${title}</h1>
    <p class="lead">${lead}</p>${extra}
  </div>`;

export function renderTokenHome() {
  return `${TOKEN_STYLE}${head("Check a memecoin before you trade it.",
    `Paste a token and get one plain answer, TRUST, CAUTION or AVOID, with the reasons: can you sell it, is there a hidden tax, what the owner can still do and who holds it. ${WEB_REPORT_PRICE} per report, paid from your wallet. No account.`,
    formHtml())}
  <section class="tight"><div class="wrap tk-grid2" style="align-items:center">
    <div>
      <p class="eyebrow" style="color:var(--muted)">Example report (made-up token)</p>
      <h2 style="margin-top:10px">One word. Four lines. Every detail below.</h2>
      <p class="lead" style="margin-top:16px">The top of the report tells you what matters in plain words. Underneath: live sell quotes, every finding, the top holders, the creator's wallet and the launch, with links to check each one yourself. The link works for 14 days, so you can share it.</p>
      <p style="margin-top:24px"><a class="btn" href="#top-form">Check a token · ${esc(WEB_REPORT_PRICE)}</a></p>
    </div>
    ${WEB_STYLE}${summaryHtml(EXAMPLE_REPORT, { example: true })}
  </div></section>
  <section class="tight"><div class="wrap">
    <div class="sec-head"><h2>What it checks.</h2></div>
    <div class="tk-grid2" style="margin-top:24px">
      <ul class="tk-find" style="margin-top:0">
        <li><span class="sev sev-good">Exit</span><div><h3>Can you actually sell?</h3><p>Real sell quotes at $100, $1,000 and $5,000, and how much you lose to thin liquidity. Simulated sell tax and honeypots on Base and BNB.</p></div></li>
        <li><span class="sev sev-good">Control</span><div><h3>What the creator can still do</h3><p>Print more tokens, freeze your wallet, change taxes, block wallets, pause trading, change the contract.</p></div></li>
        <li><span class="sev sev-good">Holders</span><div><h3>Who really holds it</h3><p>Top wallets with pools and burns taken out, the creator's share, and wallets that bought in the first blocks.</p></div></li>
      </ul>
      <ul class="tk-find" style="margin-top:0">
        <li><span class="sev sev-good">Creator</span><div><h3>The creator's record</h3><p>How many tokens the same wallet launched before, and links to earlier honeypots.</p></div></li>
        <li><span class="sev sev-good">Launch</span><div><h3>Where it is in its life</h3><p>Still on the pump.fun or four.meme curve, or trading in a real pool; age, liquidity, volume, buyers vs sellers.</p></div></li>
        <li><span class="sev sev-good">Share</span><div><h3>A link you can keep</h3><p>Every report has its own link for 14 days. It checks the token again each time it is opened, so you see today's numbers.</p></div></li>
      </ul>
    </div>
  </div></section>
  <section class="tight"><div class="wrap">
    <div class="sec-head"><h2>How paying works.</h2></div>
    <ul class="tk-find" style="margin-top:24px;max-width:860px">
      <li><span class="sev sev-good">1</span><div><h3>Paste a token and press "Get the report"</h3><p>Solana, Base and BNB Chain tokens. We check the address before you pay.</p></div></li>
      <li><span class="sev sev-good">2</span><div><h3>Sign one ${esc(WEB_REPORT_PRICE)} payment</h3><p>In USDC on Base, from MetaMask, Coinbase Wallet, Rabby, Phantom or any browser wallet. No approval, no access to the rest of your wallet, no ETH needed for fees.</p></div></li>
      <li><span class="sev sev-good">3</span><div><h3>Read your report</h3><p>It opens in about 10 seconds. If the check cannot run, you are not charged.</p></div></li>
    </ul>
  </div></section>
  <section class="soft"><div class="wrap">
    <div class="sec-head"><h2>What it is not.</h2></div>
    <p class="lead" style="margin-top:16px;max-width:70ch">It reports facts and risk signals from the chain and public data. It never tells you to buy. TRUST means we found no major red flags, not that the token is safe: memecoins can go to zero for reasons no tool can see.</p>
  </div></section>`;
}


const SEV_TEXT = { critical: "Danger", high: "Warning", medium: "Caution", low: "Note", info: "Info", good: "Good" };

export function renderTokenResult(r, { full = false, web = false, input = "" } = {}) {
  if (!r?.ok) {
    const got = String(input ?? "").slice(0, 200);
    const seen = got ? `<p class="small" style="margin-top:14px;color:rgba(239,239,236,.7)">We received: <span class="mono" style="overflow-wrap:anywhere">${esc(got)}</span> (${got.length} characters). A Solana address is 32 to 44 letters and digits; an EVM address is 0x followed by 40.</p>` : "";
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
        <li>Unlimited checks on Solana, Base and BNB Chain</li>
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
