// The paid website token report (/token/:chain/:address?r=…w…), laid out like
// the pay step before it: a token bar with live numbers, then a verdict with a
// 0-100 safety score, our own chart, a market-research panel, exit depth,
// findings, holders and pools, with a share card on the right.
// Every number comes from the engine's result; anything missing says so.

import { CHAIN_KEYS, explorerUrl, CHAINS_SHORT, CHAINS_COUNT, CHAIN_NAME as CHAIN_NAMES_ALL } from "./token-chains.mjs";
import { CHAIN_NAME, money, price, ago } from "./tokencheck.mjs";
import { reportSummary, formHtml, PAY_STYLE, TOKEN_STYLE, WEB_STYLE, WEB_REPORT_PRICE } from "./tokencheck-page.mjs";

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const short = (a) => (a && a.length > 14 ? `${a.slice(0, 6)}…${a.slice(-4)}` : a ?? "");
// Block explorer links for every chain (token-chains.mjs); Blockscan finds an
// EVM address on chains whose own explorer we do not link.
const linkFor = (chain, kind) => (a) => explorerUrl(chain, a, kind) ?? `https://blockscan.com/address/${encodeURIComponent(a)}`;
const EXPLORER = Object.fromEntries(CHAIN_KEYS.map((c) => [c, linkFor(c, "account")]));
const TOKEN_EXPLORER = Object.fromEntries(CHAIN_KEYS.map((c) => [c, linkFor(c, "token")]));
const pct = (n, d = 1) => (n == null ? "—" : `${Number(n) >= 10 ? Math.round(n) : Number(n).toFixed(d).replace(/\.0$/, "")}%`);
// Small moves keep two decimals ("−0.04%"); a move under 0.005% is just "0.00%".
const signed = (n) => {
  if (n == null || !Number.isFinite(Number(n))) return null;
  const a = Math.abs(n);
  if (a < 0.005) return "0.00%";
  return `${n > 0 ? "+" : "−"}${a < 1 ? a.toFixed(2) : a < 10 ? a.toFixed(1) : Math.round(a)}%`;
};
const dir = (n) => (Math.abs(n) < 0.005 ? "" : n > 0 ? "up" : n < 0 ? "down" : "");
const smallPct = (f) => (f == null ? "—" : f * 100 < 0.1 ? "<0.1%" : pct(f * 100));
const TONE_MARK = { up: "▲", down: "▼", warn: "!", neutral: "•" };
const SEV = { critical: ["Danger", "bad"], high: ["Warning", "bad"], medium: ["Caution", "warn"], low: ["Note", "note"], info: ["Info", "note"], good: ["Good", "ok"] };
const GRADE = (s) => (s >= 85 ? "Strong" : s >= 70 ? "Fair" : s >= 50 ? "Weak" : "Poor");
const DEX_NAME = { pumpfun: "pump.fun", pumpswap: "PumpSwap", raydium: "Raydium", orca: "Orca", meteora: "Meteora", uniswap: "Uniswap", aerodrome: "Aerodrome", pancakeswap: "PancakeSwap", fourmeme: "four.meme" };
const dexName = (d) => DEX_NAME[d] ?? (d ? d.replace(/(^|-)(\w)/g, (_, a, b) => `${a ? " " : ""}${b.toUpperCase()}`) : "—");

/**
 * The free part of a report: the word, the score, the one-sentence headline
 * and a good/bad mark per topic, without the reasons. Topics follow the order
 * reportSummary writes its lines in (the tax line exists on Base and BNB only).
 */
const ANSWER_STATE = { good: "ok", careful: "warn", bad: "bad", unchecked: "unknown" };
export function freeVerdict(r) {
  const s = reportSummary(r);
  const topics = r.evm ? ["Can you sell it", "Hidden tax", "Who controls it", "Who holds it"] : ["Can you sell it", "Who controls it", "Who holds it"];
  const f = r.findings ?? [];
  return {
    ok: true, word: s.word, score: r.score ?? null, sentence: s.sentence,
    symbol: r.token?.symbol ?? null, name: r.token?.name ?? null,
    // The checker's four answers (rules@1) when present; older results fall back to the summary lines.
    topics: r.verdict?.answers
      ? r.verdict.answers.map((a) => ({ topic: a.topic, state: ANSWER_STATE[a.state] ?? "unknown" }))
      : s.lines.map((l, i) => ({ topic: topics[i] ?? "Detail", state: l.state })),
    warnings: f.filter((x) => ["critical", "high", "medium"].includes(x.severity)).length,
    goodSigns: f.filter((x) => x.severity === "good").length,
    insights: (r.research?.insights ?? []).length,
  };
}

