import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { recordVerdict, followUp, outcomeSummary, fateOf } from "../src/token-outcomes.mjs";

const DAY = 86_400_000;
const check = (address, price, liq) => ({ chain: "base", address, score: 70, verdict: { rules: "verify402/rules@1" }, market: { priceUsd: price, liquidityUsd: liq }, token: { ageMinutes: 1440 } });

test("fate: gone, crashed or alive", () => {
  assert.equal(fateOf({ price: 1, liq: 100_000 }, null), "dead");
  assert.equal(fateOf({ price: 1, liq: 100_000 }, { price: 0.05, liq: 50_000 }), "dead");
  assert.equal(fateOf({ price: 1, liq: 100_000 }, { price: 1, liq: 500 }), "dead");
  assert.equal(fateOf({ price: 1, liq: 100_000 }, { price: 0.4, liq: 90_000 }), "crashed");
  assert.equal(fateOf({ price: 1, liq: 100_000 }, { price: 1.3, liq: 120_000 }), "alive");
});

test("verdicts are remembered once a day and followed up after 7 and 30 days", async () => {
  const handle = new DatabaseSync(":memory:");
  const t0 = Date.UTC(2026, 10, 1);
  const markets = { "0xaaa": [{ baseToken: { address: "0xaaa" }, priceUsd: "1", liquidity: { usd: 100_000 } }], "0xbbb": [{ baseToken: { address: "0xbbb" }, priceUsd: "1", liquidity: { usd: 100_000 } }] };
  const fetchImpl = async (url) => ({ ok: true, json: async () => markets[url.split("/").pop()] });
  assert.equal(await recordVerdict(check("0xaaa", 1, 100_000), "AVOID", { handle, now: t0, fetchImpl }), true);
  assert.equal(await recordVerdict(check("0xaaa", 2, 100_000), "AVOID", { handle, now: t0 + 1000, fetchImpl }), false); // same day: ignored
  await recordVerdict(check("0xbbb", 1, 999_999), "TRUST", { handle, now: t0, fetchImpl });
  // The start is measured like the follow-up (100k), not with the checker's 999,999.
  assert.equal(handle.prepare("SELECT liq FROM token_outcomes WHERE address = '0xbbb'").get().liq, 100_000);
  markets["0xaaa"] = [];
  markets["0xbbb"] = [{ baseToken: { address: "0xbbb" }, priceUsd: "1.1", liquidity: { usd: 110_000 } }];
  assert.equal(await followUp({ handle, now: t0 + 3 * DAY, fetchImpl }), 0);
  assert.equal(await followUp({ handle, now: t0 + 8 * DAY, fetchImpl }), 2);
  const s = outcomeSummary({ handle }).byWord;
  assert.deepEqual(s.AVOID.d7, { followed: 1, dead: 1, crashed: 0, alive: 0, deadPct: 100 });
  assert.equal(s.TRUST.d7.alive, 1);
  assert.equal(s.AVOID.checked, 1);
  assert.equal(s.TRUST.d30, undefined);
});
