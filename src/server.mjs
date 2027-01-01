// verify402 - a machine-payable truth service.
//
//   POST /verify   paid, $0.05   -> a rigorous verdict on whether an
//                                   arbitrage opportunity is real right now
//   GET  /info     free          -> machine-readable service description
//   GET  /health   free
//
// Payment is x402: the caller gets HTTP 402 with payment instructions, pays in
// stablecoin on Base or Solana, retries with proof, and gets the answer. No
// account, no API key, no signup - which is the entire point, because the
// intended caller is a program.

import { readFileSync, readdirSync, statSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { renderSiteHtml, withAssetFingerprint, withCanonical, withSiteHeader } from "./site-mode.mjs";
import { createExample } from "./swap-example.mjs";
const LANDING_HTML = readFileSync(new URL("./landing.html", import.meta.url), "utf8");
const NOT_FOUND_HTML = readFileSync(new URL("./site/404.html", import.meta.url), "utf8");
const SITE_DIR = fileURLToPath(new URL("./site", import.meta.url));

import express from "express";
import { paymentMiddleware, x402ResourceServer } from "@x402/express";
import { FacilitatorClient } from "./facilitator-client.mjs";
import { ExactEvmScheme } from "@x402/evm/exact/server";
import { ExactSvmScheme } from "@x402/svm/exact/server";
import { declareDiscoveryExtension } from "@x402/extensions/bazaar";

import { measureRoundTrip, clientFor, readinessProbe, readinessClientFor, isHardQuoteFailure } from "./measure.mjs";
import { preTradeCheck, solanaTokenSafety } from "./safety.mjs";
import { createSigner } from "./signing.mjs";
import { fairQuoteCheck, bestRouteBook, parseRawPositive } from "./quotecheck.mjs";
import { depthProfile } from "./depth.mjs";
import { enableHostedMode } from "./license.mjs";
import { CHAINS, DEFAULT_SIZE, chain, readinessChain, resolveToken, requireChainId, gateChain, gateChainIds } from "./config.mjs";
import {
  PRICE_DEFAULTS,
  PREFLIGHT_RATE_PER_MIN,
  FREE_GATE_DAILY_LIMIT,
  FREE_API_KEY_DAILY_LIMIT,
  INSPECT_RATE_PER_MIN,
  FINDINGS_RATE_PER_MIN,
  PREFLIGHT_MAX_IN_FLIGHT,
  SHUTDOWN_TIMEOUT_MS_DEFAULT,
} from "./contract.mjs";
import {
  IDEMPOTENCY_TTL_MS, IDEMPOTENCY_MAX_REPLAYS,
  recordSettlement, lookupRecovery,
  reserveRecovery, releaseRecovery, paymentInUse, recoveryTerms, recheckUnresolved, setRecoveredListener,
  evidenceBundle, requestHash, expiredRecoveryInfo, alreadyPaid,
  validateIdempotencyKey,
  reconciliationState, reconcileStagedEntry, reconcileStagedOnStartup,
  setRecoveryPaymentChecker, recoveryStoreHealth,
  sha256Hex, canonicalStable, recoveryObservability,
} from "./recovery.mjs";
import { RecoveryStoreError, closeRecoveryStore } from "./recovery-store.mjs";
import { setDurableRecovery, statePersistence, recoveryDoesNotGuarantee, persistenceLine } from "./recovery-persistence.mjs";
import {
  initSiteAnalytics, siteAnalyticsMiddleware, siteAnalyticsSnapshot, flushSiteAnalytics,
} from "./site-analytics.mjs";
import { buildExplorerPayload, fetchExplorer } from "./explorer.mjs";
import {
  createSettlementIndex,
  fetchTestnetStats,
  summarizeSettlements,
  DEFAULT_OPERATOR_ADDRESSES,
} from "./settlement-stats.mjs";
import { inspectUrl, inspectPaymentChallenge, extractChallenge, InspectError } from "./inspect.mjs";
import { loadBoard, renderBoardPage, renderBadgeSvg, badgeFor, BOARD_SOURCE } from "./board.mjs";
import { loadAccuracy, renderAccuracyPage } from "./accuracy.mjs";
import { loadAggregators, publicView, renderIndexPage, renderDetailPage } from "./aggregators.mjs";
import {
  runTokenCheck, extractToken, detectChain, settleInvoice, getInvoice, invoiceView, payTo, scanPayments, openInvoices,
  botLink, checkReportSig, reportUrl, tokenPreview, tokenCandles, CANDLE_RANGES,
} from "./tokencheck.mjs";
import { renderTokenHome, renderTokenRules, renderTokenResult, renderInvoicePage, renderTokenPay, WEB_REPORT_PRICE } from "./tokencheck-page.mjs";
import { renderTokenReport, shareText, freeVerdict } from "./token-report-page.mjs";
import { cardPng } from "./token-card.mjs";
import { TOKEN_CHAINS, CHAIN_KEYS, CHAIN_NAME, normalizeTokenAddress, resolveTokenChainDetail, tokenWhere } from "./token-chains.mjs";
import { recordVerdict, followUp, outcomeSummary } from "./token-outcomes.mjs";
import { renderReferralPage } from "./referral-page.mjs";
import { prepareSolanaPayment, solanaTokenBalance, SOL_ADDRESS } from "./solana-checkout.mjs";
import * as transferPay from "./transfer-pay.mjs";
import { PAID_PER_FREE, rewardsFor, recordPaid, newClaim, reserveClaim, commitFree, releaseClaim, payerOf, validCode, normWallet, walletOfCode } from "./rewards.mjs";
import {
  openWatchStore, readSnapshot, validateWebhook, runWatchCycle, publicWatch, activateFromSettlement, WatchError,
  WATCH_DAYS, WATCH_MAX_ACTIVE, WATCH_CHECKED, WATCH_NOT_CHECKED, WATCH_SPEC,
} from "./watch.mjs";
import { openAdvisoryStore, setAdvisoryStore, loadAdvisoryKeys, mayAct, sourceLabel, AdvisoryError, ADVISORY_SPEC, normalizeAddress as normalizeAdvisoryAddress } from "./advisories.mjs";
import { renderFindingPage, findingPermalink } from "./finding-page.mjs";
import { cdpAuthHeaders, isCdpFacilitatorUrl } from "./cdp-auth.mjs";
import { createDirectory } from "./directory.mjs";
import {
  preflight, verifyReceipt, PreflightError,
  PREFLIGHT_SPEC, RECEIPT_SPEC, RECEIPT_SECRET_SOURCE,
  DEFAULT_TTL_SECONDS, MAX_TTL_SECONDS,
} from "./preflight.mjs";
import { registerRecoveryHooks } from "./settlement-recovery.mjs";
import { buildOpenapi } from "./openapi.mjs";
import { buildServiceManifest } from "./manifest.mjs";
import { RELEASE_VERSION } from "./version.mjs";
import {
  buildAgentDescription,
  buildInfoHosting,
  buildLlmsText,
  buildPreflightPaymentExample,
  buildPreflightPaymentNetworks,
  buildPreflightRequestExample,
  DEMO_BASE_URL,
  paymentRail,
} from "./payment-mode.mjs";
import { parseAgentUrl, parseTrustedHosts, resolvePublicBaseUrl } from "./public-url.mjs";
import { recordPreflight, recordInspectHost, recordInspectOutcome, recordToolPing, usageSnapshot, initUsage, flushUsage, PINGABLE_TOOLS } from "./usage.mjs";
import {
  HttpError, requestIdMiddleware, sendPublicError, sendClassifiedError, classifyError,
} from "./errors.mjs";
import { paidHonesty, honestFailure, unconfiguredVenues, isPaidRoute, PAID_ROUTES } from "./honesty.mjs";
import { installConsoleRedaction, logInfo, logWarn, logError } from "./log.mjs";
import { createHash, randomUUID, timingSafeEqual } from "node:crypto";
import { rateLimitSubject } from "./rate-limit.mjs";
import { openContactDesk, ContactError } from "./contact.mjs";
import { findSolanaPayment, solanaPaymentRef, solanaRpcUrl } from "./solana-payment.mjs";
import { readAuthorization, publicLogReaders } from "./evm-payment.mjs";
import { paymentToCheck, describePayment, PaymentStatusError } from "./payment-status.mjs";

// Install before any startup/config log can run. This also wraps direct
// console.* calls made by dependencies or future code.
installConsoleRedaction();

// ---------------------------------------------------------------- config ----
const MODE = process.env.X402_MODE === "mainnet" ? "mainnet" : "testnet";

// Local preview only: serve the live mainnet /stats payload so the homepage
// cards show the real chain numbers instead of offline dashes. Never honoured
// in mainnet: a public instance must report its own settlements, not a proxy.
// The upstream endpoint is operator-only, so this needs STATS_TOKEN set; with
// no token the proxy is skipped and the local counters answer instead.
const LOCAL_LIVE_STATS = process.env.VERIFY402_LOCAL_LIVE_STATS === "1" && MODE !== "mainnet";
const LOCAL_LIVE_STATS_TIMEOUT_MS = 5000;

// The agent card is an identity document, not a reflection of the request.
// Mainnet must pin its public origin; every other mode falls back to a Host
// allowlist, and an unlisted Host is rejected rather than echoed.
const AGENT_URL_CHECK = parseAgentUrl(process.env.AGENT_URL);
if (!AGENT_URL_CHECK.ok) {
  logError(`REFUSING TO START: ${AGENT_URL_CHECK.error}.`);
  process.exit(1);
}
const AGENT_URL = AGENT_URL_CHECK.value;
// The configured public origin for runtime metadata. Mainnet requires an
// explicit AGENT_URL; testnet falls back to the documented demo origin.
const PUBLIC_BASE_URL = AGENT_URL || DEMO_BASE_URL;
// Search-facing surfaces name the canonical apex host only. The api. alias is a
// 301'd duplicate for crawlers; keeping llms.txt on the apex stops it and the
// sitemap from advertising two addresses for one page. Runtime identity files
// (.well-known, openapi) keep AGENT_URL because they describe the paid rail.
const CANONICAL_BASE_URL = PUBLIC_BASE_URL.replace(/\/\/api\.vex402\.online(?=$|\/)/, "//vex402.online");
const RAIL = paymentRail(MODE);
if (MODE === "mainnet" && !AGENT_URL) {
  logError("REFUSING TO START: X402_MODE=mainnet requires AGENT_URL (e.g. https://verify402.example). The agent card must not derive its identity from the Host header.");
  process.exit(1);
}
const TRUSTED_HOSTS = parseTrustedHosts(process.env.TRUSTED_HOSTS, { agentUrl: AGENT_URL });
if (MODE === "mainnet" && !String(process.env.PREFLIGHT_SECRET || "").trim()) {
  logError("REFUSING TO START: X402_MODE=mainnet requires PREFLIGHT_SECRET, so preflight receipts remain verifiable across restarts and instances.");
  process.exit(1);
}

// Durable settlement recovery store: explicit, persistent path. Mainnet
// requires it (guard below); other modes default to memory-only unless set —
// see DEPLOY.md. Recovery.mjs performs the actual open + startup load.
const RECOVERY_DB_PATH = process.env.RECOVERY_DB_PATH || null;

if (MODE === "mainnet") {
  const alwaysOnConfirmed =
    String(process.env.MAINNET_ALWAYS_ON_CONFIRMED || "").trim().toLowerCase() === "yes" ||
    String(process.env.REQUIRE_ALWAYS_ON || "").trim() === "1";
  if (!alwaysOnConfirmed) {
    logError("REFUSING TO START: X402_MODE=mainnet requires MAINNET_ALWAYS_ON_CONFIRMED=yes (or REQUIRE_ALWAYS_ON=1). Free hosts spin down; mainnet requires an always-on paid instance.");
    process.exit(1);
  }
  if (String(process.env.ALLOW_MAINNET_ON_FREE_TIER || "").trim()) {
    logError("REFUSING TO START: ALLOW_MAINNET_ON_FREE_TIER must not be set. Mainnet is not allowed on a free tier.");
    process.exit(1);
  }
  // Mainnet money records must survive a restart. The durable recovery store
  // (src/recovery-store.mjs, bootstrapped in recovery.mjs) is required,
  // explicitly configured, and must have opened cleanly. There is no implicit
  // default path: an unset variable refuses at boot.
  if (!RECOVERY_DB_PATH) {
    logError("REFUSING TO START: X402_MODE=mainnet requires RECOVERY_DB_PATH — a persistent, writable path for the settlement recovery store. Without it a restart could charge a caller twice. There is no default; do not point mainnet at a development path such as .data.");
    process.exit(1);
  }
}

// The recovery store opened (or failed) during recovery.mjs module bootstrap.
// Mainnet refuses to run without a healthy durable store; other modes stay up
// (the free gate must serve) but fail closed on paid routes until it is
// healthy again — 503 recovery_unavailable.
if (RECOVERY_DB_PATH && MODE === "mainnet") {
  const health = recoveryStoreHealth();
  if (!health.enabled || !health.healthy) {
    logError(`REFUSING TO START: RECOVERY_DB_PATH=${RECOVERY_DB_PATH} did not open as a healthy SQLite store: ${health.lastError ?? "unknown error"}. Mainnet cannot run without durable settlement recovery.`);
    process.exit(1);
  }
}

// Publish the persistence mode this process actually runs in. Without this,
// /info, /openapi.json and the manifest would keep describing the default
// memory-only behaviour even on an instance with a healthy durable store.
{
  const rs = recoveryStoreHealth();
  setDurableRecovery(rs.enabled && rs.healthy);
}

if (!RECOVERY_DB_PATH) {
  // Testnet default. Say it out loud at boot: /health already reports
  // "memory-only", but a deploy log should not leave the operator guessing.
  logWarn("RECOVERY_DB_PATH is not set: paid idempotency records are process-local, so a restart or deploy can charge a retried call again. See DEPLOY.md 3.1.");
}

// Aggregate page-view counting. It shares the durable disk with the recovery
// store when one is configured, so a funnel number survives a deploy instead of
// resetting every time a free instance spins down. Without a durable path it
// stays in memory and snapshot() says so.
const SITE_ANALYTICS = initSiteAnalytics();
const USAGE_INIT = initUsage();
if (!SITE_ANALYTICS.enabled) {
  logWarn("site analytics are process-local (no SITE_ANALYTICS_PATH or RECOVERY_DB_PATH): page-view counts reset on restart or deploy");
}

const NETWORKS = { evm: RAIL.evmNetwork, svm: RAIL.svmNetwork, label: RAIL.label };
const EVM_RAIL_CHAIN_ID = Number(RAIL.evmNetwork.split(":")[1]);

const PAY_TO_EVM = process.env.PAY_TO_EVM || "0xAeEF086DD4e436c69d6d0F684b4c9F43392df9cb";
const PAY_TO_SVM = process.env.PAY_TO_SVM || "BdcsYodhwWUhLTuL5FJ3m8D4u4wVy8KMw7vAvPVucAbJ";
const PRICE = process.env.PRICE || PRICE_DEFAULTS.verify;
// The pre-trade gate is the product most agents will call before every swap;
// it is priced above /verify because it does strictly more work:
// contract facts, market data, a quote-based sellability check and a full round trip.
const SAFETY_PRICE = process.env.SAFETY_PRICE || PRICE_DEFAULTS.safety;
// Fairness audit: cheap enough to run before every single swap.
const ROUTE_PRICE = process.env.ROUTE_PRICE || PRICE_DEFAULTS.route;
const QUOTECHECK_PRICE = process.env.QUOTECHECK_PRICE || PRICE_DEFAULTS.quotecheck;
// Sizing: the decision that happens BEFORE every trade after a route is known.
const DEPTH_PRICE = process.env.DEPTH_PRICE || PRICE_DEFAULTS.depth;
const ASSURE_PRICE = process.env.ASSURE_PRICE || PRICE_DEFAULTS.assure;
// Contract watch: one payment covers one contract for WATCH_DAYS.
const WATCH_PRICE = process.env.WATCH_PRICE || PRICE_DEFAULTS.watch;
// "Is it safe to pay again?" for one x402 payment. Without a price here the
// route does not exist: not served, not in any 402, not in the API description.
const PAYMENT_STATUS_PRICE = String(process.env.PAYMENT_STATUS_PRICE || "").trim();
if (PAYMENT_STATUS_PRICE && !/^\$\d+(\.\d{1,6})?$/.test(PAYMENT_STATUS_PRICE)) {
  logError("REFUSING TO START: PAYMENT_STATUS_PRICE must look like $0.01");
  process.exit(1);
}
// One full token report bought on the website (/token/pay) with a browser wallet.
const TOKEN_REPORT_PRICE = WEB_REPORT_PRICE;

// `/assure` is only honest when the bundle costs no more than buying its checks
// one by one. These parse the same constants the rest of the file uses, so a
// price change cannot silently reintroduce the old "$0.10 for one $0.02 check"
// overcharge. The gate runs before any chain work; because the x402 middleware
// cancels settlement on a >=400 response, a rejected bundle is never charged.
const usdNumber = (price) => Number(String(price).replace(/[^0-9.]/g, ""));
const CHECK_STANDALONE_USD = Object.freeze({
  safety: usdNumber(SAFETY_PRICE),
  route: usdNumber(ROUTE_PRICE),
  quotecheck: usdNumber(QUOTECHECK_PRICE),
  depth: usdNumber(DEPTH_PRICE),
});
const ASSURE_PRICE_USD = usdNumber(ASSURE_PRICE);
const CHECK_KEYS = Object.freeze(["safety", "route", "quotecheck", "depth"]);
const ASSURANCE_SPEC = "verify402/assurance@1";
const ASSURANCE_RECOMPUTE =
  "sha256 (hex, prefixed with 'sha256:') of the canonical JSON of {spec, chainId, chainName, blockNumber, checked, notChecked, sections, verdict}; canonical = keys sorted recursively, no whitespace";

// Shared by the pre-paywall guard and the handler so the two cannot drift:
// null when the bundle is worth at least its own price, otherwise the typed
// 400 to send. Kept pure so it can run before any chain or payment work.
function assurePriceProblem(body, { requireChecks = true } = {}) {
  const requestedChecks = CHECK_KEYS.filter((k) => body && body[k] && typeof body[k] === "object");
  if (!requestedChecks.length) {
    // Discovery probes (CDP Bazaar, bazaar-health) POST an empty body and must
    // still receive the 402 challenge. Only the handler, after payment, treats
    // an empty bundle as a typed 400; settlement is cancelled, so it is free.
    if (!requireChecks) return null;
    return {
      code: "no_paid_checks",
      message: "at least one of safety, route, quotecheck, or depth must be supplied",
      extra: { standalonePricesUsd: CHECK_STANDALONE_USD, assurePriceUsd: ASSURE_PRICE_USD },
    };
  }
  const separateUsd = requestedChecks.reduce((sum, k) => sum + CHECK_STANDALONE_USD[k], 0);
  if (separateUsd + 1e-9 >= ASSURE_PRICE_USD) return null;
  return {
    code: "insufficient_checks",
    message: `/assure costs $${ASSURE_PRICE_USD.toFixed(2)}, but the checks you supplied cost $${separateUsd.toFixed(2)} separately. Add checks until the bundle is worth at least $${ASSURE_PRICE_USD.toFixed(2)}, or call the checks directly and pay less.`,
    extra: {
      supplied: requestedChecks,
      suppliedSeparateUsd: Number(separateUsd.toFixed(2)),
      assurePriceUsd: ASSURE_PRICE_USD,
      standalonePricesUsd: CHECK_STANDALONE_USD,
    },
  };
}

// JSON-safe deep copy used only for hashing: BigInt becomes its decimal string
// (the wire form) and undefined object keys are dropped, exactly like
// JSON.stringify. Canonical hashing over this mirrors the JSON a caller
// receives, so `assurance.evidenceHash` can be recomputed from the response.
function toJsonSafe(value) {
  if (typeof value === "bigint") return value.toString();
  if (Array.isArray(value)) return value.map((v) => (v === undefined ? null : toJsonSafe(v)));
  if (value && typeof value === "object") {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined || typeof v === "function" || typeof v === "symbol") continue;
      out[k] = toJsonSafe(v);
    }
    return out;
  }
  return typeof value === "function" || typeof value === "symbol" ? undefined : value;
}

// Live paid-usage counters. Mainnet keeps a small persisted index of USDC
// transfers to the payee and extends it from the launch block; testnet is read
// from public Blockscout. The operator list is what lets the counter separate
// "our own tests" from "someone else paid" without guessing.
const OPERATOR_ADDRESSES = (process.env.OPERATOR_ADDRESSES || DEFAULT_OPERATOR_ADDRESSES.join(","))
  .split(",")
  .map((value) => value.trim())
  .filter(Boolean);
const SETTLEMENT_INDEX_PATH = process.env.SETTLEMENT_INDEX_PATH === "off"
  ? null
  : process.env.SETTLEMENT_INDEX_PATH
    || (RECOVERY_DB_PATH ? join(dirname(RECOVERY_DB_PATH), "settlement-index.json") : null);
const settlementIndex = MODE === "mainnet"
  ? createSettlementIndex({
      payTo: PAY_TO_EVM,
      rpcUrl: process.env.BASE_RPC_URL || "https://base-rpc.publicnode.com",
      filePath: SETTLEMENT_INDEX_PATH,
      startBlock: Number(process.env.SETTLEMENT_INDEX_START_BLOCK || 59_000_000),
    })
  : null;

// The public x402.org facilitator is testnet-only. Mainnet needs a real one.
// Mainnet: Coinbase's CDP facilitator. CDP_API_KEY_ID / CDP_API_KEY_SECRET are
// read from the environment at boot. The client is ./facilitator-client.mjs —
// an HTTPFacilitatorClient wired to throw FacilitatorResponseError, so a
// facilitator failure reaches the caller as 502 with the facilitator's own message
// instead of an opaque 500. It is a
// *settlement service*: it never holds the money — signed payments go
// straight to the payTo addresses.
// The public x402.org facilitator is testnet-only. Mainnet options:
//   * a keyless hosted facilitator via FACILITATOR_URL — verified live:
//     PayAI (https://facilitator.payai.network) serves x402 v2 exact on
//     Base mainnet AND Solana mainnet, no account, no region lock.
//   * Coinbase CDP — used automatically when CDP_API_KEY_ID/SECRET are set
//     (region-restricted availability; kept as the upgrade path).
// The guard stands: no configured mainnet facilitator, no server.
const FACILITATOR_URL =
  process.env.FACILITATOR_URL || (MODE === "mainnet" ? "" : "https://x402.org/facilitator");

if (MODE === "mainnet" && !FACILITATOR_URL) {
  logError("REFUSING TO START: mainnet mode needs FACILITATOR_URL (e.g. https://facilitator.payai.network) or a CDP API key.");
  process.exit(1);
}
// A CDP facilitator URL without keys would settle nothing (every verify 401s).
// Rather than take the service down if an environment was left half-configured,
// fall back to the public testnet facilitator and say so loudly in the logs and
// in /health — a working service that admits it is not indexed beats an outage.
// Mainnet keeps the hard guard: no facilitator, no server.
const CDP_MISSING_KEYS =
  (isCdpFacilitatorUrl(FACILITATOR_URL) ||
    (MODE === "mainnet" && Boolean(process.env.CDP_API_KEY_ID))) &&
  !(process.env.CDP_API_KEY_ID && process.env.CDP_API_KEY_SECRET);
if (CDP_MISSING_KEYS) {
  const missing = [
    process.env.CDP_API_KEY_ID ? null : "CDP_API_KEY_ID",
    process.env.CDP_API_KEY_SECRET ? null : "CDP_API_KEY_SECRET",
  ].filter(Boolean).join(" + ");
  if (MODE === "mainnet") {
    logError(`REFUSING TO START: the CDP facilitator needs ${missing}.`);
    process.exit(1);
  }
  logError(
    `CDP facilitator selected without ${missing}; falling back to https://x402.org/facilitator. ` +
      "Nothing will be indexed into the Bazaar until both keys are set.",
  );
}
const USE_CDP_FACILITATOR = !CDP_MISSING_KEYS &&
  (isCdpFacilitatorUrl(FACILITATOR_URL) || (MODE === "mainnet" && Boolean(process.env.CDP_API_KEY_ID)));
const EFFECTIVE_FACILITATOR_URL = CDP_MISSING_KEYS && MODE !== "mainnet"
  ? "https://x402.org/facilitator"
  : FACILITATOR_URL;

const PORT = Number(process.env.PORT || 4021);
const SHUTDOWN_TIMEOUT_MS = (() => {
  const parsed = Number(process.env.SHUTDOWN_TIMEOUT_MS || SHUTDOWN_TIMEOUT_MS_DEFAULT);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : SHUTDOWN_TIMEOUT_MS_DEFAULT;
})();

// ----------------------------------------------------------------- app -----
const app = express();
// We run behind a proxy (Render): without this, req.protocol reports http and
// the agent-registration file would advertise the wrong scheme.
app.set("trust proxy", 1);
app.disable("x-powered-by");

// Security headers are set before any route so static HTML, JSON discovery,
// paid responses, and errors all carry the same baseline.
const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  // Token logos on /token/pay and the token report come from Dexscreener's CDN.
  "img-src 'self' data: https://mcprush.com https://cdn.dexscreener.com https://dd.dexscreener.com",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");
app.use((_req, res, next) => {
  res.set("X-Content-Type-Options", "nosniff");
  if (MODE === "mainnet") res.set("Strict-Transport-Security", "max-age=31536000");
  res.set("Referrer-Policy", "strict-origin-when-cross-origin");
  res.set("X-Frame-Options", "DENY");
  res.set("Content-Security-Policy", CONTENT_SECURITY_POLICY);
  next();
});

// Search hygiene. One address per page: www., http:// , "/page.html" and
// "/page/" all 301 to the clean https://vex402.online/page. Only GET/HEAD move;
// an agent's POST is never redirected. Hosts other than ours (local runs,
// tests) are left alone.
const SITE_HOST = "vex402.online";
// www. and api. are aliases of the one canonical address. A GET/HEAD on either
// is 301'd to the apex so the same page cannot be indexed twice; POSTs still
// reach the paid routes untouched.
const SITE_ALIAS_HOSTS = new Set([`www.${SITE_HOST}`, `api.${SITE_HOST}`]);
// Ownership files must answer at the exact ".html" address they were issued
// for, byte for byte, so they are served before the clean-URL redirect.
// no-transform stops Cloudflare from adding its analytics script to the body.
app.get(/^\/openai-business-profile-[0-9a-f]{64}\.html$/, (req, res, next) => {
  let body;
  try { body = readFileSync(SITE_DIR + req.path); } catch { return next(); }
  res.set({ "Cache-Control": "no-store, no-transform", "X-Robots-Tag": "noindex" });
  res.type("text/html").send(body);
});
app.use((req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  const host = String(req.headers.host || "").toLowerCase().split(":")[0];
  if (host !== SITE_HOST && !SITE_ALIAS_HOSTS.has(host)) return next();
  let scheme = "";
  try { scheme = JSON.parse(String(req.headers["cf-visitor"] || "{}")).scheme || ""; } catch {}
  // Cloudflare's cf-visitor carries the visitor's own scheme. X-Forwarded-Proto
  // is not trusted here: behind the tunnel it can describe the origin hop.
  const isHttp = scheme === "http";
  const qs = req.originalUrl.includes("?") ? req.originalUrl.slice(req.originalUrl.indexOf("?")) : "";
  let path = req.path;
  if (path.endsWith(".html")) path = path.slice(0, -5) || "/";
  // /index.html and /index both point at the home page, not a 404.
  if (path === "/index") path = "/";
  if (path.length > 1 && path.endsWith("/")) path = path.replace(/\/+$/, "") || "/";
  if (host !== SITE_HOST || isHttp || path !== req.path) {
    return res.redirect(301, `https://${SITE_HOST}${path}${qs}`);
  }
  next();
});

// Only real pages belong in search. JSON, text and API answers, and any HTML
// page reached with a query string (e.g. /inspect?url=… from the board), get
// X-Robots-Tag: noindex. robots.txt, the sitemap and static assets are exempt.
const INDEX_EXEMPT = new Set(["/robots.txt", "/sitemap.xml"]);
app.use((req, res, next) => {
  const writeHead = res.writeHead;
  res.writeHead = function patchedWriteHead(...args) {
    if (!res.getHeader("X-Robots-Tag") && !INDEX_EXEMPT.has(req.path) && !req.path.startsWith("/assets/")) {
      const type = String(res.getHeader("Content-Type") || "");
      const isHtml = type.startsWith("text/html");
      if (!isHtml || req.originalUrl.includes("?")) res.setHeader("X-Robots-Tag", "noindex");
    }
    return writeHead.apply(this, args);
  };
  next();
});

