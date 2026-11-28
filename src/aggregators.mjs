// Public swap-aggregator report card.
//
// scripts/aggregator-scan.mjs asks each aggregator's public quote API for the
// same trades at the same moment, and reads who can replace each router's
// code. This module decides what may be shown (publish gate), summarizes, and
// renders. It never measures.
//
// Publish gate: an aggregator appears only after it was sent its own row and
// NOTICE_DAYS have passed, or it explicitly agreed. Unpublished rows are never
// rendered and never served in the JSON.

import { readFileSync } from "node:fs";

export const AGGREGATORS_PATH = process.env.AGGREGATORS_PATH || "/var/lib/verify402/aggregators.json";
export const NOTICE_DAYS = 7;
export const FAIR_BPS = 10; // within 0.10% of the best quote counts as "matched the best"

// noticeSentAt: ISO date the aggregator was emailed its row (null = not yet).
// agreedAt: date it agreed to be listed early. hold: true pauses its row
// (e.g. while a correction is checked).
export const REGISTRY = {
  kyberswap: { name: "KyberSwap", site: "https://kyberswap.com", noticeSentAt: null, agreedAt: null, hold: false },
  openocean: { name: "OpenOcean", site: "https://openocean.finance", noticeSentAt: null, agreedAt: null, hold: false },
  velora: { name: "Velora", alias: "formerly ParaSwap", site: "https://velora.xyz", noticeSentAt: null, agreedAt: null, hold: false },
  lifi: { name: "LI.FI", site: "https://li.fi", noticeSentAt: null, agreedAt: null, hold: false },
  cowswap: { name: "CoW Swap", site: "https://swap.cow.fi", noticeSentAt: null, agreedAt: null, hold: false },
  fly: { name: "Fly", alias: "formerly Magpie", site: "https://fly.trade", noticeSentAt: null, agreedAt: null, hold: false },
  bebop: { name: "Bebop", site: "https://bebop.xyz", noticeSentAt: null, agreedAt: null, hold: false },
};

const DAY = 86_400_000;

export function publishDate(entry) {
  if (!entry || entry.hold) return null;
  const dates = [];
  if (entry.agreedAt) dates.push(Date.parse(entry.agreedAt));
  if (entry.noticeSentAt) dates.push(Date.parse(entry.noticeSentAt) + NOTICE_DAYS * DAY);
  const ok = dates.filter(Number.isFinite);
  return ok.length ? new Date(Math.min(...ok)) : null;
}

export function isPublished(slug, now = Date.now(), registry = REGISTRY) {
  const d = publishDate(registry[slug]);
  return Boolean(d && d.getTime() <= now);
}

export function publishedSlugs(now = Date.now(), registry = REGISTRY) {
  return Object.keys(registry).filter((s) => isPublished(s, now, registry));
}

// ── summary ─────────────────────────────────────────────────────────────

const median = (xs) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const round2 = (x) => (x == null ? null : Math.round(x * 100) / 100);

/**
 * Recompute "best" across the aggregators that may be shown, so a hidden
 * aggregator's quote never decides anyone's shortfall on the public page.
 * trades[i].quotes[slug] = { status, amountOut (decimal string) }.
 */
export function scoreTrades(trades, slugs) {
  return trades.map((t) => {
    let best = null;
    let bestBy = null;
    for (const s of slugs) {
      const q = t.quotes?.[s];
      if (q?.status !== "ok") continue;
      const v = BigInt(q.amountOut);
      if (best == null || v > best) { best = v; bestBy = s; }
    }
    const scored = {};
    for (const s of slugs) {
      const q = t.quotes?.[s];
      if (!q) continue;
      if (q.status !== "ok" || best == null) { scored[s] = { status: q.status ?? "error", error: q.error ?? null }; continue; }
      const v = BigInt(q.amountOut);
      const shortfallBps = Number(((v - best) * 1_000_000n) / best) / 100; // <= 0
      scored[s] = { status: "ok", amountOut: q.amountOut, shortfallBps, ...(q.feeBps ? { feeBps: q.feeBps } : {}) };
    }
    return { ...t, best: best == null ? null : best.toString(), bestBy, quotes: scored };
  });
}