export function shareText(r) {
  const s = reportSummary(r);
  const sym = r.token?.symbol ? `$${r.token.symbol}` : "This token";
  return `${sym}: ${s.word} · safety ${r.score ?? "?"}/100. ${s.sentence}`;
}

function scoreRing(score, word) {
  const C = 2 * Math.PI * 52;
  const color = word === "TRUST" ? "#4fd17a" : word === "CAUTION" ? "#ffc44d" : "#ff7a6b";
  const v = Math.max(0, Math.min(100, score ?? 0));
  return `<div class="rp-ring" role="img" aria-label="Safety score ${v} out of 100">
    <svg viewBox="0 0 120 120" width="132" height="132"><circle cx="60" cy="60" r="52" fill="none" stroke="rgba(239,239,236,.1)" stroke-width="10"/>
    <circle cx="60" cy="60" r="52" fill="none" stroke="${color}" stroke-width="10" stroke-linecap="butt" stroke-dasharray="${(C * v / 100).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 60 60)"/></svg>
    <div><b>${v}</b><span>/100</span></div>
    <p>Safety score · ${GRADE(v)}</p>
  </div>`;
}

function marketPanel(r) {
  const m = r.market ?? {};
  const res = r.research ?? {};
  const changes = [["5m", m.priceChange5m], ["1h", m.priceChange1h], ["6h", m.priceChange6h], ["24h", m.priceChange24h]];
  const buyShare = res.buyShare;
  const tile = (label, value, note = "", cls = "") => `<li class="${cls}"><span>${esc(label)}</span><b>${value}</b>${note ? `<em>${note}</em>` : ""}</li>`;
  const flow = buyShare != null
    ? `<div class="rp-flow" aria-label="Buys versus sells in 24 hours">
        <div class="rp-flow-bar"><i style="width:${(buyShare * 100).toFixed(1)}%"></i></div>
        <p><span class="up">Buys ${Math.round(buyShare * 100)}% · ${Number(m.buys24h).toLocaleString("en-US")}</span><span class="down">${Number(m.sells24h).toLocaleString("en-US")} · Sells ${Math.round((1 - buyShare) * 100)}%</span></p>
      </div>` : "";
  const insights = (res.insights ?? []).map((i) => `<li class="t-${esc(i.tone)}"><span aria-hidden="true">${TONE_MARK[i.tone] ?? "•"}</span>${esc(i.text)}</li>`).join("");
  return `<section class="tp-panel rp-pad" aria-labelledby="rp-market">
      <div class="tp-locked-head"><h2 class="tp-label" id="rp-market">Market research</h2><p class="rp-note">At the time of the check</p></div>
      <ul class="rp-changes">${changes.map(([k, v]) => `<li><span>${k}</span><b class="${dir(v)}">${esc(signed(v) ?? "—")}</b></li>`).join("")}</ul>
      <ul class="rp-metrics">
        ${tile("Volume 24h", esc(money(m.volume24hUsd)), res.trades24h ? `${Number(res.trades24h).toLocaleString("en-US")} trades` : "")}
        ${tile("Turnover", res.turnover != null ? `${res.turnover.toFixed(res.turnover >= 10 ? 0 : 1)}×` : "—", "volume ÷ liquidity")}
        ${tile("Liquidity ÷ mcap", esc(smallPct(res.liquidityToMcap)), "how much is really sellable")}
        ${tile("Circulating", res.circulatingShare != null ? pct(res.circulatingShare * 100) : m.fdvUsd ? "≈100%" : "—", m.fdvUsd ? `FDV ${esc(money(m.fdvUsd))}` : "")}
        ${tile("Holders", m.holderCount ? Number(m.holderCount).toLocaleString("en-US") : "—")}
        ${tile("Age", esc(ago(r.token?.ageMinutes)), r.token?.launchpad ? `launched on ${esc(r.token.launchpad)}` : "")}
      </ul>
      ${flow}
      ${insights ? `<h3 class="rp-sub">What the market says</h3><ul class="rp-insights">${insights}</ul>` : ""}
    </section>`;
}