// The public Base Sepolia demo at verify402.onrender.com was retired on
// 2026-11-19. It served the same mainnet analysis for testnet USDC — free
// product, no reason for an agent to ever pay. In testnet mode this instance
// now redirects humans to the mainnet service and refuses everything else,
// before any route runs. Local development and the offline test harness set
// TESTNET_DEMO_ENABLED=1 to boot the full sandbox.
const DEMO_RETIRED = MODE === "testnet" && process.env.TESTNET_DEMO_ENABLED !== "1";
if (DEMO_RETIRED) {
  const MAINNET = "https://vex402.online";
  app.use((req, res) => {
    if (req.method === "GET" || req.method === "HEAD") {
      return res.redirect(301, `${MAINNET}${req.originalUrl || "/"}`);
    }
    return res.status(410).json({
      ok: false,
      error: "demo_retired",
      message: "The public testnet demo was retired on 2026-11-19. The product is the mainnet service at https://vex402.online — free preflight gate at /preflight, paid checks from $0.03 in real USDC.",
      redirect: MAINNET,
    });
  });
}

// CORS is deliberately narrow. Free, read-only discovery may be fetched by a
// browser from any origin; paid and state-changing routes emit no ACAO at all.
// Agents call paid routes server-side, so a wildcard there would only widen the
// attack surface without enabling a supported client.
const DISCOVERY_GET_PATHS = new Set([
  "/",
  "/health",
  "/ready",
  "/info",
  "/findings",
  "/explorer",
  "/npm-stats",
  "/openapi.json",
  "/llms.txt",
  "/robots.txt",
  "/sitemap.xml",
  "/.well-known/verify402.json",
  "/.well-known/x402",
  "/.well-known/paycheck.json",
  "/.well-known/agent-card.json",
  "/.well-known/agent-registration.json",
  "/.well-known/402index-verify.txt",
  "/.well-known/verify402-signing-key",
]);
app.use((req, res, next) => {
  if (!DISCOVERY_GET_PATHS.has(req.path)) return next();
  if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") return next();
  res.set("Access-Control-Allow-Origin", "*");
  res.set("Access-Control-Allow-Methods", "GET, HEAD, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Accept, Content-Type");
  res.set("Access-Control-Max-Age", "86400");
  if (req.method === "OPTIONS") return res.status(204).end();
  next();
});

// The request id is assigned before the body is parsed: a malformed body is
// still a request, and its error needs the same id every other reply carries.
app.use(requestIdMiddleware);
app.use(express.json({ limit: "64kb" }));
// Count HTML page views (never paid calls, assets, or JSON discovery). The
// middleware only listens for response completion, so it cannot delay a reply.
app.use(siteAnalyticsMiddleware);

// Same price on both rails, so an agent can pay on whichever chain it already
// holds funds - and a Solana agent never has to bridge.
const accepts = (price) => [
  { scheme: "exact", price, network: NETWORKS.evm, payTo: PAY_TO_EVM },
  { scheme: "exact", price, network: NETWORKS.svm, payTo: PAY_TO_SVM },
];

// Testnet: the free x402.org facilitator.
// Mainnet: CDP when CDP_API_KEY_ID is present; otherwise the plain HTTP
// facilitator named by FACILITATOR_URL (e.g. PayAI, keyless). Same interface,
// zero changes downstream.
//
// The CDP SDK is loaded on demand and is not a hard dependency: it carries a
// separate zod 3 tree with an open advisory, and the live testnet deployment
// never takes this branch. Operators who enable CDP install it explicitly.
// CDP auth is minted locally (src/cdp-auth.mjs): the SDK that would do it also
// pulls a high-severity advisory in a transitive validator, which is not worth
// carrying for one JWT.
const facilitatorClient = USE_CDP_FACILITATOR
  ? new FacilitatorClient({ url: EFFECTIVE_FACILITATOR_URL, createAuthHeaders: cdpAuthHeaders() })
  : new FacilitatorClient({ url: EFFECTIVE_FACILITATOR_URL });

// Local development escape hatch. Loud on purpose: a service that believes it
// is charging when it is not is worse than one that is plainly down.
const BYPASS_PAYMENT = process.env.BYPASS_PAYMENT === "1";
if (BYPASS_PAYMENT) {
  logWarn("\n  *** BYPASS_PAYMENT=1 : paid routes are UNPROTECTED. Local testing only. ***\n");
}
if (BYPASS_PAYMENT && MODE === "mainnet") {
  logError("REFUSING TO START: BYPASS_PAYMENT=1 is local-only and cannot be used with X402_MODE=mainnet.");
  process.exit(1);
}

// This process is the hosted service: its paid calls pass the x402 paywall at
// the HTTP boundary, so the local-engine license gate does not apply here.
enableHostedMode();

// ---------------------------------------------------------------- recovery --
// The recovery contract (see src/recovery.mjs): a caller that sends
// x-idempotency-key on its first call can replay that settled verdict —
// same bytes, no second charge — within the TTL, capped at MAX_REPLAYS.
// This middleware runs BEFORE the payment wall, which is the entire point:
// by the time paymentMiddleware inspects the request, a legitimate replay has
// already been answered.
//
// C-1: the key is the only credential. No payer scope is derived from
// `x-payment` / `payment-signature`; those headers are unverified at this
// layer. The settled record's verified payer comes only from the facilitator.
//
// The paywall and the router accept /Verify, /verify/ and //verify as /verify,
// and charge for them. Every check below compares exact paths, so settle the
// spelling first: otherwise such a call is charged with its key ignored.
// originalUrl too: the 402 names its resource from it, and a buyer must not sign
// for one spelling while the record names another.
app.use((req, res, next) => {
  if (req.method === "POST") {
    const path = req.path.replace(/\/{2,}/g, "/").replace(/(.)\/$/, "$1").toLowerCase();
    if (path !== req.path && isPaidRoute(path)) {
      const query = req.url.indexOf("?");
      req.url = path + (query < 0 ? "" : req.url.slice(query));
      req.originalUrl = req.url;
    }
  }
  next();
});
app.use((req, res, next) => {
  const rawKey = String(req.get("x-idempotency-key") || req.get("idempotency-key") || "").trim();
  // Scope: paid routes only. Recovery exists to protect a payment, so a free
  // POST (/inspect, /usage/ping) must never be rejected or 409'd because of a
  // key header — on a free route the header is meaningless, and answering 409
  // would invent a payment obligation that does not exist. /preflight and
  // /.well-known are excluded for the same reason (preflight issues its own
  // receipt and is free).
  if (rawKey && req.method === "POST" && isPaidRoute(req.path)) {
    // The key is a bearer credential. A short, repeated, or sequential value is
    // guessable, so reject it before it can be bound to an operation.
    const keyCheck = validateIdempotencyKey(rawKey);
    if (!keyCheck.ok) {
      const h = honestFailure(req.path, null);
      res.set("Cache-Control", "no-store");
      return res.status(400).json({
        error: "weak_idempotency_key",
        code: "weak_idempotency_key",
        message: keyCheck.message,
        requestId: req.requestId,
        ...h,
      });
    }
    const key = keyCheck.key;
    // A key is bound to one operation's canonical request content. Reuse with
    // different content is a conflict, rejected before payment — never a wrong
    // answer and never a free read.
    const rh = requestHash(req.path, req.body || {});
    const found = lookupRecovery({ key, requestHash: rh });
    if (found?.conflict) {
      const h = honestFailure(req.path, null);
      res.set("Cache-Control", "no-store");
      return res.status(409).json({
        error: "recovery_conflict",
        code: "request_mismatch",
        conflict: found.conflict,
        message: "this idempotency key belongs to a different request; use a new key for a new operation",
        requestId: req.requestId,
        ...h,
      });
    }
    if (found?.hit) {
      const hit = found.hit;
      return sendSigned(res, {
        ...hit.payload,
        recovery: {
          replayed: true,
          responseHash: hit.responseHash,
          replays: hit.replays,
          ttlMinutes: IDEMPOTENCY_TTL_MS / 60000,
          maxReplays: IDEMPOTENCY_MAX_REPLAYS,
          settlement: hit.settlement,
        },
      });
    }
    if (found?.pending === "payment_unresolved") {
      // The record resolved to `stuck`: the outcome can be proven on neither
      // side. 503 is deliberate and does NOT carry Retry-After — the block is
      // per-operation, not time-based, and must not be read as service health.
      // The chain is asked again in the background, so a later retry can still
      // get the paid answer.
      void recheckUnresolved(found.operationId).catch(() => {});
      const h = honestFailure(req.path, null);
      res.set("Cache-Control", "no-store");
      return res.status(503).json({
        error: "payment_unresolved",
        code: "payment_unresolved",
        conflict: "payment_unresolved",
        retry: "same_payment",
        reason: found.reason || "settlement outcome could not be proven",
        message: "this operation's settlement outcome cannot be proven; the record is retained and this key stays blocked. Do not pay again with a new key: this is one stuck operation, not an unhealthy service.",
        ...(found.unresolved ? { unresolved: { ...found.unresolved, contact: `${PUBLIC_BASE_URL}/contact` } } : {}),
        requestId: req.requestId,
        ...h,
      });
    }
    if (found?.pending) {
      if (found.pending === "reconciliation_required") {
        // Past the stage TTL with the settle outcome unknown: the payment may
        // already have settled. Never expire into "charge again" without an
        // on-chain check — reconcile (EIP-3009 authorizationState), and until
        // it resolves answer 409 (still resolvable); once it is unprovable the
        // entry becomes `stuck` and the next request gets 503 payment_unresolved.
        const state = reconciliationState(found.operationId);
        // "failed" is retried too: one unreadable moment must neither block the
        // key for good nor stop a lasting outage from escalating to `stuck`.
        // Attempts for one operation never overlap (reconcileStagedEntry).
        if (state === "unknown" || state === "failed") {
          void reconcileStagedEntry(found.operationId).catch(() => {});
        }
        const h = honestFailure(req.path, null);
        if (state === "stuck") {
          res.set("Cache-Control", "no-store");
          return res.status(503).json({
            error: "payment_unresolved",
            code: "payment_unresolved",
            conflict: "payment_unresolved",
            retry: "same_payment",
            reason: "settlement outcome could not be proven",
            message: "this operation's settlement outcome cannot be proven; the record is retained and this key stays blocked. Do not pay again with a new key: this is one stuck operation, not an unhealthy service.",
            requestId: req.requestId,
            ...h,
          });
        }
        res.set("Cache-Control", "no-store");
        res.set("Retry-After", "1");
        return res.status(409).json({
          error: "recovery_conflict",
          code: "settlement_pending",
          conflict: "operation_in_flight",
          retry: "same_payment",
          reason: state === "failed" ? "reconciliation_failed" : "payment_in_progress",
          message: "a staged payment for this idempotency key has an unresolved settle outcome; it is being reconciled on-chain and will resolve to a replay or a fresh payment — retry the SAME payment after it resolves, do not pay again",
          requestId: req.requestId,
          ...h,
        });
      }
      const h = honestFailure(req.path, null);
      res.set("Cache-Control", "no-store");
      res.set("Retry-After", "1");
      return res.status(409).json({
        error: "recovery_conflict",
        code: "settlement_pending",
        conflict: "operation_in_flight",
        retry: "same_payment",
        reason: "payment_in_progress",
        message: "this idempotency key is still being processed; retry the SAME payment after the settlement resolves",
        requestId: req.requestId,
        ...h,
      });
    }
    // Reserve before the paywall. Without this, two concurrent requests with
    // the same key both reach the handler and both pay. The reservation is
    // process-local; a restart loses it, exactly like the recovery records.
    const reservation = reserveRecovery({ key, requestHash: rh });
    if (reservation?.conflict) {
      const h = honestFailure(req.path, null);
      res.set("Cache-Control", "no-store");
      return res.status(409).json({
        error: "recovery_conflict",
        code: "request_mismatch",
        conflict: reservation.conflict,
        message: "this idempotency key belongs to a different request; use a new key for a new operation",
        requestId: req.requestId,
        ...h,
      });
    }
    if (reservation?.pending) {
      const h = honestFailure(req.path, null);
      res.set("Cache-Control", "no-store");
      res.set("Retry-After", "1");
      return res.status(409).json({
        error: "recovery_conflict",
        code: "operation_in_flight",
        conflict: "operation_in_flight",
        message: "this idempotency key is already processing another request; retry after it completes",
        requestId: req.requestId,
        ...h,
      });
    }
    if (reservation?.token) {
      req.recoveryReservation = { key, token: reservation.token };
      // Held until the server has finished, not until the caller hangs up: the
      // handler and the settlement go on after a dropped connection, and a retry
      // let in meanwhile would run and settle a second time. The paywall ends the
      // response only after settlement, and by then the record is saved.
      const end = res.end;
      res.end = function (...args) {
        releaseRecovery(key, reservation.token);
        return end.apply(this, args);
      };
    }
    // Typed signal: an answer that can no longer be replayed leaves a tombstone.
    // The paywall is re-armed (no free measures), its 402 says "already paid"
    // (alreadyPaidNotice), and an answer bought again carries
    // recovery.remeasured instead of being silent.
    req.expiredRecovery = expiredRecoveryInfo(key);
    req.idempotencyKey = key;
    req.recoveryRequestHash = rh;
  }
  next();
});

// How to reconcile this payment on-chain if the process restarts before the
// settle hook fires: decode the (middleware-verified) x-payment envelope and
// keep the EIP-3009 authorization identity — payer `from`, `nonce`, and the
// `validBefore` settle deadline. Nothing here is trusted for AUTHORIZATION
// (C-1 stands: the key is the only credential); the payer/nonce are used only
// as arguments to a token-contract view call whose answer is ground truth.
// Returns null when the header is absent (bypass mode) or undecodable; those
// records fail closed on reconciliation instead. Both rails we accept are
// covered: EVM by the EIP-3009 authorization, Solana by the signed transaction.
//
// The header name matters: x402 v2 clients (including verify402's own bridge)
// send PAYMENT-SIGNATURE, and the SDK's express adapter reads that first. An
// earlier version read only the legacy x-payment header, so every v2 caller
// staged a record with no payment reference — permanently unreconcilable after
// a lost settle outcome.
// Exported for the boundary test: this is the only place the settlement rail's
// identity is read, and a wrong header name here silently disables durable
// recovery for every real client.
export function paymentRefFromRequest(req, core) {
  try {
    const chainId = Number(core?.chainId);
    const raw = req.get("payment-signature") || req.get("x-payment");
    if (!raw) return null;
    const env = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
    const auth = env?.payload?.authorization ?? env?.authorization ?? null;
    // Identity for the settlement-attempt boundary. `proofHash` is the hash
    // of the exact header bytes (what the onBeforeSettle hook can see without
    // re-serializing), `envHash` of the decoded envelope. Used only to match a
    // settlement attempt to the record it belongs to.
    const proofHash = sha256Hex(raw);
    const envHash = sha256Hex(canonicalStable(env));

    // Solana exact: the signed transaction is this operation's unique identity.
    // Detected by payload shape (no EIP-3009 authorization, a signed
    // transaction), not by `network` — clients are not required to echo the
    // network inside the proof envelope.
    const tx = env?.payload?.transaction;
    if (typeof tx === "string" && tx && typeof auth?.nonce !== "string") {
      // The payer's signature and the transaction's blockhash are what make a
      // Solana payment re-checkable after a lost settle outcome (see
      // solana-payment.mjs). A transaction we cannot decode still stages with
      // txHash only, and recovery then fails closed exactly as before.
      let svm = null;
      try {
        svm = solanaPaymentRef(tx);
      } catch {
        svm = null;
      }
      const svmNetwork = [env?.accepted?.network, env?.x402?.network, env?.network]
        .find((n) => typeof n === "string" && n.startsWith("solana:")) ?? NETWORKS.svm;
      return {
        rail: "svm",
        chainId: Number.isFinite(chainId) ? chainId : null,
        token: null,
        payer: svm?.payerSigner ?? (typeof env?.payload?.from === "string" ? env.payload.from : null),
        nonce: null,
        validBefore: null,
        network: svmNetwork,
        txHash: sha256Hex(tx),
        payerSigner: svm?.payerSigner ?? null,
        payerSignature: svm?.payerSignature ?? null,
        recentBlockhash: svm?.recentBlockhash ?? null,
        durableNonce: svm?.durableNonce ?? null,
        observedAt: Date.now(),
        proofHash,
        envHash,
      };
    }

    const nonce = auth?.nonce;
    const payer = auth?.from;
    if (typeof payer !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(payer)) return null;
    if (typeof nonce !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(nonce)) return null;
    const validBefore = Number(auth?.validBefore);
    // The payment chain is the server's own EVM rail, the only one the paywall
    // accepts. core.chainId is the chain being ANALYSED and is often another.
    return {
      chainId: EVM_RAIL_CHAIN_ID,
      token: RAIL.evmAsset,
      payer,
      nonce,
      validBefore: Number.isFinite(validBefore) ? validBefore : null,
      observedAt: Date.now(),
      network: NETWORKS.evm,
      proofHash,
      envHash,
    };
  } catch {
    return null;
  }
}

// What the payment chain says about one payment: { status, transaction?, ... }.
// Always the server's own rail, on both chains: that is the only one the paywall
// accepts. (Records written before this rule carry the analysed chain in
// ref.chainId, which must not be asked.) Solana: payer signature + blockhash
// expiry (solana-payment.mjs). EVM: the token contract itself (evm-payment.mjs).
// The readiness client is reused: short timeout, no retries.
function readPayment(ref) {
  if (ref?.rail === "svm") return findSolanaPayment(ref, { rpcUrl: solanaRpcUrl(NETWORKS.svm) });
  return readAuthorization(readinessClientFor(EVM_RAIL_CHAIN_ID), {
    token: RAIL.evmAsset, payer: ref.payer, nonce: ref.nonce, validBefore: ref.validBefore,
    // Where the search for its event starts. Ten minutes early, for a wrong clock.
    sinceSeconds: Number.isFinite(ref.observedAt) ? Math.floor(ref.observedAt / 1000) - 600 : null,
  }, { logReaders: publicLogReaders(EVM_RAIL_CHAIN_ID) });
}
setRecoveryPaymentChecker(async (ref) => {
  const { status, transaction = null, coveredThrough } = await readPayment(ref);
  if (status === "paid") return { settled: true, transaction };
  // Cancelled, failed or out of time: it moved no money and never will.
  return status === "pending" ? { coveredThrough } : "expired";
});

const ALREADY_PAID_TEXT = {
  window_expired: `its answer could be collected again for ${IDEMPOTENCY_TTL_MS / 60000} minutes and that time is over`,
  replays_used: `its answer was already sent again ${IDEMPOTENCY_MAX_REPLAYS} times`,
};
// The 402 a buyer gets for something it already bought. The status, the price
// and the terms stay as they are; the notice is added to the body and, for
// clients that read only the PAYMENT-REQUIRED header, there too. It sits beside
// `info` because the SDK compares an echoed `info` with what was offered.
function withAlreadyPaid(req, res, body) {
  const paid = alreadyPaid({
    key: req.idempotencyKey, requestHash: req.recoveryRequestHash, ref: paymentRefFromRequest(req, {}),
  });
  if (!paid) return body;
  const by = paid.transaction ? ` (transaction ${paid.transaction})` : "";
  const message = paid.reason === "payment_already_used"
    ? `This payment was already used for another call${by}. It was not charged again. Do not sign a new payment to get that answer: retry with the idempotency key of that call. Sign again only to buy a new answer.`
    : `This call was already paid${by}; ${ALREADY_PAID_TEXT[paid.reason]}. Do not sign again unless you want to buy a new answer.`;
  const raw = res.getHeader("PAYMENT-REQUIRED");
  if (typeof raw === "string") {
    const challenge = JSON.parse(Buffer.from(raw, "base64").toString("utf8"));
    challenge.error = message;
    challenge.extensions = {
      ...challenge.extensions,
      recovery: { ...challenge.extensions?.recovery, alreadyPaid: paid },
    };
    res.setHeader("PAYMENT-REQUIRED", Buffer.from(JSON.stringify(challenge)).toString("base64"));
  }
  return { ...body, code: "already_paid", message, alreadyPaid: paid };
}

// Ed25519 signer for paid answers (VERIFY402_SIGNING_KEY, else an ephemeral key).
const signer = createSigner();
if (signer.source === "ephemeral") {
  console.warn("[signing] VERIFY402_SIGNING_KEY is not set: paid answers are signed with an ephemeral key that changes on restart");
}

// Shared exit path for the paid handlers: attach the honesty contract and the
// standard evidence bundle, remember the settlement under the caller's
// idempotency key (if provided), then send. `core` is the handler's result;
// cache/elapsedMs may already be on it.
function emitPaid(req, res, core) {
  const body = req.body || {};
  // `_detail` is provider detail retained for server-side logging only. It must
  // never cross the public boundary (H-6).
  // Work on the JSON the caller will receive: a field set to undefined is not
  // sent, so hashing it here would never match the sent answer and the settled
  // payment could not be tied back to its record.
  const clean = JSON.parse(JSON.stringify(core));
  delete clean._detail;
  const honesty = paidHonesty(req.path, {
    checked: Array.isArray(clean.checked) ? clean.checked : [],
    notChecked: Array.isArray(clean.notChecked) ? clean.notChecked : [],
  });
  // The bundle is computed over the body as it will be sent, honesty arrays
  // included. Computing it over `clean` first (the old order) made the
  // advertised responseHash disagree with the documented recompute recipe for
  // every handler that did not already return checked/notChecked.
  const withHonesty = { ...clean, ...honesty };
  const bundle = evidenceBundle({
    route: req.path,
    body,
    pinnedBlock: clean?.blockNumber ?? clean?.cache?.pinnedBlock ?? null,
    payload: withHonesty,
  });
  const full = { ...withHonesty, evidence_bundle: bundle };
  if (req.expiredRecovery) {
    // Typed signal (prismdeadlines): the caller can branch on this instead of
    // guessing whether it paid twice for one answer. The paywall re-armed for
    // this call; the flag makes the double charge visible, and hands back the
    // hash of the verdict they lost so the two measurements can be compared.
    full.recovery = {
      remeasured: true,
      previousResponseHash: req.expiredRecovery.previousResponseHash,
      expiredAt: req.expiredRecovery.expiredAt,
      reason: req.expiredRecovery.reason,
      note: `an earlier settlement of this operation existed but its ${req.expiredRecovery.reason === "replays_used" ? "replays were used up" : "replay window expired"}; this is a fresh measurement charged normally`,
    };
  }
  if (req.idempotencyKey) {
    // STAGED, not settled: the x402 onAfterSettle hook (above) promotes this
    // record only after the settlement actually succeeds, and only for this
    // operation identity. In local bypass mode there is no settlement to wait
    // for, so the record promotes immediately (same loud warning as the
    // paywall bypass: local testing only).
    //
    // WRITE-AHEAD: with RECOVERY_DB_PATH set, recordSettlement journals the
    // staged record to SQLite (WAL, synchronous=FULL) right here — before the
    // middleware submits the settlement after this handler returns. If that
    // journaling fails, fail closed: no verdict, no settlement, 503.
    const paymentRef = paymentRefFromRequest(req, clean);
    if (paymentInUse(paymentRef)) {
      return paidFail(req, res, 409, "payment_in_use",
        "this payment already belongs to a call made with another idempotency key; it was not charged again. Retry with that key, or sign a new payment for a new call");
    }
    try {
      recordSettlement(req.idempotencyKey, full, null, {
        // A transfer was found on chain before this call ran: already settled.
        settledNow: BYPASS_PAYMENT || Boolean(req.paidByQuote),
        requestHash: bundle.requestHash,
        paymentRef,
      });
      req.answerStored = true;
    } catch (e) {
      if (e instanceof RecoveryStoreError) {
        return paidFail(req, res, 503, "recovery_unavailable",
          "the settlement journal is unavailable; no verdict was issued and no payment should be made for this request",
          { log: e });
      }
      throw e;
    }
  }
  sendSigned(res, full);
}

// Signs the exact JSON the caller receives (after recovery metadata is added),
// then sends it. Replays of a stored answer are signed the same way.
function sendSigned(res, body) {
  return res.json(signer.sign(JSON.parse(JSON.stringify(body))));
}

// A typed failure on a paid route. Never echoes the provider's message; logs
// it under the request id. Both honesty arrays are always present (H-1).
function paidFail(req, res, status, code, message, { kind = null, log = null, extra = {} } = {}) {
  const honesty = honestFailure(req.path, kind);
  return sendPublicError(req, res, status, code, message, {
    log,
    extra: { ...honesty, ...extra },
  });
}

// One boundary for caller mistakes. Every 400 on a paid route goes through
// here, so the public shape and the stable code cannot drift route by route.
function badRequest(req, res, code, message, extra = {}) {
  return paidFail(req, res, 400, code, message, { extra });
}

// Numeric inputs are JSON numbers, not strings/booleans/arrays. An omitted
// optional field may take a default; an explicit null or wrong type is a 400.
function numberField(value, name, {
  min = -Infinity,
  max = Infinity,
  exclusiveMin = false,
  integer = false,
  fallback = undefined,
} = {}) {
  const v = value === undefined ? fallback : value;
  const finite = typeof v === "number" && Number.isFinite(v);
  const inRange = finite && (exclusiveMin ? v > min : v >= min) && v <= max;
  if (!finite || !inRange || (integer && !Number.isInteger(v))) {
    const left = exclusiveMin ? `> ${min}` : `>= ${min}`;
    const right = Number.isFinite(max) ? ` and <= ${max}` : "";
    throw new HttpError(400, `invalid_${name}`, `${name} must be a JSON number ${left}${right}${integer ? " (integer)" : ""}`);
  }
  return v;
}

// Percent inputs are converted to integer basis points before any comparison.
// The boundary stays a JSON number for the public API; downstream ratios are
// BigInt, so a tolerance is never a lossy float.
function percentToBps(value, name, { max = 100 } = {}) {
  const pct = numberField(value, name, { min: 0, max, exclusiveMin: true });
  const bps = BigInt(Math.round(pct * 100));
  if (bps <= 0n || bps > BigInt(Math.round(max * 100))) {
    throw new HttpError(400, `invalid_${name}`, `${name} must be a percentage in (0, ${max}] with at least 0.01% precision`);
  }
  return bps;
}

// Map a typed engine result to an HTTP failure. Only transport/decode are hard
// failures; no_pool/revert are market facts and stay 200 with ok:false.
function hardFailureResponse(req, res, result) {
  if (!result || result.ok !== false || !isHardQuoteFailure(result)) return false;
  const code = result.kind === "decode" ? "internal_error" : "rpc_unavailable";
  const message = result.kind === "decode"
    ? "the provider returned data this service could not decode; no verdict was issued"
    : "the chain could not be read; no verdict was issued and no settlement should occur";
  paidFail(req, res, 503, code, message, {
    kind: result.kind,
    log: result._detail ?? result.kind,
    extra: { quote_status: "failed", unavailable_reason: result.kind },
  });
  return true;
}

function paidCatch(req, res, e) {
  if (e instanceof HttpError) {
    if (e.status === 400) return badRequest(req, res, e.code, e.message);
    return paidFail(req, res, e.status, e.code, e.message);
  }
  const c = classifyError(e);
  const kind = c.code === "rpc_unavailable" || c.code === "rpc_rate_limited" ? "transport" : null;
  return paidFail(req, res, c.status, c.code, c.message, { kind, log: e });
}

// Reject an under-valued /assure bundle BEFORE the payment wall, so a caller
// never signs a $0.10 payment for a request the handler will refuse. An empty
// body is left to the paywall: discovery probes must still see the 402.
// A 400 cancels settlement anyway, but refusing before the 402 is the honest
// order: no challenge, no signature, no charge. Same pure helper as the
// handler, so the two cannot drift. Trailing slashes are normalised because
// Express routing is non-strict.
app.use((req, res, next) => {
  if (req.method !== "POST") return next();
  const path = req.path.length > 1 ? req.path.replace(/\/+$/, "") : req.path;
  if (path !== "/assure") return next();
  const problem = assurePriceProblem(req.body, { requireChecks: false });
  if (!problem) return next();
  return badRequest(req, res, problem.code, problem.message, problem.extra);
});

// Contract watch storage. Next to the recovery journal when that is set, so it
// survives restarts; in memory otherwise (local runs and tests).
const WATCH_DB_PATH = process.env.WATCH_DB_PATH
  || (process.env.RECOVERY_DB_PATH ? `${process.env.RECOVERY_DB_PATH.replace(/[^/]*$/, "")}watch.sqlite` : ":memory:");
const watchStore = openWatchStore(WATCH_DB_PATH);
// A watch whose settle answer was lost is switched on when recovery releases it.
setRecoveredListener((payload, settlement) => {
  if (payload?.spec === WATCH_SPEC && watchStore.activate(payload.watchId, settlement?.transaction ?? null)) {
    logInfo("watch: payment recovered, watch activated");
  }
});
if (WATCH_DB_PATH === ":memory:") logWarn("contract watches are process-local (no WATCH_DB_PATH or RECOVERY_DB_PATH): they reset on restart");

