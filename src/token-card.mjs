// Share card: the 1200x630 picture X, Discord, Telegram and iMessage show
// under a token link. Drawn from the real free verdict (never from words in
// the link, so nobody can make a "TRUST" card for a token we did not pass),
// rendered to PNG with resvg and the site's own font, bundled in the repo.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";
import { CHAIN_NAME as CHAIN_NAMES } from "./token-chains.mjs";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
const FONT_FILES = [here("./site/assets/fonts/Archivo-ExtraBold.ttf"), here("./site/assets/fonts/Archivo-Bold.ttf")];

let logo = null;
function logoGroup(x, y, height) {
  if (logo === null) {
    const svg = readFileSync(here("./site/assets/brand/verify402-logo-on-dark.svg"), "utf8");
    const vb = svg.match(/viewBox="([^"]+)"/)[1].split(/\s+/).map(Number);
    logo = { w: vb[2], h: vb[3], inner: svg.replace(/^[\s\S]*?<svg[^>]*>/, "").replace(/<\/svg>\s*$/, "") };
  }
  const s = height / logo.h;
  return { width: logo.w * s, svg: `<g transform="translate(${x} ${y}) scale(${s.toFixed(4)})">${logo.inner}</g>` };
}

export const CARD_COLORS = { TRUST: "#4fd17a", CAUTION: "#ffc44d", AVOID: "#ff7a6b" };
const STATE = { ok: "#4fd17a", warn: "#ffc44d", bad: "#ff7a6b", unknown: "#6f727a" };
const CHAIN_NAME = Object.fromEntries(Object.entries(CHAIN_NAMES).map(([k, v]) => [k, v.toUpperCase()]));
const INK = "#10110d", PAPER = "#efefec", MUT = "rgba(239,239,236,.58)", ACCENT = "#c9f24d";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
// The bundled font covers Latin; anything else (emoji, CJK) would draw as blanks.
const latin = (s, max) => {
  const t = String(s ?? "").replace(/[^\x20-\x7E -ɏ]/g, "").replace(/\s+/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
const fmtDate = (d) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** The card as SVG. v is freeVerdict() output. */
export function cardSvg(v, { chain, now = new Date() } = {}) {
  const word = CARD_COLORS[v.word] ? v.word : "CAUTION";
  const color = CARD_COLORS[word];
  const score = Math.max(0, Math.min(100, Math.round(Number(v.score) || 0)));
  const sym = latin(v.symbol, 14);
  const title = sym ? `$${sym}` : "This token";
  const name = latin(v.name, 40);
  const titleSize = title.length <= 7 ? 112 : title.length <= 10 ? 92 : 72;
  const lg = logoGroup(64, 52, 40);

  // Score ring, right side.
  const cx = 965, cy = 300, r = 128, C = 2 * Math.PI * r;
  const ring = `<circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="rgba(239,239,236,.1)" stroke-width="22"/>
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="none" stroke="${color}" stroke-width="22" stroke-dasharray="${(C * score / 100).toFixed(1)} ${C.toFixed(1)}" transform="rotate(-90 ${cx} ${cy})"/>
    <text x="${cx}" y="${cy + 30}" text-anchor="middle" font-family="Archivo" font-weight="800" font-size="104" fill="${PAPER}">${score}</text>
    <text x="${cx}" y="${cy + 72}" text-anchor="middle" font-family="Archivo" font-weight="700" font-size="24" fill="${MUT}">SAFETY / 100</text>`;

  // Verdict badge.
  const badgeW = 46 + word.length * 46;
  const badge = `<rect x="64" y="${titleSize > 90 ? 300 : 290}" width="${badgeW}" height="96" fill="${color}"/>
    <text x="${64 + badgeW / 2}" y="${(titleSize > 90 ? 300 : 290) + 68}" text-anchor="middle" font-family="Archivo" font-weight="800" font-size="62" fill="${INK}" letter-spacing="1">${word}</text>`;

  // Topic chips: sellable, control, holders (and tax on EVM).
  let tx = 64;
  const topics = (v.topics ?? []).slice(0, 4);
  const fs = topics.length > 3 ? 18 : 21;
  const chips = topics.map((t) => {
    const label = latin(t.topic, 22);
    const w = 46 + label.length * fs * 0.47;
    if (tx + w > 800) return "";
    const out = `<rect x="${tx}" y="430" width="${w}" height="44" fill="none" stroke="rgba(239,239,236,.18)"/>
      <circle cx="${tx + 20}" cy="452" r="7" fill="${STATE[t.state] ?? STATE.unknown}"/>
      <text x="${tx + 36}" y="460" font-family="Archivo" font-weight="700" font-size="${fs}" fill="${PAPER}">${esc(label)}</text>`;
    tx += w + 10;
    return out;
  }).join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="630" viewBox="0 0 1200 630">
  <rect width="1200" height="630" fill="${INK}"/>
  <rect x="0" y="0" width="1200" height="8" fill="${color}"/>
  ${lg.svg}
  <text x="1136" y="84" text-anchor="end" font-family="Archivo" font-weight="700" font-size="22" fill="${MUT}" letter-spacing="2">${esc(CHAIN_NAME[chain] ?? "")} TOKEN CHECK</text>
  <text x="64" y="${titleSize > 90 ? 230 : 220}" font-family="Archivo" font-weight="800" font-size="${titleSize}" fill="${PAPER}" letter-spacing="-2">${esc(title)}</text>
  ${name ? `<text x="68" y="${titleSize > 90 ? 270 : 260}" font-family="Archivo" font-weight="700" font-size="26" fill="${MUT}">${esc(name)}</text>` : ""}
  ${badge}
  ${chips}
  ${ring}
  <rect x="0" y="534" width="1200" height="96" fill="${ACCENT}"/>
  <text x="64" y="594" font-family="Archivo" font-weight="800" font-size="34" fill="${INK}">Check any token free · vex402.online/token</text>
  <text x="1136" y="592" text-anchor="end" font-family="Archivo" font-weight="700" font-size="22" fill="${INK}">Checked ${esc(fmtDate(now))}</text>
</svg>`;
}

/** The card as PNG bytes. */
export function cardPng(v, opts) {
  const r = new Resvg(cardSvg(v, opts), {
    fitTo: { mode: "width", value: 1200 },
    font: { fontFiles: FONT_FILES, loadSystemFonts: false, defaultFontFamily: "Archivo" },
  });
  return r.render().asPng();
}
