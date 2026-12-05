// Did our verdicts hold up? Every free verdict is remembered once per token
// per day with the price and liquidity at the time; 7 and 30 days later the
// token is looked up again on Dexscreener and its fate recorded. The summary
// (operator /stats only for now) says how often each word was followed by a
// collapse, which is the evidence for tuning the rules.

import { tokenDb } from "./tokencheck.mjs";

const DAY = 86_400_000;
export const FOLLOW_UPS = [["d7", 7], ["d30", 30]];

function db(handle) {
  const d = handle ?? tokenDb();
  d.exec(`CREATE TABLE IF NOT EXISTS token_outcomes (
    chain TEXT NOT NULL, address TEXT NOT NULL, day TEXT NOT NULL,
    checked_at INTEGER NOT NULL, word TEXT NOT NULL, score INTEGER, rules TEXT,
    price REAL, liq REAL, age_days REAL,
    d7_at INTEGER, d7_price REAL, d7_liq REAL, d7_fate TEXT,
    d30_at INTEGER, d30_price REAL, d30_liq REAL, d30_fate TEXT,
    PRIMARY KEY (chain, address, day))`);
  return d;
}

/**
 * Remember a verdict (the first one of the day for that token counts). The
 * starting price and liquidity are read with marketNow, the same lookup the
 * follow-ups use, so before and after are measured alike; the checker's own
 * numbers stand in when that lookup fails.
 */
export async function recordVerdict(r, word, { handle, now = Date.now(), fetchImpl = fetch } = {}) {
  if (!r?.chain || !r?.address || !word) return false;
  const m = r.market ?? {};
  const day = new Date(now).toISOString().slice(0, 10);
  const d = db(handle);
  const added = d.prepare(`INSERT OR IGNORE INTO token_outcomes (chain, address, day, checked_at, word, score, rules, price, liq, age_days)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    r.chain, r.address, day, now, word, r.score ?? null, r.verdict?.rules ?? null,
    Number(m.priceUsd) || null, Number(m.liquidityUsd) || null, r.token?.ageMinutes != null ? r.token.ageMinutes / 1440 : null,
  ).changes > 0;
  if (!added) return false;
  try {
    const base = await marketNow(r.chain, r.address, fetchImpl);
    if (base) d.prepare(`UPDATE token_outcomes SET price = ?, liq = ? WHERE chain = ? AND address = ? AND day = ?`).run(base.price, base.liq, r.chain, r.address, day);
  } catch {}
  return true;
}

/**
 * What happened to it: "dead" (no market left, liquidity down 90% or more, or
 * price down 90% or more), "crashed" (price or liquidity down 50% or more),
 * else "alive". null when the price at the check was unknown.
 */
export function fateOf(before, after) {
  if (!after) return "dead";
  const liq = before.liq ? after.liq / before.liq : null;
  const px = before.price ? after.price / before.price : null;
  if (after.liq < 1_000 || (liq != null && liq <= 0.1) || (px != null && px <= 0.1)) return "dead";
  if ((liq != null && liq <= 0.5) || (px != null && px <= 0.5)) return "crashed";
  return px == null && liq == null ? null : "alive";
}

/** Today's price and liquidity across all of the token's pools; null when it has none. */
export async function marketNow(chain, address, fetchImpl = fetch) {
  const res = await fetchImpl(`https://api.dexscreener.com/tokens/v1/${chain}/${encodeURIComponent(address)}`, { signal: AbortSignal.timeout(6_000) });
  if (!res.ok) throw new Error(`dexscreener ${res.status}`);
  const pairs = (await res.json()) ?? [];
  const mine = pairs.filter((p) => String(p.baseToken?.address ?? "").toLowerCase() === address.toLowerCase());
  if (!mine.length) return null;
  const liq = mine.reduce((s, p) => s + (Number(p.liquidity?.usd) || 0), 0);
  const top = mine.sort((a, b) => (Number(b.liquidity?.usd) || 0) - (Number(a.liquidity?.usd) || 0))[0];
  return { price: Number(top.priceUsd) || null, liq };
}

/** Look up tokens whose 7- or 30-day mark has passed. Small batches, kind to Dexscreener. */
export async function followUp({ handle, now = Date.now(), fetchImpl = fetch, batch = 40 } = {}) {
  const d = db(handle);
  let done = 0;
  for (const [col, days] of FOLLOW_UPS) {
    const due = d.prepare(`SELECT chain, address, day, price, liq FROM token_outcomes WHERE ${col}_at IS NULL AND checked_at <= ? ORDER BY checked_at LIMIT ?`).all(now - days * DAY, batch);
    for (const row of due) {
      let after;
      try { after = await marketNow(row.chain, row.address, fetchImpl); } catch { continue; }
      d.prepare(`UPDATE token_outcomes SET ${col}_at = ?, ${col}_price = ?, ${col}_liq = ?, ${col}_fate = ? WHERE chain = ? AND address = ? AND day = ?`)
        .run(now, after?.price ?? null, after?.liq ?? 0, fateOf(row, after), row.chain, row.address, row.day);
      done++;
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  return done;
}

/** Per word: how many were checked, and what became of them after 7 and 30 days. */
export function outcomeSummary({ handle } = {}) {
  const d = db(handle);
  const out = {};
  for (const row of d.prepare(`SELECT word, COUNT(*) n FROM token_outcomes GROUP BY word`).all()) out[row.word] = { checked: row.n };
  for (const [col] of FOLLOW_UPS) {
    for (const row of d.prepare(`SELECT word, ${col}_fate fate, COUNT(*) n FROM token_outcomes WHERE ${col}_fate IS NOT NULL GROUP BY word, fate`).all()) {
      const w = (out[row.word] ??= { checked: 0 });
      const b = (w[col] ??= { followed: 0, dead: 0, crashed: 0, alive: 0 });
      b.followed += row.n;
      b[row.fate] = row.n;
    }
  }
  for (const w of Object.values(out)) for (const [col] of FOLLOW_UPS) if (w[col]) w[col].deadPct = Math.round((w[col].dead / w[col].followed) * 1000) / 10;
  return { spec: "verify402/outcomes@1", byWord: out };
}