function exitPanel(r) {
  const sell = r.sell ?? [];
  const curve = r.launch?.curve;
  if (!sell.length) {
    return `<section class="tp-panel rp-pad"><h2 class="tp-label">Can you get out?</h2><p class="rp-empty">No sell quote this time${curve && !curve.complete ? ": it still trades on its launch curve, so sales go through the launchpad" : ""}.</p></section>`;
  }
  const rows = sell.map((s) => {
    if (!s.ok) return `<li><span class="mono">$${s.usd.toLocaleString("en-US")}</span><div class="rp-depth"><i class="none" style="width:100%"></i></div><b class="down">no route</b></li>`;
    const keep = Math.max(0, Math.min(100, 100 - s.lossPct));
    const cls = s.lossPct >= 15 ? "down" : s.lossPct >= 5 ? "warn" : "up";
    return `<li><span class="mono">$${s.usd.toLocaleString("en-US")}</span><div class="rp-depth" title="You get $${s.receiveUsd.toFixed(2)}"><i style="width:${keep.toFixed(1)}%"></i><u style="width:${(100 - keep).toFixed(1)}%"></u></div><b class="${cls}">$${s.receiveUsd.toLocaleString("en-US", { maximumFractionDigits: s.receiveUsd < 1000 ? 2 : 0 })} <small>−${s.lossPct.toFixed(1)}%</small></b></li>`;
  }).join("");
  return `<section class="tp-panel rp-pad" aria-labelledby="rp-exit">
      <div class="tp-locked-head"><h2 class="tp-label" id="rp-exit">Can you get out?</h2><p class="rp-note">Real quotes from ${r.chain === "solana" ? "Jupiter" : "KyberSwap"}, before gas</p></div>
      <ul class="rp-exit">${rows}</ul>
      <p class="rp-foot">Green is what you keep if you sell that much at once; red is lost to price impact and tax.</p>
    </section>`;
}

function findingsPanel(r) {
  const list = r.findings ?? [];
  const items = list.map((f) => {
    const [label, cls] = SEV[f.severity] ?? ["Note", "note"];
    return `<li><span class="rp-sev s-${cls}">${esc(label)}</span><div><h3>${esc(f.title)}</h3><p>${esc(f.detail)}</p></div></li>`;
  }).join("");
  const bad = list.filter((f) => ["critical", "high"].includes(f.severity)).length;
  const good = list.filter((f) => f.severity === "good").length;
  return `<section class="tp-panel rp-pad" aria-labelledby="rp-find">
      <div class="tp-locked-head"><h2 class="tp-label" id="rp-find">Every finding</h2><p class="rp-note">${bad} warning${bad === 1 ? "" : "s"} · ${good} good sign${good === 1 ? "" : "s"}</p></div>
      <ul class="rp-find">${items || `<li><span class="rp-sev s-ok">Good</span><div><h3>No warnings</h3><p>Nothing above note level was found.</p></div></li>`}</ul>
    </section>`;
}

