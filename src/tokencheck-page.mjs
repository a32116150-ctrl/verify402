// Web pages for the token check: /token (form), /token/:chain/:address
// (result), /token/pro (upgrade). Server-rendered; the only script is the
// form's "checking…" state and the Pro page's payment poll + QR.

import { LEVEL_LABEL, CHAIN_NAME, FREE_DAILY, PRO_PRICE_USDC, PRO_DAYS, money, price, ago } from "./tokencheck.mjs";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (a) => (a && a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a ?? "");
const EXPLORER = {
  solana: (a) => `https://solscan.io/account/${a}`,
  base: (a) => `https://basescan.org/address/${a}`,
  bsc: (a) => `https://bscscan.com/address/${a}`,
};
const TELEGRAM_BOT = process.env.TELEGRAM_BOT_USERNAME || "";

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
  return `<form class="tk-form${light ? " light" : ""}" action="/token/check" method="get" onsubmit="var b=this.querySelector('button');b.disabled=true;b.textContent='Checking…'">
      <label class="sr-only" for="tk-q">Token address or link</label>
      <input id="tk-q" type="text" name="q" value="${esc(value)}" placeholder="Paste a token address or a Dexscreener / pump.fun link" autocomplete="off" spellcheck="false" required>
      <label class="sr-only" for="tk-c">Chain</label>
      <select id="tk-c" name="chain">${opt("", "Auto")}${opt("solana", "Solana")}${opt("base", "Base")}${opt("bsc", "BNB Chain")}</select>
      <button class="btn" type="submit">Check token</button>
    </form>
    <p class="tk-hint"${light ? ' style="color:var(--muted)"' : ""}>Solana (pump.fun, Raydium, Meteora…), Base and BNB Chain (four.meme, PancakeSwap…). ${FREE_DAILY} free checks a day.</p>`;
}

const head = (title, lead, extra = "") => `<div class="wrap page-head">
    <p class="eyebrow">Token check</p>
    <h1>${title}</h1>
    <p class="lead">${lead}</p>${extra}
  </div>`;

export function renderTokenHome({ pro = null } = {}) {
  return `${TOKEN_STYLE}${head("Check a memecoin before you trade it.",
    "Paste a token. In a few seconds you get one plain answer, and the reasons: can you sell it, who holds it, what the creator did before, and what the contract lets them do.",
    formHtml())}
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
        <li><span class="sev sev-good">Plain</span><div><h3>Written for people, not devs</h3><p>No dev tools and no ten tabs. One verdict, then every reason in one sentence.</p></div></li>
      </ul>
    </div>
  </div></section>
  ${plansHtml(pro)}
  <section class="soft"><div class="wrap">
    <div class="sec-head"><h2>What it is not.</h2></div>
    <p class="lead" style="margin-top:16px;max-width:70ch">It reports facts and risk signals from the chain and public data. It never tells you to buy. "No major red flags" means we found none, not that the token is safe: memecoins can go to zero for reasons no tool can see.</p>
  </div></section>`;
}

function plansHtml(pro) {
  const tg = TELEGRAM_BOT ? `<a class="btn ghost sm" href="https://t.me/${esc(TELEGRAM_BOT)}" rel="noopener">Open the Telegram bot</a>` : "";
  return `<section class="tight" id="pro"><div class="wrap">
    <div class="sec-head"><h2>Free, or Pro.</h2></div>
    <div class="tk-plans">
      <div><span class="small muted">Free</span><b class="p">$0</b>
        <ul><li>${FREE_DAILY} checks a day</li><li>Verdict and the top warnings</li><li>Web and Telegram</li></ul></div>
      <div><span class="small muted">Pro</span><b class="p">$${PRO_PRICE_USDC} <small style="font:500 15px var(--sans)">/ ${PRO_DAYS} days</small></b>
        <ul><li>Unlimited checks</li><li>Full report: every finding, sell losses, holders, creator, launch buyers</li><li>Telegram alerts when a token you watch changes: creator sells, liquidity pulled, tax raised</li><li>Paid in USDC on Solana. No account, no card, no auto-renew.</li></ul>
        ${pro ? `<p class="tk-status" style="color:var(--green)">Pro is active until ${esc(new Date(pro).toISOString().slice(0, 10))}.</p>` : `<a class="btn sm" href="/token/pro">Get Pro</a>`}
        ${tg}</div>
    </div>
  </div></section>`;
}