export function summarizeAggregator(slug, scoredTrades) {
  const mine = scoredTrades.map((t) => t.quotes[slug]).filter(Boolean);
  const ok = mine.filter((q) => q.status === "ok");
  const shortfalls = ok.map((q) => q.shortfallBps);
  return {
    trades: mine.length,
    quoted: ok.length,
    matchedBest: ok.filter((q) => q.shortfallBps >= -FAIR_BPS).length,
    typicalShortfallBps: round2(median(shortfalls)),
    worstShortfallBps: shortfalls.length ? round2(Math.min(...shortfalls)) : null,
    feeBps: median(ok.map((q) => q.feeBps).filter(Number.isFinite)),
  };
}

// Worst reading across networks decides the headline label.
const CONTROL_RANK = { single_key: 0, multisig_one_signer: 0, unknown: 1, contract: 1, multisig: 2, timelock: 3, renounced: 4, immutable: 5 };

export function controlKind(r) {
  if (!r) return "unknown";
  if (r.upgradeable === false) return "immutable";
  if (r.upgradeable !== true) return "unknown";
  const c = r.controller ?? {};
  const k = c.kind === "contract" && c.owner ? c.owner.kind : c.kind;
  if (k === "multisig" && Number(c.threshold ?? c.owner?.threshold) === 1) return "multisig_one_signer";
  return k ?? "unknown";
}

export function headlineControl(routers = {}) {
  const readings = Object.values(routers).filter(Boolean);
  if (!readings.length) return { kind: "unknown", delaySeconds: null };
  let worst = readings[0];
  for (const r of readings) if ((CONTROL_RANK[controlKind(r)] ?? 1) < (CONTROL_RANK[controlKind(worst)] ?? 1)) worst = r;
  const delays = readings.map((r) => r.upgradeDelaySeconds).filter((x) => Number.isFinite(x) && x > 0);
  return { kind: controlKind(worst), delaySeconds: delays.length ? Math.min(...delays) : null, reading: worst };
}

/** The public document: only published aggregators, best recomputed among them. */
export function publicView(doc, now = Date.now(), registry = REGISTRY) {
  if (!doc || !Array.isArray(doc.trades)) return null;
  const slugs = publishedSlugs(now, registry).filter((s) => doc.aggregators?.[s]);
  const trades = scoreTrades(doc.trades, slugs);
  const aggregators = {};
  for (const s of slugs) {
    aggregators[s] = {
      ...registry[s],
      slug: s,
      summary: summarizeAggregator(s, trades),
      routers: doc.aggregators[s].routers ?? {},
      control: headlineControl(doc.aggregators[s].routers),
    };
    delete aggregators[s].noticeSentAt;
    delete aggregators[s].agreedAt;
    delete aggregators[s].hold;
  }
  // History keeps raw quotes per day, so each day is re-scored among the
  // aggregators that are public now (a hidden one never sets "best").
  const history = (doc.history ?? []).map((h) => {
    const scored = scoreTrades(h.trades ?? [], slugs);
    return {
      date: h.date,
      aggregators: Object.fromEntries(slugs.filter((s) => scored.some((t) => t.quotes[s])).map((s) => [s, summarizeAggregator(s, scored)])),
    };
  });
  return {
    generatedAt: doc.generatedAt,
    method: doc.method,
    fairWithinBps: FAIR_BPS,
    trades: trades.map((t) => ({ ...t, quotes: Object.fromEntries(Object.entries(t.quotes).filter(([s]) => slugs.includes(s))) })),
    aggregators,
    history,
  };
}

export function rankAggregators(view) {
  // Rank by the share of quotes at the best price, so a missed API call is not
  // counted as a bad price. Fewer than half the trades answered ranks below.
  const enough = (a) => a.summary.quoted > 0 && a.summary.quoted * 2 >= a.summary.trades;
  const share = (a) => (a.summary.quoted ? a.summary.matchedBest / a.summary.quoted : 0);
  return Object.values(view?.aggregators ?? {}).sort((a, b) =>
    (Number(b.summary.quoted > 0) - Number(a.summary.quoted > 0)) ||
    (Number(enough(b)) - Number(enough(a))) ||
    (share(b) - share(a)) ||
    ((b.summary.typicalShortfallBps ?? -1e9) - (a.summary.typicalShortfallBps ?? -1e9)) ||
    a.name.localeCompare(b.name));
}

