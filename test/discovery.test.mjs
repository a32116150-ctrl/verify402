// test/discovery.test.mjs
// Validates machine-readable discovery specifications, manifests, schemas,
// cross-component price parity, and HTTP discovery endpoints.

import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { buildOpenapi } from "../src/openapi.mjs";
import { buildServiceManifest } from "../src/manifest.mjs";
import { RELEASE_VERSION } from "../src/version.mjs";
import { DEFAULT_SIZE } from "../src/config.mjs";
import { DEFAULT_PRICES } from "../mcp-bridge/budget.mjs";
import {
  PRICE_DEFAULTS,
  PREFLIGHT_RATE_PER_MIN,
  PREFLIGHT_MAX_IN_FLIGHT,
  HEALTH_OK_KEYS,
  READY_OK_KEYS,
  READY_FAILURE_KEYS,
  bannedClaimHits,
} from "../src/contract.mjs";
import { IDEMPOTENCY_MAX_REPLAYS, IDEMPOTENCY_TTL_MS } from "../src/recovery.mjs";
import { DEFAULT_TTL_SECONDS, MAX_TTL_SECONDS, MIN_TTL_SECONDS } from "../src/preflight.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

test("discovery: server.json complies with MCP Registry specification", () => {
  const serverPath = path.join(ROOT, "server.json");
  assert.ok(fs.existsSync(serverPath), "server.json must exist in root");

  const server = JSON.parse(fs.readFileSync(serverPath, "utf8"));
  assert.equal(server.name, "io.github.a32116150-ctrl/verify402-mcp");
  assert.equal(server.version, RELEASE_VERSION);
  assert.ok(server.description.length <= 100, `description length ${server.description.length} must be <= 100 chars`);
  assert.equal(server.websiteUrl, "https://vex402.online");
  assert.ok(Array.isArray(server.packages) && server.packages.length > 0);
  assert.equal(server.packages[0].transport.type, "stdio");

  const networkEnv = server.packages[0].environmentVariables?.find(
    (entry) => entry.name === "VERIFY402_NETWORKS",
  );
  assert.ok(networkEnv, "server.json must document VERIFY402_NETWORKS");
  assert.equal(Object.hasOwn(networkEnv, "default"), true, "server.json must declare the current default network");
  assert.equal(networkEnv.default, "eip155:8453");
  assert.equal(networkEnv.isRequired, false);
  assert.match(networkEnv.description, /Base Sepolia/);
  assert.match(networkEnv.description, /Base mainnet/);

  const mcpPkg = JSON.parse(fs.readFileSync(path.join(ROOT, "mcp-bridge", "package.json"), "utf8"));
  assert.equal(mcpPkg.mcpName, server.name, "mcp-bridge package.json mcpName must match server.json");
  assert.equal(mcpPkg.version, server.version, "mcp-bridge package.json version must match server.json");

  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, "mcp-bridge", "package-lock.json"), "utf8"));
  assert.equal(lock.version, mcpPkg.version, "mcp-bridge package-lock version must match package.json");
  assert.equal(lock.packages[""].version, mcpPkg.version, "mcp-bridge lock root package version must match package.json");
});