function holdersPanel(r) {
  const top = (r.holders?.top ?? []).slice(0, 10);
  const max = Math.max(...top.map((h) => h.pct ?? 0), 1);
  const rows = top.map((h, i) => {
    const tag = r.dev?.address === h.address ? "creator" : h.label ?? "wallet";
    const kind = r.dev?.address === h.address ? "dev" : h.label ? "pool" : "wallet";
    return `<li><span class="rp-rank">${i + 1}</span><a class="mono" href="${EXPLORER[r.chain](h.address)}" rel="noopener nofollow">${esc(short(h.address))}</a><span class="rp-htag k-${kind}">${esc(tag)}</span><div class="rp-hbar"><i class="k-${kind}" style="width:${(((h.pct ?? 0) / max) * 100).toFixed(1)}%"></i></div><b class="mono">${h.pct == null ? "?" : `${h.pct.toFixed(2)}%`}</b></li>`;
  }).join("");
  const top10 = r.holders?.top10WalletPct;
  const early = r.launch?.early;
  const curve = r.launch?.curve;
  const kv = (k, v) => `<dt>${esc(k)}</dt><dd>${v}</dd>`;
  const creator = r.dev ? [
    kv("Creator", `<a class="mono" href="${EXPLORER[r.chain](r.dev.address)}" rel="noopener nofollow">${esc(short(r.dev.address))}</a>`),
    kv("Creator holds", r.dev.holdingPct == null ? "unknown" : `${r.dev.holdingPct.toFixed(2)}%`),
    r.dev.tokensLaunched != null ? kv("Tokens they launched", esc(r.dev.tokensLaunched)) : "",
  ].join("") : kv("Creator", r.known?.issuer ? esc(r.known.issuer) : "not identified");
  const launch = [
    curve ? kv("Launch curve", curve.complete ? "finished (graduated)" : `in progress${curve.progressPct != null ? `, ${curve.progressPct.toFixed(1)}% filled` : ""}`) : "",
    early?.status === "ok" ? kv("First 2 blocks", `${esc(early.wallets)} wallets bought ${early.pctOfSupply == null ? "?" : `${early.pctOfSupply.toFixed(1)}%`}`) : "",
  ].join("");
  return `<section class="tp-panel rp-pad" aria-labelledby="rp-hold">
      <div class="tp-locked-head"><h2 class="tp-label" id="rp-hold">Who holds it</h2><p class="rp-note">${top10 != null ? `Top 10 wallets: <b>${pct(top10)}</b> (pools and burns left out)` : "Holder list not available this time"}</p></div>
      ${rows ? `<ol class="rp-holders">${rows}</ol>` : ""}
      <dl class="rp-kv">${creator}${launch}</dl>
    </section>`;
}

function poolsPanel(r) {
  const pools = r.market?.pools ?? [];
  if (!pools.length) return "";
  const total = pools.reduce((n, p) => n + (p.liquidityUsd ?? 0), 0) || 1;
  const rows = pools.map((p) => `<tr><td>${esc(dexName(p.dex))}</td><td>${esc(p.quote ?? "—")}</td><td class="mono">${esc(money(p.liquidityUsd))}</td><td><div class="rp-share"><i style="width:${(((p.liquidityUsd ?? 0) / total) * 100).toFixed(1)}%"></i></div></td><td class="mono">${esc(money(p.volume24hUsd))}</td></tr>`).join("");
  return `<section class="tp-panel rp-pad" aria-labelledby="rp-pools">
      <div class="tp-locked-head"><h2 class="tp-label" id="rp-pools">Where it trades</h2><p class="rp-note">${(r.market?.pairCount ?? pools.length) >= 30 ? "30+" : r.market?.pairCount ?? pools.length} pools · largest ${pools.length}</p></div>
      <div class="rp-table"><table><thead><tr><th>Exchange</th><th>Against</th><th>Liquidity</th><th>Share</th><th>Volume 24h</th></tr></thead><tbody>${rows}</tbody></table></div>
    </section>`;
}