export function loadAggregators(path = AGGREGATORS_PATH) {
  try {
    const doc = JSON.parse(readFileSync(path, "utf8"));
    return Array.isArray(doc?.trades) ? doc : null;
  } catch {
    return null;
  }
}

// ── rendering ───────────────────────────────────────────────────────────

const esc = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
export const CHAIN_LABEL = { 1: "Ethereum", 8453: "Base", 42161: "Arbitrum" };
const EXPLORER = { 1: "https://etherscan.io/address/", 8453: "https://basescan.org/address/", 42161: "https://arbiscan.io/address/" };
const usd = (n) => `$${Number(n).toLocaleString("en-US")}`;
const pctAbs = (bps) => `${(Math.abs(bps) / 100).toFixed(2)}%`;
const shortfall = (bps) => (bps == null ? "—" : bps > -0.5 ? "best" : `−${pctAbs(bps)}`); // under 0.005% reads as a tie
const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : "—");
const when = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : `${d.toISOString().slice(0, 16).replace("T", " ")} UTC`;
};
const day = (iso) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "—" : d.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
};
const plural = (n, unit) => `${n} ${unit}${n === 1 ? "" : "s"}`;
const duration = (s) => (s % 86400 === 0 ? plural(s / 86400, "day") : s % 3600 === 0 ? plural(s / 3600, "hour") : plural(Math.round(s / 60), "minute"));
const amount = (raw, decimals) => {
  const x = Number(raw) / 10 ** decimals;
  if (!Number.isFinite(x)) return "—";
  return x.toLocaleString("en-US", { maximumFractionDigits: x >= 1000 ? 2 : x >= 1 ? 4 : 6 });
};

function shortfallTone(bps) {
  if (bps == null) return "";
  if (bps >= -FAIR_BPS) return "rc-good";
  if (bps >= -50) return "rc-mid";
  return "rc-bad";
}

export function controlLabel(control) {
  const wait = control.delaySeconds ? `, ${duration(control.delaySeconds)} delay reported` : "";
  switch (control.kind) {
    case "immutable": return { text: "Cannot be changed", tone: "rc-good", note: "No upgrade mechanism found" };
    case "renounced": return { text: "Upgrades disabled", tone: "rc-good", note: "Owner renounced" };
    case "timelock": {
      const c = control.reading?.controller ?? {};
      const d = Number(c.minDelaySeconds ?? c.owner?.minDelaySeconds);
      if (!Number.isFinite(d) || d <= 0) return { text: "Timelock", tone: "rc-mid", note: "Changes are queued first; delay not read" };
      const long = d >= 2 * 86400;
      return { text: `Timelock, ${duration(d)}`, tone: long ? "rc-good" : "rc-mid", note: long ? "Changes wait in public before they apply" : "Changes are queued, but the wait is short" };
    }
    case "multisig": {
      const c = control.reading?.controller ?? {};
      const m = c.kind === "contract" ? c.owner ?? {} : c;
      return { text: `Multisig${m.threshold ? ` ${m.threshold} of ${m.signers ?? "?"}` : ""}`, tone: "rc-mid", note: `Several signers must agree${wait}` };
    }
    case "single_key":
    case "multisig_one_signer":
      return { text: "One key", tone: "rc-bad", note: control.delaySeconds ? `One wallet can change it${wait}` : "One wallet can change it at any time" };
    case "contract": return { text: "Another contract", tone: "", note: "What controls it was not read" };
    default: return { text: "Not determined", tone: "", note: "Our reader could not classify it" };
  }
}