test("discovery: canonical service manifest matches implemented tools and runtime pricing", () => {
  const manifest = buildServiceManifest();

  assert.equal(manifest.name, "verify402");
  assert.equal(manifest.schemaVersion, "1.0.0");
  assert.equal(manifest.version, RELEASE_VERSION);
  assert.equal(manifest.canonicalUrl, "https://vex402.online");

  const tools = manifest.integrations.mcp.tools;
  assert.equal(tools.length, 11, "Must advertise exactly 11 MCP tools");

  const freeTools = tools.filter((t) => t.type === "free");
  assert.equal(freeTools.length, 3);
  assert.deepEqual(
    freeTools.map((t) => t.name),
    ["preflight_gate", "inspect_402", "directory_402"],
    "the three free tools must be advertised as free",
  );

  const paidTools = tools.filter((t) => t.type === "paid");
  assert.equal(paidTools.length, 8);

  const toolNames = new Set(tools.map((t) => t.name));
  const expectedTools = [
    "preflight_gate",
    "inspect_402",
    "directory_402",
    "verify_arbitrage",
    "check_token_safety",
    "get_best_route",
    "verify_quote_fairness",
    "get_trade_depth",
    "get_assurance",
    "watch_contract",
    "preflight_gate_paid",
  ];
  for (const expected of expectedTools) {
    assert.ok(toolNames.has(expected), `Manifest must include tool ${expected}`);
  }

  // Pinned default prices: these literals are deliberately independent of PRICE_DEFAULTS.
  // A price change must change this test deliberately; do not derive these from PRICE_DEFAULTS.
  const pinnedDefaultPrices = {
    verify: 0.05,
    safety: 0.02,
    route: 0.03,
    quotecheck: 0.05,
    depth: 0.05,
    assure: 0.10,
    watch: 0.50,
    preflightPaid: 0.01,
  };
  assert.equal(PRICE_DEFAULTS.verify, "$0.05");
  assert.equal(PRICE_DEFAULTS.safety, "$0.02");
  assert.equal(PRICE_DEFAULTS.route, "$0.03");
  assert.equal(PRICE_DEFAULTS.quotecheck, "$0.05");
  assert.equal(PRICE_DEFAULTS.depth, "$0.05");
  assert.equal(PRICE_DEFAULTS.assure, "$0.10");
  for (const [key, expectedUsd] of Object.entries(pinnedDefaultPrices)) {
    assert.equal(Number(PRICE_DEFAULTS[key].replace(/^\$/, "")), expectedUsd);
  }

  // Price parity comes from the same defaults the server and manifest use.
  const expectedPrices = Object.fromEntries(
    Object.entries(PRICE_DEFAULTS).map(([key, value]) => [key, Number(value.replace(/^\$/, ""))])
  );

  for (const [key, expectedUsd] of Object.entries(expectedPrices)) {
    assert.equal(manifest.paymentRequirements.pricing[key].priceUsd, expectedUsd);
    assert.equal(DEFAULT_PRICES[key === "preflightPaid" ? "/preflight/paid" : `/${key}`], expectedUsd);
  }
});

test("discovery: openapi specification defines all public routes and response codes", () => {
  const openapi = buildOpenapi(PRICE_DEFAULTS);

  assert.equal(openapi.openapi, "3.1.0");
  assert.equal(openapi.info.version, RELEASE_VERSION);
  assert.equal(openapi.paths["/verify"].post.requestBody.content["application/json"].schema.properties.size.default, DEFAULT_SIZE);
  assert.ok(openapi.info.title, "OpenAPI has title");

  const requiredPaths = [
    "/health",
    "/ready",
    "/info",
    "/findings",
    "/.well-known/verify402.json",
    "/.well-known/x402",
    "/llms.txt",
    "/sitemap.xml",
    "/preflight",
    "/preflight/verify",
    "/verify",
    "/safety",
    "/route",
    "/quotecheck",
    "/depth",
  ];

  for (const p of requiredPaths) {
    assert.ok(openapi.paths[p], `OpenAPI must describe path ${p}`);
  }

  // Paid routes must declare 402, 400, 409, 429, 503 and x-idempotency-key
  const paidRoutes = ["/verify", "/safety", "/route", "/quotecheck", "/depth"];
  for (const r of paidRoutes) {
    const postOp = openapi.paths[r].post;
    assert.ok(postOp.responses["200"], `${r} must describe 200 response`);
    assert.ok(postOp.responses["400"], `${r} must describe 400 response`);
    assert.ok(postOp.responses["402"], `${r} must describe 402 response`);
    assert.ok(postOp.responses["409"], `${r} must describe 409 response`);
    assert.ok(postOp.responses["429"], `${r} must describe 429 response`);
    assert.ok(postOp.responses["503"], `${r} must describe 503 response`);
    assert.match(postOp.responses["502"].description, /MAY have been charged/, `${r} 502 must not read as free`);
    assert.match(postOp.responses["503"].description, /payment_unresolved[^.]*MAY have been charged/, `${r} 503 must not read as always free`);
    assert.match(postOp.responses["409"].description, /operation_in_flight[^]*do not sign a new one/, `${r} 409 must explain a pending payment`);

    const paramNames = postOp.parameters.map((p) => p.name);
    assert.ok(paramNames.includes("x-idempotency-key"), `${r} must document x-idempotency-key`);
    assert.ok(paramNames.includes("PAYMENT-SIGNATURE"), `${r} must document the x402 v2 payment proof header`);
    assert.ok(paramNames.includes("x-payment"), `${r} must document the legacy x-payment header`);
  }
});