const SEV_TEXT = { critical: "Danger", high: "Warning", medium: "Caution", low: "Note", info: "Info", good: "Good" };

export function renderTokenResult(r, { full = false, quota = null, pro = null } = {}) {
  if (!r?.ok) {
    return `${TOKEN_STYLE}${head("We could not check that token.", esc(r?.error ?? "Unknown error."), formHtml())}`;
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
      <p class="small muted">Pro: unlimited full reports and Telegram alerts, $${PRO_PRICE_USDC} for ${PRO_DAYS} days in USDC.${quota && !quota.pro ? ` You have ${quota.left} free check${quota.left === 1 ? "" : "s"} left today.` : ""}</p>
      <a class="btn sm" href="/token/pro">Get Pro</a>
    </div>
  </div></section>`;

  return `${TOKEN_STYLE}${head(name,
    `${esc(CHAIN_NAME[r.chain])} · <span class="mono" style="font-size:.8em">${esc(short(r.address))}</span> · checked ${esc(r.checkedAt.slice(11, 16))} UTC`,
    `<p class="small" style="margin-top:18px">${links}</p>`)}
  <section class="tight"><div class="wrap">
    <div class="tk-verdict lv-${esc(r.verdict.level)}">
      <span class="lvl"><span class="dot" aria-hidden="true"></span>${esc(LEVEL_LABEL[r.verdict.level])}</span>
      <p>${esc(r.verdict.headline)}</p>
    </div>
    <div class="tk-facts">
      ${fact(price(m.priceUsd), "Price")}${fact(money(m.mcapUsd), "Market cap")}${fact(money(m.liquidityUsd), "Liquidity")}
      ${fact(money(m.volume24hUsd), "Volume 24h")}${fact(m.holderCount ? Number(m.holderCount).toLocaleString("en-US") : "?", "Holders")}${fact(ago(t.ageMinutes), "Age")}
    </div>
    <div class="sec-head" style="margin-top:40px"><h2>${full ? "Everything we found." : warnings.length ? "Top warnings." : "What we found."}</h2></div>
    <ul class="tk-find">
      ${findings.length ? findings.map((f) => `<li><span class="sev sev-${esc(f.severity)}">${esc(SEV_TEXT[f.severity] ?? f.severity)}</span><div><h3>${esc(f.title)}</h3><p>${esc(f.detail)}</p></div></li>`).join("") : `<li><span class="sev sev-good">Good</span><div><h3>No warnings</h3><p>Nothing above "note" level was found.</p></div></li>`}
    </ul>
  </div></section>
  ${detail}
  <section class="soft"><div class="wrap">
    <p class="small"><b>Sources:</b> ${esc(r.sources.join(", "))}.${r.notChecked?.length ? ` <b>Not checked this time:</b> ${esc(r.notChecked.join("; "))}.` : ""}</p>
    <p class="small muted" style="margin-top:10px">${esc(r.disclaimer)}</p>
    <h2 style="margin-top:40px;font-size:clamp(24px,2.4vw,32px)">Check another token</h2>
    ${formHtml("", "", { light: true })}
  </div></section>`;
}

export function renderTokenLimit({ quota }) {
  return `${TOKEN_STYLE}${head("You used today's free checks.",
    `Free accounts get ${FREE_DAILY} checks a day; they reset at midnight UTC. Pro is unlimited, with full reports and Telegram alerts.`,
    `<p style="margin-top:26px"><a class="btn" href="/token/pro">Get Pro, $${PRO_PRICE_USDC} for ${PRO_DAYS} days</a></p>`)}`;
}

export function renderTokenPro({ pro = null, keyFromCookie = null } = {}) {
  return `${TOKEN_STYLE}${head("verify402 Pro.",
    `Unlimited token checks, full reports and Telegram alerts. $${PRO_PRICE_USDC} for ${PRO_DAYS} days, paid once in USDC on Solana. No account, no card, nothing renews by itself.`)}
  <section class="tight"><div class="wrap">
    ${pro ? `<p class="lead tk-status" style="color:var(--green)">Pro is active on this browser until ${esc(new Date(pro).toISOString().slice(0, 10))}. Paying again adds ${PRO_DAYS} days.</p>` : ""}
    <div id="tk-start">
      <p class="lead">1. Press the button to get a payment request. 2. Pay it from any Solana wallet (Phantom, Solflare, Backpack, an exchange). 3. Pro switches on by itself within a minute, and you get a Pro key.</p>
      <button class="btn" id="tk-buy" type="button" style="margin-top:20px">Get a payment request</button>
    </div>
    <div id="tk-invoice" hidden>
      <div class="tk-pay">
        <div class="tk-qr" id="tk-qr" aria-label="Solana Pay QR code"></div>
        <div style="display:grid;gap:14px">
          <p class="lead">Send exactly <b id="tk-amt"></b> USDC on Solana to:</p>
          <div class="tk-copy" id="tk-to"></div>
          <p class="small muted">The amount is unique to your request: that is how we match your payment, so send that exact amount. On a phone, tap <a class="textlink" id="tk-link" href="#">open in wallet</a>. Or scan the code with your wallet.</p>
          <p class="tk-status" id="tk-status">Waiting for payment…</p>
        </div>
      </div>
    </div>
    <div id="tk-done" hidden>
      <p class="lead tk-status" style="color:var(--green)">Payment received. Pro is on for ${PRO_DAYS} days in this browser.</p>
      <p class="small" style="margin-top:12px">Your Pro key (save it: it switches Pro on in another browser and in the Telegram bot with <span class="mono">/key</span>):</p>
      <div class="tk-copy" id="tk-key" style="margin-top:8px"></div>
      <p style="margin-top:18px"><a class="btn sm" href="/token">Check a token</a></p>
    </div>
    <form method="post" action="/token/pro/key" style="margin-top:44px;display:flex;gap:10px;flex-wrap:wrap;max-width:620px">
      <label class="small" for="tk-k" style="flex-basis:100%">Already have a Pro key?</label>
      <input id="tk-k" name="key" type="text" ${keyFromCookie ? `value="${esc(keyFromCookie)}"` : ""} placeholder="v402_…" style="flex:1 1 260px;min-height:46px;padding:0 12px;font:500 14px var(--mono);border:1px solid var(--line-strong);background:#fff">
      <button class="btn sm" type="submit">Use key</button>
    </form>
  </div></section>
  <script src="/assets/qrcode.js"></script>
  <script>
  (function () {
    var buy = document.getElementById("tk-buy");
    buy.addEventListener("click", function () {
      buy.disabled = true; buy.textContent = "Creating…";
      fetch("/token/pro/invoice", { method: "POST" }).then(function (r) { return r.json(); }).then(function (inv) {
        if (!inv.id) throw new Error(inv.error || "failed");
        document.getElementById("tk-start").hidden = true;
        document.getElementById("tk-invoice").hidden = false;
        document.getElementById("tk-amt").textContent = inv.amountUsdc.toFixed(6);
        document.getElementById("tk-to").textContent = inv.payTo;
        document.getElementById("tk-link").href = inv.solanaPayUrl;
        try { var q = qrcode(0, "M"); q.addData(inv.solanaPayUrl); q.make(); document.getElementById("tk-qr").innerHTML = q.createSvgTag({ scalable: true, margin: 0 }); } catch (e) {}
        var tries = 0;
        (function poll() {
          fetch("/token/pro/invoice/" + inv.id).then(function (r) { return r.json(); }).then(function (s) {
            if (s.status === "paid") {
              document.getElementById("tk-invoice").hidden = true;
              document.getElementById("tk-done").hidden = false;
              document.getElementById("tk-key").textContent = s.key || "";
              return;
            }
            if (++tries < 240) setTimeout(poll, 10000);
            else document.getElementById("tk-status").textContent = "Still waiting. If you paid, reload this page in a minute.";
          }).catch(function () { setTimeout(poll, 15000); });
        })();
      }).catch(function (e) { buy.disabled = false; buy.textContent = "Try again"; alert("Could not create a payment request: " + e.message); });
    });
  })();
  </script>`;
}