const STYLE = `<style>
.sr-only { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
.rc-stats { display: grid; grid-template-columns: repeat(auto-fit, minmax(190px, 1fr)); border: 1px solid var(--line); }
.rc-stat { padding: 20px 22px; border-right: 1px solid var(--line); display: grid; gap: 6px; align-content: start; }
.rc-stat:last-child { border-right: 0; }
.rc-stat strong { font: 800 32px/1 var(--display); letter-spacing: -.03em; }
.rc-stat span { font-weight: 600; font-size: 14px; }
.rc-stat small { color: var(--muted); font-size: 13px; line-height: 1.45; }
@media (max-width: 620px) { .rc-stat { border-right: 0; border-bottom: 1px solid var(--line); } .rc-stat:last-child { border-bottom: 0; } }
.rc-table td, .rc-table th { padding: 16px 12px; vertical-align: middle; }
.rc-table th.num, .rc-table td.num { text-align: right; font-variant-numeric: tabular-nums; }
.rc-rank { font: 700 15px/1 var(--display); color: var(--muted-2); width: 2.5em; }
.rc-name { font: 700 18px/1.15 var(--display); letter-spacing: -.02em; text-decoration: none; }
.rc-name:hover { text-decoration: underline; text-underline-offset: 4px; }
.rc-alias { display: block; margin-top: 3px; font-size: 13px; color: var(--muted); }
.rc-pill { display: inline-block; font: 600 13px/1 var(--sans); padding: 7px 10px; border: 1px solid currentColor; white-space: nowrap; }
.rc-note { display: block; margin-top: 6px; font-size: 13px; color: var(--muted); line-height: 1.35; }
.rc-good { color: var(--green); }
.rc-mid { color: var(--amber); }
.rc-bad { color: var(--red); }
.rc-good.rc-pill { background: var(--green-soft); }
.rc-mid.rc-pill { background: var(--amber-soft); }
.rc-bad.rc-pill { background: var(--red-soft); }
.rc-more { font-weight: 600; font-size: 14px; white-space: nowrap; }
.rc-legend { display: flex; flex-wrap: wrap; gap: 10px 22px; margin: 14px 0 20px; font-size: 14px; color: var(--muted); }
.rc-legend b { font-weight: 600; }
.rc-list { margin-top: 18px; display: grid; gap: 12px; padding-left: 20px; max-width: 78ch; }
.rc-addr { font: 500 13px/1.3 var(--mono); white-space: nowrap; }
.rc-only-sm { display: none; }
.rc-empty { border: 1px solid var(--line); padding: clamp(24px, 4vw, 44px); max-width: 760px; }
.rc-empty h2 { font-size: clamp(26px, 2.6vw, 36px); }
.rc-empty p { margin-top: 14px; }
@media (max-width: 760px) {
  .rc-table .rc-hide-sm { display: none; }
  .rc-table td, .rc-table th { padding: 12px 6px; font-size: 14px; }
  .rc-table .rc-only-sm { display: block; margin: 3px 0 0; }
  .rc-cards thead { display: none; }
  .rc-cards, .rc-cards tbody { display: block; }
  .rc-cards tr { display: grid; grid-template-columns: 26px 1fr auto auto; grid-template-areas: "rank name best typ" "rank ctl ctl ctl"; column-gap: 14px; row-gap: 12px; padding: 18px 0; border-bottom: 1px solid var(--line); }
  .rc-cards td { display: block; padding: 0; border: 0; }
  .rc-cards .rc-rank { grid-area: rank; padding-top: 3px; }
  .rc-cards .rc-c-name { grid-area: name; }
  .rc-cards .rc-c-best { grid-area: best; }
  .rc-cards .rc-c-typ { grid-area: typ; }
  .rc-cards .rc-c-none { grid-area: best / best / typ / typ; text-align: right; font-size: 13px; }
  .rc-cards .rc-c-ctl { grid-area: ctl; }
  .rc-cards td[data-label]::before { content: attr(data-label); display: block; font: 500 11px/1.2 var(--sans); color: var(--muted-2); margin-bottom: 4px; white-space: nowrap; }
  .rc-cards .rc-hide-sm { display: none; }
  .rc-cards .rc-note { display: inline; margin: 0 0 0 8px; }
}
</style>`;

function stat(value, label, note) {
  return `<div class="rc-stat"><strong>${esc(value)}</strong><span>${esc(label)}</span>${note ? `<small>${esc(note)}</small>` : ""}</div>`;
}