test("discovery: manifest and OpenAPI derive TTL, limits, prices, and health shapes from shared sources", () => {
  const manifest = buildServiceManifest();
  const openapi = buildOpenapi(PRICE_DEFAULTS);
  const ttlSeconds = IDEMPOTENCY_TTL_MS / 1000;

  assert.equal(manifest.operationalPolicies.receipts.defaultTtlSeconds, DEFAULT_TTL_SECONDS);
  assert.equal(manifest.operationalPolicies.receipts.rangeSeconds, `${MIN_TTL_SECONDS}-${MAX_TTL_SECONDS}`);
  assert.match(manifest.operationalPolicies.idempotency.description, new RegExp(`${ttlSeconds}s`));
  assert.match(manifest.operationalPolicies.idempotency.description, new RegExp(`max ${IDEMPOTENCY_MAX_REPLAYS} replays`));

  const idem = openapi.paths["/verify"].post.parameters.find((p) => p.name === "x-idempotency-key");
  assert.match(idem.description, new RegExp(`${ttlSeconds}s`));
  assert.match(idem.description, new RegExp(`up to ${IDEMPOTENCY_MAX_REPLAYS} times`));

  assert.match(manifest.operationalPolicies.rateLimits.preflight, new RegExp(`${PREFLIGHT_RATE_PER_MIN} requests/minute`));
  assert.match(manifest.operationalPolicies.rateLimits.preflight, new RegExp(`max concurrency ${PREFLIGHT_MAX_IN_FLIGHT}`));
  assert.match(openapi.paths["/preflight"].post.description, new RegExp(`max concurrency of ${PREFLIGHT_MAX_IN_FLIGHT}`));

  for (const route of ["verify", "safety", "route", "quotecheck", "depth"]) {
    const amount = PRICE_DEFAULTS[route].replace(/^\$/, "");
    assert.equal(manifest.paymentRequirements.pricing[route].priceUsd, Number(amount));
    assert.equal(openapi.paths[`/${route}`].post["x-payment-info"].price.amount, amount);
  }

  const healthSchema = openapi.paths["/health"].get.responses[200].content["application/json"].schema;
  assert.deepEqual([...healthSchema.required].sort(), [...HEALTH_OK_KEYS].sort());
  assert.deepEqual([...manifest.operationalPolicies.endpoints.health.fields].sort(), [...HEALTH_OK_KEYS].sort());
  const readySchema = openapi.paths["/ready"].get.responses[200].content["application/json"].schema;
  const readyFailSchema = openapi.paths["/ready"].get.responses[503].content["application/json"].schema;
  assert.deepEqual([...readySchema.required].sort(), [...READY_OK_KEYS].sort());
  assert.deepEqual([...readyFailSchema.required].sort(), [...READY_FAILURE_KEYS].sort());
  assert.deepEqual([...manifest.operationalPolicies.endpoints.ready.successFields].sort(), [...READY_OK_KEYS].sort());
  assert.deepEqual([...manifest.operationalPolicies.endpoints.ready.failureFields].sort(), [...READY_FAILURE_KEYS].sort());

  assert.deepEqual(bannedClaimHits(JSON.stringify({ manifest, openapi })), []);
});

test("discovery: no secrets leaked in public discovery outputs", () => {
  const manifest = buildServiceManifest();
  const openapi = buildOpenapi(PRICE_DEFAULTS);
  const serverJson = JSON.parse(fs.readFileSync(path.join(ROOT, "server.json"), "utf8"));

  const jsonBlobs = [JSON.stringify(manifest), JSON.stringify(openapi), JSON.stringify(serverJson)];

  const forbidden = [
    /0x[0-9a-fA-F]{64}/g, // private key
    /CDP_API_KEY_SECRET/g,
    /["']?[A-Za-z0-9+/]{43,}=?["']?/g, // base64 secrets
  ];

  for (const blob of jsonBlobs) {
    assert.doesNotMatch(blob, /0x[0-9a-fA-F]{64}/);
    assert.doesNotMatch(blob, /CDP_API_KEY_SECRET/);
  }
});

test("discovery: the published MCP package includes every local runtime import", () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "mcp-bridge/package.json"), "utf8"));
  const shipped = new Set(pkg.files || []);
  const pending = [...shipped].filter((name) => name.endsWith(".mjs"));
  const seen = new Set();
  while (pending.length) {
    const name = pending.pop();
    if (seen.has(name)) continue;
    seen.add(name);
    const source = fs.readFileSync(path.join(ROOT, "mcp-bridge", name), "utf8");
    for (const match of source.matchAll(/from\s+["']\.\/([^"']+)["']/g)) {
      const dependency = match[1];
      assert.ok(shipped.has(dependency), `${name} imports ${dependency}, but package.json files omits it`);
      if (!seen.has(dependency)) pending.push(dependency);
    }
  }
});