// Messages from the contact form, only while they wait for the mail server.
const CONTACT_DB_PATH = process.env.CONTACT_DB_PATH
  || (process.env.RECOVERY_DB_PATH ? `${process.env.RECOVERY_DB_PATH.replace(/[^/]*$/, "")}contact.sqlite` : ":memory:");
const contactDesk = openContactDesk({ path: CONTACT_DB_PATH });
if (!contactDesk.enabled) logWarn("the contact form cannot send: CONTACT_SMTP_USER and CONTACT_SMTP_PASS are not set");

// Emergency stop (advisories). Same placement rule as the watch store. Keys:
// VERIFY402_ADVISORY_TOKEN (operator, any contract) and
// VERIFY402_ADVISORY_KEYS (JSON file of owner keys, own contracts only).
const ADVISORY_DB_PATH = process.env.ADVISORY_DB_PATH
  || (process.env.RECOVERY_DB_PATH ? `${process.env.RECOVERY_DB_PATH.replace(/[^/]*$/, "")}advisories.sqlite` : ":memory:");
const advisoryStore = openAdvisoryStore(ADVISORY_DB_PATH);
setAdvisoryStore(advisoryStore);
let advisoryKeys;
try {
  advisoryKeys = loadAdvisoryKeys({
    operatorToken: process.env.VERIFY402_ADVISORY_TOKEN || "",
    keysFile: process.env.VERIFY402_ADVISORY_KEYS || "",
  });
} catch (e) {
  logError("[advisories] owner keys could not be loaded; only the operator key works", e);
  advisoryKeys = loadAdvisoryKeys({ operatorToken: process.env.VERIFY402_ADVISORY_TOKEN || "" });
}
if (ADVISORY_DB_PATH === ":memory:") logWarn("advisories are process-local (no ADVISORY_DB_PATH or RECOVERY_DB_PATH): they reset on restart");

// The example input each paid listing publishes. Third-party testers replay
// these exact bodies, so each must be valid on its chain and give an answer
// that does not flip with the market (the quote check uses a stablecoin pair).
// /.well-known/paycheck.json reuses them, so listing and tests cannot drift.
const LISTING_EXAMPLES = Object.freeze({
  "/verify": { chainId: 1, target: "WETH", base: "USDC", size: 100000 },
  "/safety": { chainId: 1, tokenAddress: "0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE", intendedUsd: 500 },
  "/route": { chainId: 1, tokenIn: "USDC", tokenOut: "WETH", amountIn: "1000000000" },
  "/depth": { chainId: 1, tokenAddress: "WETH", baseSymbol: "USDC", sizesUsd: [100, 1000, 10000, 100000] },
  "/assure": {
    chainId: 1,
    safety: { tokenAddress: "0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE", intendedUsd: 500 },
    route: { tokenIn: "USDC", tokenOut: "WETH", amountIn: "500000000" },
    quotecheck: { tokenIn: "USDC", tokenOut: "USDT", amountIn: "500000000", quotedOut: "499500000" },
    depth: { tokenAddress: "0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE", sizesUsd: [100, 500, 1000] },
  },
  "/quotecheck": {
    chainId: 1, tokenIn: "USDC", tokenOut: "USDT",
    amountIn: "1000000000",
    // Never equal to amountIn: the engine treats an exact echo of the input
    // as an invented quote (too_good_to_be_true). 999 USDT is "fair".
    quotedOut: "999000000",
    venueClaimed: "some-router.example",
  },
  // An unlimited USDC approval to Permit2 on Base.
  "/preflight/paid": {
    kind: "transaction",
    chainId: 8453,
    from: "0x9a48474B06554c25258B4bc3Def5A637cBF5AD4b",
    to: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
    data: `0x095ea7b3${"000000000022d473030f116ddee9f6b43ac78ba3".padStart(64, "0")}${"f".repeat(64)}`,
    value: "0",
  },
});

// Known-answer tests for third-party paid testers (Lumière PayCheck format):
// each replays the listing example and checks only facts every correct answer
// has, never a market-dependent number. The one value check is the 1:1
// USDC/USDT offer, which is "fair" unless a stablecoin loses its peg.
const PAYCHECK_TESTS = Object.freeze(Object.fromEntries(Object.entries({
  "/verify": [["$.ok", true], ["$.chainId", 1]],
  "/safety": [["$.ok", true], ["$.token.chainId", 1]],
  "/route": [["$.ok", true], ["$.chainId", 1]],
  "/depth": [["$.ok", true], ["$.token.chainId", 1]],
  "/assure": [["$.ok", true], ["$.chainId", 1], ["$.spec", "verify402/assurance@1"]],
  "/quotecheck": [["$.ok", true], ["$.verdict", "fair"]],
  "/preflight/paid": [["$.ok", true], ["$.spec", "verify402/preflight@1"]],
}).map(([path, checks]) => [path, [{
  name: `listing example for ${path}`,
  method: "POST",
  body: LISTING_EXAMPLES[path],
  expect: checks.map(([p, equals]) => ({ path: p, equals })),
}]])));

// Everything a /watch request needs, checked BEFORE the payment wall so a
// caller never pays for a watch that cannot be created. Same helper in the
// handler, so the two cannot drift.
async function watchRequestProblem(body) {
  const chainId = requireChainId(body);
  const address = String(body.address ?? "").trim();
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) {
    throw new HttpError(400, "invalid_address", "address must be a 0x contract address (40 hex characters)");
  }
  const label = body.label == null ? null : String(body.label).slice(0, 80);
  let webhook;
  try {
    webhook = await validateWebhook(body.webhookUrl);
  } catch (e) {
    if (e instanceof WatchError) throw new HttpError(e.status, e.code, e.message);
    throw e;
  }
  if (watchStore.activeCount() >= WATCH_MAX_ACTIVE) {
    throw new HttpError(503, "watch_capacity", "the service is watching its maximum number of contracts; try again later");
  }
  return { chainId, address: address.toLowerCase(), webhook, label };
}

// An empty body is left to the paywall: discovery probes must still see the 402.
app.use(async (req, res, next) => {
  if (req.method !== "POST") return next();
  const path = req.path.length > 1 ? req.path.replace(/\/+$/, "") : req.path;
  if (path !== "/watch") return next();
  const body = req.body || {};
  if (!Object.keys(body).length) return next();
  try {
    await watchRequestProblem(body);
    return next();
  } catch (e) {
    return paidCatch(req, res, e);
  }
});

// Website token report: the token is validated BEFORE the payment wall, so a
// visitor never pays for an address we cannot check. Same parser as the handler.
function tokenReportInput(body) {
  const chain = String(body?.chain ?? "").toLowerCase().trim();
  const raw = String(body?.address ?? "").trim();
  if (!TOKEN_CHAINS[chain]) throw new HttpError(400, "invalid_chain", `chain must be one of: ${CHAIN_KEYS.join(", ")}`);
  const address = normalizeTokenAddress(chain, raw);
  if (!address) throw new HttpError(400, "invalid_address", `that is not a token address on ${CHAIN_NAME[chain]}`);
  return { chain, address };
}
app.use((req, res, next) => {
  if (req.method !== "POST" || req.path.replace(/\/+$/, "") !== "/token/report") return next();
  const body = req.body || {};
  if (!Object.keys(body).length) return next();
  try {
    tokenReportInput(body);
    return next();
  } catch (e) {
    return paidCatch(req, res, e);
  }
});

// A payment we cannot look up is refused BEFORE the payment wall. Same parser as
// the handler. An empty body still gets the 402, for discovery probes.
if (PAYMENT_STATUS_PRICE) app.use((req, res, next) => {
  if (req.method !== "POST" || req.path.replace(/\/+$/, "") !== "/payment/status") return next();
  const body = req.body || {};
  if (!Object.keys(body).length) return next();
  try {
    paymentToCheck(body, RAIL);
    return next();
  } catch (e) {
    if (e instanceof PaymentStatusError) return badRequest(req, res, e.code, e.message);
    return next(e);
  }
});

// ── Pay by stablecoin transfer (any listed chain and coin) ─────────────────
// A paid quote (X-Payment-Quote header) stands in for the x402 payment on the
// routes below. /watch is left out: it switches on from its x402 settlement.
transferPay.configure({ evm: PAY_TO_EVM, solana: PAY_TO_SVM });
const TRANSFER_PRODUCTS = {
  "POST /verify": PRICE, "POST /safety": SAFETY_PRICE, "POST /route": ROUTE_PRICE, "POST /depth": DEPTH_PRICE,
  "POST /assure": ASSURE_PRICE, "POST /quotecheck": QUOTECHECK_PRICE, "POST /token/report": TOKEN_REPORT_PRICE,
};
app.use((req, res, next) => {
  const product = `${req.method} ${req.path}`;
  if (!TRANSFER_PRODUCTS[product]) return next();
  // Point agents that meet the x402 wall at the other way to pay.
  res.set("Link", '</pay/options>; rel="payment-options"');
  const id = String(req.get("x-payment-quote") || "").trim();
  if (!id) return next();
  transferPay.quoteForUse(id, product).then((r) => {
    if (!r.ok) return res.status(r.status).set("Cache-Control", "no-store").json({ error: r.error, message: r.message });
    req.paidByQuote = r.quote;
    // Held while the call runs, even if the caller hangs up: otherwise a retry
    // starts a second run on the same payment. Used up only when a 200 really
    // went out; an answer nobody received leaves the payment usable, unless it
    // is stored under the caller's key and can be collected with that.
    let done = false;
    const finish = (sent) => {
      if (done) return;
      done = true;
      transferPay.finishQuote(id, sent || Boolean(req.answerStored && res.statusCode === 200));
    };
    let ended = false;
    res.on("finish", () => finish(res.statusCode === 200));
    res.on("close", () => { if (ended) finish(false); });
    const end = res.end;
    res.end = function (...args) {
      ended = true;
      const out = end.apply(this, args);
      if (res.destroyed || req.socket?.destroyed) finish(false);
      return out;
    };
    next();
  }).catch(next);
});

// Every route that honours an idempotency key states the waiting terms in its 402.
function withRecoveryTerms(routes) {
  for (const [route, config] of Object.entries(routes)) {
    if (isPaidRoute(route.split(" ")[1])) config.extensions = { ...config.extensions, recovery: recoveryTerms() };
  }
  return routes;
}

