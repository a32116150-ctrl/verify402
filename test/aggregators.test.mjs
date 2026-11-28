// Aggregator report card: publish gate, scoring and rendering. No network.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  isPublished, publishedSlugs, scoreTrades, summarizeAggregator, publicView,
  rankAggregators, controlLabel, headlineControl, renderIndexPage, renderDetailPage, NOTICE_DAYS,
} from "../src/aggregators.mjs";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-20T12:00:00Z");
const tpl = readFileSync(new URL("../src/site/aggregators.html", import.meta.url), "utf8");

const REG = {
  a: { name: "Alpha", site: "https://a.example", noticeSentAt: "2026-12-01", agreedAt: null, hold: false },
  b: { name: "Beta", site: "https://b.example", noticeSentAt: null, agreedAt: "2026-12-19", hold: false },
  c: { name: "Gamma", site: "https://c.example", noticeSentAt: "2026-12-18", agreedAt: null, hold: false }, // notice too recent
  d: { name: "Delta", site: "https://d.example", noticeSentAt: "2026-11-01", agreedAt: null, hold: true }, // on hold
};

const trade = (quotes) => ({ chainId: 8453, chain: "base", pair: "USDC→WETH", sizeUsd: 1000, amountIn: "1000000000", symbolOut: "WETH", decimalsOut: 18, quotes });
const ok = (v) => ({ status: "ok", amountOut: String(v) });

const DOC = {
  generatedAt: "2026-12-20T06:00:00Z",
  trades: [
    trade({ a: ok(1000), b: ok(990), c: ok(2000), d: ok(5000) }),
    trade({ a: ok(1000), b: ok(1000), c: { status: "error", error: "HTTP 429" } }),
  ],
  aggregators: {
    a: { routers: { 8453: { address: "0xaaa", upgradeable: false } } },
    b: { routers: { 8453: { address: "0xbbb", upgradeable: true, pattern: "uups", controller: { kind: "single_key", address: "0x111" } } } },
    c: { routers: {} },
    d: { routers: {} },
  },
  history: [{ date: "2026-12-19", trades: [{ quotes: { a: ok(10), b: ok(20), c: ok(99) } }] }],
};

test("publish gate: notice period, early agreement, hold", () => {
  assert.equal(isPublished("a", NOW, REG), true); // 19 days after notice
  assert.equal(isPublished("b", NOW, REG), true); // agreed
  assert.equal(isPublished("c", NOW, REG), false); // only 2 days after notice
  assert.equal(isPublished("d", NOW, REG), false); // hold wins
  assert.equal(isPublished("a", Date.parse("2026-12-01") + (NOTICE_DAYS - 1) * DAY, REG), false);
  assert.deepEqual(publishedSlugs(NOW, REG), ["a", "b"]);
});

test("hidden aggregators never set the best quote or appear in the public view", () => {
  const v = publicView(DOC, NOW, REG);
  assert.deepEqual(Object.keys(v.aggregators).sort(), ["a", "b"]);
  assert.equal(v.trades[0].best, "1000"); // c (2000) and d (5000) ignored
  assert.equal(v.trades[0].bestBy, "a");
  for (const t of v.trades) assert.deepEqual(Object.keys(t.quotes).sort(), ["a", "b"]);
  const json = JSON.stringify(v);
  assert.ok(!json.includes("Gamma") && !json.includes("Delta"));
  assert.ok(!json.includes("noticeSentAt") && !json.includes("agreedAt"));
  // history re-scored without c
  assert.equal(v.history[0].aggregators.b.matchedBest, 1);
  assert.equal(v.history[0].aggregators.c, undefined);
});

test("shortfall and summary arithmetic", () => {
  const scored = scoreTrades(DOC.trades, ["a", "b"]);
  assert.equal(scored[0].quotes.b.shortfallBps, -100);
  const s = summarizeAggregator("b", scored);
  assert.deepEqual([s.quoted, s.matchedBest, s.worstShortfallBps], [2, 1, -100]);
});

test("ranking puts more best prices first and no-quote aggregators last", () => {
  const v = publicView(DOC, NOW, REG);
  assert.deepEqual(rankAggregators(v).map((a) => a.slug), ["a", "b"]);
  v.aggregators.z = { slug: "z", name: "Zero", summary: { quoted: 0, matchedBest: 0, typicalShortfallBps: null } };
  assert.equal(rankAggregators(v).at(-1).slug, "z");
});

test("control labels", () => {
  assert.equal(controlLabel(headlineControl({ 1: { upgradeable: false } })).text, "Cannot be changed");
  assert.equal(controlLabel(headlineControl({ 1: { upgradeable: true, controller: { kind: "single_key" } } })).text, "One key");
  const tl = (s) => controlLabel(headlineControl({ 1: { upgradeable: true, controller: { kind: "timelock", minDelaySeconds: s } } }));
  assert.equal(tl(604800).text, "Timelock, 7 days");
  assert.equal(tl(604800).tone, "rc-good");
  assert.equal(tl(10800).text, "Timelock, 3 hours");
  assert.equal(tl(10800).tone, "rc-mid");
  // worst reading across networks wins
  const mixed = headlineControl({ 1: { upgradeable: false }, 8453: { upgradeable: true, controller: { kind: "single_key" } } });
  assert.equal(mixed.kind, "single_key");
  // admin contract owned by one key counts as one key
  assert.equal(headlineControl({ 1: { upgradeable: true, controller: { kind: "contract", owner: { kind: "single_key" } } } }).kind, "single_key");
});

test("index page: empty state is noindex and names nobody", () => {
  const html = renderIndexPage(tpl, publicView(DOC, NOW, {}));
  assert.match(html, /<meta name="robots" content="noindex">/);
  assert.match(html, /first edition is being checked/);
  assert.ok(!html.includes("Alpha"));
});

test("index and detail pages render published rows, escape names, 404 hidden ones", () => {
  const reg = { ...REG, a: { ...REG.a, name: "Al<script>pha" } };
  const v = publicView(DOC, NOW, reg);
  const html = renderIndexPage(tpl, v);
  assert.ok(!html.includes("noindex"));
  assert.ok(html.includes("Al&lt;script&gt;pha"));
  assert.ok(!html.includes("<script>pha"));
  assert.ok(html.includes('href="/aggregators/b"'));
  assert.ok(!html.includes("/aggregators/c"));
  const detail = renderDetailPage(tpl, v, "b");
  assert.match(detail, /<title>Beta price and router control/);
  assert.match(detail, /One key/);
  assert.equal(renderDetailPage(tpl, v, "c"), null);
});