test("discovery: google site verification meta tag and file are present for Search Console", () => {
  const token = "iGmI2QL110IkjnW0thU3DRZrdgQe_7mZsPWgkZVte7o";
  const expectedTag = `<meta name="google-site-verification" content="${token}">`;

  const htmlFiles = [
    path.join(ROOT, "src", "landing.html"),
    path.join(ROOT, "src", "site", "start.html"),
    path.join(ROOT, "src", "site", "checks.html"),
    path.join(ROOT, "src", "site", "preflight.html"),
    path.join(ROOT, "src", "site", "live.html"),
    path.join(ROOT, "src", "site", "proof.html"),
    path.join(ROOT, "src", "site", "docs.html"),
    path.join(ROOT, "src", "site", "donate.html"),
    path.join(ROOT, "src", "site", "sponsor.html"),
    path.join(ROOT, "src", "site", "mcp.html"),
    path.join(ROOT, "src", "site", "ai-agent-payment-security.html"),
    path.join(ROOT, "src", "site", "x402-endpoint-checker.html"),
    path.join(ROOT, "src", "site", "verify-usdc-payment-request.html"),
    path.join(ROOT, "src", "site", "token-approval-checker.html"),
    path.join(ROOT, "src", "site", "agent-payment-receipt.html"),
    path.join(ROOT, "src", "site", "crypto-arbitrage-verification.html"),
  ];

  for (const f of htmlFiles) {
    assert.ok(fs.existsSync(f), `HTML file ${f} must exist`);
    const content = fs.readFileSync(f, "utf8");
    assert.ok(content.includes(expectedTag), `${path.basename(f)} must contain Google site verification tag`);
  }

  for (const t of [token, "f4013a8965ac9859"]) {
    const vf = path.join(ROOT, "src", "site", `google${t}.html`);
    assert.ok(fs.existsSync(vf), `Google verification file google${t}.html must exist`);
    const fc = fs.readFileSync(vf, "utf8");
    assert.ok(fc.includes(`google-site-verification: google${t}.html`));
  }
});

test("discovery: sitemap lists every public blog post", () => {
  const server = fs.readFileSync(path.join(ROOT, "src", "server.mjs"), "utf8");
  const posts = fs.readdirSync(path.join(ROOT, "src", "site", "blog"))
    .filter((name) => name.endsWith(".html"))
    .map((name) => `/blog/${name.replace(/\.html$/, "")}`);
  for (const post of posts) {
    assert.ok(server.includes(`https://vex402.online${post}</loc>`), `sitemap must list ${post}`);
  }
});