function head(eyebrow, title, lead, extra = "") {
  return `<div class="wrap page-head">
    <p class="eyebrow">${esc(eyebrow)}</p>
    <h1>${esc(title)}</h1>
    <p class="lead">${lead}</p>${extra}
  </div>`;
}

const METHOD_HTML = `<ul class="rc-list lead">
  <li><b>Same trades, same moment.</b> Every day we ask each aggregator's public quote API for the same ${"{TRADES}"} trades (USDC to WETH and back, $1,000 and $10,000, on Base, Arbitrum and Ethereum), all at once, and compare what each one says you would receive.</li>
  <li><b>Quotes, not fills.</b> A quote is the aggregator's own estimate. We do not trade, so slippage and gas are not included. CoW Swap takes its network fee out of the trade; we add it back so it compares fairly with aggregators where you pay gas separately.</li>
  <li><b>As offered to anyone.</b> We call each API as an anonymous caller with no partner key. Any fee the API adds by default is included, because that is what an ordinary caller would get.</li>
  <li><b>Who can change the router.</b> We read the router contract each quote asks you to approve, straight from the chain: is it a proxy, and who can replace its code (one key, a multisig, a timelock, or nobody). A reported delay is what the contract says about itself; we do not prove it is enforced.</li>
  <li><b>One day is one sample.</b> Prices move by the second. Look at the history before drawing a conclusion. This is a measurement, not advice.</li>
</ul>`;

// Contact for corrections comes from the server's env, never from the code.
const CONTACT_HREF = process.env.VERIFY402_CONTACT_EMAIL
  ? `mailto:${encodeURI(process.env.VERIFY402_CONTACT_EMAIL)}?subject=Aggregator%20report%20card`
  : "https://github.com/a32116150-ctrl/verify402/issues/new?title=Aggregator%20report%20card%20correction";

const FAIRNESS_HTML =`<p class="small" style="margin-top:18px">Every aggregator is sent its own row ${NOTICE_DAYS} days before it first appears here, and can ask for a correction at any time. If you work at one of them, <a class="textlink" href="${CONTACT_HREF}">write to us</a>. We fix mistakes publicly.</p>`;

