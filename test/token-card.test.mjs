import test from "node:test";
import assert from "node:assert/strict";
import { cardSvg, cardPng } from "../src/token-card.mjs";

const v = { word: "CAUTION", score: 74, symbol: "Slingoor", name: "Slingoor", topics: [{ topic: "Can you sell it", state: "ok" }, { topic: "Who controls it", state: "ok" }, { topic: "Who holds it", state: "warn" }] };

test("share card shows the token, the verdict, the score and every topic", () => {
  const s = cardSvg(v, { chain: "solana", now: new Date("2026-12-05T12:00:00Z") });
  for (const want of ["$Slingoor", ">CAUTION<", ">74<", "SOLANA TOKEN CHECK", "Can you sell it", "Who controls it", "Who holds it", "Checked 5 Dec 2026", "vex402.online/token"]) assert.ok(s.includes(want), want);
});

test("four topics all fit on an EVM card", () => {
  const s = cardSvg({ ...v, word: "AVOID", topics: ["Can you sell it", "Hidden tax", "Who controls it", "Who holds it"].map((topic) => ({ topic, state: "bad" })) }, { chain: "bsc" });
  for (const t of ["Can you sell it", "Hidden tax", "Who controls it", "Who holds it"]) assert.ok(s.includes(t), t);
});

test("token names cannot inject markup, and characters the font lacks are dropped", () => {
  const s = cardSvg({ ...v, symbol: '<script>"x"🚀', name: "Moon 日本 & co" }, { chain: "base" });
  assert.ok(!s.includes("<script>"));
  assert.ok(s.includes("$&lt;script&gt;&quot;x&quot;"));
  assert.ok(s.includes("Moon &amp; co"));
  assert.ok(!/🚀|日本/.test(s));
});

test("an unknown verdict word never shows as TRUST, and the score is clamped", () => {
  const s = cardSvg({ ...v, word: "WHATEVER", score: 250 }, { chain: "solana" });
  assert.ok(s.includes(">CAUTION<") && !s.includes(">TRUST<"));
  assert.ok(s.includes(">100<"));
});

test("renders a 1200x630 PNG with the bundled font", () => {
  const png = cardPng(v, { chain: "solana" });
  assert.deepEqual([...png.subarray(1, 4)].map((c) => String.fromCharCode(c)).join(""), "PNG");
  assert.equal(png.readUInt32BE(16), 1200);
  assert.equal(png.readUInt32BE(20), 630);
});