// Middleware stays compiled but UNMOUNTED in bypass mode: one loud warning,
// no protection, and no possibility of the two configs disagreeing.
if (!BYPASS_PAYMENT) app.use((req, res, next) => {
  if (req.paidByQuote) return next();
  // The payment service cannot be reached to check a payment: the middleware
  // answers a bare 502. Nothing has run or settled for this call yet, so say
  // that, and that the same payment can be sent again. A 502 after the handler
  // ran is left alone: there the payment may have settled.
  let passed = false;
  const json = res.json;
  res.json = function (body) {
    if (!passed && res.statusCode === 502) {
      logWarn(`payment service unavailable before verification: ${body?.error ?? "no reason"}`);
      res.status(503).set({ "Retry-After": "5", "Cache-Control": "no-store" });
      return json.call(this, {
        error: "payment_service_unavailable",
        code: "payment_service_unavailable",
        retry: "same_payment",
        message: "the payment could not be checked because the payment service is unavailable; this call was not run and not charged. Retry the SAME payment after Retry-After.",
        requestId: req.requestId,
        ...honestFailure(req.path, null),
      });
    }
    if (!passed && res.statusCode === 402) {
      // Only a notice: if it cannot be made, the plain 402 still goes out.
      try { body = withAlreadyPaid(req, res, body); } catch (e) { logError("[recovery] already-paid notice failed", e); }
    }
    return json.call(this, body);
  };
  return X402_WALL(req, res, (...args) => { passed = true; return next(...args); });
});
const X402_WALL = BYPASS_PAYMENT ? null : (
  paymentMiddleware(
    withRecoveryTerms({
      "POST /verify": {
        accepts: accepts(PRICE),
        iconUrl: "https://vex402.online/logo-400.png",
        description:
          "Measure whether a cross-venue arbitrage round trip is actually profitable at one pinned block, using Uniswap QuoterV2 and each venue's own router. Returns an edge or no_edge verdict with full quoted evidence as a supporting check, not a forecast.",
        mimeType: "application/json",
        extensions: {
          ...declareDiscoveryExtension({
            method: "POST",
            bodyType: "json",
            input: LISTING_EXAMPLES["/verify"],
            output: {
              example: {
                ok: true,
                verdict: "no_edge",
                chainId: 1,
                chainName: "ethereum",
                blockNumber: 21000000,
                base: { symbol: "USDC", address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48", decimals: 6 },
                target: { symbol: "WETH", address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", decimals: 18 },
                size: { raw: "100000000000", human: 100000 },
                buy: { venue: "uniswap-v3", kind: "v3", feeBps: 5, amountOutRaw: "30000000000000000000", amountOutHuman: 30 },
                sell: { venue: "sushiswap", kind: "v2", feeBps: 30, amountOutRaw: "99700000000", amountOutHuman: 99700 },
                gross: { raw: "-300000000", human: -300, bps: -30 },
                costs: { gasUsd: 2.4, flashLoanPremiumBps: 5, totalRaw: "1200000000" },
                net: { raw: "-1500000000", human: -1500, bps: -150 },
                method: { quoting: "V3 via Uniswap QuoterV2; V2 via router getAmountsOut", blockPinned: true, sameVenueRoundTrip: false },
                caveats: ["Measures a cross-venue round trip at one block. It is not a forecast, and it is not financial advice."],
              },
            },
            inputSchema: {
              properties: {
                chainId: { type: "integer", description: "1 Ethereum, 42161 Arbitrum, 8453 Base, 10 OP Mainnet, 56 BNB Chain, 137 Polygon, 43114 Avalanche" },
                target: { type: "string", description: "Token symbol to buy and sell back, e.g. WETH" },
                base: { type: "string", description: "Token to trade from, default USDC" },
                size: { type: "number", description: "Amount of base to trade, in whole units" },
                minNet: { type: "number", description: "Required net profit in base units to call it an edge" },
              },
              required: ["target"],
            },
          }),
        },
      },
      "POST /safety": {
        accepts: accepts(SAFETY_PRICE),
        iconUrl: "https://vex402.online/logo-400.png",
        description:
          "Token safety check for AI agents before they swap: quote-based sellability, round-trip cost, TRUST / CAUTION / AVOID. $0.02 per call with a free pre-signing gate included; it never executes a transfer, and transfer restrictions and unconfigured venues stay in notChecked, so this is not a honeypot proof.",
        mimeType: "application/json",
        extensions: {
          ...declareDiscoveryExtension({
            method: "POST",
            bodyType: "json",
            input: LISTING_EXAMPLES["/safety"],
            output: {
              example: {
                ok: true,
                verdict: "TRUST",
                token: { input: "0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE", address: "0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE", chainId: 1, chainName: "ethereum" },
                reasons: [],
                notes: ["liquidity and a quote-based sellability check both cleared"],
                checked: ["contract", "market", "quote-based sellability", "liquidity"],
                evidence: { canSell: true, probedInUsd: 500, venuesThatQuote: ["uniswap-v3", "sushiswap"] },
              },
            },
            inputSchema: {
              properties: {
                chainId: { type: "integer", description: "1 Ethereum, 42161 Arbitrum, 8453 Base, 10 OP Mainnet, 56 BNB Chain, 137 Polygon, 43114 Avalanche" },
                tokenAddress: { type: "string", description: "ERC-20 contract address (or a known symbol like WETH)" },
                intendedUsd: { type: "number", description: "Size you plan to buy, in USD, default 500" },
                offeredPriceUsd: { type: "number", description: "Price per token someone offered you, for the phantom-price check" },
                baseSymbol: { type: "string", description: "Settlement token, default USDC" },
              },
              required: ["tokenAddress"],
            },
          }),
        },
      },
      "POST /route": {
        accepts: accepts(ROUTE_PRICE),
        iconUrl: "https://vex402.online/logo-400.png",
        description:
          "See every configured venue quoting your pair at one pinned block, ranked best first, including direct and WETH-routed quotes. Supporting execution evidence; aggregators and unconfigured DEXs are excluded, and nothing is simulated.",
        mimeType: "application/json",
        extensions: {
          ...declareDiscoveryExtension({
            method: "POST",
            bodyType: "json",
            input: LISTING_EXAMPLES["/route"],
            output: {
              example: {
                ok: true,
                chainId: 1,
                chainName: "ethereum",
                blockNumber: 21000000,
                amountIn: "1000000000",
                best: { venue: "uniswap-v3", kind: "v3", amountOut: "326259300000000000" },
                book: [
                  { venue: "uniswap-v3", kind: "v3", amountOut: "326259300000000000" },
                  { venue: "sushiswap", kind: "v2", amountOut: "325001000000000000" },
                ],
                unavailable: ["pancakeswap-v2"],
                note: null,
              },
            },
            inputSchema: {
              properties: {
                chainId: { type: "integer", description: "1 Ethereum, 42161 Arbitrum, 8453 Base, 10 OP Mainnet, 56 BNB Chain, 137 Polygon, 43114 Avalanche" },
                tokenIn: { type: "string", description: "Token symbol or 0x address" },
                tokenOut: { type: "string", description: "Token symbol or 0x address" },
                amountIn: { type: "string", description: "Amount in RAW base units of tokenIn (wei-scale)" },
              },
              required: ["tokenIn", "tokenOut", "amountIn"],
            },
          }),
        },
      },
      "POST /depth": {
        accepts: accepts(DEPTH_PRICE),
        iconUrl: "https://vex402.online/logo-400.png",
        description:
          "Measure how much you can trade before round-trip costs eat the plan: entry, immediate exit, impact and cost across a ladder of sizes at one pinned block. Returns the largest size under your tolerance as a supporting sizing check.",
        mimeType: "application/json",
        extensions: {
          ...declareDiscoveryExtension({
            method: "POST",
            bodyType: "json",
            input: LISTING_EXAMPLES["/depth"],
            output: {
              example: {
                ok: true,
                token: { address: "0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2", base: "USDC", chainId: 1 },
                blockNumber: 21000000,
                maxRoundTripPct: 1,
                capacityUsd: 10000,
                ladder: [
                  { sizeUsd: 100, fillable: true, buyVenue: "uniswap-v3", sellVenue: "uniswap-v3", gotTokens: 0.03, impliedPriceBase: 3300.12, impliedPriceUsd: 3300.12, impactPct: 0.01, roundTripCostPct: 0.12, underTolerance: true },
                  { sizeUsd: 10000, fillable: true, buyVenue: "uniswap-v3", sellVenue: "sushiswap", gotTokens: 3.02, impliedPriceBase: 3310.4, impliedPriceUsd: 3310.4, impactPct: 0.3, roundTripCostPct: 0.9, underTolerance: true },
                  { sizeUsd: 100000, fillable: false, buyVenue: null, sellVenue: null, gotTokens: null, impliedPriceBase: null, impliedPriceUsd: null, impactPct: null, roundTripCostPct: null, underTolerance: false },
                ],
                checked: ["target token facts", "dexscreener liquidity", "entry via best route", "immediate exit of the exact position"],
                notes: ["largest size with round-trip cost <= 1%: $10,000"],
              },
            },
            inputSchema: {
              properties: {
                chainId: { type: "integer", description: "1 Ethereum, 42161 Arbitrum, 8453 Base, 10 OP Mainnet, 56 BNB Chain, 137 Polygon, 43114 Avalanche" },
                tokenAddress: { type: "string", description: "Target token symbol or 0x address (the thing you plan to buy)" },
                baseSymbol: { type: "string", description: "What you pay with, default USDC" },
                sizesUsd: { type: "array", description: "Ladder of sizes in USD, max 6, each <= 1,000,000", items: { type: "number" } },
                maxRoundTripPct: { type: "number", description: "Your cost tolerance, default 1%" },
              },
              required: ["tokenAddress"],
            },
          }),
        },
      },
      "POST /assure": {
        accepts: accepts(ASSURE_PRICE),
        iconUrl: "https://vex402.online/logo-400.png",
        description:
          "One evidence bundle at one pinned block from whichever paid checks you supply: safety, route, quotecheck and depth. Accepted only when those checks cost at least $0.10 separately (parts total $0.12), so the bundle is cheaper than buying them one by one; unsupplied checks stay in notChecked.",
        mimeType: "application/json",
        extensions: {
          ...declareDiscoveryExtension({
            method: "POST",
            bodyType: "json",
            input: LISTING_EXAMPLES["/assure"],
            output: {
              example: {
                ok: true,
                spec: "verify402/assurance@1",
                chainId: 1,
                chainName: "ethereum",
                blockNumber: 21000000,
                verdict: "CAUTION",
                sections: { safety: { verdict: "CAUTION" }, route: { quote_status: "ok" } },
                checked: ["safety:...", "route:book", "quotecheck:fairness", "depth:capacity"],
                notChecked: ["route: venues not configured on this chain"],
                assurance: { spec: "verify402/assurance@1", evidenceHash: "sha256:...", recompute: "..." },
              },
            },
            inputSchema: {
              properties: {
                chainId: { type: "integer", description: "1 Ethereum, 42161 Arbitrum, 8453 Base, 10 OP Mainnet, 56 BNB Chain, 137 Polygon, 43114 Avalanche" },
                safety: { type: "object", description: "Token sellability facts (tokenAddress, intendedUsd, offeredPriceUsd, baseSymbol)" },
                route: { type: "object", description: "Best route at one pinned block (tokenIn, tokenOut, amountIn raw units)" },
                quotecheck: { type: "object", description: "Fairness audit of a quote (tokenIn, tokenOut, amountIn, quotedOut, venueClaimed)" },
                depth: { type: "object", description: "Position sizing ladder (tokenAddress, baseSymbol, sizesUsd, maxRoundTripPct)" },
              },
              required: ["chainId"],
            },
          }),
        },
      },
      "POST /token/report": {
        accepts: accepts(TOKEN_REPORT_PRICE),
        iconUrl: "https://vex402.online/logo-400.png",
        description:
          `One full token report for a person, bought on the website with a browser wallet: TRUST / CAUTION / AVOID in plain words with a 0-100 safety score, sell quotes, taxes, owner or issuer controls, top holders, the creator and market research, for a token on any of ${CHAIN_KEYS.length} chains. Body { chain, address }; chain is one of: ${CHAIN_KEYS.join(", ")}. Returns a link to the report, valid 14 days.`,
        mimeType: "application/json",
      },
      "POST /watch": {
        accepts: accepts(WATCH_PRICE),
        iconUrl: "https://vex402.online/logo-400.png",
        description:
          `Watch one contract for ${WATCH_DAYS} days: its code, proxy implementation, upgrade controller, owner and paused flag are re-read every hour, and any change is POSTed to your https webhook as a signed event. Detection after the fact, not prevention; role grants, timelock queues and multisig signer changes are not watched.`,
        mimeType: "application/json",
        extensions: {
          ...declareDiscoveryExtension({
            method: "POST",
            bodyType: "json",
            input: { chainId: 8453, address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", webhookUrl: "https://your-agent.example/hooks/verify402", label: "USDC on Base" },
            output: {
              example: {
                ok: true,
                spec: WATCH_SPEC,
                watchId: "w_0123456789abcdef0123456789abcdef",
                status: "active",
                statusUrl: "https://vex402.online/watch/w_0123456789abcdef0123456789abcdef",
                expiresAt: "2026-12-27T12:00:00.000Z",
                facts: { upgradeable: true, pattern: "transparent", implementation: "0x…", owner: null, paused: false },
                checked: [...WATCH_CHECKED],
                notChecked: [...WATCH_NOT_CHECKED],
              },
            },
            inputSchema: {
              properties: {
                chainId: { type: "integer", description: "1 Ethereum, 42161 Arbitrum, 8453 Base, 10 OP Mainnet, 56 BNB Chain, 137 Polygon, 43114 Avalanche" },
                address: { type: "string", description: "The contract to watch (0x address)" },
                webhookUrl: { type: "string", description: "Your public https URL; change events are POSTed here, signed with the key at /.well-known/verify402-signing-key" },
                label: { type: "string", description: "Optional name echoed back in events (max 80 characters)" },
              },
              required: ["chainId", "address", "webhookUrl"],
            },
          }),
        },
      },
      "POST /preflight/paid": {
        accepts: accepts(PRICE_DEFAULTS.preflightPaid),
        iconUrl: "https://vex402.online/logo-400.png",
        description:
          "Pre-signing gate for a payment, transaction or sign-in: PASS / CAUTION / BLOCK with typed reasons, what was not checked, and a short-lived receipt. Same check as the free POST /preflight, without its daily limit.",
        mimeType: "application/json",
        extensions: {
          ...declareDiscoveryExtension({
            method: "POST",
            bodyType: "json",
            input: LISTING_EXAMPLES["/preflight/paid"],
            output: {
              example: {
                ok: true,
                spec: "verify402/preflight@1",
                kind: "transaction",
                verdict: "CAUTION",
                sign_allowed: true,
                requires_ack: true,
                reasons: [{ code: "unlimited_approval", severity: "caution", message: "approve grants an unlimited allowance; the spender can move the full balance" }],
                checked: ["chain", "recipient", "value", "calldata", "contract_code", "simulation"],
                notChecked: ["recipient reputation", "sanctions screening"],
                receipt: { spec: "verify402/preflight-receipt@1", id: "pf_0123456789abcdef", verdict: "CAUTION", ttlSeconds: 90 },
              },
            },
            inputSchema: {
              properties: {
                kind: { type: "string", enum: ["payment", "transaction", "sign-in"], description: "What you are about to sign" },
                chainId: { type: "integer", description: "transaction: 1 Ethereum, 42161 Arbitrum, 8453 Base, 10 OP Mainnet, 56 BNB Chain, 137 Polygon, 43114 Avalanche" },
                from: { type: "string", description: "transaction: the signing wallet (0x address)" },
                to: { type: "string", description: "transaction: the contract or recipient (0x address)" },
                data: { type: "string", description: "transaction: calldata hex, 0x for a plain transfer" },
                value: { type: "string", description: "transaction: native amount in wei" },
                message: { type: "string", description: "sign-in: the full message text" },
              },
              required: ["kind"],
            },
          }),
        },
      },
      ...(PAYMENT_STATUS_PRICE ? { "POST /payment/status": {
        accepts: accepts(PAYMENT_STATUS_PRICE),
        iconUrl: "https://vex402.online/logo-400.png",
        description:
          "Is it safe to pay again? Send an x402 USDC payment whose answer you lost, to any seller, on Base or Solana. Reads the payment chain and answers paid (with the transaction), can_still_be_paid, cancelled_not_final, or never_paid. Not charged when the chain cannot prove one of them.",
        mimeType: "application/json",
        extensions: {
          ...declareDiscoveryExtension({
            method: "POST",
            bodyType: "json",
            input: { network: NETWORKS.evm, payer: "0x9a48474B06554c25258B4bc3Def5A637cBF5AD4b", nonce: `0x${"12".repeat(32)}`, validBefore: 1700000000 },
            output: {
              example: {
                ok: true, spec: "verify402/payment-status@1", status: "never_paid", safeToPayAgain: true, reason: "expired",
                advice: "This payment moved no money and never can. It is safe to sign a new one.", transaction: null,
              },
            },
            inputSchema: {
              properties: {
                payment: { type: "string", description: "The PAYMENT-SIGNATURE value you sent (base64). Or give the fields below" },
                network: { type: "string", description: `The chain the payment was signed for: ${NETWORKS.evm} or ${NETWORKS.svm}` },
                payer: { type: "string", description: "Base: the 0x address that signed" },
                nonce: { type: "string", description: "Base: the authorization nonce (32 bytes, 0x)" },
                validBefore: { type: "integer", description: "Base: the deadline you signed (unix seconds)" },
                transaction: { type: "string", description: "Solana: the signed transaction (base64)" },
                signedAt: { type: "string", description: "Solana: when it was signed (ISO time or unix seconds)" },
              },
            },
          }),
        },
      } } : {}),
      "POST /quotecheck": {
        accepts: accepts(QUOTECHECK_PRICE),
        iconUrl: "https://vex402.online/logo-400.png",
        description:
          "Audit a third-party swap quote against the full configured venue book at one pinned block before you sign. Returns fair / overpaying / too_good_to_be_true as a supporting check, never a verdict on the counterparty.",
        mimeType: "application/json",
        extensions: {
          ...declareDiscoveryExtension({
            method: "POST",
            bodyType: "json",
            input: LISTING_EXAMPLES["/quotecheck"],
            output: {
              // Same shape as the live answer: the offer and the book sit under
              // `evidence` (third-party testers compare the two).
              example: {
                ok: true,
                verdict: "fair",
                quote_status: "ok",
                unavailable_reason: null,
                blockNumber: 21000000,
                checked: ["offered-quote-shape", "chain-book"],
                notes: ["the offer is inside the noise band of what the chain pays right now"],
                evidence: {
                  offered: { quotedOut: "999000000", claimedVenue: "some-router.example", claimedChain: null },
                  blockNumber: 21000000,
                  amountIn: "1000000000",
                  book: [{ venue: "uni-v3-0.01%", kind: "v3", amountOut: "1001326871" }],
                  unavailable: [],
                  chainBest: { venue: "uni-v3-0.01%", amountOut: "1001326871" },
                  bestSingleVenue: { venue: "uni-v3-0.01%", amountOut: "1001326871" },
                  ratioVsChainBest: 0.9977,
                },
              },
            },
            inputSchema: {
              properties: {
                chainId: { type: "integer", description: "1 Ethereum, 42161 Arbitrum, 8453 Base, 10 OP Mainnet, 56 BNB Chain, 137 Polygon, 43114 Avalanche" },
                tokenIn: { type: "string", description: "Token symbol or 0x address" },
                tokenOut: { type: "string", description: "Token symbol or 0x address" },
                amountIn: { type: "string", description: "RAW units of tokenIn (wei-scale)" },
                quotedOut: { type: "string", description: "The RAW units of tokenOut you were offered" },
                venueClaimed: { type: "string", description: "Optional: who gave you this quote" },
              },
              required: ["tokenIn", "tokenOut", "amountIn", "quotedOut"],
            },
          }),
        },
      },
    }),
    registerRecoveryHooks(
      new x402ResourceServer(facilitatorClient)
        .register(NETWORKS.evm, new ExactEvmScheme())
        .register(NETWORKS.svm, new ExactSvmScheme()),
      { logError },
    ).onAfterSettle(async (ctx) => {
      // A /watch is switched on only once its payment has settled.
      try {
        if (activateFromSettlement(watchStore, ctx)) logInfo("watch: payment settled, watch activated");
      } catch (e) {
        logError("[watch] activation after settlement failed", e);
      }
    }),
  )
);

// ------------------------------------------------------------- free routes --
// Well-known agent discovery files. These are the two surfaces agents and
// indexers actually look for when they meet an unfamiliar service: the A2A
// agent card and the ERC-8004 domain-verification file. Both derive from one
// registration file so they can never disagree.
function registrationFile(base) {
  const file = {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    name: "verify402",
    description: buildAgentDescription(MODE),
    image: `${base}/agent-icon.svg`,
    services: [
      { name: "web", endpoint: base },
      { name: "x402", endpoint: `${base}/verify`, version: "x402" },
      { name: "x402", endpoint: `${base}/safety`, version: "x402" },
      { name: "x402", endpoint: `${base}/route`, version: "x402" },
      { name: "x402", endpoint: `${base}/quotecheck`, version: "x402" },
      { name: "x402", endpoint: `${base}/depth`, version: "x402" },
    ],
    x402Support: true,
    active: true,
    supportedTrust: ["reputation"],
    url: base,
    defaultInputModes: ["application/json"],
    defaultOutputModes: ["application/json"],
    capabilities: { transports: ["http"], x402: { supported: true, network: NETWORKS.evm, asset: "USDC" } },
    skills: [
      { id: "preflight", name: "preflight", description: "Free pre-signing gate for any x402 payment request or chain transaction: PASS / CAUTION / BLOCK, typed reasons, checked/notChecked, and a short-lived receipt bound to the exact intent and a fresh pinned block. Call before signing." },
      { id: "verify", name: "verify", description: "Cross-venue arbitrage truth check: pinned-block quotes from both sides, three-state verdict (edge / no_edge / no_edge_costs_ate_it), evidence included." },
      { id: "safety", name: "safety", description: "Pre-trade gate: contract facts, market liquidity, scam signals, a quote-based sellability check, round-trip cost at the intended size, TRUST / CAUTION / AVOID with evidence and notChecked transfer restrictions." },
      { id: "route", name: "route", description: "What the chain would actually pay for a swap: best route plus every quoted venue at a USD size." },
      { id: "quotecheck", name: "quotecheck", description: "Audit a quote someone else gave you: fair / overpaying / too_good_to_be_true, re-measured at a pinned block." },
      { id: "depth", name: "depth", description: "Position sizing: how big can I trade before the round trip eats me? Capacity ladder across sizes." },
    ],
  };
  // Once the owner mints the identity (npm run register), set AGENT_ID and
  // IDENTITY_REGISTRY and the file binds back to the on-chain agent.
  if (process.env.AGENT_ID && process.env.IDENTITY_REGISTRY) {
    file.registrations = [{
      agentId: Number(process.env.AGENT_ID),
      agentRegistry: `eip155:${String(process.env.CHAIN_ID || 84532)}:${process.env.IDENTITY_REGISTRY}`,
    }];
  }
  return file;
}

app.get(["/.well-known/agent-registration.json", "/.well-known/agent-card.json"], (req, res) => {
  const identity = resolvePublicBaseUrl(req, { agentUrl: AGENT_URL, trustedHosts: TRUSTED_HOSTS });
  if (!identity.ok) {
    res.set("Cache-Control", "no-store");
    return res.status(400).json({
      error: identity.code,
      code: identity.code,
      message: identity.message,
      requestId: req.requestId,
    });
  }
  res.set("Cache-Control", "public, max-age=3600");
  res.json(registrationFile(identity.base));
});

// 402 Index domain-ownership proof. The value is the public SHA-256 hash of a
// private claim token, by design; publishing it lets us edit our own 402 Index
// listings. The token itself stays in ~/.config/verify402/ (mode 600).
app.get("/.well-known/402index-verify.txt", (_req, res) => {
  res.type("text/plain").send("83f1c578d78d2b9645a4640bcc77939bdfbae84a86b7798d4d753e18085f3b14");
});

// How to report a security problem (RFC 9116). Same channel as SECURITY.md.
app.get("/.well-known/security.txt", (_req, res) => {
  res.type("text/plain").send([
    "Contact: https://github.com/a32116150-ctrl/verify402/security/advisories/new",
    "Expires: 2027-12-01T00:00:00.000Z",
    "Preferred-Languages: en",
    "Canonical: https://vex402.online/.well-known/security.txt",
    "Policy: https://github.com/a32116150-ctrl/verify402/blob/master/SECURITY.md",
    "",
  ].join("\n"));
});

// Public key for the Ed25519 signature on every paid answer (src/signing.mjs).
app.get("/.well-known/verify402-signing-key", (_req, res) => {
  res.json(signer.publicKeyInfo());
});

// Browsers and discovery crawlers both ask for /favicon.ico before anything
// else. Serve the PNG mark at that exact path.
app.get("/favicon.ico", (_req, res) => {
  res.type("image/png");
  res.sendFile(`${SITE_DIR}/favicon.png`);
});

// Crawler policy. Any agent is welcome; the service is public and free to read.
app.get("/robots.txt", (_req, res) => {
  res.type("text/plain").send(
    [
      "User-agent: *",
      "Allow: /",
      "",
      "User-agent: GPTBot",
      "Allow: /",
      "",
      "User-agent: ClaudeBot",
      "Allow: /",
      "",
      "User-agent: PerplexityBot",
      "Allow: /",
      "",
      "Sitemap: https://vex402.online/sitemap.xml",
      "# Machine-readable discovery contracts:",
      "# Canonical service manifest: /.well-known/verify402.json",
      "# Plain-text contract: /llms.txt",
      "# OpenAPI specification: /openapi.json",
      "# x402 capability discovery: /.well-known/x402",
      "",
    ].join("\n"),
  );
});

// Sitemap <lastmod>: the only hint Google still honours for recrawl (it ignores
// changefreq and priority). Date each page from the commit that last touched its
// file, so an unchanged page is not re-dated on every deploy; fall back to the
// file mtime when git is unavailable (local dev, tarball installs).
const REPO_ROOT = fileURLToPath(new URL("..", import.meta.url));
let sitemapLastmodCache = null;
function sitemapLastmodMap() {
  if (sitemapLastmodCache) return sitemapLastmodCache;
  const fromGit = new Map();
  try {
    const out = execFileSync(
      "git", ["-C", REPO_ROOT, "log", "--format=@%cs", "--name-only"],
      { encoding: "utf8", maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "ignore"] },
    );
    let current = null;
    for (const line of out.split("\n")) {
      const text = line.trim();
      if (!text) continue;
      if (text.startsWith("@")) { current = text.slice(1); continue; }
      if (current && !fromGit.has(text)) fromGit.set(text, current);
    }
  } catch {}
  const map = new Map();
  const add = (route, relPath) => {
    let date = fromGit.get(relPath);
    if (!date) {
      try { date = statSync(join(REPO_ROOT, relPath)).mtime.toISOString().slice(0, 10); } catch { date = null; }
    }
    if (date) map.set(route, date);
  };
  add("/", "src/landing.html");
  const walk = (relDir) => {
    let entries = [];
    try { entries = readdirSync(join(REPO_ROOT, relDir), { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const childRel = `${relDir}/${entry.name}`;
      if (entry.isDirectory()) { walk(childRel); continue; }
      if (!entry.name.endsWith(".html")) continue;
      add(childRel.slice("src/site".length).replace(/\.html$/, ""), childRel);
    }
  };
  walk("src/site");
  sitemapLastmodCache = map;
  return map;
}

function withSitemapLastmod(xml) {
  const dates = sitemapLastmodMap();
  if (!dates.size) return xml;
  return xml.replace(/<loc>(https:\/\/vex402\.online)(\/[^<]*)<\/loc>/g, (whole, _origin, rawPath) => {
    const route = rawPath.length > 1 ? rawPath.replace(/\/+$/, "") : "/";
    const date = dates.get(route);
    return date ? `${whole}<lastmod>${date}</lastmod>` : whole;
  });
}

// XML sitemap of all public documentation and landing pages for web crawlers.
app.get("/sitemap.xml", (_req, res) => {
  res.set("Cache-Control", "public, max-age=3600");
  res.type("application/xml").send(
    withSitemapLastmod(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <url><loc>https://vex402.online/</loc><changefreq>weekly</changefreq><priority>1.0</priority></url>
  <url><loc>https://vex402.online/start</loc><changefreq>weekly</changefreq><priority>0.9</priority></url>
  <url><loc>https://vex402.online/docs</loc><changefreq>weekly</changefreq><priority>0.9</priority></url>
  <url><loc>https://vex402.online/ai-agent-payment-security</loc><changefreq>monthly</changefreq><priority>0.8</priority></url>
  <url><loc>https://vex402.online/x402-endpoint-checker</loc><changefreq>monthly</changefreq><priority>0.8</priority></url>
  <url><loc>https://vex402.online/verify-usdc-payment-request</loc><changefreq>monthly</changefreq><priority>0.8</priority></url>
  <url><loc>https://vex402.online/token-approval-checker</loc><changefreq>monthly</changefreq><priority>0.8</priority></url>
  <url><loc>https://vex402.online/token</loc><changefreq>weekly</changefreq><priority>0.9</priority></url>
  <url><loc>https://vex402.online/referral</loc><changefreq>monthly</changefreq><priority>0.6</priority></url>
  <url><loc>https://vex402.online/pump-fun-rug-checker</loc><changefreq>monthly</changefreq><priority>0.8</priority></url>
  <url><loc>https://vex402.online/honeypot-checker</loc><changefreq>monthly</changefreq><priority>0.8</priority></url>
  <url><loc>https://vex402.online/brand</loc><changefreq>yearly</changefreq><priority>0.4</priority></url>
  <url><loc>https://vex402.online/about</loc><changefreq>monthly</changefreq><priority>0.6</priority></url>
  <url><loc>https://vex402.online/contact</loc><changefreq>monthly</changefreq><priority>0.5</priority></url>
  <url><loc>https://vex402.online/privacy</loc><changefreq>monthly</changefreq><priority>0.4</priority></url>
  <url><loc>https://vex402.online/terms</loc><changefreq>monthly</changefreq><priority>0.4</priority></url>
  <url><loc>https://vex402.online/agent-payment-receipt</loc><changefreq>monthly</changefreq><priority>0.8</priority></url>
  <url><loc>https://vex402.online/crypto-arbitrage-verification</loc><changefreq>monthly</changefreq><priority>0.8</priority></url>
  <url><loc>https://vex402.online/solana-x402-payments</loc><changefreq>monthly</changefreq><priority>0.8</priority></url>
  <url><loc>https://vex402.online/mcp</loc><changefreq>weekly</changefreq><priority>0.9</priority></url>
  <url><loc>https://vex402.online/preflight</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>
  <url><loc>https://vex402.online/inspect</loc><changefreq>weekly</changefreq><priority>0.9</priority></url>
  <url><loc>https://vex402.online/board</loc><changefreq>daily</changefreq><priority>0.9</priority></url>
  <url><loc>https://vex402.online/directory</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>
  <url><loc>https://vex402.online/testers</loc><changefreq>weekly</changefreq><priority>0.9</priority></url>
  <url><loc>https://vex402.online/wallets</loc><changefreq>monthly</changefreq><priority>0.8</priority></url>
  <url><loc>https://vex402.online/audit</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>https://vex402.online/blog</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>
  <url><loc>https://vex402.online/blog/three-ways-a-paid-x402-call-goes-wrong</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>https://vex402.online/lcx</loc><changefreq>monthly</changefreq><priority>0.8</priority></url>
  <url><loc>https://vex402.online/blog/testing-lcx-liberty-dex-swaps</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>https://vex402.online/blog/price-accuracy-vs-an-aggregator</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>https://vex402.online/blog/x402-attack-shapes</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>https://vex402.online/blog/verify402-is-live-on-mainnet</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>https://vex402.online/blog/what-a-pre-signing-gate-can-check</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>https://vex402.online/blog/a-receipt-is-a-falsifiable-record</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>https://vex402.online/blog/three-intents-never-sign-unchecked</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>https://vex402.online/blog/check-an-x402-endpoint-before-you-pay</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>https://vex402.online/blog/pre-signing-gate-in-an-mcp-agent</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>https://vex402.online/blog/verify402-mcp-1-1-0</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>https://vex402.online/blog/verify402-mcp-1-1-1</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>https://vex402.online/blog/verify402-cdp-facilitator-testnet</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>https://vex402.online/blog/what-public-402s-look-like</loc><changefreq>monthly</changefreq><priority>0.7</priority></url>
  <url><loc>https://vex402.online/checks</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>
  <url><loc>https://vex402.online/proof</loc><changefreq>weekly</changefreq><priority>0.8</priority></url>
  <url><loc>https://vex402.online/accuracy</loc><changefreq>daily</changefreq><priority>0.8</priority></url>
${(() => {
  const slugs = Object.keys(publicView(loadAggregators())?.aggregators ?? {});
  if (!slugs.length) return "";
  return [`  <url><loc>https://vex402.online/aggregators</loc><changefreq>daily</changefreq><priority>0.9</priority></url>`,
    ...slugs.map((s) => `  <url><loc>https://vex402.online/aggregators/${s}</loc><changefreq>daily</changefreq><priority>0.8</priority></url>`)].join("\n") + "\n";
})()}  <url><loc>https://vex402.online/live</loc><changefreq>daily</changefreq><priority>0.8</priority></url>
${Object.keys(CHAINS[1].tokens)
  .filter((t) => t !== "USDC")
  .map((t) => `  <url><loc>https://vex402.online/finding/${t}</loc><changefreq>daily</changefreq><priority>0.6</priority></url>`)
  .join("\n")}
  <url><loc>https://vex402.online/activity</loc><changefreq>daily</changefreq><priority>0.8</priority></url>
  <url><loc>https://vex402.online/donate</loc><changefreq>monthly</changefreq><priority>0.5</priority></url>
  <url><loc>https://vex402.online/sponsor</loc><changefreq>monthly</changefreq><priority>0.4</priority></url>
</urlset>`)
  );
});

// llms.txt: the service contract in plain text, for LLM agents that read a
// site before calling it. Every price here is also in the live 402 challenge,
// which stays authoritative; this file is a map, not a quote.
app.get("/llms.txt", (_req, res) => {
  res.set("Cache-Control", "public, max-age=300");
  res.type("text/plain").send(
    buildLlmsText({
      mode: MODE,
      baseUrl: CANONICAL_BASE_URL,
      releaseVersion: RELEASE_VERSION,
    }),
  );
});

// Canonical machine-readable service manifest for agent discovery systems.
app.get("/.well-known/verify402.json", (_req, res) => {
  res.set("Cache-Control", "public, max-age=300");
  res.json(
    buildServiceManifest({
      baseUrl: PUBLIC_BASE_URL,
      mode: MODE,
      prices: {
        verify: PRICE,
        safety: SAFETY_PRICE,
        route: ROUTE_PRICE,
        quotecheck: QUOTECHECK_PRICE,
        depth: DEPTH_PRICE,
        assure: ASSURE_PRICE,
      },
      payTo: {
        evm: PAY_TO_EVM,
        svm: PAY_TO_SVM,
      },
    })
  );
});

// OpenAPI contract for x402scan and any agent that reads a spec before paying.
// Prices are injected from the same strings the 402 middleware uses, so the
// metadata and the runtime challenge cannot drift apart.
app.get("/openapi.json", (_req, res) => {
  res.set("Cache-Control", "public, max-age=300");
  res.json(buildOpenapi({
    verify: PRICE,
    safety: SAFETY_PRICE,
    route: ROUTE_PRICE,
    quotecheck: QUOTECHECK_PRICE,
    depth: DEPTH_PRICE,
    assure: ASSURE_PRICE,
  }, {
    mode: MODE,
    baseUrl: PUBLIC_BASE_URL,
  }));
});

// Payout-wallet declaration read by third-party x402 monitors (Lumière
// PayCheck): the wallets our 402 quotes name, so a quote naming any other
// wallet is visibly not ours. Only a domain owner can publish this file.
app.get("/.well-known/paycheck.json", (_req, res) => {
  res.set("Cache-Control", "public, max-age=300");
  res.json({ payTo: [PAY_TO_EVM, PAY_TO_SVM], tests: PAYCHECK_TESTS });
});

// x402 capability manifest, per draft-hawkins-x402-dns-discovery-02.
// A bare-domain crawler gets the full paid surface in one GET; each resource
// entry is a pointer, so the 402 challenge (not this file) stays authoritative
// for price and terms. Free resources are deliberately excluded.
app.get("/.well-known/x402", (_req, res) => {
  res.set("Cache-Control", "public, max-age=300");
  res.json({
    x402Version: 2,
    kind: "resource-server",
    name: "verify402",
    description:
      "Per-call truth checks for trading agents: arbitrage reality, token safety, execution book, quote fairness, and trade capacity. Free preflight gate; paid verdicts return reproducible evidence, not profit promises.",
    resources: [
      {
        url: `${PUBLIC_BASE_URL}/verify`,
        method: "POST",
        description:
          "Is this cross-venue arbitrage real at one pinned block? Returns a verdict with full evidence; the most common honest answer is no_edge.",
      },
      {
        url: `${PUBLIC_BASE_URL}/safety`,
        method: "POST",
        description:
          "Pre-trade token gate: TRUST / CAUTION / AVOID, with live contract facts and a quote-based sellability check on the configured venues. Does not execute a transfer; transfer restrictions are in notChecked.",
      },
      {
        url: `${PUBLIC_BASE_URL}/route`,
        method: "POST",
        description:
          "Every configured venue quoting tokenIn to tokenOut at one pinned block, direct and WETH-routed, best first. Aggregators and unconfigured DEXs are excluded.",
      },
      {
        url: `${PUBLIC_BASE_URL}/quotecheck`,
        method: "POST",
        description:
          "Audit a quote someone else gave you: fair / overpaying / too_good_to_be_true / unknown, with the venue book as evidence.",
      },
      {
        url: `${PUBLIC_BASE_URL}/depth`,
        method: "POST",
        description:
          "Largest size that still clears your cost tolerance: per-size entry and exit quotes, impact, round-trip cost, and capacityUsd.",
      },
      {
        url: `${PUBLIC_BASE_URL}/assure`,
        method: "POST",
        description:
          "One pinned-block assurance bundle from the paid checks you supply, with a recomputable sha256 evidence hash. Supplied checks must total at least the bundle price.",
      },
      {
        url: `${PUBLIC_BASE_URL}/preflight/paid`,
        method: "POST",
        description:
          "Check a transaction, payment or sign-in before you sign it: PASS / CAUTION / BLOCK with typed reasons and a short-lived receipt. Same check as the free gate, without its daily limit.",
      },
      {
        url: `${PUBLIC_BASE_URL}/watch`,
        method: "POST",
        description:
          "Watch one contract for 30 days and get a signed webhook when its code, implementation, upgrade controller, owner or paused flag changes.",
      },
    ],
    attestation: { type: "none" },
    docs: `${PUBLIC_BASE_URL}/start`,
    contact: "a32116150@gmail.com",
    updated: "2026-12-18T00:00:00Z",
  });
});

// Hero verdicts, FREE. Ethereum majors at one size - the boring part of the
// market, and almost always no_edge. That is the point: an agent (or a
// human) can validate that this service tells reproducible truth before
// paying for a long-tail token.
//
// The first version recomputed every pair on every new block. That is correct
// and unusable: on a public RPC a full set can take 90-160 seconds, so the
// free "live" page - the one thing meant to earn trust - sat at "loading".
// The showcase does not need a fresh block for every visitor. It needs an
// honest snapshot, a timestamp, and a bound on how long a slow pair may hold
// the answer. So: one snapshot, served while a refresh runs in the background,
// measurements limited to two in flight (a burst of four gets throttled by
// public RPCs), each success cached for five minutes, and a hard per-pair
// budget that reports `unavailable` instead of hanging.
// A full pass can take 90-160 seconds on a public RPC, so a 120 s TTL keeps
// every visitor on the edge of `stale`. Match the five-minute pair cache:
// the snapshot is reused for at most five minutes, then re-measured.
const FINDINGS_TTL_MS = 300_000;
const FINDINGS_PAIR_BUDGET_MS = 26_000;
const FINDINGS_PAIR_TTL_MS = 5 * 60_000;
const FINDINGS_CONCURRENCY = 2;
const findingsPairs = new Map(); // target -> { at, row }
let findingsSnap = null; // { payload, at }
let findingsRefresh = null;
let findingsFill = null;

const withTimeout = (promise, ms, label) =>
  Promise.race([
    promise,
    new Promise((_, reject) =>
      setTimeout(() => reject(new Error(`${label}: no quote within ${Math.round(ms / 1000)}s`)), ms),
    ),
  ]);

// Small pool: enough concurrency to be quick, little enough not to trip the
// public RPC's rate limiter. Kept local so the endpoint has no new dependency.
async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}

async function measureFindingPair(target) {
  const hit = findingsPairs.get(target);
  if (hit && Date.now() - hit.at < FINDINGS_PAIR_TTL_MS) return hit.row;
  const baseTok = CHAINS[1].tokens.USDC;
  try {
    const r = await withTimeout(
      measureRoundTrip(1, {
        baseSymbol: "USDC",
        targetSymbol: target,
        size: BigInt(Math.round(100000 * 10 ** baseTok.decimals)),
        minNet: 0n,
      }),
      FINDINGS_PAIR_BUDGET_MS,
      target,
    );
    if (!r.ok) {
      return { target, verdict: "unavailable", reason: r.reason, blockNumber: r.blockNumber ?? null };
    }
    const row = {
      target: r.target.symbol,
      verdict: r.verdict,
      grossBps: r.gross.bps,
      netBps: r.net.bps,
      blockNumber: r.blockNumber,
      blockHash: r.blockHash ?? null,
      // Reproducible inputs: everything needed to re-derive the two numbers above
      // from the same pinned block with a public RPC (feedback: clearreason_assistant,
      // Moltbook). Without these the row was a claim, not a receipt.
      inputs: {
        size: { raw: r.size.raw, human: r.size.human, symbol: r.base.symbol },
        minNetBps: 0,
        buy: { venue: r.buy.venue, kind: r.buy.kind, feeBps: r.buy.feeBps },
        sell: { venue: r.sell.venue, kind: r.sell.kind, feeBps: r.sell.feeBps },
        gas: {
          units: r.costs.gasUnits,
          priceGwei: r.costs.gasPriceGwei,
          pricePinned: false,
          tokenUsd: r.costs.gasTokenUsd,
          usd: r.costs.gasUsd,
        },
        flashLoanPremiumBps: r.costs.flashLoanPremiumBps,
      },
      method:
        "exact-input quote at the pinned block: buy then sell through the named venue routers, net = gross - gasUsd - flashLoanPremium. The gas price is sampled at measurement time, not from blockNumber (getGasPrice() has no block tag); re-derive grossBps/netBps by re-quoting both legs at blockNumber and sampling gas again.",
    };
    findingsPairs.set(target, { at: Date.now(), row });
    return row;
  } catch (e) {
    // Free route, same H-6 boundary: never echo the provider's message. The
    // row is explicitly unavailable; the detail stays in the redacted log.
    logError("[findings] measurement failed", e);
    return { target, verdict: "unavailable", reason: "measurement unavailable: the chain/provider could not be read", blockNumber: null };
  }
}

async function computeFindings() {
  const targets = Object.keys(CHAINS[1].tokens).filter((t) => t !== "USDC");
  const results = await mapLimit(targets, FINDINGS_CONCURRENCY, measureFindingPair);

  const blocks = results.map((r) => r.blockNumber).filter((n) => Number.isFinite(n));
  let blockNumber = blocks.length ? Math.max(...blocks) : null;
  if (blockNumber == null) {
    try { blockNumber = Number(await clientFor(1).getBlockNumber()); } catch { /* reported as null */ }
  }

  return {
    explanation:
      "Free showcase: Ethereum majors, $100k round trips, each pair pinned to the latest block it was measured at. Every row carries its own reproducible inputs (size, buy/sell venue + fee tier, gas at the pinned block, flash-loan premium) so the two bps numbers can be re-derived by anyone with an RPC. The honest answer is normally no_edge - that is the market's fee boundary, not a failure. Arbitrary tokens and live sizes are the paid routes POST /verify and POST /safety.",
    blockNumber,
    measuredAt: new Date().toISOString(),
    results,
  };
}

// A pair that timed out is retried once, alone, after the snapshot is already
// being served. The result is a complete snapshot within a minute or so without
// ever making a visitor wait for the retry.
function fillMissingFindings() {
  if (findingsFill) return;
  const missing = (findingsSnap?.payload.results || [])
    .filter((r) => r.verdict === "unavailable")
    .map((r) => r.target);
  if (!missing.length) return;
  findingsFill = new Promise((resolve) => setTimeout(resolve, 4000))
    .then(async () => {
      for (const target of missing) {
        findingsPairs.delete(target);
        await measureFindingPair(target);
      }
      const payload = await computeFindings();
      findingsSnap = { payload, at: Date.now() };
    })
    .catch((e) => logWarn("findings retry failed", e))
    .finally(() => { findingsFill = null; });
}

function refreshFindings() {
  if (!findingsRefresh) {
    findingsRefresh = computeFindings()
      .then((payload) => {
        findingsSnap = { payload, at: Date.now() };
        fillMissingFindings();
        return payload;
      })
      .finally(() => { findingsRefresh = null; });
  }
  return findingsRefresh;
}

const findingsAge = () => Math.round((Date.now() - findingsSnap.at) / 1000);

// Free, cached mirror of the npm counters. The home page reads this instead of
// calling npm from the browser: one cache, no CSP exception, and a stale copy
// beats a blank number when the registry is slow.
let npmStatsSnap = null;
app.get("/npm-stats", async (_req, res) => {
  if (npmStatsSnap && Date.now() - npmStatsSnap.at < 3_600_000) {
    res.set("Cache-Control", "public, max-age=300");
    return res.json({ ...npmStatsSnap.payload, ageSeconds: Math.round((Date.now() - npmStatsSnap.at) / 1000) });
  }
  const point = (range) => `https://api.npmjs.org/downloads/point/${range}/verify402-mcp`;
  const read = (range) =>
    fetch(point(range), { signal: AbortSignal.timeout(8000) }).then((r) => {
      if (!r.ok) throw new Error(`npm ${r.status}`);
      return r.json();
    });
  try {
    const [week, month] = await Promise.all([read("last-week"), read("last-month")]);
    const payload = {
      spec: "verify402/npm-stats@1",
      package: "verify402-mcp",
      lastWeek: week.downloads,
      lastMonth: month.downloads,
      fetchedAt: new Date().toISOString(),
      note: "npm downloads, not unique agents. Mirror and automated installs are included.",
    };
    npmStatsSnap = { at: Date.now(), payload };
    res.set("Cache-Control", "public, max-age=300");
    return res.json({ ...payload, ageSeconds: 0 });
  } catch (e) {
    logError("[npm-stats] fetch failed", e);
    if (npmStatsSnap) return res.json({ ...npmStatsSnap.payload, stale: true });
    return res.status(503).json({
      error: "npm_stats_unavailable",
      message: "the npm registry did not answer; retry shortly",
    });
  }
});

// The settlement list is read from the chain, not from a local ledger: the free
// instance has no durable store, so a local table would reset on deploy. The
// indexer is fixed, never caller-supplied, so this route cannot be used to
// reach an arbitrary host.
let explorerSnap = null;
// 402 directory: a small seed list, re-inspected on a schedule. The watch is
// off in offline tests and can be disabled with VERIFY402_DIRECTORY_WATCH=0.
const directory = createDirectory({
  filePath: process.env.VERIFY402_DIRECTORY_FILE || null,
});
// On by default; VERIFY402_DIRECTORY_WATCH=0 disables it.
if (process.env.VERIFY402_DIRECTORY_WATCH !== "0" && process.env.TEST_OFFLINE !== "1") {
  directory.start();
  const boot = setTimeout(() => directory.runOnce().catch(() => {}), 2000);
  if (typeof boot.unref === "function") boot.unref();
}

app.get("/directory.json", (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.json(directory.snapshot());
});

app.get("/explorer", async (_req, res) => {
  const now = Date.now();
  if (explorerSnap && now - explorerSnap.at < 60_000) {
    res.set("Cache-Control", "public, max-age=30");
    return res.json({ ...explorerSnap.payload, ageSeconds: Math.round((now - explorerSnap.at) / 1000) });
  }
  try {
    let payload = null;
    if (MODE === "mainnet" && settlementIndex) {
      try {
        const snap = await settlementIndex.refresh();
        payload = buildExplorerPayload({
          mode: MODE,
          payTo: PAY_TO_EVM,
          transfers: snap.rows.map((row) => ({
            transaction_hash: row.txHash,
            timestamp: row.timestamp,
            from: { hash: row.from },
            to: { hash: PAY_TO_EVM },
            token: { symbol: "USDC", decimals: 6 },
            total: { value: row.amountRaw },
          })),
          results: findingsSnap?.payload?.results || [],
          measuredAt: findingsSnap?.payload?.measuredAt || null,
          baseUrl: PUBLIC_BASE_URL,
        });
      } catch (error) {
        logWarn("[explorer] settlement index unavailable; using the recent chain window", error?.message || error);
      }
    }
    if (!payload) {
      payload = await fetchExplorer({
        mode: MODE,
        payTo: PAY_TO_EVM,
        results: findingsSnap?.payload?.results || [],
        measuredAt: findingsSnap?.payload?.measuredAt || null,
        baseUrl: PUBLIC_BASE_URL,
        rpcUrl: process.env.EXPLORER_RPC_URL || undefined,
      });
    }
    explorerSnap = { at: now, payload };
    res.set("Cache-Control", "public, max-age=30");
    return res.json({ ...payload, ageSeconds: 0 });
  } catch (e) {
    logError("[explorer] chain indexer failed", e);
    if (explorerSnap) {
      res.set("Cache-Control", "no-store");
      return res.json({ ...explorerSnap.payload, stale: true, ageSeconds: Math.round((now - explorerSnap.at) / 1000) });
    }
    return res.status(503).json({
      error: "explorer_unavailable",
      message: "the chain indexer did not answer; retry shortly",
    });
  }
});

// Every row gets the URL of the page that shows it, so a caller can cite the
// finding instead of pasting numbers into a chat.
function withFindingPermalinks(payload) {
  return {
    ...payload,
    results: (payload.results || []).map((r) => ({ ...r, permalink: findingPermalink(r.target) })),
  };
}

app.get("/findings", perIpRateLimit({ max: FINDINGS_RATE_PER_MIN, label: "findings calls" }), async (req, res) => {
  if (findingsSnap && Date.now() - findingsSnap.at < FINDINGS_TTL_MS) {
    res.set("Cache-Control", "public, max-age=30");
    return res.json({ ...withFindingPermalinks(findingsSnap.payload), ageSeconds: findingsAge() });
  }
  if (findingsSnap) {
    // Stale-while-revalidate: the visitor gets the last honest snapshot now,
    // clearly marked with its age, while a fresh one is measured behind it.
    refreshFindings().catch(() => {});
    res.set("Cache-Control", "no-store");
    return res.json({ ...withFindingPermalinks(findingsSnap.payload), stale: true, ageSeconds: findingsAge() });
  }
  try {
    // Cold: bounded by the per-pair budget, so this cannot hang for minutes.
    const payload = await refreshFindings();
    res.set("Cache-Control", "public, max-age=30");
    return res.json({ ...withFindingPermalinks(payload), ageSeconds: 0 });
  } catch (e) {
    return sendPublicError(req, res, 503, "rpc_unavailable", "the measurement pass failed; retry in a few seconds", {
      log: e,
      extra: { hint: "The measurement pass failed; retry in a few seconds." },
    });
  }
});

// ---------------------------------------------------------- preflight gate --
// The pre-signing check. FREE on purpose: a control that an agent must run
// before every signature is infrastructure, not a toll booth. The deep
// measurements (/verify, /safety, /depth) stay paid. Free still costs RPC, so
// the gate is rate-limited per IP and capped in flight; otherwise a free
// endpoint becomes a public proxy for the chain.
let preflightInFlight = 0;

// Each free endpoint gets its own per-IP bucket: a busy preflight caller must
// not spend the inspector's budget, and an inspector URL fetch is slower and
// more expensive than a structural preflight.
// The ping is self-reported, so the label is either a recognisable bridge
// identity (verify402-mcp/<version>) or a short lower-case token; anything else
// is bucketed as "mcp" rather than invented.
function normalizeDeclaredPingClient(value) {
  const v = String(value ?? "").trim().toLowerCase().slice(0, 64);
  if (!/^[a-z0-9][a-z0-9._/-]{0,63}$/.test(v)) return "mcp";
  return v;
}

function perIpRateLimit({ max, label }) {
  const buckets = new Map();
  let sweptAt = 0;
  return function rateLimit(req, res, next) {
    // trust proxy=1 makes req.ip the rightmost untrusted hop (the client
    // address appended by Render), not a client-supplied leftmost
    // X-Forwarded-For value. IPv6 is counted per /64 (see rate-limit.mjs).
    const ip = rateLimitSubject(req.ip || req.socket?.remoteAddress);
    const now = Date.now();
    const bucket = buckets.get(ip);
    if (!bucket || now - bucket.at >= 60_000) {
      buckets.set(ip, { at: now, n: 1 });
    } else {
      bucket.n += 1;
      if (bucket.n > max) {
        res.set("Retry-After", "60");
        return res.status(429).json({
          error: "rate_limited",
          message: `max ${max} ${label} per minute per IP`,
          requestId: req.requestId,
        });
      }
    }
    if (now - sweptAt >= 60_000) {
      sweptAt = now;
      for (const [k, v] of buckets) if (now - v.at > 120_000) buckets.delete(k);
    }
    next();
  };
}

// Free gate: 60 calls/minute and a daily cap per IP. An optional
// operator-issued free API key (X-Verify402-Key, configured via
// FREE_API_KEYS) raises the daily cap without changing the minute cap.
const FREE_API_KEYS = new Set(
  String(process.env.FREE_API_KEYS || "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean),
);

// Hard ceiling on tracked subjects so a flood of distinct addresses cannot
// grow memory for the whole day. The oldest subject is dropped first.
const FREE_GATE_MAX_SUBJECTS = 50_000;

function freeGateRateLimit() {
  const buckets = new Map();
  let sweptAt = 0;
  return function rateLimit(req, res, next) {
    const ip = rateLimitSubject(req.ip || req.socket?.remoteAddress);
    const now = Date.now();
    const day = new Date(now).toISOString().slice(0, 10);
    const presentedKey = String(req.get("x-verify402-key") || "").trim();
    const keyed = presentedKey.length > 0 && FREE_API_KEYS.has(presentedKey);
    const dailyMax = keyed ? FREE_API_KEY_DAILY_LIMIT : FREE_GATE_DAILY_LIMIT;
    // A valid key is counted as itself, wherever it calls from; everyone else
    // is counted by address. The key is hashed so it is never held as a map key.
    const subject = keyed
      ? `key:${createHash("sha256").update(presentedKey).digest("hex").slice(0, 32)}`
      : `ip:${ip}`;

    let bucket = buckets.get(subject);
    if (!bucket || bucket.day !== day) {
      bucket = { day, minuteAt: now, minuteN: 0, dayN: 0 };
      buckets.delete(subject);
      if (buckets.size >= FREE_GATE_MAX_SUBJECTS) buckets.delete(buckets.keys().next().value);
      buckets.set(subject, bucket);
    }
    if (bucket.dayN >= dailyMax) {
      const midnight = Date.parse(`${day}T00:00:00.000Z`) + 86_400_000;
      const retryAfter = Math.max(1, Math.ceil((midnight - now) / 1000));
      res.set("Retry-After", String(retryAfter));
      return res.status(429).json({
        error: "rate_limited",
        code: "free_gate_daily_limit",
        message: keyed
          ? `max ${dailyMax} free gate calls per day for this API key`
          : `max ${dailyMax} free gate calls per day per IP; POST /preflight/paid runs the same check for ${PRICE_DEFAULTS.preflightPaid}`,
        paid: { method: "POST", path: "/preflight/paid", price: PRICE_DEFAULTS.preflightPaid },
        requestId: req.requestId,
      });
    }
    if (now - bucket.minuteAt >= 60_000) {
      bucket.minuteAt = now;
      bucket.minuteN = 0;
    }
    bucket.minuteN += 1;
    if (bucket.minuteN > PREFLIGHT_RATE_PER_MIN) {
      res.set("Retry-After", "60");
      return res.status(429).json({
        error: "rate_limited",
        message: `max ${PREFLIGHT_RATE_PER_MIN} free gate calls per minute per IP`,
        requestId: req.requestId,
      });
    }
    bucket.dayN += 1;
    // Only a delivered check uses up the day: a typo or our own outage does not.
    const counted = bucket;
    res.once("finish", () => { if (res.statusCode >= 400) counted.dayN -= 1; });

    if (now - sweptAt >= 60_000) {
      sweptAt = now;
      for (const [key, value] of buckets) {
        if (value.day !== day && now - value.minuteAt > 120_000) buckets.delete(key);
      }
    }
    next();
  };
}

const preflightRateLimit = freeGateRateLimit();
// Receipt checks and emergency-stop writes are not free checks: they must keep
// working for a caller whose free checks are used up.
const receiptRateLimit = perIpRateLimit({ max: PREFLIGHT_RATE_PER_MIN, label: "receipt checks" });
const advisoryRateLimit = perIpRateLimit({ max: PREFLIGHT_RATE_PER_MIN, label: "advisory calls" });

const inspectRateLimit = perIpRateLimit({ max: INSPECT_RATE_PER_MIN, label: "inspections" });
const pingRateLimit = perIpRateLimit({ max: 120, label: "pings" });
const contactRateLimit = perIpRateLimit({ max: 5, label: "messages" });

function preflightConcurrency(req, res, next) {
  if (preflightInFlight >= PREFLIGHT_MAX_IN_FLIGHT) {
    res.set("Retry-After", "2");
    return res.status(429).json({ error: "busy", message: "too many concurrent gate calls; retry shortly", requestId: req.requestId });
  }
  preflightInFlight += 1;
  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    preflightInFlight -= 1;
  };
  res.on("finish", release);
  res.on("close", release);
  next();
}

app.post("/preflight", preflightRateLimit, preflightConcurrency, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const started = Date.now();
  try {
    const result = await preflight(req.body || {});
    const ms = Date.now() - started;
    recordPreflight({ req, result, status: 200, ms });
    res.json({ ...result, elapsedMs: ms });
  } catch (e) {
    const ms = Date.now() - started;
    if (e instanceof PreflightError) {
      recordPreflight({ req, result: null, status: e.status, ms, code: e.code });
      if (e.status >= 500) {
        return sendPublicError(req, res, e.status, "preflight_unavailable", "the chain could not be read, so no receipt was issued; the gate must fail closed", {
          log: e,
          extra: { code: e.code },
        });
      }
      const extra = { code: e.code };
      if (e.code === "invalid_kind") {
        extra.example = buildPreflightRequestExample({
          mode: MODE,
          baseUrl: PUBLIC_BASE_URL,
        });
        extra.docs = "/start";
        extra.validKinds = ["payment", "transaction", "sign-in"];
        extra.hint = "valid kinds: payment, transaction, sign-in";
      }
      return sendPublicError(req, res, e.status, e.code, e.message, { extra });
    }
    recordPreflight({ req, result: null, status: 503, ms, code: "preflight_unavailable" });
    // Fail closed: no receipt means an executor must refuse to sign. A 200
    // with a guessed verdict would be the one failure mode this gate exists
    // to prevent. The provider's message stays in the log, never the body.
    return sendPublicError(req, res, 503, "preflight_unavailable", "the chain could not be read, so no receipt was issued; the gate must fail closed", {
      log: e,
      extra: { code: "preflight_unavailable" },
    });
  }
});

// Live paid-usage counters. The mainnet side is backed by the persisted
// settlement index; the testnet side is read from public Blockscout. Both are
// chain rows, not estimates.
let statsSnap = null;
let statsAt = 0;
let statsPromise = null;
const STATS_TTL_MS = 60_000;

// /stats, /usage and /usage/site are private: operator-only usage counts.
// Without STATS_TOKEN set, or without the matching Authorization: Bearer key,
// they answer 404 so the public cannot tell the endpoints exist. The key is
// never accepted in a URL (?key=), because URLs end up in logs.
const STATS_TOKEN = process.env.STATS_TOKEN || "";

async function refreshStats() {
  let mainnet = null;
  if (settlementIndex) {
    try {
      const snap = await settlementIndex.refresh();
      mainnet = {
        chain: "Base",
        network: "eip155:8453",
        source: "rpc-index",
        ...summarizeSettlements(snap.rows, OPERATOR_ADDRESSES),
      };
    } catch (error) {
      logWarn("[stats] mainnet settlement index unavailable", error?.message || error);
    }
  }

  let testnet = null;
  try {
    testnet = await fetchTestnetStats({
      payTo: PAY_TO_EVM,
      operatorAddresses: OPERATOR_ADDRESSES,
    });
  } catch (error) {
    logWarn("[stats] testnet Blockscout unavailable", error?.message || error);
  }

  // The testnet demo has no mainnet index of its own. Read the live mainnet
  // counter once instead of rescanning Base from the free host. That endpoint
  // is operator-only, so the read carries our own STATS_TOKEN; with no token
  // configured the fetch is skipped. If the mainnet service is down, the page
  // shows a dash rather than a guess.
  if (!mainnet && MODE === "testnet" && process.env.TEST_OFFLINE !== "1" && STATS_TOKEN) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4_000);
    try {
      const response = await fetch("https://vex402.online/stats", {
        headers: { accept: "application/json", authorization: `Bearer ${STATS_TOKEN}` },
        signal: controller.signal,
      });
      if (response.ok) {
        const body = await response.json();
        if (body?.mainnet) mainnet = body.mainnet;
      }
    } catch {
      // A dash is better than a made-up number.
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    spec: "verify402/stats@1",
    fetchedAt: new Date().toISOString(),
    mode: MODE,
    mainnet,
    testnet,
    freeCalls: usageSnapshot().total,
    tokenOutcomes: (() => { try { return outcomeSummary(); } catch { return null; } })(),
    payments: (() => { try { return transferPay.paymentAttention(); } catch { return null; } })(),
    note: "Counts are on-chain USDC transfers to the service address. A paid call is not a unique agent; operator calls are counted separately from outside payers. Testnet amounts are testnet USDC.",
  };
}

function ensureStats() {
  if (!statsPromise) {
    statsPromise = refreshStats()
      .then((payload) => {
        statsSnap = payload;
        statsAt = Date.now();
        return payload;
      })
      .finally(() => { statsPromise = null; });
  }
  return statsPromise;
}

// The operator key is accepted ONLY as Authorization: Bearer <key>. The old
// ?key= URL option is gone: query strings leak into access logs and browser
// history, and this key protects internal numbers.
function statsAuthorized(req) {
  if (!STATS_TOKEN) return false;
  const header = String(req.get("authorization") || "");
  const given = header.startsWith("Bearer ") ? header.slice(7) : "";
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(STATS_TOKEN).digest();
  return timingSafeEqual(a, b);
}

app.get("/stats", async (req, res) => {
  if (!statsAuthorized(req)) {
    res.set("Cache-Control", "no-store");
    return res.status(404).json({ error: "not_found" });
  }
  if (LOCAL_LIVE_STATS && STATS_TOKEN) {
    try {
      const upstream = await fetch("https://vex402.online/stats", {
        headers: { authorization: `Bearer ${STATS_TOKEN}` },
        signal: AbortSignal.timeout(LOCAL_LIVE_STATS_TIMEOUT_MS),
      });
      if (upstream.ok) {
        const payload = await upstream.json();
        res.set("Cache-Control", "no-store");
        return res.json(payload);
      }
    } catch (error) {
      logError("[stats] local live-stats proxy failed", error);
    }
  }
  const now = Date.now();
  if (statsSnap && now - statsAt < STATS_TTL_MS) {
    res.set("Cache-Control", "private, no-store");
    return res.json({ ...statsSnap, ageSeconds: Math.round((now - statsAt) / 1000) });
  }
  try {
    const payload = await ensureStats();
    res.set("Cache-Control", "private, no-store");
    return res.json({ ...payload, ageSeconds: 0 });
  } catch (error) {
    logError("[stats] chain counter failed", error);
    if (statsSnap) {
      res.set("Cache-Control", "no-store");
      return res.json({ ...statsSnap, stale: true, ageSeconds: Math.round((now - statsAt) / 1000) });
    }
    return res.status(503).json({
      error: "stats_unavailable",
      message: "the chain counter did not answer; retry shortly",
    });
  }
});

// Warm the counter at boot and once a minute after that. The first mainnet
// scan is the only expensive one; later scans read only new blocks.
if (process.env.TEST_OFFLINE !== "1") {
  const warm = setTimeout(() => { ensureStats().catch(() => {}); }, 3_000);
  if (typeof warm.unref === "function") warm.unref();
  const timer = setInterval(() => {
    if (Date.now() - statsAt >= STATS_TTL_MS) ensureStats().catch(() => {});
  }, 30_000);
  if (typeof timer.unref === "function") timer.unref();
}

// Anonymous, process-local free-gate counts. This is a call counter, not an
// identity system; see src/usage.mjs for the boundary. Operator-only, exactly
// like /stats: without the operator key it answers 404. POST /usage/ping below
// stays public so the MCP bridge telemetry keeps working.
app.get("/usage", (req, res) => {
  if (!statsAuthorized(req)) {
    res.set("Cache-Control", "no-store");
    return res.status(404).json({ error: "not_found" });
  }
  res.set("Cache-Control", "no-store");
  res.json(usageSnapshot());
});

// Anonymous tool-call pings from the MCP bridge, opt-in via VERIFY402_TELEMETRY=1
// on the bridge side. Payload: { tool, ok } and nothing else. No arguments, no
// intent, no result. The tool name must come from the shared allowlist and the
// body is tiny by construction; clients are labelled by the X-Verify402-Client
// header.
app.post("/usage/ping", pingRateLimit, (req, res) => {
  res.set("Cache-Control", "no-store");
  const body = req.body ?? {};
  const tool = typeof body.tool === "string" ? body.tool.trim().toLowerCase() : "";
  if (!PINGABLE_TOOLS.includes(tool)) {
    return res.status(400).json({ error: "unknown_tool", message: "tool must be one of the known MCP tool names", requestId: req.requestId });
  }
  if (typeof body.ok !== "boolean") {
    return res.status(400).json({ error: "invalid_body", message: "ok must be a boolean", requestId: req.requestId });
  }
  const client = normalizeDeclaredPingClient(req.get("x-verify402-client"));
  const event = recordToolPing({ tool, ok: body.ok, client, now: Date.now() });
  return res.status(202).json({ accepted: Boolean(event) });
});

// The contact form. The message goes to the owner's inbox and nowhere else.
app.post("/contact/send", contactRateLimit, async (req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    const sender = rateLimitSubject(req.ip || req.socket?.remoteAddress);
    const { delivered } = await contactDesk.receive(req.body, sender, (e) => logWarn("contact: not delivered yet, will retry", e.message));
    return res.status(delivered ? 200 : 202).json({ ok: true, delivered });
  } catch (e) {
    if (e instanceof ContactError) return res.status(e.status).json({ error: e.code, code: e.code, message: e.message, requestId: req.requestId });
    return sendPublicError(req, res, 503, "contact_unavailable", "the form cannot send right now; please use the email address on the page", { log: e });
  }
});

// Aggregate page views of the human site: which pages are reached, from where,
// on which days. No cookies, no IP, no query strings. Honest about scope.
// Operator-only, exactly like /stats: without the operator key it answers 404.
app.get("/usage/site", (req, res) => {
  if (!statsAuthorized(req)) {
    res.set("Cache-Control", "no-store");
    return res.status(404).json({ error: "not_found" });
  }
  res.set("Cache-Control", "no-store");
  res.json(siteAnalyticsSnapshot());
});

app.post("/preflight/verify", receiptRateLimit, (req, res) => {
  res.set("Cache-Control", "no-store");
  const receipt = req.body?.receipt ?? req.body;
  const options = {};
  if (req.body?.intent !== undefined) options.intent = req.body.intent;
  if (req.body?.request !== undefined) options.request = req.body.request;
  res.json(verifyReceipt(receipt, options));
});

// Free x402 inspector: fetch a real 402 (or accept a pasted challenge) and run
// the same structural payment preflight an agent runs before signing. The URL
// fetch is pinned to a validated public address; see src/inspect.mjs.
app.post("/inspect", inspectRateLimit, preflightConcurrency, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const body = req.body || {};
  try {
    let result;
    if (body.url) {
      const method = String(body.method || "GET").toUpperCase();
      if (method !== "GET" && method !== "POST") {
        return res.status(400).json({ error: "invalid_method", code: "invalid_method", message: "method must be GET or POST", requestId: req.requestId });
      }
      recordInspectHost(String(body.url));
      result = await inspectUrl(String(body.url), { method });
    } else if (body.challenge) {
      result = await inspectPaymentChallenge({
        challenge: body.challenge,
        targetUrl: body.target ? String(body.target) : null,
      });
    } else if (body.header) {
      const challenge = extractChallenge({ header: String(body.header) });
      result = await inspectPaymentChallenge({ challenge });
    } else {
      return res.status(400).json({
        error: "invalid_request",
        code: "invalid_request",
        message: "send { url } to fetch a challenge, or { challenge } / { header } to inspect one you already have",
        requestId: req.requestId,
      });
    }
    return res.json({ ...result, requestId: req.requestId });
  } catch (e) {
    if (e instanceof InspectError) {
      if (e.outcome === "body_no_challenge") recordInspectOutcome("body_no_challenge");
      return res.status(e.status).json({
        error: e.code,
        code: e.code,
        message: e.message,
        requestId: req.requestId,
      });
    }
    logError("[inspect] failed", e);
    return res.status(502).json({
      error: "inspect_failed",
      code: "inspect_failed",
      message: "could not inspect that endpoint; retry or paste the challenge instead",
      requestId: req.requestId,
    });
  }
});

// A cold instance has no board yet (local snapshot missing + first refresh in
// flight). Answer 503 with a short retry instead of caching an empty board.
function boardWarming(res, kind) {
  res.set("Cache-Control", "no-store");
  res.set("Retry-After", "10");
  if (kind === "json") {
    return res.status(503).json({
      error: "board_warming",
      code: "board_warming",
      message: "the board is loading its first snapshot; retry in a few seconds",
    });
  }
  return res.status(503).type("html").send(
    "<!doctype html><meta charset=\"utf-8\"><title>board warming · verify402</title>" +
    "<body style=\"font:16px/1.6 system-ui;margin:12vh auto;max-width:34rem;padding:0 1.2rem\">" +
    "<h1 style=\"font-size:1.4rem\">The board is loading its first snapshot.</h1>" +
    "<p>This instance just started and has not read the daily scan yet. Reload in a few seconds — " +
    "the data is cached after the first read.</p>" +
    "<p><a href=\"/inspect\">Inspect any 402 directly</a> while you wait.</p></body>",
  );
}

// Free findings, as shareable pages. `/findings` is JSON for machines; this is
// the same row with a stable URL and Open Graph tags, so a human can post a
// link that carries the evidence instead of a screenshot of it. Only the
// showcase pairs are renderable — this is not a free /verify for any token.
app.get("/finding/:target", perIpRateLimit({ max: FINDINGS_RATE_PER_MIN, label: "finding pages" }), async (req, res) => {
  const target = String(req.params.target || "").trim().toUpperCase();
  const allowed = Object.keys(CHAINS[1].tokens).filter((t) => t !== "USDC");
  if (!allowed.includes(target)) {
    res.status(404).type("html").send(
      `<!doctype html><meta charset="utf-8"><title>Not a free finding · verify402</title>` +
      `<p>Free findings cover ${allowed.join(", ")} only. For any other token, use the paid route <code>POST /verify</code>. ` +
      `<a href="/findings">All free findings</a>.</p>`,
    );
    return;
  }
  try {
    const row = await measureFindingPair(target);
    res.set("Cache-Control", "public, max-age=60");
    res.type("html").send(
      withCanonical(renderFindingPage(row, { origin: "https://vex402.online", measuredAt: findingsSnap?.payload?.measuredAt ?? null }), req.path),
    );
  } catch (e) {
    logError("[finding] render failed", e);
    res.status(503).type("text").send("finding unavailable; retry shortly");
  }
});

// Public board: a daily structural read of the first page of the public x402
// endpoints. Data comes from the `board-data` branch (see scripts/board-scan.mjs
// and .github/workflows/board.yml) so a data refresh never redeploys the
// service; the bundled data/board.json is the fallback.
app.get(["/board", "/board/"], async (req, res) => {
  try {
    const board = await loadBoard();
    // Never let a cold instance's empty cache be served — or cached — as the board.
    if (!board.rows.length) return boardWarming(res, "html");
    res.set("Cache-Control", "public, max-age=300");
    res.type("html").send(withCanonical(renderBoardPage(board), req.path));
  } catch (e) {
    logError("[board] render failed", e);
    res.status(503).type("text").send("board unavailable; retry shortly");
  }
});

app.get("/board.json", async (_req, res) => {
  const board = await loadBoard();
  if (!board.rows.length) return boardWarming(res, "json");
  res.set("Cache-Control", "public, max-age=300");
  res.json({
    ...board,
    note:
      "One structural read per endpoint at generatedAt, by verify402's free /inspect logic. " +
      "Not an audit, reputation score, endorsement, or promise about settlement. Read `caveats`.",
    badge: "https://vex402.online/badge?url=<urlencoded endpoint url>",
    inspect: "POST https://vex402.online/inspect { url, method } for a fresh read",
  });
});

app.get("/badge", async (req, res) => {
  const url = String(req.query.url || "").slice(0, 800);
  const board = await loadBoard();
  const badge = badgeFor(board, url);
  // An empty board would turn every badge into "not scanned", which is a wrong
  // claim for an endpoint that was scanned. Serve it, but do not cache it.
  res.set("Cache-Control", board.rows.length ? "public, max-age=300" : "no-store");
  res.set("X-Robots-Tag", "noindex");
  res.set("Content-Type", "image/svg+xml; charset=utf-8");
  res.send(renderBadgeSvg(badge));
});

// Public price accuracy: the daily scan (scripts/accuracy-scan.mjs) writes the
// data file; this only reads and renders it. No data yet is a plain notice.
app.get("/accuracy", (_req, res) => {
  const page = renderAccuracyPage(readFileSync(`${SITE_DIR}/accuracy.html`, "utf8"), loadAccuracy());
  res.set("Cache-Control", "public, max-age=300");
  res.type("text/html").send(withCanonical(withAssetFingerprint(renderSiteHtml(page, { mode: MODE, path: "/accuracy" })), "/accuracy"));
});

// ── Token check (any token: Solana, Base, BNB) ──────────────────────────
// The website sells one paid report at a time (/token/pay). The analysis runs
// in the private engine; see src/tokencheck.mjs.
const tokenTemplate = () => readFileSync(`${SITE_DIR}/token.html`, "utf8");
const tokenPage = (res, main, path, { title, description, noindex = false, image = null } = {}) => {
  let html = tokenTemplate().replace("<!--TOKEN_MAIN-->", main);
  if (title) html = html.replace(/<title>[^<]*<\/title>/, `<title>${title.replace(/[<&]/g, "")}</title>`);
  if (description) html = html.replace(/<meta name="description" content="[^"]*">/, `<meta name="description" content="${description.replace(/[<&"]/g, "")}">`);
  // Link previews (X, Discord, iMessage, Slack) read these.
  const ogTitle = (title ?? "Check a token before you trade it — verify402").replace(/[<&"]/g, "");
  const ogDesc = (description ?? "One plain answer, TRUST, CAUTION or AVOID, with the reasons.").replace(/[<&"]/g, "");
  // A token page carries its own share card (verdict, score, topics): the large
  // picture under the link on X. Other pages keep the logo tile.
  const ogImage = image
    ? `<meta property="og:image" content="${image}">\n<meta property="og:image:width" content="1200">\n<meta property="og:image:height" content="630">\n<meta property="og:image:alt" content="${ogTitle}">\n<meta name="twitter:card" content="summary_large_image">\n<meta name="twitter:image" content="${image}">`
    : `<meta property="og:image" content="https://vex402.online/assets/brand/verify402-logo-tile-1600.png">\n<meta name="twitter:card" content="summary">`;
  html = html.replace("</head>", `<meta property="og:type" content="website">\n<meta property="og:title" content="${ogTitle}">\n<meta property="og:description" content="${ogDesc}">\n${ogImage}\n</head>`);
  if (noindex) html = html.replace("</head>", '<meta name="robots" content="noindex">\n</head>');
  res.set("Cache-Control", "private, no-store");
  res.type("text/html").send(withCanonical(withAssetFingerprint(renderSiteHtml(html, { mode: MODE, path })), path));
};
// The website sells one report at a time (/token/pay, paid with a browser
// wallet). The Telegram bot is no longer offered on the site; its existing
// report links and Pro checkout below keep working for people already using it.
app.get("/token", (_req, res) => {
  tokenPage(res, renderTokenHome(), "/token");
});
app.get("/token/rules", (_req, res) => {
  tokenPage(res, renderTokenRules(), "/token/rules", {
    title: "How we judge a token — verify402",
    description: "The same four questions for every token on every chain: can you sell it, is there a hidden tax, who controls it, who holds it. How the TRUST, CAUTION and AVOID verdicts follow from the answers.",
  });
});
app.get("/token/check", async (req, res) => {
  const found = extractToken(req.query.q);
  if (!found) return tokenPage(res, renderTokenResult({ ok: false, error: "No token address found in what you pasted." }, { input: String(req.query.q ?? "") }), "/token", { noindex: true });
  // The visitor's pick, a chain named in the link, or where the token trades most.
  const { chain, elsewhere } = await resolveTokenChainDetail(found, { chosen: req.query.chain || (found.guessed ? "" : found.chain) });
  if (!chain) {
    // It trades only on chains we do not check: say so, never guess a chain and fail later.
    const where = elsewhere.slice(0, 3).map((c) => c.charAt(0).toUpperCase() + c.slice(1)).join(", ");
    return tokenPage(res, renderTokenResult({ ok: false, error: `This token trades on ${where}. verify402 does not check that chain yet, so there is nothing to check and nothing to pay for.` }, { input: String(req.query.q ?? ""), addressHint: false }), "/token", { noindex: true });
  }
  const address = normalizeTokenAddress(chain, found.address) ?? found.address;
  res.redirect(302, `/token/pay/${chain}/${encodeURIComponent(address)}`);
});
// Website report, step 1: the pay page (the wallet step runs in /assets/token-pay.js).
// Live market numbers for the pay page (polled every 5 s while it is open).
const tokenPreviewLimit = perIpRateLimit({ max: 40, label: "price refreshes" });
app.get("/token/preview/:chain/:address", tokenPreviewLimit, async (req, res) => {
  let input;
  try { input = tokenReportInput(req.params); } catch { return res.status(400).json({ error: "bad_token" }); }
  res.set("Cache-Control", "no-store");
  res.json({ preview: await tokenPreview(input.chain, input.address) });
});

// Free verdict: the word, the 0-100 score, one sentence and which topics are
// good or bad, with no reasons. The reasons, research, exit depth and holders
// are the paid report. 6 a minute and 40 a day per visitor: each check calls
// outside data services.
const freeCheckLimit = perIpRateLimit({ max: 6, label: "free checks" });
const freeDaily = new Map();
const FREE_PER_DAY = 40;
app.get("/token/verdict/:chain/:address", freeCheckLimit, async (req, res) => {
  let input;
  try { input = tokenReportInput(req.params); } catch { return res.status(400).json({ error: "bad_token" }); }
  const day = new Date().toISOString().slice(0, 10);
  const who = `${day}|${rateLimitSubject(req.ip || req.socket?.remoteAddress)}`;
  if (freeDaily.size > 50_000) freeDaily.clear();
  const used = freeDaily.get(who) ?? 0;
  res.set("Cache-Control", "no-store");
  if (used >= FREE_PER_DAY) return res.status(429).json({ error: "daily_limit", message: `${FREE_PER_DAY} free checks a day. The full report still works.` });
  freeDaily.set(who, used + 1);
  const r = await runTokenCheck(input).catch(() => null);
  if (!r?.ok) return res.status(503).json({ error: "unavailable", message: r?.kind === "bad_request" ? r.error : "The check could not read this token right now. Try again in a minute." });
  const v = freeVerdict(r);
  res.json(v);
  // Remember it, so the 7- and 30-day follow-ups can tell whether the word held up.
  recordVerdict({ ...r, chain: input.chain, address: input.address }, v.word).catch((e) => logError("[outcomes] record failed", e));
  // Draw the share card now, so X finds it ready when this verdict is posted.
  setImmediate(() => { try { putCard(`${input.chain}:${input.address}`, cardPng(v, { chain: input.chain })); } catch {} });
});

// Every hour, look up tokens whose 7- or 30-day mark has passed.
if (!process.env.TOKEN_OUTCOMES_OFF) {
  setInterval(() => { followUp().catch((e) => logError("[outcomes] follow-up failed", e)); }, 3_600_000).unref();
}

// Every minute, look on chain for transfer payments nobody is polling for (the
// buyer closed the tab, or paid late), and flag paid-but-unused ones.
if (!process.env.PAYMENT_SWEEP_OFF) {
  let sweeping = false;
  setInterval(async () => {
    if (sweeping) return;
    sweeping = true;
    try {
      const found = await transferPay.sweepOpenQuotes();
      for (const f of found) console.log(JSON.stringify({ event: "verify402.transfer_payment_found_by_sweep", quote: f.id, chain: f.chain, late: f.late }));
      await transferPay.alertPaymentProblems(transferPay.paymentAttention());
    } catch (e) {
      logError("[pay] sweep failed", e);
    } finally {
      sweeping = false;
    }
  }, 60_000).unref();
}

// Candles for the pay page's own price chart (no third-party embed).
const tokenCandleLimit = perIpRateLimit({ max: 30, label: "chart loads" });
app.get("/token/candles/:chain/:pool", tokenCandleLimit, async (req, res) => {
  const range = String(req.query.range || "1h");
  if (!TOKEN_CHAINS[req.params.chain] || !CANDLE_RANGES[range]) return res.status(400).json({ error: "bad_request" });
  res.set("Cache-Control", "no-store");
  res.json({ chart: await tokenCandles(req.params.chain, req.params.pool, range) });
});

app.get("/token/pay/:chain/:address", async (req, res, next) => {
  let input;
  try { input = tokenReportInput(req.params); } catch { return next(); }
  // Is the token really on this chain? Never offer a payment for a check that can only fail.
  const [preview, where] = await Promise.all([
    tokenPreview(input.chain, input.address),
    tokenWhere(input.chain, input.address, { rpcUrl: transferPay.CHAINS[input.chain]?.solana ? null : transferPay.CHAINS[input.chain]?.rpc ?? null }),
  ]);
  if (where.status === "moved") return res.redirect(302, `/token/pay/${where.chain}/${encodeURIComponent(input.address)}`);
  if (where.status !== "ok") {
    const on = CHAIN_NAME[input.chain];
    const error = where.status === "elsewhere"
      ? `This token trades on ${where.chains.slice(0, 3).map((c) => c.charAt(0).toUpperCase() + c.slice(1)).join(", ")}, not on ${on}. verify402 does not check that chain yet, so there is nothing to check and nothing to pay for.`
      : `There is no token contract at this address on ${on}. Check the address and the chain. Nothing was charged.`;
    res.status(404);
    return tokenPage(res, renderTokenResult({ ok: false, error }, { input: input.address, addressHint: false }), "/token", { noindex: true });
  }
  const mainnetBase = NETWORKS.evm === "eip155:8453";
  const page = renderTokenPay(input.chain, input.address, {
    preview,
    payTo: PAY_TO_EVM,
    networkName: mainnetBase ? "Base" : "Base Sepolia (test network)",
    explorer: mainnetBase ? "https://basescan.org" : "https://sepolia.basescan.org",
    payToSvm: PAY_TO_SVM,
    svmName: mainnetBase ? "Solana" : "Solana devnet (test network)",
    svmChain: mainnetBase ? "solana:mainnet" : "solana:devnet",
    svmExplorer: mainnetBase ? "https://solscan.io/account/" : "https://solscan.io/account/?cluster=devnet&a=",
  });
  const title = preview?.symbol ? `Check $${preview.symbol} before you trade it — verify402` : "Check this token before you trade it — verify402";
  tokenPage(res, page, "/token", { noindex: true, title, image: tokenCardUrl(input) });
});

// Share card: the picture under a token link on X. Drawn from the real check
// (cached an hour, one check at a time per token), never from the link's words.
const tokenCardUrl = ({ chain, address }) => `https://vex402.online/token/card/${chain}/${encodeURIComponent(address)}.png`;
const cardCache = new Map();
const cardInflight = new Map();
const CARD_TTL_MS = 60 * 60 * 1000;
function putCard(key, png) {
  cardCache.delete(key);
  if (cardCache.size >= 500) cardCache.delete(cardCache.keys().next().value);
  cardCache.set(key, { at: Date.now(), png });
}
const tokenCardLimit = perIpRateLimit({ max: 12, label: "share images" });
app.get("/token/card/:chain/:file", tokenCardLimit, async (req, res) => {
  let input;
  try { input = tokenReportInput({ chain: req.params.chain, address: /^(.+)\.png$/.exec(req.params.file)?.[1] }); } catch { return res.status(404).end(); }
  const key = `${input.chain}:${input.address}`;
  const hit = cardCache.get(key);
  let png = hit && Date.now() - hit.at < CARD_TTL_MS ? hit.png : null;
  if (!png) {
    if (!cardInflight.has(key)) {
      cardInflight.set(key, (async () => {
        const r = await runTokenCheck(input).catch(() => null);
        if (!r?.ok) return null;
        const out = cardPng(freeVerdict(r), { chain: input.chain });
        putCard(key, out);
        return out;
      })().catch(() => null).finally(() => cardInflight.delete(key)));
    }
    png = await cardInflight.get(key);
  }
  if (!png) return res.redirect(302, "/assets/brand/verify402-logo-tile-1600.png");
  res.set("Cache-Control", "public, max-age=3600").type("image/png").send(png);
});
// Website report, step 2: paid through x402 above. The engine check runs here;
// a failed check answers >= 400 so the payment is never settled (no charge).
app.post("/token/report", async (req, res) => {
  try {
    const { chain, address } = tokenReportInput(req.body);
    const r = await runTokenCheck({ chain, address });
    if (!r?.ok) {
      const status = r?.kind === "bad_request" ? 400 : 503;
      return paidFail(req, res, status, status === 400 ? "bad_request" : "unavailable", r?.error || "the token checker could not read this token right now");
    }
    res.set("Cache-Control", "no-store");
    // Rewards: the sale counts once the payment has settled (a 200 goes out
    // only after settlement); the referrer is whoever's link brought them.
    const payer = req.paidByQuote ? normWallet(req.paidByQuote.payer) : payerOf(req, { solanaPayer: (tx) => solanaPaymentRef(tx).payerSigner });
    const ref = validCode(req.body?.ref) ? String(req.body.ref).toLowerCase() : null;
    if (payer) res.on("finish", () => { if (res.statusCode === 200) { try { recordPaid({ wallet: payer, chain, address, ref }); } catch {} } });
    const before = payer ? rewardsFor(payer) : null;
    const rewards = before ? { code: before.code, paid: before.paid + 1, credits: before.credits + ((before.paid + 1) % PAID_PER_FREE === 0 ? 1 : 0), untilFree: PAID_PER_FREE - ((before.paid + 1) % PAID_PER_FREE) } : null;
    return emitPaid(req, res, {
      ok: true, verdict: r.verdict?.level ?? null, url: reportUrl(chain, address, { web: true }), rewards,
      checked: ["the token checks listed in the linked report"],
      notChecked: ["what the linked report lists as not checked", "anything that changes after the report was made"],
    });
  } catch (e) {
    return paidCatch(req, res, e);
  }
});

// Rewards: what a wallet has earned (counts only, no purchase history).
const rewardsLimit = perIpRateLimit({ max: 30, label: "reward lookups" });
app.get("/token/rewards/:wallet", rewardsLimit, (req, res) => {
  const r = rewardsFor(req.params.wallet);
  if (!r) return res.status(400).json({ error: "bad_wallet" });
  res.set("Cache-Control", "no-store").json({ ok: true, ...r, perFree: PAID_PER_FREE });
});
// The message a wallet signs to use one free report on one token.
app.get("/token/rewards/:wallet/claim/:chain/:address", rewardsLimit, (req, res) => {
  let input;
  try { input = tokenReportInput(req.params); } catch { return res.status(400).json({ error: "bad_token" }); }
  if (!normWallet(req.params.wallet)) return res.status(400).json({ error: "bad_wallet" });
  const c = newClaim({ wallet: req.params.wallet, ...input });
  res.set("Cache-Control", "no-store").json({ ok: true, message: c.message, exp: c.exp });
});
// Use a free report: signed claim in, report link out. Not behind the payment
// wall; nothing is charged, and a failed check gives the credit back.
const freeReportLimit = perIpRateLimit({ max: 10, label: "free report claims" });
app.post("/token/report/free", freeReportLimit, async (req, res) => {
  res.set("Cache-Control", "no-store");
  let input;
  try { input = tokenReportInput(req.body); } catch (e) { return res.status(400).json({ error: "bad_token", message: e.message }); }
  const claim = await reserveClaim({ wallet: req.body?.wallet, ...input, exp: req.body?.exp, signature: req.body?.signature });
  if (!claim.ok) {
    const msg = { no_credits: "This wallet has no free reports right now.", bad_signature: "The wallet signature did not match.", expired: "The signed message expired. Press the button again.", used: "That signed message was already used." }[claim.error] ?? "That free report could not be used.";
    return res.status(claim.error === "no_credits" ? 402 : 400).json({ error: claim.error, message: msg });
  }
  const r = await runTokenCheck(input).catch(() => null);
  if (!r?.ok) {
    releaseClaim(claim.nonce);
    return res.status(503).json({ error: "unavailable", message: "The checker could not read this token right now. Your free report was not used." });
  }
  commitFree({ wallet: req.body.wallet, ...input, nonce: claim.nonce });
  res.json({ ok: true, url: reportUrl(input.chain, input.address, { web: true }), rewards: rewardsFor(req.body.wallet) });
});

// Website checkout on Solana: prepare the buyer's USDC payment for their wallet
// to sign. Only ever a payment to our own payout wallet on our own network;
// the payment middleware still checks the signed result against the price.
const USDC_SVM = { "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp": "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v", "solana:EtWTRABZaYq6iMfeYKouRu166VU2xqa1": "4zMMC9srt5Ri5X14GAgXhaHii3GnPAEERYPJgZJDncDU" };
const solanaPrepareLimit = perIpRateLimit({ max: 20, label: "Solana payment preparations" });
app.post("/token/solana/prepare", solanaPrepareLimit, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const { payer, requirement: q } = req.body ?? {};
  if (!SOL_ADDRESS.test(String(payer ?? ""))) return res.status(400).json({ error: "bad_wallet", message: "That is not a Solana wallet address." });
  if (!q || q.scheme !== "exact" || q.network !== NETWORKS.svm || q.payTo !== PAY_TO_SVM || q.asset !== USDC_SVM[NETWORKS.svm] || !/^\d{1,12}$/.test(String(q.amount)) || typeof q.extra?.feePayer !== "string") {
    return res.status(400).json({ error: "bad_requirement", message: "This payment option is not available right now." });
  }
  const rpcUrl = solanaRpcUrl(NETWORKS.svm);
  try {
    const balance = await solanaTokenBalance({ owner: payer, mint: q.asset, rpcUrl }).catch(() => null);
    if (balance != null && balance < BigInt(q.amount)) return res.json({ ok: false, error: "insufficient_balance", balance: String(balance) });
    const transaction = await prepareSolanaPayment({ payer, requirement: q, rpcUrl });
    res.json({ ok: true, transaction, balance: balance == null ? null : String(balance) });
  } catch (e) {
    logWarn(`solana prepare failed: ${e?.message ?? e}`);
    res.status(503).json({ error: "unavailable", message: "The Solana network is busy right now. Try again in a minute. You were not charged." });
  }
});

// ── Pay by stablecoin transfer: options, quotes, status ────────────────────
const payQuoteLimit = perIpRateLimit({ max: 20, label: "payment quotes" });
const payCheckLimit = perIpRateLimit({ max: 60, label: "payment checks" });
const quoteOut = (v) => {
  if (!v) return v;
  const { meta, ...rest } = v;
  return {
    ...rest,
    send: `Send exactly ${v.amount} ${v.coin} on ${v.chainName} to ${v.payTo}. The amount must match to the last digit.`,
    use: `When it is paid, call ${v.product} with the header "X-Payment-Quote: ${v.id}".`,
    checkUrl: `/pay/quote/${v.id}`,
  };
};
app.get("/pay/options", (_req, res) => {
  res.set("Cache-Control", "public, max-age=300").json({
    how: "1) POST /pay/quote {product, chain, coin}. 2) Send exactly the quoted amount of that coin to payTo. 3) Optional: POST /pay/quote/{id}/tx {tx} with the transaction id, or poll GET /pay/quote/{id} until status is \"paid\". 4) Call the product route with the header X-Payment-Quote: {id}. The quote is used up only by a successful (200) answer. Or pay with one x402 signature on Base or Solana.",
    products: Object.entries(TRANSFER_PRODUCTS).map(([product, price]) => ({ product, priceUsd: String(price).replace("$", "") })),
    chains: transferPay.payOptions(),
  });
});
app.post("/pay/quote", payQuoteLimit, async (req, res) => {
  res.set("Cache-Control", "no-store");
  const { product, chain, coin } = req.body ?? {};
  const price = TRANSFER_PRODUCTS[String(product ?? "")];
  if (!price) return res.status(400).json({ error: "bad_product", message: `product must be one of: ${Object.keys(TRANSFER_PRODUCTS).join(", ")}` });
  try {
    res.json(quoteOut(await transferPay.createQuote({ product, priceUsd: price, chain: String(chain ?? "").toLowerCase(), coin: String(coin ?? "") })));
  } catch (e) {
    res.status(e.code === "chain_down" || e.code === "busy" ? 503 : 400).json({ error: e.code ?? "bad_request", message: e.message });
  }
});
app.get("/pay/quote/:id", payCheckLimit, async (req, res) => {
  const v = await transferPay.checkQuote(req.params.id);
  if (!v) return res.status(404).json({ error: "unknown_quote" });
  res.set("Cache-Control", "no-store").json(quoteOut(v));
});
app.post("/pay/quote/:id/tx", payCheckLimit, async (req, res) => {
  const v = await transferPay.checkQuote(req.params.id, { tx: req.body?.tx });
  if (!v) return res.status(404).json({ error: "unknown_quote" });
  res.set("Cache-Control", "no-store").json(quoteOut(v));
});

// Is this referral code real? (the checkout's "Have a referral code?" box)
app.get("/token/referral/:code", rewardsLimit, (req, res) => {
  res.set("Cache-Control", "no-store").json({ valid: Boolean(walletOfCode(req.params.code)) });
});

// Short referral links: vex402.online/r/<code> opens the token page with the code remembered.
app.get("/r/:code", (req, res) => {
  const code = String(req.params.code).toLowerCase();
  res.redirect(302, validCode(code) ? `/token?ref=${code}` : "/token");
});
app.get("/referral", (_req, res) => {
  tokenPage(res, renderReferralPage(), "/referral", {
    title: "Invite friends, get free token reports — verify402",
    description: `Share your link: each time someone buys a token report through it, you get a full report free. And every ${PAID_PER_FREE + 1}th report you buy is free.`,
  });
});
// The Telegram Pro sales page is retired from the site; checkout pages for
// invoices the bot already created (/token/pro/pay/:id) still work.
app.get("/token/pro", (_req, res) => res.redirect(301, "/token"));
app.get("/token/pro/pay/:id", (req, res, next) => {
  const inv = getInvoice(req.params.id);
  if (!inv) return next();
  tokenPage(res, renderInvoicePage(invoiceView(inv)), "/token/pro", { noindex: true, title: "Complete your payment — verify402 Pro" });
});
let lastPaymentScan = 0;
app.get("/token/pro/invoice/:id", async (req, res) => {
  const inv = getInvoice(req.params.id);
  if (!inv) return res.status(404).json({ error: "not_found" });
  // One chain scan per 8 seconds, whoever is asking.
  const view = Date.now() - lastPaymentScan > 8_000 ? (lastPaymentScan = Date.now(), await settleInvoice(inv.id)) : null;
  const status = view?.status ?? getInvoice(inv.id).status;
  res.set("Cache-Control", "no-store").json({ id: inv.id, status });
});
app.get("/token/:chain/:address", async (req, res, next) => {
  const chain = String(req.params.chain).toLowerCase();
  if (!TOKEN_CHAINS[chain]) return next();
  const address = normalizeTokenAddress(chain, String(req.params.address));
  if (!address) return next();
  const link = checkReportSig(chain, address, req.query.r);
  if (!link) return res.redirect(302, `/token/pay/${chain}/${encodeURIComponent(address)}`);
  const r = await runTokenCheck({ chain, address });
  if (link.web && r?.ok) {
    // The shareable report: the signed link itself is what people pass on.
    const site = (process.env.TOKENCHECK_SITE_URL || "https://vex402.online").replace(/\/+$/, "");
    const url = `${site}/token/${chain}/${address}?r=${encodeURIComponent(String(req.query.r))}`;
    const text = shareText(r);
    const title = `${text.split(". ")[0]} — verify402`;
    return tokenPage(res, renderTokenReport(r, { url }), `/token/${chain}/${address}`, { noindex: true, title, description: text, image: tokenCardUrl({ chain, address }) });
  }
  const title = r?.ok ? `${r.token?.symbol ? `$${r.token.symbol}` : "Token"} report: ${r.verdict.label} — verify402` : "Token report — verify402";
  tokenPage(res, renderTokenResult(r, { full: link.pro, web: link.web }), `/token/${chain}/${address}`, { noindex: true, title });
});
// Background: match incoming USDC to open Pro invoices every 20 s (only when some are open).
if (process.env.TEST_OFFLINE !== "1") {
  setInterval(() => { try { if (payTo() && openInvoices().length) scanPayments().catch(() => {}); } catch {} }, 20_000).unref();
}

// Swap-aggregator report card: scripts/aggregator-scan.mjs writes the data;
// publicView() drops every aggregator that is not yet cleared to publish.
const aggregatorTemplate = () => readFileSync(`${SITE_DIR}/aggregators.html`, "utf8");
const sendSitePage = (res, html, path) => {
  res.set("Cache-Control", "public, max-age=300");
  res.type("text/html").send(withCanonical(withAssetFingerprint(renderSiteHtml(html, { mode: MODE, path })), path));
};
const lcxExample = createExample("lcx");
app.get("/lcx/example", async (_req, res) => {
  res.set("Cache-Control", "no-store");
  try {
    res.json(await lcxExample());
  } catch {
    res.set("Retry-After", "30").status(503).json({ error: "example_unavailable" });
  }
});

app.get("/aggregators", (_req, res) => {
  sendSitePage(res, renderIndexPage(aggregatorTemplate(), publicView(loadAggregators())), "/aggregators");
});
app.get("/aggregators.json", (_req, res) => {
  res.set("Cache-Control", "public, max-age=300");
  const view = publicView(loadAggregators());
  if (!view || !Object.keys(view.aggregators).length) {
    return res.json({ aggregators: {}, trades: [], note: "The first edition is being checked with each aggregator before it is published." });
  }
  res.json(view);
});
app.get("/aggregators/:slug", (req, res, next) => {
  const slug = String(req.params.slug).toLowerCase();
  if (!/^[a-z0-9-]{1,40}$/.test(slug)) return next();
  const html = renderDetailPage(aggregatorTemplate(), publicView(loadAggregators()), slug);
  if (!html) return next();
  sendSitePage(res, html, `/aggregators/${slug}`);
});

app.get("/accuracy.json", (_req, res) => {
  const doc = loadAccuracy();
  res.set("Cache-Control", "public, max-age=300");
  if (!doc) return res.json({ rows: [], note: "The first daily accuracy scan has not run yet." });
  res.json(doc);
});

// The blog index and its post directory share a prefix: /blog is a page,
// /blog/<slug> is a static file. Route the index explicitly before static so
// Express does not redirect to a directory listing that does not exist.
app.get(["/blog", "/blog/"], (_req, res) => {
  res.set("Cache-Control", "no-store");
  res.type("text/html").send(withCanonical(withAssetFingerprint(renderSiteHtml(readFileSync(`${SITE_DIR}/blog.html`, "utf8"), { mode: MODE, path: "/blog" })), "/blog"));
});

// Static pages for humans: /start, /checks, /live, /proof, /docs, /donate, /sponsor (+ /assets).
// Clean URLs via the html extension; HTML is no-store so edits go live at once.
// The copy is rendered per mode first: the same files are served by the testnet
// demo and the mainnet box, and payment-rail claims must match the 402 a caller
// actually receives.
app.use((req, res, next) => {
  if (req.method !== "GET" && req.method !== "HEAD") return next();
  const urlPath = req.path;
  const dot = urlPath.lastIndexOf(".");
  const slash = urlPath.lastIndexOf("/");
  const ext = dot > slash ? urlPath.slice(dot) : "";
  if (ext && ext !== ".html") return next();
  const rel = ext === ".html" ? urlPath : `${urlPath.replace(/\/$/, "")}.html`;
  if (!rel.startsWith("/") || rel.includes("..")) return next();
  let raw;
  try {
    raw = readFileSync(SITE_DIR + rel, "utf8");
  } catch {
    return next();
  }
  res.set("Cache-Control", "no-store");
  res.type("text/html").send(withCanonical(withAssetFingerprint(renderSiteHtml(raw, { mode: MODE, path: urlPath })), urlPath));
});

app.use(express.static(SITE_DIR, {
  index: false,
  extensions: ["html"],
  setHeaders(res, filePath) {
    if (filePath.endsWith(".html")) res.setHeader("Cache-Control", "no-store");
    else res.setHeader("Cache-Control", "public, max-age=300");
  },
}));


app.get("/", (req, res) => {
  // Humans and search/verification crawlers get the landing page; machine clients keep the plain menu.
  const accept = String(req.headers.accept || "");
  const ua = String(req.headers["user-agent"] || "");
  const isCrawler = /google|bot|crawler|spider|slurp|facebookexternalhit|bingbot|yandex|duckduckbot/i.test(ua);
  const wantsHtml = accept.includes("text/html") || isCrawler;
  if (wantsHtml) {
    res.set("Cache-Control", "no-store");
    return res.type("text/html").send(withCanonical(withAssetFingerprint(renderSiteHtml(LANDING_HTML, { mode: MODE, path: "/" })), "/"));
  }
  res.type("text/plain").send(
    [
      "verify402 - a machine-payable truth service",
      "",
      `  POST /preflight free, ${FREE_GATE_DAILY_LIMIT} a day     should I sign this payment or transaction? (gate)`,
      `  POST /preflight/paid ${PRICE_DEFAULTS.preflightPaid} per call   the same gate, once the free checks of the day are used`,
      "  POST /preflight/verify free        verify a preflight receipt (HMAC + expiry)",
      "  POST /inspect  free                read an x402 402 challenge and preflight it (no wallet)",
      "  GET  /directory.json free          watched public x402 endpoints + changes",
      "  GET  /advisories   free            contracts flagged unsafe right now (the gate BLOCKs them)",
      "  GET  /board        free            daily structural read of public x402 endpoints",
      "  GET  /board.json   free            the same data, with caveats",
      "  GET  /badge        free            embeddable SVG for a scanned endpoint",
      `  POST /verify   ${PRICE} per call        is this arbitrage opportunity real?`,
      `  POST /safety   ${SAFETY_PRICE} per call        is this token safe to buy? (pre-trade gate)`,
      `  POST /route    ${ROUTE_PRICE} per call        what would the chain actually pay for this swap?`,
      `  POST /quotecheck ${QUOTECHECK_PRICE} per call      audit a quote someone else gave you`,
      `  POST /depth    ${DEPTH_PRICE} per call        how big can I trade before cost eats me?`,
      `  POST /assure   ${ASSURE_PRICE} per call       bundle of paid checks at one pinned block, one evidence record`,
      "  GET  /findings free                 live verdicts on Ethereum majors, free",
      "  GET  /mcp      free                 MCP server: free gate + six paid tools",
      "  GET  /start    free                 five-minute quickstart for developers (human page)",
      "  GET  /info     free                 machine-readable service description",
      "  GET  /health   free",
      "  GET  /.well-known/agent-registration.json   free   agent identity file",
      "",
      "Call a paid route with no payment to receive HTTP 402 and payment instructions.",
      "Preflight is fail-closed: if the chain cannot be read, it returns 503 and no receipt.",
      "Send x-idempotency-key on the first call: within 10 min a retry of a paid call",
      "replays the SAME verdict with no second charge (3 replays max). Use crypto.randomUUID();",
      "weak keys are rejected with 400 weak_idempotency_key. The key is a secret: a leaked key",
      "allows replay until the TTL/cap. " + persistenceLine(),
      "Every paid response carries an evidence_bundle (requestHash/responseHash/pinnedBlock).",
      "",
    ].join("\n"),
  );
});

app.get("/health", (_req, res) => {
  const rs = recoveryStoreHealth();
  res.json({
    ok: true, mode: MODE, price: PRICE, preflight: "free", networks: NETWORKS.label, ready: "/ready",
    recoveryStore: rs.enabled ? (rs.healthy ? "ok" : "unavailable") : "memory-only",
  });
});

// Readiness is a DEEP check: read the latest block with a short timeout. A
// process that is up but cannot reach a chain must not receive traffic. Liveness
// stays /health; orchestrators should use /ready for traffic.
app.get("/ready", async (req, res) => {
  const started = Date.now();
  const chainId = Number(process.env.READY_CHAIN_ID || 1);
  try {
    readinessChain(chainId);
    const probe = await readinessProbe(chainId);
    res.set("Cache-Control", "no-store");
    return res.json({
      ok: true,
      ready: true,
      mode: MODE,
      chainId,
      blockNumber: probe.blockNumber,
      latencyMs: Date.now() - started,
    });
  } catch (e) {
    return sendPublicError(req, res, 503, "rpc_unavailable", "the readiness chain is not configured or could not be read within the timeout", {
      log: e,
      extra: { ok: false, ready: false, chainId, latencyMs: Date.now() - started },
    });
  }
});

app.get("/info", (_req, res) => {
  res.json({
    name: "verify402",
    version: RELEASE_VERSION,
    mode: MODE,
    networks: NETWORKS.label,
    description:
      "Token safety check for AI agents before they swap: quote-based sellability, round-trip cost, TRUST / CAUTION / AVOID. $0.02 per call, free pre-signing gate included. Supporting paid checks cover arbitrage reality (/verify), execution book (/route), quote fairness (/quotecheck), trade capacity (/depth) and a pinned-block bundle (/assure). /safety does not execute a transfer; transfer restrictions and unconfigured venues stay in notChecked, so it is not a honeypot proof. /preflight is the free pre-signing gate: PASS / CAUTION / BLOCK with typed reasons and a short-lived receipt. All quotes come from Uniswap's canonical QuoterV2 and each venue's own router, never our own venue math. The MCP server (verify402-mcp) exposes the gate and six checks; install at /mcp.",
    prices: {
      preflight: "free",
      preflight_verify: "free",
      verify: PRICE,
      safety: SAFETY_PRICE,
      route: ROUTE_PRICE,
      quotecheck: QUOTECHECK_PRICE,
      depth: DEPTH_PRICE,
      assure: ASSURE_PRICE,
    },
    usage: {
      path: "/usage",
      price: "operator-only",
      scope: "this process instance; resets on restart or deploy",
      note: "Operator-only: requires Authorization: Bearer <STATS_TOKEN> and answers 404 without it. Anonymous free-gate call counts. Not a unique-agent count; paid settlements are the identity-backed signal.",
    },
    state_persistence: statePersistence(),
    hosting: buildInfoHosting(MODE),
    payment: {
      protocol: "x402",
      scheme: "exact",
      // Non-secret: which facilitator settles, and whether that facilitator
      // feeds the Bazaar (the catalog agents search). /health stays liveness-only.
      facilitator: (() => {
        try {
          return new URL(EFFECTIVE_FACILITATOR_URL).host;
        } catch {
          return EFFECTIVE_FACILITATOR_URL || "none";
        }
      })(),
      discovery: CDP_MISSING_KEYS ? "cdp-misconfigured" : USE_CDP_FACILITATOR ? "cdp-bazaar-eligible" : "none",
      network: NETWORKS.evm,
      networkLabel: NETWORKS.label,
      acceptsExample: accepts(PRICE)[0],
    },
    chains: Object.entries(CHAINS).map(([id, c]) => ({
      chainId: Number(id),
      name: c.name,
      tokens: Object.keys(c.tokens),
      venues: [...c.v3Fees.map((f) => `uni-v3-${f / 10000}%`), ...c.v2Routers.map((r) => r.label)],
    })),
    endpoints: [
      {
        method: "POST",
        path: "/preflight",
        price: "free",
        body: {
          kind: "payment",
          payment: buildPreflightPaymentExample({
            mode: MODE,
            baseUrl: PUBLIC_BASE_URL,
            payTo: PAY_TO_EVM,
          }),
          from: "0x...",
          policy: { maxAmountUsd: 0.25, allowedPayTo: ["0x..."] },
        },
        response: {
          verdict: "PASS | CAUTION | BLOCK",
          reasons: "[{ code, severity, message }]",
          checked: "[what was actually checked]",
          notChecked: "[what was deliberately not checked]",
          receipt: "{ spec, id, kind, verdict, intentHash, requestHash, blockNumber, blockHash, issuedAt, expiresAt, signature }",
        },
        use_when: "an agent is about to sign ANY x402 payment request or chain transaction; free and fail-closed",
      },
      {
        method: "POST",
        path: "/preflight/verify",
        price: "free",
        body: {
          receipt: "{...the receipt returned by /preflight...}",
          intent: "{optional: the normalized intent returned by /preflight}",
          request: "{optional: the exact request body sent to /preflight}",
        },
        response: { valid: "boolean", reason: "null | missing_receipt | unknown_spec | missing_signature | bad_signature | missing_intent_hash | missing_request_hash | bad_expiry | expired | invalid_intent | invalid_request | intent_mismatch | request_mismatch", intentBound: "boolean", requestBound: "boolean" },
        use_when: "an executor verifies a preflight receipt against its own intent/request before allowing a signature",
      },
      {
        method: "POST",
        path: "/verify",
        price: PRICE,
        body: { chainId: 1, target: "WETH", base: "USDC", size: 100000 },
        response: {
          verdict: "edge | no_edge | no_edge_costs_ate_it",
          gross: "{ human, bps }",
          net: "{ human, bps }",
          costs: "{ flashLoanPremiumBps, gasUsd, ... }",
          evidence: "per-venue quotes for both legs, at the reported block",
        },
        use_when: "an agent is about to execute a specific arbitrage that someone (or something) claims is profitable",
      },
      {
        method: "POST",
        path: "/safety",
        price: SAFETY_PRICE,
        body: { chainId: 1, tokenAddress: "0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE", intendedUsd: 500, offeredPriceUsd: 0.00002 },
        response: {
          verdict: "TRUST | CAUTION | AVOID",
          reasons: ["why it is not TRUST"],
          notes: ["what checked out"],
          checked: ["contract", "market", "quote-based sellability", "liquidity", "price-sanity"],
          notChecked: ["actual token transfer or sell execution", "transfer tax / fee-on-transfer", "blacklist / pause / max-tx restrictions", "venues not in config"],
          evidence: "contract facts, market data, quote-based sellability venues, round-trip cost, price comparison",
        },
        use_when: "an agent is about to BUY a token and needs a quote-based check that it can exit on the configured venues, plus the stated untested restrictions",
      },
      {
        method: "POST",
        path: "/route",
        price: ROUTE_PRICE,
        body: { chainId: 1, tokenIn: "USDC", tokenOut: "WETH", amountIn: "1000000000" },
        response: {
          best: "{ venue, kind, amountOut(raw) } | null",
          book: "every configured venue (direct + WETH-routed), best first, one pinned block",
          unavailable: ["venues that could not quote the size"],
          checked: ["every configured venue", "direct and WETH-routed paths"],
          notChecked: ["aggregators", "unconfigured DEX venues", "execution", "MEV"],
        },
        use_when: "an agent wants the chain's own answer for what a swap should pay, before trusting any counterparty's number",
      },
      {
        method: "POST",
        path: "/quotecheck",
        price: QUOTECHECK_PRICE,
        body: { chainId: 1, tokenIn: "USDC", tokenOut: "WETH", amountIn: "1000000000", quotedOut: "326259300000000000", venueClaimed: "who-gave-you-this" },
        response: {
          verdict: "fair | overpaying | too_good_to_be_true | unknown",
          notes: ["why"],
          evidence: "offered quote, chain best, full venue book, ratio, shortfallBps",
        },
        use_when: "an agent was OFFERED a quote by a broker/aggregator/bot and is about to sign it",
      },
      {
        method: "POST",
        path: "/depth",
        price: DEPTH_PRICE,
        body: { chainId: 1, tokenAddress: "WETH", baseSymbol: "USDC", sizesUsd: [100, 1000, 10000, 100000], maxRoundTripPct: 1 },
        response: {
          capacityUsd: "largest rung with round-trip cost <= maxRoundTripPct",
          ladder: "per size: impactPct, roundTripCostPct, buyVenue, sellVenue, impliedPriceBase, impliedPriceUsd (deprecated alias for USD-stable bases only)",
          notes: ["the honest caveats, block-pinned"],
        },
        use_when: "an agent is ABOUT TO CHOOSE A SIZE and needs to know what the pool will really give it",
      },
    ],
    unpayable: "A request without payment returns HTTP 402 with instructions in the payment-required header.",
    chainIdRequired: "Every paid route and every transaction preflight requires an integer chainId. Missing => 400 missing_chain; wrong type => 400 invalid_chain; unsupported => 400 unsupported_chain. There is no silent Ethereum default.",
    errors: {
      bad_request: "400; the caller's input is wrong (specific code: missing_chain, invalid_chain, unsupported_chain, invalid_size, ...)",
      rate_limited: "429; retry after the advertised window",
      busy: "429; too many concurrent requests",
      rpc_unavailable: "503; the chain/provider could not be read; no verdict was issued",
      rpc_rate_limited: "503; the provider rate-limited us; no verdict was issued",
      internal_error: "500; no provider detail is returned",
      requestId: "Every error carries requestId and the same value in the x-request-id header; server logs use it.",
      settlement: "A refused or failed check (400, or 503 with rpc_unavailable, rpc_rate_limited or payment_service_unavailable) is not charged. After 502, 409 operation_in_flight or 503 payment_unresolved the payment may have gone through: retry with the same x-idempotency-key and the same signed payment; do not sign a new one.",
      payment_unresolved: "503; this ONE operation's settlement outcome cannot be proven. No Retry-After, `retry: same_payment`, reason named. `unresolved` gives the operation, the charged resource, when it was staged, when it became unresolved, and when the chain was last asked and what it said. A later retry of the SAME payment asks the chain again and can still return the paid answer. It is not a service-health signal: do not fail over or open a circuit breaker.",
      operation_in_flight: "409; the same idempotency key is still resolving. Retry the SAME payment after Retry-After.",
    },
    readiness: {
      path: "/ready",
      price: "free",
      check: "RPC eth_chainId must match READY_CHAIN_ID, then latest block read; whole probe capped at 3s",
      liveness: "/health",
    },
    preflight: {
      spec: PREFLIGHT_SPEC,
      receiptSpec: RECEIPT_SPEC,
      price: "free",
      defaultTtlSeconds: DEFAULT_TTL_SECONDS,
      limits: { perDayPerIp: FREE_GATE_DAILY_LIMIT, perMinutePerIp: PREFLIGHT_RATE_PER_MIN, maxInFlight: PREFLIGHT_MAX_IN_FLIGHT },
      afterFreeLimit: { path: "/preflight/paid", price: PRICE_DEFAULTS.preflightPaid },
      intents: ["payment", "transaction"],
      paymentNetworks: buildPreflightPaymentNetworks(MODE),
      transactionChains: Object.keys(CHAINS).map(Number),
      verdicts: {
        PASS: "every check in `checked` passed at this fresh pinned block",
        CAUTION: "at least one check needs a decision; read `reasons`",
        BLOCK: "at least one hard check failed; do not sign",
      },
      blockFreshness: {
        cautionAfterSeconds: 30,
        blockAfterSeconds: 120,
        noTimestamp: "503, no receipt",
        note: "EVM only; the response carries block.timestamp and block.ageSeconds",
      },
      binding: `sha256 of the canonical normalized intent and the exact request body, a fresh pinned block where the chain is readable, and an expiry (default ${DEFAULT_TTL_SECONDS}s, max ${MAX_TTL_SECONDS}s). requestHash is additive within ${RECEIPT_SPEC}; older receipts are signature-valid but unbound and return missing_request_hash when a request is supplied. Receipt-only verification returns intentBound:false and requestBound:false.`,
      failClosed: "if the chain cannot be read, /preflight returns 503 and issues no receipt; an executor should refuse to sign without a verifiable PASS or an explicitly acknowledged CAUTION",
      receiptSigning: RECEIPT_SECRET_SOURCE === "env"
        ? "hmac-sha256 with PREFLIGHT_SECRET"
        : "hmac-sha256 with an ephemeral per-process secret; set PREFLIGHT_SECRET for multi-instance verification",
      verify: "POST /preflight/verify; supply intent and request, then require intentBound and requestBound",
      mcpTool: "preflight_gate",
      doesNotCheck: [
        "recipient reputation",
        "sanctions screening",
        "contract audits",
        "balance-delta simulation",
        "MEV/sandwich protection",
        "payment signature / signed payload",
        "gas price/limit chosen by the signer",
        "raw signed-transaction binding",
        "facilitator settlement",
        "counterparty identity / tool metadata",
        "prompt injection / hidden Unicode in tool output",
      ],
      note: "A PASS is not a guarantee or a counterparty audit. It means the listed checks passed, at `block` when the answer names one; `notChecked` lists what was not examined, including tool metadata and response content.",
    },
    mcp: {
      package: "verify402-mcp",
      version: RELEASE_VERSION,
      license: "Apache-2.0",
      transport: "stdio",
      install: `${PUBLIC_BASE_URL}/mcp`,
      freeTool: "preflight_gate",
      paidTools: ["verify_arbitrage", "check_token_safety", "get_best_route", "verify_quote_fairness", "get_trade_depth", "get_assurance", "watch_contract", "preflight_gate_paid"],
      freeOnlyWithoutWallet: false,
      note: "All eleven tools are listed for every install. The three free tools work with no wallet; the eight paid tools refuse with a clear error unless EVM_PRIVATE_KEY is configured. The bridge caps each payment at MAX_PAYMENT_USD and only pays an allowlisted network, payee and resource. It signs x402 payments only, never a trade.",
    },
    recovery: {
      header: "x-idempotency-key",
      behavior: "Send this header on the FIRST call of an operation. If the response is lost after settlement, retrying with the same header returns the SAME verdict within the TTL without requiring payment again. Records are promoted to replayable ONLY after your settlement is confirmed by the facilitator: a failed or pending settlement leaves no free replay (fail-closed).",
      keyStrength: "Use crypto.randomUUID() or at least 32 URL-safe characters (A-Z, a-z, 0-9, _, -) with at least 16 distinct characters. Weak keys return 400 weak_idempotency_key. Omitting the header keeps normal pay-per-call behavior.",
      ttlMinutes: IDEMPOTENCY_TTL_MS / 60000,
      maxReplays: IDEMPOTENCY_MAX_REPLAYS,
      maxReplaysNote: "the cap is per operation, bound to the caller's key",
      identity: "The original idempotency key is the only replay credential. The service does NOT derive a payer identity from x-payment, payment-signature, or authorization.from. The settled record stores the facilitator-confirmed payer as verified_payer for audit only.",
      noCompanionAlias: "There is no content-hash companion alias. A public content hash would turn a known body into a free read, and a token returned only in the original response cannot help a lost-response retry. The caller's secret key is the only credential that survives.",
      requestBinding: "The key is bound to the canonical request body; reusing it for a different operation returns 409 recovery_conflict before payment.",
      replay: "a replayed answer names the payment that bought it in recovery.settlement { transaction, network }",
      afterWindow: "for 6 hours after the replay window or the replays run out, the 402 says the call was already paid (alreadyPaid: reason, transaction, paidAt, previousResponseHash; also in PAYMENT-REQUIRED at extensions.recovery.alreadyPaid) before anything is signed; paying again re-measures and the response carries recovery.remeasured + previousResponseHash. A payment already used for another call gets the same notice, without that call's key or answer hash",
      delegatedSpend: "the caps here are client-side for the signer that constructs the payment; spend through wallets delegated to OTHER agents is outside this contract and governed by the delegating owner's own controls",
      warn: "The key is the caller's secret: whoever presents it can replay the verdict for free until the TTL/replay cap. Do not log it publicly. A leaked key cannot be revoked; use a new key for the next operation.",
      doesNotGuarantee: recoveryDoesNotGuarantee(),
      // Control 11: `stuck` must be counted and surfaced, never silently aged
      // out. These are process-local counters, same scope as the records.
      observability: recoveryObservability(),
    },
    evidence_bundle: {
      spec: "verify402/evidence-bundle@1",
      included: "evidence_bundle: { requestHash, responseHash, pinnedBlock, mode, createdAt, payment.in }",
      requestHash: "sha256 of the canonical JSON { route, body } (keys sorted recursively, no whitespace)",
      responseHash: "sha256 of the canonical JSON of the response body excluding evidence_bundle, recovery, cache, elapsedMs, operationId, and signature",
      verifier: "use src/recovery.mjs canonicalStable() as reference, or key-sort and stringify with no whitespace, then sha256",
    },
    honesty: [
      "No profit is promised. The measured answer for mainstream pairs is usually no_edge.",
      "If a response says edge, verify before acting; the service reports what it measured, not what it guarantees.",
      "Safety verdicts use a quote-based sellability check (quotes, not transfer execution). Transfer tax, blacklist, pause, and max-tx restrictions are listed in notChecked.",
      "A preflight PASS is not a guarantee: it means the listed checks passed at that block; `notChecked` names what was not examined.",
      "Payment preflight PASS can be structural_only: with no payer from address or no proof, it validates the request shape and says so.",
      "Not financial advice.",
    ],
  });
});

// ------------------------------------------------------------ paid routes ---
// Cache by (route, params, block): a measurement is deterministic given a
// block, so a second agent asking the same question in the same block gets
// the same answer for one RPC call instead of fifteen.
const cache = new Map();
const cachePut = (key, value) => {
  if (cache.size > 500) cache.delete(cache.keys().next().value);
  cache.set(key, value);
};

// The free gate's paid twin: same engine and receipt, no daily limit. Any
// response >= 400 cancels the settlement, so only a verdict is charged.
app.post("/preflight/paid", preflightConcurrency, async (req, res) => {
  const started = Date.now();
  try {
    const result = await preflight(req.body || {});
    recordPreflight({ req, result, status: 200, ms: Date.now() - started });
    return emitPaid(req, res, { ...result, elapsedMs: Date.now() - started });
  } catch (e) {
    const status = e instanceof PreflightError ? e.status : 503;
    const code = e instanceof PreflightError ? e.code : "preflight_unavailable";
    recordPreflight({ req, result: null, status, ms: Date.now() - started, code });
    if (status < 500) return paidFail(req, res, status, code, e.message);
    return paidFail(req, res, 503, "preflight_unavailable", "the chain could not be read, so no receipt was issued; the gate must fail closed", { log: e });
  }
});

if (PAYMENT_STATUS_PRICE) app.post("/payment/status", async (req, res) => {
  const started = Date.now();
  let payment;
  try {
    payment = paymentToCheck(req.body || {}, RAIL);
  } catch (e) {
    if (e instanceof PaymentStatusError) return badRequest(req, res, e.code, e.message);
    throw e;
  }
  try {
    return emitPaid(req, res, { ...describePayment(payment, await readPayment(payment)), elapsedMs: Date.now() - started });
  } catch (e) {
    return paidFail(req, res, 503, "payment_unproven",
      "the payment chain could not prove what happened to this payment, so there is no answer and no charge. Do not pay again yet; try this check again in a minute",
      { log: e });
  }
});

app.post("/verify", async (req, res) => {
  const started = Date.now();
  try {
    const body = req.body || {};
    const chainId = requireChainId(body);
    const base = String(body.base ?? "USDC").toUpperCase();
    const target = String(body.target ?? "").toUpperCase();

    if (!target) return badRequest(req, res, "missing_target", 'target is required, e.g. {"target":"WETH"}');
    const c = CHAINS[chainId];
    const baseTok = c.tokens[base];
    const targetTok = c.tokens[target];
    if (!baseTok) return badRequest(req, res, "unknown_base", `unknown base ${base}`, { known: Object.keys(c.tokens) });
    if (!targetTok) return badRequest(req, res, "unknown_target", `unknown target ${target}`, { known: Object.keys(c.tokens) });

    const maxWhole = Number.MAX_SAFE_INTEGER / 10 ** baseTok.decimals;
    const size = numberField(body.size, "size", {
      min: 0, max: maxWhole, exclusiveMin: true, fallback: DEFAULT_SIZE,
    });
    const minNet = numberField(body.minNet, "minNet", {
      min: 0, max: maxWhole, fallback: 0,
    });
    const raw = BigInt(Math.round(size * 10 ** baseTok.decimals));
    if (raw <= 0n) return badRequest(req, res, "invalid_size", "size rounds to zero raw units; use a larger amount");
    const minNetRaw = BigInt(Math.round(minNet * 10 ** baseTok.decimals));

    let blockNumber;
    try {
      blockNumber = await clientFor(chainId).getBlockNumber();
    } catch (e) {
      return paidCatch(req, res, e);
    }
    const key = `${chainId}:${base}:${target}:${size}:${minNet}:${blockNumber}`;

    if (cache.has(key)) {
      return emitPaid(req, res, { ...cache.get(key), cache: { hit: true, pinnedBlock: Number(blockNumber) }, elapsedMs: Date.now() - started });
    }

    const result = await measureRoundTrip(chainId, {
      baseSymbol: base,
      targetSymbol: target,
      size: raw,
      minNet: minNetRaw,
      blockNumber,
    });

    // transport/decode: 503, no charge, no cached verdict, no settlement record.
    if (hardFailureResponse(req, res, result)) return;

    cachePut(key, result);
    emitPaid(req, res, {
      ...result,
      cache: { hit: false, pinnedBlock: Number(blockNumber) },
      elapsedMs: Date.now() - started,
    });
  } catch (e) {
    return paidCatch(req, res, e);
  }
});

// The pre-trade gate: the call an agent makes before every swap. Accepts any
// ERC-20 address, not just registry symbols, because the long tail is exactly
// where the danger lives.
app.post("/safety", async (req, res) => {
  const started = Date.now();
  try {
    const body = req.body || {};
    // Solana tokens: {"network":"solana","tokenAddress":"<mint>"}. The mint's
    // own controls are read; there is no Solana swap quote yet (notChecked).
    if (String(body.network ?? "").toLowerCase() === "solana") {
      const mint = String(body.tokenAddress ?? body.mint ?? "").trim();
      if (!mint) return badRequest(req, res, "missing_tokenAddress", 'tokenAddress (the token mint) is required, e.g. {"network":"solana","tokenAddress":"DezXAZ8z7PnrnRJjz3wXBoRgixCa6xjnB7YaB1pPB263"}');
      const result = await solanaTokenSafety({ mint });
      if (hardFailureResponse(req, res, result)) return;
      if (result?.ok === false) return badRequest(req, res, "bad_request", result.error || "invalid Solana mint");
      return emitPaid(req, res, { ...result, elapsedMs: Date.now() - started });
    }
    const chainId = requireChainId(body);
    const tokenAddress = String(body.tokenAddress ?? "").trim();
    const baseSymbol = String(body.baseSymbol ?? "USDC").toUpperCase();

    if (!tokenAddress) {
      return badRequest(req, res, "missing_tokenAddress", 'tokenAddress is required, e.g. {"tokenAddress":"0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE"}');
    }
    const c = CHAINS[chainId];
    const baseTok = c.tokens[baseSymbol];
    if (!baseTok) return badRequest(req, res, "unknown_base", `unknown base ${baseSymbol}`, { known: Object.keys(c.tokens) });
    const maxWhole = Number.MAX_SAFE_INTEGER / 10 ** baseTok.decimals;
    const intendedUsd = numberField(body.intendedUsd, "intendedUsd", {
      min: 0, max: maxWhole, exclusiveMin: true, fallback: 500,
    });
    const offeredPriceUsd = body.offeredPriceUsd != null
      ? numberField(body.offeredPriceUsd, "offeredPriceUsd", { min: 0, max: maxWhole })
      : null;

    // Same (route, params, block) cache key: two agents asking about the same
    // token in the same block share one set of probes.
    let blockNumber;
    try {
      blockNumber = await clientFor(chainId).getBlockNumber();
    } catch (e) {
      return paidCatch(req, res, e);
    }
    const key = `safety:${chainId}:${tokenAddress.toLowerCase()}:${intendedUsd}:${offeredPriceUsd ?? ""}:${blockNumber}`;

    if (cache.has(key)) {
      return emitPaid(req, res, {
        ...cache.get(key),
        cache: { hit: true, pinnedBlock: Number(blockNumber) },
        elapsedMs: Date.now() - started,
      });
    }

    const result = await preTradeCheck(chainId, {
      tokenAddress,
      intendedUsd,
      offeredPriceUsd,
      baseSymbol,
      blockNumber,
    });

    if (hardFailureResponse(req, res, result)) return;
    if (result?.ok === false && result.kind === "bad_request") {
      return badRequest(req, res, "bad_request", result.error || "invalid token or parameters");
    }

    cachePut(key, result);
    emitPaid(req, res, {
      ...result,
      cache: { hit: false, pinnedBlock: Number(blockNumber) },
      elapsedMs: Date.now() - started,
    });
  } catch (e) {
    return paidCatch(req, res, e);
  }
});

// One venue in a route book. A multi-leg venue also names the pool used on each leg.
function routeBookEntry(q) {
  return { venue: q.venue, kind: q.kind, amountOut: String(q.amountOut), ...(Array.isArray(q.legs) ? { legs: q.legs } : {}) };
}

// The split estimate for a large order, or null (also null from an engine that does not send one).
function routeSplit(split) {
  if (!split || split.amountOut == null) return null;
  return {
    amountOut: String(split.amountOut),
    gainBps: split.gainBps,
    legs: (split.legs ?? []).map((l) => ({ venue: l.venue, sharePct: l.sharePct, amountIn: String(l.amountIn), amountOut: String(l.amountOut) })),
    method: split.method,
    caveat: split.caveat,
  };
}

// Route book + fairness audit: the two calls that bracket every swap.
app.post("/route", async (req, res) => {
  const started = Date.now();
  try {
    const body = req.body || {};
    const chainId = requireChainId(body);
    let addrIn; let addrOut; let amountIn;
    try {
      addrIn = resolveToken(chainId, String(body.tokenIn ?? "").trim()).address;
    } catch {
      addrIn = String(body.tokenIn ?? "").trim();
    }
    try {
      addrOut = resolveToken(chainId, String(body.tokenOut ?? "").trim()).address;
    } catch {
      addrOut = String(body.tokenOut ?? "").trim();
    }
    if (!/^0x[0-9a-fA-F]{40}$/.test(addrIn) || !/^0x[0-9a-fA-F]{40}$/.test(addrOut)) {
      return badRequest(req, res, "invalid_token", "tokenIn/tokenOut must be a known symbol or a 0x address");
    }
    if (addrIn.toLowerCase() === addrOut.toLowerCase()) {
      return badRequest(req, res, "same_token", "tokenIn and tokenOut must differ");
    }
    try {
      amountIn = parseRawPositive(body.amountIn, "amountIn");
    } catch (e) {
      return badRequest(req, res, "invalid_amountIn", e.message);
    }

    const client = clientFor(chainId);
    let blockNumber;
    try {
      blockNumber = await client.getBlockNumber();
    } catch (e) {
      return paidCatch(req, res, e);
    }
    const key = `route:${chainId}:${addrIn.toLowerCase()}:${addrOut.toLowerCase()}:${amountIn.toString()}:${blockNumber}`;
    if (cache.has(key)) {
      return emitPaid(req, res, { ...cache.get(key), cache: { hit: true, pinnedBlock: Number(blockNumber) }, elapsedMs: Date.now() - started });
    }

    const book = await bestRouteBook(client, chainId, { tokenIn: addrIn, tokenOut: addrOut, amountIn, blockNumber });
    if (book.hard_failure) {
      return hardFailureResponse(req, res, { ok: false, kind: book.hard_failure.kind, _detail: book.hard_failure.detail });
    }

    const best = book.quoted[0] ?? null;
    const quoteStatus = best ? (book.unavailable.length ? "partial" : "ok") : "no_pool";
    const result = {
      ok: Boolean(best),
      quote_status: quoteStatus,
      unavailable_reason: quoteStatus === "no_pool" ? "no_pool" : quoteStatus === "partial" ? "some_venues_no_pool" : null,
      chainId,
      chainName: CHAINS[chainId].name,
      blockNumber: Number(blockNumber),
      amountIn: amountIn.toString(),
      best: best ? { venue: best.venue, kind: best.kind, amountOut: best.amountOut.toString() } : null,
      book: book.quoted.map(routeBookEntry),
      split: routeSplit(book.split),
      priceImpactPct: book.impactPct ?? null,
      // Backward-compatible names plus typed reasons.
      unavailable: book.unavailable.map((u) => u.venue),
      unavailable_reasons: book.unavailable,
      note: best ? null : "no configured venue quoted this pair at this size",
    };
    cachePut(key, result);
    emitPaid(req, res, { ...result, cache: { hit: false, pinnedBlock: Number(blockNumber) }, elapsedMs: Date.now() - started });
  } catch (e) {
    return paidCatch(req, res, e);
  }
});

app.post("/quotecheck", async (req, res) => {
  const started = Date.now();
  try {
    const body = req.body || {};
    const chainId = requireChainId(body);
    const required = ["tokenIn", "tokenOut", "amountIn", "quotedOut"];
    const missing = required.filter((k) => body[k] === undefined || body[k] === null || body[k] === "");
    if (missing.length) {
      return badRequest(req, res, "missing_fields", `missing fields: ${missing.join(", ")}`);
    }
    let amountIn;
    let quotedOut;
    try {
      amountIn = parseRawPositive(body.amountIn, "amountIn");
    } catch (e) {
      return badRequest(req, res, "invalid_amountIn", e.message);
    }
    try {
      quotedOut = parseRawPositive(body.quotedOut, "quotedOut");
    } catch (e) {
      return badRequest(req, res, "invalid_quotedOut", e.message);
    }

    // Cache by offered number: two agents auditing the same offer in the same
    // block share one book.
    let blockNumber;
    try {
      blockNumber = await clientFor(chainId).getBlockNumber();
    } catch (e) {
      return paidCatch(req, res, e);
    }
    const key = `qc:${chainId}:${String(body.tokenIn).toLowerCase()}:${String(body.tokenOut).toLowerCase()}:${amountIn.toString()}:${quotedOut.toString()}:${blockNumber}`;
    if (cache.has(key)) {
      return emitPaid(req, res, { ...cache.get(key), cache: { hit: true, pinnedBlock: Number(blockNumber) }, elapsedMs: Date.now() - started });
    }

    const result = await fairQuoteCheck(chainId, {
      tokenIn: body.tokenIn,
      tokenOut: body.tokenOut,
      amountIn: amountIn.toString(),
      quotedOut: quotedOut.toString(),
      venueClaimed: body.venueClaimed ?? null,
      chainIn: body.chainIn ?? null,
      blockNumber,
    });

    if (hardFailureResponse(req, res, result)) return;
    if (result?.ok === false && result.kind === "bad_request") {
      return badRequest(req, res, "bad_request", result.error || "invalid token or parameters");
    }

    cachePut(key, result);
    emitPaid(req, res, { ...result, cache: { hit: false, pinnedBlock: Number(blockNumber) }, elapsedMs: Date.now() - started });
  } catch (e) {
    return paidCatch(req, res, e);
  }
});

// Position sizing: the ladder scan.
app.post("/depth", async (req, res) => {
  const started = Date.now();
  try {
    const body = req.body || {};
    const chainId = requireChainId(body);
    const token = String(body.tokenAddress ?? "").trim();
    if (!token) return badRequest(req, res, "missing_tokenAddress", 'tokenAddress is required, e.g. {"tokenAddress":"WETH"}');
    const baseSymbol = String(body.baseSymbol ?? "USDC").toUpperCase();
    const maxRoundTripBps = percentToBps(body.maxRoundTripPct ?? 1.0, "maxRoundTripPct", { max: 100 });
    let sizesUsd = null;
    if (body.sizesUsd != null) {
      if (!Array.isArray(body.sizesUsd) || !body.sizesUsd.length || body.sizesUsd.length > 20) {
        return badRequest(req, res, "invalid_sizesUsd", "sizesUsd must be a non-empty array of at most 20 positive numbers, each <= 1,000,000 USD");
      }
      try {
        sizesUsd = body.sizesUsd.map((value) => numberField(value, "sizesUsd", {
          min: 0, max: 1_000_000, exclusiveMin: true,
        }));
      } catch (e) {
        if (e instanceof HttpError && e.status === 400) {
          return badRequest(req, res, "invalid_sizesUsd", "sizesUsd must contain only positive JSON numbers, each <= 1,000,000 USD");
        }
        throw e;
      }
    }

    let blockNumber;
    try {
      blockNumber = await clientFor(chainId).getBlockNumber();
    } catch (e) {
      return paidCatch(req, res, e);
    }
    const key = `depth:${chainId}:${token.toLowerCase()}:${baseSymbol}:${JSON.stringify(sizesUsd)}:${maxRoundTripBps}:${blockNumber}`;
    if (cache.has(key)) {
      return emitPaid(req, res, { ...cache.get(key), cache: { hit: true, pinnedBlock: Number(blockNumber) }, elapsedMs: Date.now() - started });
    }

    const result = await depthProfile(chainId, {
      tokenAddress: token,
      baseSymbol,
      sizesUsd,
      maxRoundTripBps,
      blockNumber,
    });
    if (hardFailureResponse(req, res, result)) return;
    if (result?.ok === false && result.kind === "bad_request") {
      return badRequest(req, res, "bad_request", result.error || "invalid token or parameters");
    }

    cachePut(key, result);
    emitPaid(req, res, {
      ...result,
      cache: { hit: false, pinnedBlock: Number(blockNumber) },
      elapsedMs: Date.now() - started,
    });
  } catch (e) {
    return paidCatch(req, res, e);
  }
});

// Errors raised before a route runs — a malformed JSON body, a body over the
// 64KB cap — used to fall through to Express's default handler, which answers
// an HTML page with a stack trace and the server's file paths. Every endpoint
// here speaks JSON, so those failures answer in the same envelope as the rest:
// a stable code plus the request id, and nothing about the process.
app.post("/watch", async (req, res) => {
  try {
    const { chainId, address, webhook, label } = await watchRequestProblem(req.body || {});
    let snapshot;
    try {
      snapshot = await readSnapshot(clientFor(chainId), address);
    } catch (e) {
      return paidCatch(req, res, e);
    }
    if (!snapshot.ok) {
      return badRequest(req, res, "not_a_contract", "there is no contract code at this address on this chain; nothing to watch");
    }
    // Pending until the payment settles (the onAfterSettle hook switches it
    // on), so a payment that fails at the last step never buys a watch. In
    // local bypass mode there is no settlement, so it starts active.
    const w = watchStore.add({ chainId, address, webhook, label, snapshot, pending: !BYPASS_PAYMENT });
    const view = publicWatch({ ...w, pending: false }, []);
    return emitPaid(req, res, {
      ok: true,
      ...view,
      statusUrl: `${PUBLIC_BASE_URL}/watch/${w.id}`,
      blockNumber: snapshot.blockNumber,
      delivery: "On any change, one POST to webhookUrl with a JSON event of type contract_changed, signed like every paid answer (verify with /.well-known/verify402-signing-key). One retry on failure.",
    });
  } catch (e) {
    return paidCatch(req, res, e);
  }
});

// Free status of one watch. The id is an unguessable capability; the webhook
// URL itself is never shown.
app.get("/watch/:id", (req, res) => {
  const id = String(req.params.id || "");
  const w = /^w_[0-9a-f]{32}$/.test(id) ? watchStore.get(id) : null;
  if (!w) return res.status(404).json({ ok: false, error: "watch_not_found" });
  res.set("Cache-Control", "no-store");
  return res.json({ ok: true, ...publicWatch(w, watchStore.events(id)) });
});

// Emergency stop. GET is public so agents and wallets can read it; changes
// need the operator key or the contract owner's key.
function advisoryCaller(req) {
  const header = String(req.get("authorization") || "");
  return advisoryKeys.authorize(header.startsWith("Bearer ") ? header.slice(7) : "");
}

function advisoryTarget(body) {
  const chainId = body?.chainId;
  if (typeof chainId !== "number" || !Number.isInteger(chainId) || !gateChain(chainId)) {
    throw new AdvisoryError(400, "invalid_chain", `chainId must be one of the gate's chains: ${gateChainIds().join(", ")}`);
  }
  const address = normalizeAdvisoryAddress(body?.address);
  if (!address) throw new AdvisoryError(400, "invalid_address", "address must be a 0x contract address");
  return { chainId, address };
}

function advisoryWrite(action) {
  return (req, res) => {
    res.set("Cache-Control", "no-store");
    const who = advisoryCaller(req);
    if (!who) return res.status(401).json({ ok: false, error: "unauthorized", message: "an advisory key is required (Authorization: Bearer <key>)" });
    try {
      const { chainId, address } = advisoryTarget(req.body || {});
      if (!mayAct(who, chainId, address)) {
        return res.status(403).json({ ok: false, error: "not_your_contract", message: "this key can only flag or lift the contracts registered for it" });
      }
      if (action === "flag") {
        const advisory = advisoryStore.flag({ chainId, address, reason: req.body?.reason, source: sourceLabel(who) });
        logInfo(`advisories: ${address} on ${chainId} flagged by ${who.name}`);
        return res.status(201).json({ ok: true, spec: ADVISORY_SPEC, advisory });
      }
      const lifted = advisoryStore.lift({ chainId, address, source: sourceLabel(who) });
      if (lifted) logInfo(`advisories: ${address} on ${chainId} lifted by ${who.name}`);
      return res.json({ ok: true, spec: ADVISORY_SPEC, lifted });
    } catch (e) {
      if (e instanceof AdvisoryError) return res.status(e.status).json({ ok: false, error: e.code, message: e.message });
      logError("[advisories] write failed", e);
      return res.status(503).json({ ok: false, error: "advisory_unavailable", message: "the advisory could not be saved; try again" });
    }
  };
}

app.get("/advisories", (req, res) => {
  res.set("Cache-Control", "no-store");
  return res.json({
    ok: true,
    spec: ADVISORY_SPEC,
    about: "Contracts flagged unsafe right now by their owner or by verify402. While a contract is listed as active, POST /preflight answers BLOCK (contract_flagged_unsafe) for any transaction that calls it, approves it, or sends funds to it.",
    ...advisoryStore.list(),
  });
});
app.post("/advisories", advisoryRateLimit, advisoryWrite("flag"));
app.post("/advisories/lift", advisoryRateLimit, advisoryWrite("lift"));

app.post("/assure", async (req, res) => {
  const started = Date.now();
  try {
    const body = req.body || {};
    const chainId = requireChainId(body);

    // Price-worthiness gate (also mounted before the paywall, below): never
    // charge $0.10 for a bundle that costs less bought separately. Kept here as
    // defence in depth so a future mount change cannot reopen the overcharge.
    const priceProblem = assurePriceProblem(body);
    if (priceProblem) {
      return badRequest(req, res, priceProblem.code, priceProblem.message, priceProblem.extra);
    }

    const client = clientFor(chainId);
    const sections = {};
    const checked = [];
    const notChecked = new Set();

    let blockNumber;
    try {
      blockNumber = await client.getBlockNumber();
    } catch (e) {
      return paidCatch(req, res, e);
    }

    const safetyInput = body.safety && typeof body.safety === "object" ? body.safety : null;
    if (safetyInput?.tokenAddress) {
      const tokenAddress = String(safetyInput.tokenAddress).trim();
      const baseSymbol = String(safetyInput.baseSymbol ?? "USDC").toUpperCase();
      const c = CHAINS[chainId];
      const baseTok = c.tokens[baseSymbol];
      if (!baseTok) return badRequest(req, res, "unknown_base", `unknown base ${baseSymbol}`, { known: Object.keys(c.tokens) });
      const maxWhole = Number.MAX_SAFE_INTEGER / 10 ** baseTok.decimals;
      const intendedUsd = numberField(safetyInput.intendedUsd ?? 500, "safety.intendedUsd", {
        min: 0, max: maxWhole, exclusiveMin: true, fallback: 500,
      });
      const offeredPriceUsd = safetyInput.offeredPriceUsd != null
        ? numberField(safetyInput.offeredPriceUsd, "safety.offeredPriceUsd", { min: 0, max: maxWhole })
        : null;

      const result = await preTradeCheck(chainId, {
        tokenAddress,
        intendedUsd,
        offeredPriceUsd,
        baseSymbol,
        blockNumber,
      });
      if (hardFailureResponse(req, res, result)) return;
      if (result?.ok === false && result.kind === "bad_request") {
        return badRequest(req, res, "bad_request", result.error || "invalid safety parameters");
      }
      sections.safety = result;
      for (const item of result.checked ?? []) checked.push(`safety:${item}`);
      for (const item of result.notChecked ?? []) notChecked.add(item);
    } else if (safetyInput) {
      // The price guard counted this section, so it must run or the request
      // must be refused (400 cancels settlement). Skipping it silently would
      // charge the bundle price for fewer checks than were priced.
      return badRequest(req, res, "missing_tokenAddress", "safety.tokenAddress is required");
    } else {
      notChecked.add("safety: not requested");
    }

    const routeInput = body.route && typeof body.route === "object" ? body.route : null;
    if (routeInput?.tokenIn != null && routeInput?.tokenOut != null && routeInput?.amountIn != null) {
      let addrIn; let addrOut; let amountIn;
      try {
        addrIn = resolveToken(chainId, String(routeInput.tokenIn).trim()).address;
      } catch {
        addrIn = String(routeInput.tokenIn).trim();
      }
      try {
        addrOut = resolveToken(chainId, String(routeInput.tokenOut).trim()).address;
      } catch {
        addrOut = String(routeInput.tokenOut).trim();
      }
      if (!/^0x[0-9a-fA-F]{40}$/.test(addrIn) || !/^0x[0-9a-fA-F]{40}$/.test(addrOut)) {
        return badRequest(req, res, "invalid_token", "route.tokenIn/tokenOut must be a known symbol or a 0x address");
      }
      if (addrIn.toLowerCase() === addrOut.toLowerCase()) {
        return badRequest(req, res, "same_token", "route.tokenIn and route.tokenOut must differ");
      }
      try {
        amountIn = parseRawPositive(routeInput.amountIn, "route.amountIn");
      } catch (e) {
        return badRequest(req, res, "invalid_amountIn", e.message);
      }

      const book = await bestRouteBook(client, chainId, { tokenIn: addrIn, tokenOut: addrOut, amountIn, blockNumber });
      if (book.hard_failure) {
        return hardFailureResponse(req, res, { ok: false, kind: book.hard_failure.kind, _detail: book.hard_failure.detail });
      }
      const best = book.quoted[0] ?? null;
      const quoteStatus = best ? (book.unavailable.length ? "partial" : "ok") : "no_pool";
      const result = {
        ok: Boolean(best),
        quote_status: quoteStatus,
        unavailable_reason: quoteStatus === "no_pool" ? "no_pool" : quoteStatus === "partial" ? "some_venues_no_pool" : null,
        chainId,
        chainName: CHAINS[chainId].name,
        blockNumber: Number(blockNumber),
        amountIn: amountIn.toString(),
        best: best ? { venue: best.venue, kind: best.kind, amountOut: best.amountOut.toString() } : null,
        book: book.quoted.map(routeBookEntry),
        split: routeSplit(book.split),
        priceImpactPct: book.impactPct ?? null,
        unavailable: book.unavailable.map((u) => u.venue),
        unavailable_reasons: book.unavailable,
        note: best ? null : "no configured venue quoted this pair at this size",
      };
      sections.route = result;
      checked.push("route:book");
      notChecked.add("route: venues not configured on this chain");
    } else if (routeInput) {
      return badRequest(req, res, "missing_route_fields", "route requires tokenIn, tokenOut, and amountIn");
    } else {
      notChecked.add("route: not requested");
    }

    const quoteInput = body.quotecheck && typeof body.quotecheck === "object" ? body.quotecheck : null;
    if (quoteInput?.tokenIn != null && quoteInput?.tokenOut != null && quoteInput?.amountIn != null && quoteInput?.quotedOut != null) {
      let amountIn; let quotedOut;
      try {
        amountIn = parseRawPositive(quoteInput.amountIn, "quotecheck.amountIn");
      } catch (e) {
        return badRequest(req, res, "invalid_amountIn", e.message);
      }
      try {
        quotedOut = parseRawPositive(quoteInput.quotedOut, "quotecheck.quotedOut");
      } catch (e) {
        return badRequest(req, res, "invalid_quotedOut", e.message);
      }
      const result = await fairQuoteCheck(chainId, {
        tokenIn: quoteInput.tokenIn,
        tokenOut: quoteInput.tokenOut,
        amountIn: amountIn.toString(),
        quotedOut: quotedOut.toString(),
        venueClaimed: quoteInput.venueClaimed ?? null,
        chainIn: quoteInput.chainIn ?? null,
        blockNumber,
      });
      if (hardFailureResponse(req, res, result)) return;
      if (result?.ok === false && result.kind === "bad_request") {
        return badRequest(req, res, "bad_request", result.error || "invalid quotecheck parameters");
      }
      sections.quotecheck = result;
      checked.push("quotecheck:fairness");
      notChecked.add("quotecheck: off-chain promises and seller terms");
    } else if (quoteInput) {
      return badRequest(req, res, "missing_quotecheck_fields", "quotecheck requires tokenIn, tokenOut, amountIn, and quotedOut");
    } else {
      notChecked.add("quotecheck: not requested");
    }

    const depthInput = body.depth && typeof body.depth === "object" ? body.depth : null;
    if (depthInput?.tokenAddress) {
      const token = String(depthInput.tokenAddress).trim();
      const baseSymbol = String(depthInput.baseSymbol ?? "USDC").toUpperCase();
      const c = CHAINS[chainId];
      const baseTok = c.tokens[baseSymbol];
      if (!baseTok) return badRequest(req, res, "unknown_base", `unknown base ${baseSymbol}`, { known: Object.keys(c.tokens) });
      let sizesUsd = null;
      if (depthInput.sizesUsd != null) {
        if (!Array.isArray(depthInput.sizesUsd) || !depthInput.sizesUsd.length || depthInput.sizesUsd.length > 20) {
          return badRequest(req, res, "invalid_sizesUsd", "sizesUsd must be a non-empty array of at most 20 positive numbers, each <= 1,000,000 USD");
        }
        try {
          sizesUsd = depthInput.sizesUsd.map((value) => numberField(value, "depth.sizesUsd", {
            min: 0, max: 1_000_000, exclusiveMin: true,
          }));
        } catch (e) {
          if (e instanceof HttpError && e.status === 400) {
            return badRequest(req, res, "invalid_sizesUsd", "sizesUsd must contain only positive numbers, each <= 1,000,000 USD");
          }
          throw e;
        }
      }
      const maxRoundTripBps = percentToBps(depthInput.maxRoundTripPct ?? 1.0, "depth.maxRoundTripPct", { max: 100 });
      const result = await depthProfile(chainId, {
        tokenAddress: token,
        baseSymbol,
        sizesUsd,
        maxRoundTripBps,
        blockNumber,
      });
      if (hardFailureResponse(req, res, result)) return;
      if (result?.ok === false && result.kind === "bad_request") {
        return badRequest(req, res, "bad_request", result.error || "invalid depth parameters");
      }
      sections.depth = result;
      checked.push("depth:capacity");
      notChecked.add("depth: external market context is advisory");
    } else if (depthInput) {
      return badRequest(req, res, "missing_tokenAddress", "depth.tokenAddress is required");
    } else {
      notChecked.add("depth: not requested");
    }

    if (!Object.keys(sections).length) {
      return badRequest(req, res, "no_paid_checks", "at least one of safety, route, quotecheck, or depth must be supplied");
    }

    const verdict = Object.values(sections).some((section) => section?.verdict === "AVOID" || section?.verdict === "too_good_to_be_true")
      ? "AVOID"
      : Object.values(sections).some((section) => section?.verdict === "CAUTION" || section?.verdict === "overpaying")
        ? "CAUTION"
        : "PASS";
    // Merge the route's declared honesty limits here — emitPaid merges the same
    // list — so the hash covers exactly the arrays the caller receives and
    // `assurance.evidenceHash` is recomputable from the response body.
    const honesty = paidHonesty("/assure", { checked, notChecked: [...notChecked] });
    const evidence = {
      spec: ASSURANCE_SPEC,
      chainId,
      chainName: CHAINS[chainId].name,
      blockNumber: Number(blockNumber),
      checked: honesty.checked,
      notChecked: honesty.notChecked,
      sections,
      verdict,
    };
    const evidenceHash = `sha256:${sha256Hex(canonicalStable(toJsonSafe(evidence)))}`;
    const result = {
      ok: Object.values(sections).every((section) => section?.ok !== false),
      ...evidence,
      assurance: {
        spec: ASSURANCE_SPEC,
        evidenceHash,
        recompute: ASSURANCE_RECOMPUTE,
      },
      summary: "Paid checks ran at one pinned block. Read notChecked before acting. Recompute assurance.evidenceHash from this response to prove it was not altered.",
    };

    const key = `assure:${chainId}:${JSON.stringify(body)}:${blockNumber}`;
    if (cache.has(key)) {
      return emitPaid(req, res, { ...cache.get(key), cache: { hit: true, pinnedBlock: Number(blockNumber) }, elapsedMs: Date.now() - started });
    }
    cachePut(key, result);
    emitPaid(req, res, {
      ...result,
      cache: { hit: false, pinnedBlock: Number(blockNumber) },
      elapsedMs: Date.now() - started,
    });
  } catch (e) {
    return paidCatch(req, res, e);
  }
});

// Unknown path: a browser gets the designed 404 page, while a program keeps
// the exact plain line Express produced before ("Cannot GET /path"). API
// clients see no change; the operator-only counters answered their own JSON
// 404 above, so this page can never confirm that those endpoints exist.
app.use((req, res) => {
  res.set("Cache-Control", "no-store");
  const wantsHtml = String(req.headers.accept || "").includes("text/html");
  if (!wantsHtml) {
    return res.status(404).type("text/plain").send(`Cannot ${req.method} ${req.path}`);
  }
  res.set("X-Robots-Tag", "noindex");
  res.status(404).type("text/html").send(
    withAssetFingerprint(
      withSiteHeader(renderSiteHtml(NOT_FOUND_HTML, { mode: MODE, path: req.path }), req.path),
    ),
  );
});

app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const requestId = req.requestId || randomUUID();
  const tooLarge = err?.type === "entity.too.large" || err?.status === 413 || err?.statusCode === 413;
  const badJson = err?.type === "entity.parse.failed" || (err instanceof SyntaxError && "body" in err);
  if (badJson || tooLarge) {
    const code = tooLarge ? "payload_too_large" : "invalid_json";
    res.set("Cache-Control", "no-store");
    return res.status(tooLarge ? 413 : 400).json({
      error: code,
      code,
      message: tooLarge
        ? "request body exceeds the 64KB limit"
        : "request body is not valid JSON",
      requestId,
    });
  }
  logError(`[unhandled] ${req.method} ${req.path}`, err);
  res.set("Cache-Control", "no-store");
  res.status(500).json({
    error: "internal_error",
    code: "internal_error",
    message: "the request failed; retry with the requestId if it repeats",
    requestId,
  });
});

export { app };

const IS_MAIN = Boolean(process.argv[1]) && import.meta.url === pathToFileURL(process.argv[1]).href;
if (IS_MAIN) {
  (async () => {
    // Before accepting traffic: reconcile every staged payment loaded from the
    // durable store. A payment that settled while the process was down
    // promotes here (replayable), instead of risking a second charge.
    try {
      const n = await reconcileStagedOnStartup();
      if (n > 0) logInfo(`recovery startup: reconciled ${n} staged operation(s) from the durable store`);
    } catch (e) {
      logWarn(`recovery startup reconciliation errored: ${e?.message ?? e}`);
    }
    // Warm the public board before the first visitor: the loader serves the
    // bundled snapshot immediately and refreshes from the data branch behind it.
    void loadBoard().catch(() => {});
    const server = app.listen(PORT, () => {
    const address = server.address();
    const listeningPort = address && typeof address === "object" ? address.port : PORT;
    logInfo(`\nverify402 listening on http://localhost:${listeningPort}`);
    logInfo(`  mode        : ${MODE}  (${NETWORKS.label})`);
    logInfo(`  /preflight  : free   (should I sign this payment or transaction?)`);
    logInfo(`  /verify     : ${PRICE}   (is this arbitrage real?)`);
    logInfo(`  /safety     : ${SAFETY_PRICE}   (is this token safe to buy?)`);
    logInfo(`  /route      : ${ROUTE_PRICE}   (what would the chain actually pay?)`);
    logInfo(`  /quotecheck : ${QUOTECHECK_PRICE}   (is someone else's quote honest?)`);
    logInfo(`  pay to EVM  : ${PAY_TO_EVM}`);
    logInfo(`  pay to SVM  : ${PAY_TO_SVM}`);
    logInfo(`  facilitator : ${EFFECTIVE_FACILITATOR_URL}${CDP_MISSING_KEYS ? "  (CDP requested but keys missing — refused)" : ""}`);
    logInfo(`  free        : GET / , /info , /health , /ready , /findings , /.well-known/*.json\n`);

    // Warm the free snapshot as soon as the process is up: a cold Render instance
    // should spend its boot time measuring, not making the first visitor wait.
    refreshFindings().catch((e) => logWarn("findings prewarm failed", e));
    // Keep the warm snapshot warm: without traffic, a 5-minute-old snapshot is
    // what the nav badge shows — which reads as "stale" to a visitor. Cheap:
    // the pair cache means one pass every few minutes.
    const warmer = setInterval(() => {
      refreshFindings().catch((e) => logWarn("findings warmer failed", e));
    }, 240_000);
    warmer.unref?.();

    // Contract watches: every few minutes, check the watches that are due
    // (each is re-read about once an hour). One cycle at a time.
    let watchBusy = false;
    const watchTimer = setInterval(() => {
      if (watchBusy) return;
      watchBusy = true;
      runWatchCycle({ store: watchStore, clientFor, signer })
        .then((r) => { if (r.changed) logInfo(`watch: ${r.checked} checked, ${r.changed} changed`); })
        .catch((e) => logWarn("watch cycle failed", e))
        .finally(() => { watchBusy = false; });
    }, 5 * 60_000);
    watchTimer.unref?.();

    // Contact messages the mail server did not take the first time.
    const retryContact = () => contactDesk.retry((e) => logWarn("contact: still not delivered", e.message))
      .then((n) => { if (n) logInfo(`contact: ${n} waiting message(s) delivered`); })
      .catch((e) => logWarn("contact retry failed", e));
    retryContact();
    setInterval(retryContact, 5 * 60_000).unref?.();
  });

  // Graceful shutdown: stop accepting new connections immediately, let active
  // requests finish, and force-close only when the drain deadline expires.
  let shuttingDown = false;
  function shutdown(signal) {
    if (shuttingDown) {
      logWarn(`received ${signal} while already shutting down; forcing close`);
      server.closeAllConnections?.();
      process.exit(1);
    }
    shuttingDown = true;
    logInfo(`received ${signal}; draining in-flight requests (timeout ${SHUTDOWN_TIMEOUT_MS}ms)`);
    const timer = setTimeout(() => {
      logError(`graceful shutdown timed out after ${SHUTDOWN_TIMEOUT_MS}ms; forcing close`);
      server.closeAllConnections?.();
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    timer.unref();
    server.close((err) => {
      clearTimeout(timer);
      if (err) {
        logError("graceful shutdown failed", err);
        process.exit(1);
      }
      closeRecoveryStore();
      flushSiteAnalytics();
      flushUsage();
      logInfo("graceful shutdown complete");
      process.exit(0);
    });
    // Keep-alive sockets with no active request must not hold the drain open.
    server.closeIdleConnections?.();
  }
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.once("SIGINT", () => shutdown("SIGINT"));
  })();
}