export function renderTokenReport(r, { url = "" } = {}) {
  const t = r.token ?? {};
  const m = r.market ?? {};
  const s = reportSummary(r);
  const sym = t.symbol ? `$${t.symbol}` : null;
  const chainName = CHAIN_NAME[r.chain] ?? r.chain;
  const wordCls = s.word === "TRUST" ? "w-trust" : s.word === "CAUTION" ? "w-caution" : "w-avoid";
  const logo = t.icon && /^https:\/\/(cdn|dd)\.dexscreener\.com\//.test(t.icon)
    ? `<img class="tp-logo" src="${esc(t.icon)}" alt="${esc(t.symbol ? `${t.symbol} token logo` : "Token logo")}" width="52" height="52" referrerpolicy="no-referrer">`
    : `<span class="tp-logo tp-logo-empty" aria-hidden="true">${esc((t.symbol ?? "?").slice(0, 2))}</span>`;
  const links = [
    `<a href="${TOKEN_EXPLORER[r.chain](r.address)}" rel="noopener nofollow">Explorer</a>`,
    ...Object.entries(t.socials ?? {}).filter(([k, u]) => /^https:\/\//.test(u) && ["website", "twitter"].includes(k))
      .map(([k, u]) => `<a href="${esc(u)}" rel="noopener nofollow ugc">${k === "twitter" ? "X" : "Website"}</a>`),
  ].join("");
  const chart = m.pairAddress
    ? `<figure class="tp-panel pay-chart" id="pay-chart" data-pool="${esc(m.pairAddress)}">
        <div class="pc-top">
          <p class="tp-label">Price <span class="pc-chg" data-chart="change"></span></p>
          <div class="pc-ranges" role="group" aria-label="Chart range">
            <button type="button" data-range="1h" aria-pressed="false">1H</button><button type="button" data-range="6h" aria-pressed="false">6H</button><button type="button" data-range="24h" aria-pressed="true">24H</button><button type="button" data-range="7d" aria-pressed="false">7D</button>
          </div>
        </div>
        <div class="pc-plot" data-chart="plot" role="img" aria-label="Price chart of ${esc(sym ?? "this token")}"><p class="pc-wait">Loading the chart…</p></div>
        <figcaption><span class="pc-live"><span class="live-dot" aria-hidden="true"></span><span data-chart="status">Live</span></span><span data-chart="hover" class="pc-hover"></span></figcaption>
      </figure>` : "";
  const checked = r.checkedAt ? `${r.checkedAt.slice(0, 10)} ${r.checkedAt.slice(11, 16)} UTC` : "";
  const text = shareText(r);

  return `${TOKEN_STYLE}${WEB_STYLE}${PAY_STYLE}${REPORT_STYLE}<div class="tp rp"><div class="wrap">
  <nav class="tp-crumb" aria-label="Breadcrumb"><a href="/token">Token report</a><span aria-hidden="true">/</span><span>${esc(sym ?? short(r.address))}</span></nav>
  <header class="tp-bar">
    <div class="tp-id">
      ${logo}
      <div>
        <h1>${esc(t.name ?? `${chainName} token`)} ${sym ? `<span>${esc(sym)}</span>` : ""}</h1>
        <p><span class="tp-chain">${esc(chainName)}</span><span class="mono tp-addr" title="${esc(r.address)}">${esc(short(r.address))}</span><button type="button" class="tp-copy" data-copy="${esc(r.address)}">Copy address</button><span class="rp-links">${links}</span></p>
      </div>
    </div>
    <div class="tp-stats" id="live-facts">
      <div class="tp-stat tp-stat-main"><span>Price</span><b data-live="price">${esc(price(m.priceUsd))}</b><em data-live="change1h">${m.priceChange1h != null ? `<span class="chg ${dir(m.priceChange1h)}">${esc(signed(m.priceChange1h))} 1h</span>` : ""}</em></div>
      <div class="tp-stat"><span>Liquidity</span><b>${esc(money(m.liquidityUsd))}</b><em></em></div>
      <div class="tp-stat"><span>Market cap</span><b data-live="mcap">${esc(money(m.mcapUsd))}</b><em>${m.priceChange24h != null ? `<span class="chg ${dir(m.priceChange24h)}">${esc(signed(m.priceChange24h))} 24h</span>` : ""}</em></div>
    </div>
  </header>
  <div id="tk-live" hidden data-chain="${esc(r.chain)}" data-address="${esc(r.address)}"></div>
  <div class="tp-grid">
    <div class="tp-main">
      <section class="tp-panel rp-verdict ${wordCls}" aria-label="Verdict">
        <div class="rp-verdict-main">
          <p class="tp-label">Verdict</p>
          <p class="rp-word"><span class="dot" aria-hidden="true"></span>${esc(s.word)}</p>
          <p class="rp-sentence">${esc(s.sentence)}</p>
        </div>
        ${scoreRing(r.score, s.word)}
        <ul class="rp-lines">${s.lines.map((l) => `<li class="m-${l.state}"><span aria-hidden="true">${{ ok: "✓", warn: "!", bad: "✗", unknown: "?" }[l.state]}</span>${esc(l.text)}</li>`).join("")}</ul>
        <p class="rp-checked">Checked ${esc(checked)}. Prices and holders move: this link re-checks the token every time it is opened.</p>
      </section>
      ${chart}
      ${marketPanel(r)}
      ${exitPanel(r)}
      ${findingsPanel(r)}
      ${holdersPanel(r)}
      ${poolsPanel(r)}
      <section class="rp-sources">
        <p><b>Sources:</b> ${esc((r.sources ?? []).join(", "))}.${r.notChecked?.length ? ` <b>Not checked this time:</b> ${esc(r.notChecked.join("; "))}.` : ""}</p>
        <p>${esc(r.disclaimer ?? "Facts and risk signals from public data, not financial advice.")}</p>
      </section>
    </div>
    <aside class="tp-side">
      <div class="tp-buy rp-share-card" id="rp-share" data-url="${esc(url)}" data-text="${esc(text)}">
        <p class="tp-label">Share this report</p>
        <canvas id="rp-card" width="1200" height="630" aria-label="Share image: ${esc(text)}"
          data-word="${esc(s.word)}" data-sym="${esc(sym ?? short(r.address))}" data-name="${esc(t.name ?? "")}" data-chain="${esc(chainName)}"
          data-score="${esc(r.score ?? "")}" data-line="${esc(s.sentence)}" data-lines="${esc(JSON.stringify(s.lines.slice(0, 3).map((l) => [l.state, l.text])))}"></canvas>
        <div class="rp-share-btns">
          <button type="button" class="tp-pay" data-share="copy">Copy link</button>
          <a class="rp-btn" data-share="x" href="https://x.com/intent/post?text=${encodeURIComponent(text)}&url=${encodeURIComponent(url)}" rel="noopener" target="_blank">Post on X</a>
          <button type="button" class="rp-btn" data-share="image">Download image</button>
          <button type="button" class="rp-btn" data-share="native" hidden>Share…</button>
        </div>
        <p class="rp-share-note">Anyone with the link can read this report for 14 days. It re-checks the token each time it is opened.</p>
      </div>
      <div class="tp-panel rp-pad rp-again" id="another">
        <p class="tp-label">Check another token</p>
        ${formHtml()}
      </div>
    </aside>
  </div>
  </div></div>
  <script type="module" src="/assets/token-pay.js"></script>
  <script type="module" src="/assets/token-report.js"></script>`;
}

const REPORT_STYLE = `<style>
.rp-pad { padding: 18px; }
.rp-note { font-size: 13px; color: var(--mut); text-align: right; }
.rp-note b { color: var(--paper); }
.rp-links { display: inline-flex; gap: 12px; }
.rp-links a { color: var(--mut); font-weight: 600; text-underline-offset: 3px; }
.rp-links a:hover { color: var(--paper); }
.tp .chg.up, .rp .up { color: #4fd17a; } .tp .chg.down, .rp .down { color: #ff7a6b; } .rp .warn { color: #ffc44d; }

.rp-verdict { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 8px 28px; padding: 24px; border-left: 4px solid var(--vc); --vc: #ff7a6b; background: linear-gradient(90deg, color-mix(in srgb, var(--vc) 9%, transparent), transparent 70%); }
.rp-verdict.w-trust { --vc: #4fd17a; } .rp-verdict.w-caution { --vc: #ffc44d; }
.rp-word { display: flex; align-items: center; gap: 14px; margin-top: 8px; font: 800 clamp(48px, 6vw, 76px)/.95 var(--display); letter-spacing: -.04em; color: var(--vc); }
.rp-word .dot { width: 20px; height: 20px; border-radius: 50%; background: var(--vc); flex: none; }
.rp-sentence { margin-top: 12px; font-size: clamp(18px, 1.6vw, 21px); font-weight: 500; color: var(--paper); max-width: 52ch; }
.rp-ring { position: relative; display: grid; justify-items: center; align-content: start; gap: 6px; }
.rp-ring > div { position: absolute; top: 0; height: 132px; display: flex; align-items: baseline; justify-content: center; padding-top: 44px; }
.rp-ring b { font: 800 40px/1 var(--display); color: var(--paper); letter-spacing: -.03em; }
.rp-ring span { font-size: 13px; color: var(--mut); margin-left: 2px; }
.rp-ring p { font-size: 12px; font-weight: 700; color: var(--mut); text-transform: uppercase; letter-spacing: .06em; }
.rp-lines { grid-column: 1 / -1; list-style: none; margin-top: 10px; border-top: 1px solid var(--edge); }
.rp-lines li { display: grid; grid-template-columns: 30px 1fr; gap: 12px; align-items: center; padding: 11px 0; border-bottom: 1px solid var(--edge); font-size: 16px; color: var(--paper); }
.rp-lines li > span { width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center; font: 800 14px/1 var(--sans); color: var(--ink); }
.rp-lines .m-ok > span { background: #4fd17a; } .rp-lines .m-warn > span { background: #ffc44d; } .rp-lines .m-bad > span { background: #ff7a6b; }
.rp-lines .m-unknown > span { background: transparent; border: 2px solid var(--edge); color: var(--mut); }
.rp-checked { grid-column: 1 / -1; font-size: 13px; color: var(--mut); }

.rp-sub { margin-top: 20px; font: 700 12px var(--sans); letter-spacing: .08em; text-transform: uppercase; color: var(--mut); }
.rp-changes { list-style: none; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 1px; margin-top: 14px; background: var(--edge); border: 1px solid var(--edge); }
.rp-changes li { background: var(--ink); padding: 12px 14px; display: flex; justify-content: space-between; align-items: baseline; }
.rp-changes span { font-size: 12px; font-weight: 700; color: var(--mut); text-transform: uppercase; }
.rp-changes b { font: 800 18px var(--display); color: var(--paper); font-variant-numeric: tabular-nums; }
.rp-metrics { list-style: none; display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 1px; margin-top: 10px; background: var(--edge); border: 1px solid var(--edge); }
.rp-metrics li { background: var(--ink); padding: 14px 16px; display: grid; gap: 4px; align-content: start; }
.rp-metrics span { font-size: 12px; font-weight: 700; color: var(--mut); text-transform: uppercase; letter-spacing: .05em; }
.rp-metrics b { font: 800 22px/1.1 var(--display); color: var(--paper); font-variant-numeric: tabular-nums; }
.rp-metrics em { font-style: normal; font-size: 12px; color: var(--mut); }
.rp-flow { margin-top: 14px; }
.rp-flow-bar { height: 10px; background: #ff7a6b; display: flex; }
.rp-flow-bar i { background: #4fd17a; display: block; }
.rp-flow p { display: flex; justify-content: space-between; margin-top: 8px; font-size: 13px; font-weight: 700; font-variant-numeric: tabular-nums; }
.rp-insights { list-style: none; display: grid; gap: 0; margin-top: 10px; border-top: 1px solid var(--edge); }
.rp-insights li { display: grid; grid-template-columns: 22px 1fr; gap: 10px; padding: 11px 0; border-bottom: 1px solid var(--edge); font-size: 15px; line-height: 1.5; color: var(--paper); }
.rp-insights li > span { font-weight: 800; text-align: center; color: var(--mut); }
.rp-insights .t-up > span { color: #4fd17a; } .rp-insights .t-down > span { color: #ff7a6b; } .rp-insights .t-warn > span { color: #ffc44d; }

.rp-exit { list-style: none; display: grid; gap: 12px; margin-top: 16px; }
.rp-exit li { display: grid; grid-template-columns: 70px minmax(0, 1fr) 150px; gap: 14px; align-items: center; }
.rp-exit li > span { font-size: 14px; color: var(--paper); }
.rp-exit b { font: 700 14px var(--mono); text-align: right; }
.rp-exit b small { font-size: 12px; opacity: .8; }
.rp-depth { height: 14px; display: flex; background: rgba(239,239,236,.06); }
.rp-depth i { background: #4fd17a; display: block; } .rp-depth u { background: #ff7a6b; display: block; } .rp-depth i.none { background: rgba(255,122,107,.35); }
.rp-foot, .rp-empty { margin-top: 12px; font-size: 13px; color: var(--mut); }

.rp-find { list-style: none; margin-top: 12px; border-top: 1px solid var(--edge); }
.rp-find li { display: grid; grid-template-columns: 86px 1fr; gap: 14px; padding: 13px 0; border-bottom: 1px solid var(--edge); }
.rp-find h3 { font: 700 16px/1.3 var(--sans); color: var(--paper); }
.rp-find p { font-size: 14px; color: var(--mut); margin-top: 3px; }
.rp-sev { align-self: start; text-align: center; font: 700 11px/1 var(--sans); letter-spacing: .06em; text-transform: uppercase; padding: 6px 6px; border: 1px solid currentColor; }
.s-bad { color: #ff7a6b; background: rgba(255,122,107,.1); } .s-warn { color: #ffc44d; background: rgba(255,196,77,.08); }
.s-ok { color: #4fd17a; background: rgba(79,209,122,.08); } .s-note { color: var(--mut); }

.rp-holders { list-style: none; display: grid; gap: 8px; margin-top: 16px; }
.rp-holders li { display: grid; grid-template-columns: 22px 110px 86px minmax(0, 1fr) 70px; gap: 12px; align-items: center; font-size: 13px; }
.rp-rank { color: var(--mut); font-weight: 700; }
.rp-holders a { color: var(--paper); text-underline-offset: 3px; }
.rp-htag { font-size: 11px; font-weight: 700; text-transform: uppercase; letter-spacing: .04em; color: var(--mut); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.rp-htag.k-dev { color: #ffc44d; }
.rp-hbar { height: 10px; background: rgba(239,239,236,.05); }
.rp-hbar i { display: block; height: 100%; background: rgba(239,239,236,.55); }
.rp-hbar i.k-pool { background: rgba(239,239,236,.22); } .rp-hbar i.k-dev { background: #ffc44d; }
.rp-holders b { text-align: right; color: var(--paper); }
.rp-kv { display: grid; grid-template-columns: 170px 1fr; gap: 8px 16px; margin-top: 18px; padding-top: 14px; border-top: 1px solid var(--edge); font-size: 14px; }
.rp-kv dt { color: var(--mut); } .rp-kv dd { margin: 0; color: var(--paper); } .rp-kv a { color: var(--paper); }

.rp-table { overflow-x: auto; margin-top: 12px; }
.rp-table table { width: 100%; border-collapse: collapse; font-size: 14px; }
.rp-table th { text-align: left; font-size: 12px; font-weight: 700; color: var(--mut); text-transform: uppercase; letter-spacing: .05em; padding: 8px 10px 8px 0; border-bottom: 1px solid var(--edge); }
.rp-table td { padding: 10px 10px 10px 0; border-bottom: 1px solid var(--edge); color: var(--paper); white-space: nowrap; }
.rp-share { width: 120px; height: 8px; background: rgba(239,239,236,.06); }
.rp-share i { display: block; height: 100%; background: var(--accent); }
.rp-sources { font-size: 13px; color: var(--mut); display: grid; gap: 8px; padding: 4px 2px; }
.rp-sources b { color: var(--paper); }

.rp-share-card canvas { width: 100%; height: auto; display: block; border: 1px solid var(--line); background: var(--ink); }
.rp-share-btns { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.rp-share-btns .tp-pay { grid-column: 1 / -1; min-height: 50px; font-size: 16px; }
.rp-btn { display: grid; place-items: center; min-height: 44px; border: 1px solid var(--ink); background: #fff; color: var(--ink); font: 700 14px var(--sans); text-decoration: none; cursor: pointer; }
.rp-btn:hover { background: var(--ink); color: var(--paper); }
.rp-btn[hidden] { display: none; }
.rp-share-note { font-size: 13px; color: var(--muted); }
.rp-again .tk-form { margin-top: 12px; flex-direction: column; }
.rp-again .tk-form input[type=text], .rp-again .tk-form select { flex: none; min-height: 46px; font-size: 14px; }
.rp-again .tk-form .btn { min-height: 46px; background: var(--accent); border-color: var(--accent); color: var(--accent-ink); }
.rp-again .tk-hint { font-size: 12px; color: var(--mut); }

@media (max-width: 1000px) { .rp .tp-side { order: 0; } }
@media (max-width: 700px) {
  .rp-verdict { grid-template-columns: 1fr; }
  .rp-ring { justify-self: start; }
  .rp-metrics { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .rp-changes { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .rp-exit li { grid-template-columns: 56px minmax(0, 1fr); } .rp-exit b { grid-column: 2; text-align: left; }
  .rp-holders li { grid-template-columns: 20px 1fr 60px; } .rp-htag, .rp-hbar { display: none; }
  .rp-find li { grid-template-columns: 1fr; gap: 8px; } .rp-sev { justify-self: start; }
  .rp-kv { grid-template-columns: 1fr; gap: 2px; } .rp-kv dd { margin-bottom: 8px; }
  .rp-note { text-align: left; }
}
</style>`;
