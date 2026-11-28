#!/usr/bin/env node
// Daily swap-aggregator scan for the public /aggregators report card.
//
// For each trade (USDC <-> WETH, $1,000 and $10,000, on Base, Arbitrum and
// Ethereum) it asks every aggregator's public quote API at the same moment,
// as an anonymous caller. Then it reads, from the chain, who can replace the
// code of each router those quotes point to.
//
// Measures every aggregator, publishes none by itself: src/aggregators.mjs
// decides what may be shown. Keeps 90 days of raw quotes as history.
//
// usage: node scripts/aggregator-scan.mjs [--out path] [--dry]

import { readFileSync, writeFileSync, renameSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { CHAINS } from "../src/config.mjs";
import { clientFor } from "../src/measure.mjs";
import { readUpgradeControl, classifyController } from "../src/upgrade-control.mjs";
import { AGGREGATORS_PATH, REGISTRY } from "../src/aggregators.mjs";

const args = process.argv.slice(2);
const OUT = args.includes("--out") ? args[args.indexOf("--out") + 1] : AGGREGATORS_PATH;
const DRY = args.includes("--dry");
const CHAIN_IDS = [8453, 42161, 1];
const SIZES_USD = [1000, 10000];
const HISTORY_DAYS = 90;
const TAKER = "0x1111111111111111111111111111111111111111"; // placeholder; quotes only, nothing is signed
const UA = { "user-agent": "verify402-report-card/1 (+https://vex402.online/aggregators)" };

async function getJson(url, init = {}) {
  const r = await fetch(url, { ...init, headers: { ...UA, ...(init.headers ?? {}) }, signal: AbortSignal.timeout(20_000) });
  const text = await r.text();
  let j;
  try { j = JSON.parse(text); } catch { throw new Error(`HTTP ${r.status}`); }
  if (!r.ok) throw new Error(`HTTP ${r.status}${j?.message ? `: ${String(j.message).slice(0, 80)}` : j?.description ? `: ${String(j.description).slice(0, 80)}` : ""}`);
  return j;
}
const post = (url, body) => getJson(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

// Each returns { amountOut: bigint, router: address|null }.
const ADAPTERS = {
  kyberswap: {
    slug: { 1: "ethereum", 8453: "base", 42161: "arbitrum" },
    async quote(c, i, o, amt) {
      const j = await getJson(`https://aggregator-api.kyberswap.com/${this.slug[c]}/api/v1/routes?tokenIn=${i.address}&tokenOut=${o.address}&amountIn=${amt}`, { headers: { "x-client-id": "verify402" } });
      const out = j?.data?.routeSummary?.amountOut;
      if (!out) throw new Error("no amountOut");
      return { amountOut: BigInt(out), router: j.data.routerAddress ?? null };
    },
  },
  openocean: {
    slug: { 1: "eth", 8453: "base", 42161: "arbitrum" },
    async quote(c, i, o, amt) {
      const j = await getJson(`https://open-api.openocean.finance/v4/${this.slug[c]}/swap?inTokenAddress=${i.address}&outTokenAddress=${o.address}&amountDecimals=${amt}&gasPriceDecimals=1000000000&slippage=1&account=${TAKER}`);
      const out = j?.data?.outAmount;
      if (!out) throw new Error(`no outAmount (${j?.code ?? "?"})`);
      return { amountOut: BigInt(out), router: j.data.to ?? null };
    },
  },
  velora: {
    async quote(c, i, o, amt) {
      const j = await getJson(`https://api.paraswap.io/prices?srcToken=${i.address}&destToken=${o.address}&amount=${amt}&srcDecimals=${i.decimals}&destDecimals=${o.decimals}&side=SELL&network=${c}`);
      const pr = j?.priceRoute;
      if (!pr?.destAmount) throw new Error("no destAmount");
      return { amountOut: BigInt(pr.destAmount), router: pr.contractAddress ?? null };
    },
  },
  lifi: {
    async quote(c, i, o, amt) {
      const j = await getJson(`https://li.quest/v1/quote?fromChain=${c}&toChain=${c}&fromToken=${i.address}&toToken=${o.address}&fromAmount=${amt}&fromAddress=${TAKER}`);
      const out = j?.estimate?.toAmount;
      if (!out) throw new Error("no toAmount");
      const fee = (j.estimate?.feeCosts ?? []).filter((f) => f.included).reduce((n, f) => n + Number(f.percentage || 0), 0);
      return { amountOut: BigInt(out), router: j.transactionRequest?.to ?? j.estimate?.approvalAddress ?? null, feeBps: fee ? Math.round(fee * 10000) : null };
    },
  },
  cowswap: {
    slug: { 1: "mainnet", 8453: "base", 42161: "arbitrum_one" },
    router: "0x9008D19f58AAbD9eD0D60971565AA8510560ab41", // GPv2Settlement, same address on every network
    async quote(c, i, o, amt) {
      const j = await post(`https://api.cow.fi/${this.slug[c]}/api/v1/quote`, {
        sellToken: i.address, buyToken: o.address, from: TAKER, receiver: TAKER,
        kind: "sell", sellAmountBeforeFee: amt.toString(), signingScheme: "eip712",
      });
      const q = j?.quote;
      if (!q?.buyAmount || !q?.sellAmount) throw new Error("no quote");
      // CoW takes the network fee out of the sell amount. Add it back
      // (scale to the full amount) so it compares with gas-paid-separately quotes.
      const gross = (BigInt(q.buyAmount) * amt) / BigInt(q.sellAmount);
      return { amountOut: gross, router: this.router };
    },
  },
  fly: {
    slug: { 1: "ethereum", 8453: "base", 42161: "arbitrum" },
    async quote(c, i, o, amt) {
      const j = await getJson(`https://api.fly.trade/aggregator/quote?network=${this.slug[c]}&fromTokenAddress=${i.address}&toTokenAddress=${o.address}&sellAmount=${amt}&slippage=0.005&fromAddress=${TAKER}&toAddress=${TAKER}&gasless=false`);
      if (!j?.amountOut) throw new Error("no amountOut");
      return { amountOut: BigInt(j.amountOut), router: j.targetAddress ?? null };
    },
  },
  bebop: {
    slug: { 1: "ethereum", 8453: "base", 42161: "arbitrum" },
    async quote(c, i, o, amt) {
      const j = await getJson(`https://api.bebop.xyz/router/${this.slug[c]}/v1/quote?sell_tokens=${i.address}&buy_tokens=${o.address}&sell_amounts=${amt}&taker_address=${TAKER}&approval_type=Standard&skip_validation=true&gasless=false`);
      let best = null;
      for (const r of j?.routes ?? []) {
        const b = r?.quote?.buyTokens?.[o.address] ?? Object.values(r?.quote?.buyTokens ?? {})[0];
        if (!b?.amount) continue;
        const v = BigInt(b.amount);
        if (!best || v > best.amountOut) best = { amountOut: v, router: r.quote.settlementAddress ?? r.quote.tx?.to ?? null };
      }
      if (!best) throw new Error(j?.error?.message || "no route");
      return best;
    },
  },
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const tok = (c, sym) => ({ symbol: sym, ...CHAINS[c].tokens[sym] });

async function quoteAll(c, from, to, amountIn) {
  const slugs = Object.keys(REGISTRY);
  const results = await Promise.all(slugs.map(async (s) => {
    let last;
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        const q = await ADAPTERS[s].quote(c, from, to, amountIn);
        return [s, { status: "ok", amountOut: q.amountOut.toString(), router: q.router, ...(q.feeBps ? { feeBps: q.feeBps } : {}) }];
      } catch (e) {
        last = e;
        if (!/HTTP 429|HTTP 5\d\d|timeout|aborted/i.test(String(e?.message || e))) break;
        await sleep(4000 * (attempt + 1)); // rate-limited or flaky: back off politely
      }
    }
    return [s, { status: "error", error: String(last?.message || last).slice(0, 120) }];
  }));
  return Object.fromEntries(results);
}

// ── diamond (EIP-2535) support: our shared reader skips diamonds ──
const FACET_ADDRESSES = "0x52ef6b2c";
const OWNER = "0x8da5cb5b";
async function readControl(client, address) {
  const r = await readUpgradeControl(client, address, { timeoutMs: 12_000 });
  if (r.upgradeable !== false) return r;
  try {
    const facets = await client.call({ to: address, data: FACET_ADDRESSES });
    if (facets?.data && facets.data.length > 130) {
      const ownerRaw = await client.call({ to: address, data: OWNER }).then((x) => x?.data).catch(() => null);
      const owner = ownerRaw && ownerRaw.length >= 66 ? `0x${ownerRaw.slice(-40)}`.toLowerCase() : null;
      return { address: address.toLowerCase(), upgradeable: true, pattern: "diamond",
        controller: owner && !/^0x0{40}$/.test(owner) ? await classifyController(client, owner) : { kind: "unknown", address: null } };
    }
  } catch {}
  return r;
}

const generatedAt = new Date().toISOString();
const trades = [];
const routerSeen = {}; // slug -> chainId -> address
for (const c of CHAIN_IDS) {
  const usdc = tok(c, "USDC");
  const weth = tok(c, CHAINS[c].gasToken);
  let wethPerUsd = null;
  for (const dir of ["buy", "sell"]) {
    for (const size of SIZES_USD) {
      const [from, to] = dir === "buy" ? [usdc, weth] : [weth, usdc];
      let amountIn;
      if (dir === "buy") amountIn = BigInt(size) * 10n ** BigInt(usdc.decimals);
      else if (wethPerUsd) amountIn = BigInt(Math.round(wethPerUsd * size * 1e6)) * 10n ** BigInt(weth.decimals - 6);
      else continue;
      if (trades.length) await sleep(2500);
      const quotes = await quoteAll(c, from, to, amountIn);
      const outs = Object.values(quotes).filter((q) => q.status === "ok").map((q) => BigInt(q.amountOut)).sort((a, b) => (a < b ? -1 : 1));
      if (dir === "buy" && size === SIZES_USD[0] && outs.length) wethPerUsd = Number(outs[Math.floor(outs.length / 2)]) / 1e18 / size;
      for (const [s, q] of Object.entries(quotes)) {
        if (q.router) (routerSeen[s] ??= {})[c] ??= q.router;
        delete q.router;
      }
      trades.push({ chainId: c, chain: CHAINS[c].name, pair: `${from.symbol}→${to.symbol}`, sizeUsd: size,
        amountIn: amountIn.toString(), symbolOut: to.symbol, decimalsOut: to.decimals, quotes });
    }
  }
}

const aggregators = {};
for (const s of Object.keys(REGISTRY)) {
  const routers = {};
  for (const [c, addr] of Object.entries(routerSeen[s] ?? {})) {
    routers[c] = await readControl(clientFor(Number(c)), addr);
  }
  aggregators[s] = { routers };
}

let history = [];
try { history = JSON.parse(readFileSync(OUT, "utf8")).history ?? []; } catch {}
const date = generatedAt.slice(0, 10);
const slim = trades.map((t) => ({ chainId: t.chainId, pair: t.pair, sizeUsd: t.sizeUsd,
  quotes: Object.fromEntries(Object.entries(t.quotes).map(([s, q]) => [s, q.status === "ok" ? { status: "ok", amountOut: q.amountOut } : { status: q.status }])) }));
history = [...history.filter((h) => h.date !== date), { date, trades: slim }].slice(-HISTORY_DAYS);

const doc = {
  spec: "verify402/aggregators@1",
  generatedAt,
  method: "Same trades at the same moment from each aggregator's public quote API, called anonymously with no partner key. CoW Swap's network fee is added back. Router control read from the chain (EIP-1967 / ZeppelinOS proxies, beacons, UUPS owner, EIP-2535 diamonds).",
  trades,
  aggregators,
  history,
};

const okCount = trades.reduce((n, t) => n + Object.values(t.quotes).filter((q) => q.status === "ok").length, 0);
const all = trades.length * Object.keys(REGISTRY).length;
if (DRY) {
  console.log(JSON.stringify(doc, null, 2));
} else {
  mkdirSync(dirname(OUT), { recursive: true });
  writeFileSync(`${OUT}.tmp`, JSON.stringify(doc, null, 2));
  renameSync(`${OUT}.tmp`, OUT);
}
console.error(`aggregator-scan: ${trades.length} trades, ${okCount}/${all} quotes ok -> ${DRY ? "stdout" : OUT}`);
for (const s of Object.keys(REGISTRY)) {
  const errs = trades.map((t) => t.quotes[s]).filter((q) => q.status !== "ok");
  if (errs.length) console.error(`  ${s}: ${errs.length} failed (${errs[0].error})`);
}