export function renderIndexMain(view) {
  const ranked = rankAggregators(view);
  const tradesN = view?.trades?.length ?? 12;
  const eyebrow = "Updated daily · public quotes · read from the chain";
  const title = "Swap aggregator report card";
  const lead = "Who gave the best price today, and who can change the contract you approve your tokens to. Same trades, same moment, every aggregator, every day.";
  if (!view || ranked.length === 0) {
    return `${STYLE}${head(eyebrow, title, lead)}
  <section class="tight"><div class="wrap">
    <div class="rc-empty">
      <h2>The first edition is being checked.</h2>
      <p class="lead">Before anything is published, each aggregator gets its own results and ${NOTICE_DAYS} days to correct us. The report card goes live once that is done.</p>
      <p class="small muted" style="margin-top:18px">Meanwhile, our own price accuracy is public every day: <a class="textlink" href="/accuracy">see how close verify402's prices are</a>.</p>
    </div>
  </div></section>`;
  }
  const leader = ranked.find((a) => a.summary.quoted > 0) ?? ranked[0];
  const oneKey = ranked.filter((a) => ["single_key", "multisig_one_signer"].includes(a.control.kind)).length;
  const immutable = ranked.filter((a) => ["immutable", "renounced"].includes(a.control.kind) || (a.control.kind === "timelock" && controlLabel(a.control).tone === "rc-good")).length;
  const rows = ranked.map((a, i) => {
    const s = a.summary;
    const c = controlLabel(a.control);
    const sub = [a.alias, s.feeBps ? `quotes include a ${pctAbs(s.feeBps)} fee` : null].filter(Boolean).join(" · ");
    const name = `<a class="rc-name" href="/aggregators/${esc(a.slug)}">${esc(a.name)}</a>${sub ? `<span class="rc-alias">${esc(sub)}</span>` : ""}`;
    if (!s.quoted) {
      const nc = Object.keys(a.routers).length ? c : { text: "Not read this run", tone: "", note: "No quote, so no router to read" };
      return `<tr>
  <td class="rc-rank">—</td>
  <td class="rc-c-name">${name}</td>
  <td colspan="3" class="muted rc-c-none">No quotes this run (the API did not answer)</td>
  <td class="rc-c-ctl"><span class="rc-pill ${nc.tone}">${esc(nc.text)}</span><span class="rc-note">${esc(nc.note)}</span></td>
  <td class="rc-hide-sm"><a class="rc-more" href="/aggregators/${esc(a.slug)}">Details →</a></td>
</tr>`;
    }
    return `<tr>
  <td class="rc-rank">${i + 1}</td>
  <td class="rc-c-name">${name}</td>
  <td class="num rc-c-best" data-label="Best price"><strong>${esc(s.matchedBest)}</strong><span class="muted"> / ${esc(s.quoted)}</span></td>
  <td class="num rc-c-typ ${shortfallTone(s.typicalShortfallBps)}" data-label="Typical gap">${esc(shortfall(s.typicalShortfallBps))}</td>
  <td class="num rc-hide-sm ${shortfallTone(s.worstShortfallBps)}">${esc(shortfall(s.worstShortfallBps))}</td>
  <td class="rc-c-ctl"><span class="rc-pill ${c.tone}">${esc(c.text)}</span><span class="rc-note">${esc(c.note)}</span></td>
  <td class="rc-hide-sm"><a class="rc-more" href="/aggregators/${esc(a.slug)}">Details →</a></td>
</tr>`;
  }).join("\n");
  return `${STYLE}${head(eyebrow, title, lead)}
  <section class="tight">
    <div class="wrap">
      <p class="small muted" style="margin-bottom:14px">Last run: ${esc(when(view.generatedAt))} · ${esc(ranked.length)} aggregators · ${esc(tradesN)} trades each · <a class="textlink" href="/aggregators.json">raw data (JSON)</a></p>
      <div class="rc-stats">
        ${stat(leader.name, "Best price most often today", `${leader.summary.matchedBest} of ${leader.summary.quoted} trades within 0.10% of the best quote`)}
        ${stat(String(ranked.length), "Aggregators compared", "Base, Arbitrum and Ethereum")}
        ${stat(String(oneKey), "Routers one wallet can change", "on at least one network")}
        ${stat(String(immutable), "Routers that cannot change quietly", "no upgrade, or a timelock of 2 days or more")}
      </div>
    </div>
  </section>

  <section class="tight">
    <div class="wrap">
      <div class="sec-head"><p class="eyebrow">Today's ranking</p><h2>Price and control, side by side.</h2></div>
      <div class="rc-legend">
        <span><b>Best price</b>: trades where it was within 0.10% of the best quote any aggregator gave</span>
        <span><b>Typical / worst</b>: how far below the best quote it was</span>
      </div>
      <div class="table-wrap">
        <table class="table rc-table rc-cards">
          <thead><tr><th>#</th><th>Aggregator</th><th class="num">Best price</th><th class="num">Typical gap</th><th class="num rc-hide-sm">Worst gap</th><th>Who can change the router</th><th class="rc-hide-sm"><span class="sr-only">Details</span></th></tr></thead>
          <tbody>
${rows}
          </tbody>
        </table>
      </div>
    </div>
  </section>

  <section class="soft">
    <div class="wrap">
      <div class="sec-head"><p class="eyebrow">Method</p><h2>How we measure, and what it cannot tell you.</h2></div>
      ${METHOD_HTML.replace("{TRADES}", esc(tradesN))}
      ${FAIRNESS_HTML}
    </div>
  </section>`;
}

