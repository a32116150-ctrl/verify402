import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { renderSiteHtml, withCanonical } from "../src/site-mode.mjs";

const read = (name) => readFileSync(new URL(`../src/site/${name}`, import.meta.url), "utf8");

test("testnet mode is byte-for-byte unchanged", () => {
  const raw = read("checks.html");
  assert.equal(renderSiteHtml(raw, { mode: "testnet", path: "/checks" }), raw);
});

test("mainnet mode removes the testnet payment claims from page copy", () => {
  const pages = {
    "/checks": read("checks.html"),
    "/activity": read("activity.html"),
    "/testers": read("testers.html"),
    "/start": read("start.html"),
    "/mcp": read("mcp.html"),
    "/preflight": read("preflight.html"),
  };
  for (const [path, raw] of Object.entries(pages)) {
    const out = renderSiteHtml(raw, { mode: "mainnet", path });
    assert.ok(!/demo payments are testnet/.test(out), `${path} still says demo payments are testnet`);
    assert.ok(!/testnet USDC for the public demo/.test(out), `${path} still prices the demo in testnet USDC`);
    assert.ok(!/payment rail is testnet-only/.test(out), `${path} still calls the rail testnet-only`);
  }
});

test("mainnet mode rewrites the site-wide footer and the sample intents", () => {
  const raw = read("inspect.html");
  const out = renderSiteHtml(raw, { mode: "mainnet", path: "/inspect" });
  assert.ok(out.includes("This instance settles real USDC on Base mainnet / Solana mainnet over x402."));
  assert.ok(out.includes("paid in USDC over x402"));
  const start = renderSiteHtml(read("start.html"), { mode: "mainnet", path: "/start" });
  assert.ok(start.includes('"network": "eip155:8453"'));
  assert.ok(start.includes("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913"));
});

test("blog bodies keep their historical rail; only their footer is rewritten", () => {
  const raw = read("blog/verify402-cdp-facilitator-testnet.html");
  const out = renderSiteHtml(raw, { mode: "mainnet", path: "/blog/verify402-cdp-facilitator-testnet" });
  assert.ok(out.includes("testnet USDC"), "the historical post must still describe its testnet settlement");
  assert.ok(!out.includes("Analysis reads mainnet chain data; demo payments are testnet."));
  assert.ok(out.includes("This instance settles real USDC on Base mainnet / Solana mainnet over x402."));
});

test("withCanonical pins public pages to the mainnet origin without duplicating a canonical", () => {
  const plain = read("start.html");
  const out = withCanonical(plain, "/start");
  assert.equal((out.match(/rel="canonical"/g) || []).length, 1);
  assert.ok(out.includes('<link rel="canonical" href="https://vex402.online/start">'));

  const already = withCanonical(read("blog/what-public-402s-look-like.html"), "/blog/what-public-402s-look-like");
  assert.equal((already.match(/rel="canonical"/g) || []).length, 1);
  assert.ok(already.includes('<link rel="canonical" href="https://vex402.online/blog/what-public-402s-look-like">'));

  const htmlExtension = withCanonical(plain, "/start.html");
  assert.ok(htmlExtension.includes('<link rel="canonical" href="https://vex402.online/start">'));
});

test("checker pages carry a working form, the result slip and their scripts", () => {
  const fields = {
    "x402-endpoint-checker": ["endpoint", ["url", "method"]],
    "docs": ["endpoint", ["url", "method"]],
    "token-approval-checker": ["approval", ["token", "spender", "from", "limit", "chain"]],
    "verify-usdc-payment-request": ["payment", ["amount", "cap", "payTo", "resource", "host"]],
  };
  for (const [page, [kind, names]] of Object.entries(fields)) {
    const html = read(`${page}.html`);
    assert.ok(html.includes(`data-check="${kind}"`), `${page} has no check form`);
    for (const name of names) assert.ok(html.includes(`name="${name}"`), `${page} is missing ${name}`);
    for (const part of ['id="slip"', 'class="tool-status"', "/assets/check-tool.js", "/assets/tools.css"]) assert.ok(html.includes(part), `${page} is missing ${part}`);
  }
  for (const page of ["honeypot-checker", "pump-fun-rug-checker"]) {
    const html = read(`${page}.html`);
    assert.ok(html.includes('action="/token/check" method="get"') && html.includes('name="q"') && html.includes('name="chain"'), `${page} has no token form`);
  }
});

test("links into the docs still land on a section", () => {
  const docs = read("docs.html");
  for (const id of ["quickstart", "receipts", "preflight", "endpoints", "humans"]) assert.equal(docs.split(`id="${id}"`).length, 2, id);
});

test("shared menu features the LCX demo before the page groups", () => {
  const html = withCanonical(read("checks.html"), "/checks");
  const menu = html.split('<nav aria-label="Menu">')[1].split("</nav>")[0];
  assert.match(menu, /^\s*<a href="\/lcx" class="lcx-link">/);
  assert.match(menu, /lcx-liberty-dex\.svg.*LCX Liberty DEX demo/);
});

test("shared masthead has a direct LCX demo button", () => {
  for (const [file, path] of [["checks.html", "/checks"], ["docs.html", "/docs"]]) {
    const html = withCanonical(read(file), path);
    const head = html.split('<header class="site-head">')[1].split("</header>")[0];
    assert.match(head, /<a class="lcx-cta" href="\/lcx" aria-label="LCX Liberty DEX demo">/);
    assert.match(head, /class="lcx-cta"[\s\S]*?lcx-liberty-dex\.svg[\s\S]*?<span>LCX Liberty DEX<\/span>/);
  }
});

test("the LCX mark is never drawn below the 24px its brand rules allow", () => {
  const html = withCanonical(read("checks.html"), "/checks");
  const sizes = [...html.matchAll(/lcx-liberty-dex\.svg[^>]*?width="(\d+)" height="(\d+)"/g)].flatMap((m) => [Number(m[1]), Number(m[2])]);
  const css = read("assets/site.css").match(/\.site-head \.lcx-cta img \{ width: (\d+)px; height: (\d+)px;/);
  assert.ok(sizes.length >= 4 && css);
  for (const size of [...sizes, Number(css[1]), Number(css[2])]) assert.ok(size >= 24, `${size}px`);
});