test("discovery: landing structured data is valid and matches the visible FAQ", () => {
  const landing = fs.readFileSync(path.join(ROOT, "src", "landing.html"), "utf8");
  const blocks = [...landing.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map((match) => JSON.parse(match[1]));
  assert.equal(blocks.length, 1);
  const types = blocks[0]["@graph"].map((node) => node["@type"]);
  for (const type of ["WebSite", "Organization", "SoftwareApplication", "FAQPage"]) {
    assert.ok(types.includes(type), `structured data must include ${type}`);
  }
  const faq = blocks[0]["@graph"].find((node) => node["@type"] === "FAQPage");
  const visible = [...landing.matchAll(/<details class="faq-item"[^>]*>\s*<summary>([\s\S]*?)<\/summary>/g)].map((m) => m[1].trim());
  assert.ok(visible.length >= 6);
  assert.deepEqual(faq.mainEntity.map((q) => q.name), visible, "structured FAQ must match the visible FAQ, in order");
  assert.ok(faq.mainEntity.every((q) => q.name && q.acceptedAnswer?.text));
  assert.match(landing, /<link rel="canonical" href="https:\/\/vex402\.online\/">/);
});

test("discovery: LCX landing integration keeps the exact approved wording and scope", () => {
  const landing = fs.readFileSync(path.join(ROOT, "src", "landing.html"), "utf8");
  const start = landing.indexOf('<div class="integrations" id="integrations"');
  const end = landing.indexOf('<section class="review-band"', start);
  assert.ok(start > -1 && end > start, "landing must contain the integrated protocols block");
  const section = landing.slice(start, end);
  const coverageStart = landing.indexOf('<section class="coverage"');
  assert.ok(start < coverageStart, "LCX stays separate from the exchange grid");

  const approved = "verify402 tested LCX Liberty DEX swaps on 22 networks, including Ethereum, Base, Arbitrum and OP Mainnet. Every swap we tested was recognised by our free pre-signing gate and matched its quote: same router, same tokens, same amount in, same minimum out. On 11 quotes on Ethereum, Arbitrum and Base, our quote check rated all 11 as fair: before gas, LCX matched or beat the best Uniswap or SushiSwap pool we read shortly after each quote by 0 to 10 basis points. LCX also routes through venues we do not read, so this compares LCX with our venue set only. The LCX router is an upgradeable proxy, and upgrades go through a 48-hour timelock.";
  const copies = [...section.matchAll(/<p class="integration-approved-copy">([\s\S]*?)<\/p>/g)];
  assert.equal(copies.length, 1, "the approved paragraph must appear exactly once");
  const visibleCopy = copies[0][1]
    .replace(/<\/(?:span|p|div|li)>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
  assert.equal(visibleCopy, approved, "formatting may change, but not a single word of the approved paragraph");

  assert.match(section, /href="https:\/\/dex\.lcx\.com\/" rel="noopener"/);
  assert.match(section, /class="integration-about-label" href="https:\/\/www\.lcx\.com\/" rel="noopener"/);
  assert.match(section, /non-custodial swap product/);
  assert.match(section, />LCX Liberty DEX</);
  assert.match(section, /src="\/assets\/logos\/lcx-liberty-dex\.svg"/);
  assert.ok(fs.existsSync(path.join(ROOT, "src", "site", "assets", "logos", "lcx-liberty-dex.svg")), "the official LCX asset must be shipped locally");
  // The whole block is pinned, so nothing can be added to it without a deliberate change here.
  const allText = section
    .replace(/<\/(?:a|span|p|div|li|h3)>/gi, " ")
    .replace(/<[^>]+>/g, "")
    .replace(/\s+/g, " ")
    .trim();
  const about = "LCX is a digital-asset platform that has built exchange and tokenization infrastructure since 2018. LCX Liberty DEX is its non-custodial swap product, where users keep their keys and route trades through LCX’s own routing engine.";
  assert.equal(
    allText,
    `Integrated protocols. LCX Liberty DEX dex.lcx.com About LCX ${about} Pre-signing check results ${approved} LCX Liberty DEX name and logo used with permission.`,
    "only the agreed text is published in the LCX block",
  );
  assert.doesNotMatch(section, /<!--/, "no comments in the LCX block");
});

test("discovery: landing follows the focused section order with two coverage marquees", () => {
  const landing = fs.readFileSync(path.join(ROOT, "src", "landing.html"), "utf8");
  const order = [...landing.matchAll(/<section class="(hero|how|checks|proof-home|coverage|install|faq)"/g)].map((match) => match[1]);
  assert.deepEqual(order, ["hero", "how", "checks", "proof-home", "coverage", "install", "faq"]);

  assert.equal((landing.match(/<li class="chain-logo/g) || []).length, 23, "all 23 networks stay listed");
  assert.equal((landing.match(/<li class="dex-logo/g) || []).length, 13, "all 13 exchanges stay listed");
  assert.doesNotMatch(landing, /data-marquee-toggle|coverage-motion/, "the coverage pause controls stay retired");
  assert.match(landing, /class="marquee" id="more-networks" data-marquee data-direction="right" role="region" aria-label="Networks verify402 covers" tabindex="0"/);
  assert.match(landing, /class="marquee" id="exchanges-grid" data-marquee data-direction="left" role="region" aria-label="Exchanges verify402 reads" tabindex="0"/);
  assert.match(landing, /class="coverage-row coverage-row-exchanges" id="exchanges"/);
  assert.doesNotMatch(landing, /data-coverage-tab|data-coverage-more/, "the old tabs and view-more controls stay retired");
  assert.ok(landing.indexOf('id="film"') > landing.indexOf('<section class="how"') && landing.indexOf('id="film"') < landing.indexOf('<section class="checks"'), "the film follows the hero");
  assert.match(landing, /data-receipt-autoplay/);
  assert.doesNotMatch(landing, /class="(ticker|statement|pricing|soft)"/, "retired standalone bands stay off the homepage");
});

test("discovery: long-tail guides are canonical, structured, and linked from hub pages", () => {
  const guides = [
    ["/ai-agent-payment-security", "ai-agent-payment-security.html", "AI agent payment security"],
    ["/x402-endpoint-checker", "x402-endpoint-checker.html", "x402 endpoint checker"],
    ["/verify-usdc-payment-request", "verify-usdc-payment-request.html", "Verify a USDC payment request"],
    ["/token-approval-checker", "token-approval-checker.html", "Token approval checker"],
    ["/agent-payment-receipt", "agent-payment-receipt.html", "Agent payment receipt"],
    ["/crypto-arbitrage-verification", "crypto-arbitrage-verification.html", "Crypto arbitrage verification"],
    ["/solana-x402-payments", "solana-x402-payments.html", "Solana x402 payments"],
  ];
  const server = fs.readFileSync(path.join(ROOT, "src", "server.mjs"), "utf8");
  const llms = fs.readFileSync(path.join(ROOT, "src", "payment-mode.mjs"), "utf8");

  for (const [slug, file, heading] of guides) {
    const page = fs.readFileSync(path.join(ROOT, "src", "site", file), "utf8");
    assert.match(page, new RegExp(`<title>[^<]*${heading.replace(/[.*+?^${}()|[\\]\\\\]/g, "\\\\$&")}`, "i"), `${file} needs a descriptive title`);
    assert.match(page, /<meta name="description" content="[^"]{80,}"/, `${file} needs a description`);
    assert.match(page, /<h1[^>]*>[^<]+<\/h1>/, `${file} needs one H1`);
    assert.equal((page.match(/<h1[^>]*>/g) || []).length, 1, `${file} must have exactly one H1`);
    assert.equal(
      page.includes(`<link rel="canonical" href="https://vex402.online${slug}">`),
      true,
      `${file} needs a canonical URL`,
    );
    assert.equal((page.match(/rel="canonical"/g) || []).length, 1, `${file} must not duplicate its canonical`);

    const blocks = [...page.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
      .map((match) => JSON.parse(match[1]));
    assert.equal(blocks.length, 1, `${file} needs one structured-data block`);
    assert.equal(blocks[0]["@type"], "WebPage", `${file} structured data must describe a WebPage`);
    assert.equal(blocks[0].url, `https://vex402.online${slug}`);
    assert.ok(blocks[0].name && blocks[0].description, `${file} structured data needs name and description`);

    assert.ok(server.includes(`https://vex402.online${slug}</loc>`), `sitemap must list ${slug}`);
    assert.ok(llms.includes(`Guide:` ) && llms.includes(slug), `llms.txt source must list ${slug}`);
  }

  for (const hub of ["checks.html", "preflight.html", "inspect.html", "docs.html"]) {
    const page = fs.readFileSync(path.join(ROOT, "src", "site", hub), "utf8");
    for (const [slug] of guides) {
      assert.ok(page.includes(`href="${slug}"`), `${hub} must link ${slug}`);
    }
  }
});

test("discovery: /preflight takes anything a visitor pastes and reads it before sending", () => {
  const page = fs.readFileSync(path.join(ROOT, "src", "site", "preflight.html"), "utf8");
  assert.match(page, /id="try"/);
  assert.match(page, /data-check="any"/);
  assert.match(page, /<textarea[^>]*name="text"[^>]*autocomplete="off"[^>]*spellcheck="false"/, "a pasted text must not reach a spelling service");
  assert.match(page, /id="slip"/);
  assert.match(page, /class="tool-status"/);
  assert.ok(page.indexOf("/assets/detect.js") < page.indexOf("/assets/check-tool.js") && page.includes("/assets/detect.js"), "the reader loads before the form");
  for (const group of ["role", "to", "token", "chain", "from", "host", "method"]) assert.ok(page.includes(`data-group="${group}" hidden`), `${group} stays hidden until it is needed`);
  for (const sample of page.matchAll(/data-try="([^"]*)"/g)) assert.doesNotThrow(() => JSON.parse(sample[1].replaceAll("&quot;", '"').replaceAll("&#x27;", "'")));

  const script = fs.readFileSync(path.join(ROOT, "src", "site", "assets", "check-tool.js"), "utf8");
  assert.match(script, /forbidUnlimitedApproval/);
  assert.match(script, /0x095ea7b3/);
  const home = fs.readFileSync(path.join(ROOT, "src", "landing.html"), "utf8");
  assert.match(home, /id="home-check"/);
  assert.ok(home.includes("/assets/detect.js"), "the home page refuses secrets too");
  for (const f of fs.readdirSync(path.join(ROOT, "src", "site")).filter((n) => n.endsWith(".html"))) {
    const html = fs.readFileSync(path.join(ROOT, "src", "site", f), "utf8"), form = html.indexOf("/assets/check-tool.js");
    if (form > 0) assert.ok(html.indexOf("/assets/detect.js") > 0 && html.indexOf("/assets/detect.js") < form, `${f}: the form needs the secret reader`);
  }
});

test("discovery: every network the paste form offers is one the gate reads", async () => {
  const { gateChainIds } = await import("../src/config.mjs");
  const page = fs.readFileSync(path.join(ROOT, "src", "site", "preflight.html"), "utf8");
  const select = page.slice(page.indexOf('id="any-chain"'), page.indexOf("</select>", page.indexOf('id="any-chain"')));
  const offered = [...select.matchAll(/value="(\d+)"/g)].map((m) => Number(m[1])).sort((a, b) => a - b);
  assert.deepEqual(offered, gateChainIds().map(Number).sort((a, b) => a - b));
});

test("discovery: served pages use our own fonts and carry a share picture", async () => {
  const { withCanonical, withAssetFingerprint } = await import("../src/site-mode.mjs");
  const dir = path.join(ROOT, "src", "site");
  const files = [["/", path.join(ROOT, "src", "landing.html")], ...fs.readdirSync(dir).filter((f) => f.endsWith(".html") && !/^(google|openai-)/.test(f)).map((f) => [`/${f.slice(0, -5)}`, path.join(dir, f)])];
  for (const [url, file] of files) {
    const html = withCanonical(withAssetFingerprint(fs.readFileSync(file, "utf8")), url);
    assert.doesNotMatch(html, /fonts\.(googleapis|gstatic)\.com/, `${url} must not load fonts from another company`);
    assert.equal((html.match(/property="og:image"/g) || []).length, 1, `${url} needs one share picture`);
    assert.equal((html.match(/property="og:title"/g) || []).length, 1, `${url} needs one share title`);
    assert.match(html, /href="\/assets\/fonts\/inter-latin\.woff2"/, `${url} preloads the font under the name the stylesheet uses`);
  }
  for (const f of ["share.png", "fonts/archivo-latin.woff2", "fonts/inter-latin.woff2", "fonts/jetbrains-mono-latin.woff2"]) assert.ok(fs.existsSync(path.join(dir, "assets", f)), f);
});

test("discovery: about, contact, privacy and terms exist, are in the sitemap, and are linked from every page", async () => {
  const { withCanonical } = await import("../src/site-mode.mjs");
  const server = fs.readFileSync(path.join(ROOT, "src", "server.mjs"), "utf8");
  const home = withCanonical(fs.readFileSync(path.join(ROOT, "src", "landing.html"), "utf8"), "/");
  for (const slug of ["about", "contact", "privacy", "terms"]) {
    const page = fs.readFileSync(path.join(ROOT, "src", "site", `${slug}.html`), "utf8");
    assert.equal((page.match(/<h1[^>]*>/g) || []).length, 1);
    assert.ok(page.includes(`<link rel="canonical" href="https://vex402.online/${slug}">`));
    assert.ok(server.includes(`https://vex402.online/${slug}</loc>`), `sitemap must list /${slug}`);
    assert.ok(home.split('<footer class="site-foot">')[1].includes(`href="/${slug}"`), `footer must link /${slug}`);
  }
});