export function renderDetailMain(view, slug) {
  const a = view?.aggregators?.[slug];
  if (!a) return null;
  const s = a.summary;
  const c = controlLabel(a.control);
  const rank = rankAggregators(view).findIndex((x) => x.slug === slug) + 1;
  const total = Object.keys(view.aggregators).length;

  const tradeRows = view.trades.map((t) => {
    const q = t.quotes[slug];
    const chain = CHAIN_LABEL[t.chainId] ?? t.chain;
    if (!q || q.status !== "ok") {
      return `<tr><td class="rc-hide-sm">${esc(chain)}</td><td>${esc(t.pair)}<span class="rc-note rc-only-sm">${esc(chain)}</span></td><td class="num">${esc(usd(t.sizeUsd))}</td><td colspan="3" class="muted">No quote this run${q?.error ? `: ${esc(q.error)}` : ""}</td></tr>`;
    }
    const bestName = t.bestBy === slug ? "this aggregator" : (view.aggregators[t.bestBy]?.name ?? "—");
    return `<tr>
  <td class="rc-hide-sm">${esc(chain)}</td>
  <td>${esc(t.pair)}<span class="rc-note rc-only-sm">${esc(chain)}</span></td>
  <td class="num">${esc(usd(t.sizeUsd))}</td>
  <td class="num">${esc(amount(q.amountOut, t.decimalsOut))} <span class="muted">${esc(t.symbolOut)}</span></td>
  <td class="rc-hide-sm">${esc(bestName)}</td>
  <td class="num ${shortfallTone(q.shortfallBps)}">${esc(shortfall(q.shortfallBps))}</td>
</tr>`;
  }).join("\n");

  const routerRows = Object.entries(a.routers).map(([chainId, r]) => {
    const one = controlLabel({ kind: controlKind(r), delaySeconds: r?.upgradeDelaySeconds ?? null, reading: r });
    const addr = r?.address;
    const link = addr ? `<a class="rc-addr textlink" href="${EXPLORER[chainId] ?? "#"}${esc(addr)}" rel="noopener nofollow">${esc(short(addr))}</a>` : "—";
    const pattern = r?.pattern === "diamond" ? "Diamond (modular)" : r?.pattern === "uups" ? "Upgradeable proxy (UUPS)" : r?.pattern === "transparent" ? "Upgradeable proxy (transparent)" : r?.pattern === "beacon" ? "Beacon proxy" : r?.upgradeable === false ? "Plain contract" : "—";
    // Show the account that really decides: through an admin contract, its owner.
    const ctl = r?.controller ?? {};
    const eff = ctl.kind === "contract" && ctl.owner?.address ? ctl.owner : ctl;
    const link2 = (x) => `<a class="rc-addr textlink" href="${EXPLORER[chainId] ?? "#"}${esc(x)}" rel="noopener nofollow">${esc(short(x))}</a>`;
    const who = eff?.address ? `${link2(eff.address)}${eff !== ctl ? `<span class="rc-note">via admin contract ${esc(short(ctl.address))}</span>` : ""}` : "—";
    return `<tr>
  <td>${esc(CHAIN_LABEL[chainId] ?? chainId)}</td>
  <td>${link}</td>
  <td class="rc-hide-sm">${esc(pattern)}</td>
  <td><span class="rc-pill ${one.tone}">${esc(one.text)}</span><span class="rc-note">${esc(one.note)}</span></td>
  <td class="rc-hide-sm">${who}</td>
</tr>`;
  }).join("\n");

  const hist = [...(view.history ?? [])].reverse().slice(0, 14).filter((h) => h.aggregators?.[slug]);
  const histHtml = hist.length > 1 ? `<section class="tight">
    <div class="wrap">
      <div class="sec-head"><p class="eyebrow">Day by day</p><h2>The last ${hist.length} runs.</h2></div>
      <div class="table-wrap" style="margin-top:16px">
        <table class="table rc-table">
          <thead><tr><th>Date</th><th class="num">Best price</th><th class="num">Typical gap</th><th class="num">Worst gap</th></tr></thead>
          <tbody>
${hist.map((h) => { const x = h.aggregators[slug]; return `<tr><td>${esc(h.date)}</td><td class="num">${esc(x.matchedBest)} / ${esc(x.quoted)}</td><td class="num ${shortfallTone(x.typicalShortfallBps)}">${esc(shortfall(x.typicalShortfallBps))}</td><td class="num ${shortfallTone(x.worstShortfallBps)}">${esc(shortfall(x.worstShortfallBps))}</td></tr>`; }).join("\n")}
          </tbody>
        </table>
      </div>
    </div>
  </section>` : "";

  return `${STYLE}${head(
    `Report card · updated ${day(view.generatedAt)}`,
    `${a.name}: price and router control`,
    `How ${esc(a.name)}'s quotes compared with ${total - 1} other aggregators today, and who can change the router contract its quotes ask you to approve.`,
    `\n    <p class="small" style="margin-top:22px"><a class="textlink" href="/aggregators">← All aggregators</a> · <a class="textlink" href="${esc(a.site)}" rel="noopener nofollow">${esc(a.site.replace(/^https:\/\//, ""))}</a></p>`,
  )}
  <section class="tight">
    <div class="wrap">
      <div class="rc-stats">
        ${stat(`#${rank} of ${total}`, "Rank today", "by share of quotes at the best price")}
        ${stat(`${s.matchedBest} / ${s.quoted}`, "Best price", "within 0.10% of the best quote")}
        ${stat(shortfall(s.typicalShortfallBps), "Typical gap", "below the best quote")}
        ${stat(c.text, "Who can change the router", c.note)}
      </div>
    </div>
  </section>

  <section class="tight">
    <div class="wrap">
      <div class="sec-head"><p class="eyebrow">Every trade, this run</p><h2>Quote by quote.</h2></div>
      ${s.feeBps ? `<p class="small" style="margin-top:12px">${esc(a.name)}'s API adds a ${esc(pctAbs(s.feeBps))} fee to quotes for callers without a partner key. It is included below, because that is what an ordinary caller receives.</p>` : ""}
      <p class="small muted" style="margin:12px 0 18px">Gap = how much less this quote paid than the best quote from any aggregator for the same trade at the same moment. "best" means it was the best, or tied.</p>
      <div class="table-wrap">
        <table class="table rc-table">
          <thead><tr><th class="rc-hide-sm">Network</th><th>Trade</th><th class="num">Size</th><th class="num">You receive</th><th class="rc-hide-sm">Best quote from</th><th class="num">Gap</th></tr></thead>
          <tbody>
${tradeRows}
          </tbody>
        </table>
      </div>
    </div>
  </section>

  <section class="tight">
    <div class="wrap">
      <div class="sec-head"><p class="eyebrow">Read from the chain</p><h2>The router you approve.</h2></div>
      <p class="small muted" style="margin:12px 0 18px">When you swap through ${esc(a.name)}, you approve your tokens to this contract. If its code can be replaced, whoever controls the replacement controls what happens to approved tokens.</p>
      <div class="table-wrap">
        <table class="table rc-table">
          <thead><tr><th>Network</th><th>Router</th><th class="rc-hide-sm">Type</th><th>Who can change it</th><th class="rc-hide-sm">Controller</th></tr></thead>
          <tbody>
${routerRows || `<tr><td colspan="5" class="muted">No router address in this run's quotes.</td></tr>`}
          </tbody>
        </table>
      </div>
    </div>
  </section>
  ${histHtml}
  <section class="soft">
    <div class="wrap">
      <div class="sec-head"><p class="eyebrow">Method</p><h2>How we measure.</h2></div>
      ${METHOD_HTML.replace("{TRADES}", esc(view.trades.length))}
      ${FAIRNESS_HTML}
    </div>
  </section>`;
}

function setMeta(template, title, description) {
  return template
    .replace(/<title>[^<]*<\/title>/, `<title>${esc(title)}</title>`)
    .replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${esc(description)}">`);
}

export function renderIndexPage(template, view) {
  const empty = !view || rankAggregators(view).length === 0;
  let html = setMeta(template, "Swap aggregator report card — verify402",
    "Daily, independent comparison of swap aggregators: who gave the best price for the same trades, and who can change the router contract you approve.");
  if (empty) html = html.replace("</head>", `<meta name="robots" content="noindex">\n</head>`);
  return html.replace("<!--AGGREGATORS_MAIN-->", renderIndexMain(view));
}

export function renderDetailPage(template, view, slug) {
  const main = renderDetailMain(view, slug);
  if (!main) return null;
  const a = view.aggregators[slug];
  const c = controlLabel(a.control);
  const html = setMeta(template, `${a.name} price and router control — verify402 report card`,
    `${a.name} today: best price on ${a.summary.matchedBest} of ${a.summary.quoted} trades; router control: ${c.text.toLowerCase()}. Independent daily measurement.`);
  return html.replace("<!--AGGREGATORS_MAIN-->", main);
}
