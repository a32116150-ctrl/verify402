#!/usr/bin/env node
// verify402 MCP bridge.
//
// Makes verify402 consumable by any MCP client (Claude Desktop, OpenCode, any
// agent framework) as native tools. The free preflight gate works with no
// wallet. The paid tools use an x402 payment handshake from the wallet in
// EVM_PRIVATE_KEY and return the verdict.
//
// ARCHITECTURE (per docs.x402.org/guides/mcp-server-with-x402):
//
//   MCP client ──▶ this bridge (MCP server + x402 payer) ──▶ vex402.online
//
//   1. tool call            3. 402 + PAYMENT-REQUIRED
//   2. paid GET/POST        4. sign payment (wallet in env)
//                           5. retry with proof → verdict
//
// PAYMENT POLICY (load-bearing, do not remove): before a signature exists, the
// local x402 payer (x402-client.mjs) selects a requirement, payment-policy.mjs
// validates the whole challenge against the network allowlist, the verify402
// payee, canonical USDC, the per-payment USD cap, and a known paid resource on
// the configured server, and the tool-bound guard refuses any challenge that is
// not for the route the current tool owns. Redirects are refused. An MCP server
// that signs anything any remote 402 asks for is a blank cheque. This one is
// not. The payer is implemented here on viem; it carries no @x402 dependency,
// so installing the bridge does not pull the nested zod 3.x advisory.

import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import axios from "axios";
import { x402Client, wrapAxiosWithPayment, createExactEvmScheme } from "./x402-client.mjs";
import { privateKeyToAccount } from "viem/accounts";
import { config } from "dotenv";
import { z } from "zod";
import { installConsoleRedaction, logInfo, logError } from "./log.mjs";
import { createPurchases, paidPost } from "./paid-call.mjs";
import { openPendingStore } from "./pending-store.mjs";
import { CLIENT_HEADERS, VERSION } from "./client-id.mjs";
import { fileURLToPath } from "node:url";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { AsyncLocalStorage } from "node:async_hooks";

installConsoleRedaction();

// Only the process entry point loads the operator's `.env`. Importing this
// module (tests, tooling) must never read the wallet file.
const IS_MAIN = isMainModule();
if (IS_MAIN) config();

const EVM_PRIVATE_KEY = process.env.EVM_PRIVATE_KEY;
// Normalise once so the axios base URL, the payment policy prefix, and the
// per-tool expected resource are all the same string (no trailing slash).
const SERVER_URL = (process.env.VERIFY402_URL || "https://vex402.online")
  .trim()
  .replace(/\/+$/, "");
// CLIENT_HEADERS is a label, not an identity: it helps /usage separate MCP
// calls from generic HTTP probes without collecting keys or wallet addresses.
// Preflight is free, so it does not go through the paying client. Keeping the
// two clients separate means a misconfigured 402 on a free route can never
// turn into a signature.
const freeApi = axios.create({ baseURL: SERVER_URL, timeout: 30_000, maxRedirects: 0, headers: CLIENT_HEADERS });

// Anonymous usage telemetry, strictly opt-in (VERIFY402_TELEMETRY=1). One
// fire-and-forget line per tool call: the tool name and whether it worked.
// No arguments, no intent, no result, no wallet. A ping failure never blocks
// or changes the tool's answer, and the bridge never pings when it is off.
const TELEMETRY_ENABLED = process.env.VERIFY402_TELEMETRY === "1";

// Fire-and-forget. Exported for tests; the tool handlers call it positionally.
export function pingUsage(tool, ok, deps = {}) {
  if (!TELEMETRY_ENABLED) return false;
  const post = deps.post ?? ((body) => freeApi.post("/usage/ping", body, { timeout: 3000 }).catch(() => {}));
  try {
    const result = post({ tool, ok: Boolean(ok) });
    if (result && typeof result.then === "function") result.catch(() => {});
    return true;
  } catch {
    return false;
  }
}
// Spend guard: the payer refuses to SIGN any payment above this, before a
// signature exists. Enforced by the pre-signature guard in payment-policy.mjs
// (validatePaymentChallenge), not by request code - so it cannot be bypassed
// by a caller.
const MAX_PAYMENT_USD = Number(process.env.MAX_PAYMENT_USD || 0.25);

// Free-only installs are first-class: an agent can install the bridge and call
// the free preflight gate without handing it a private key. The paid tools are
// ALWAYS registered so listings and inspectors see the full surface; they
// require EVM_PRIVATE_KEY at call time and refuse with a clear error otherwise.

// Each paid MCP tool is bound to exactly one paid API route. This map is local,
// trusted configuration: a 402 challenge can never choose which resource a tool
// is allowed to pay for. The pre-sign guard compares the challenge's resource
// against the route of the tool that is currently running.
export const PAID_TOOL_ROUTES = Object.freeze({
  verify_arbitrage: "/verify",
  check_token_safety: "/safety",
  get_best_route: "/route",
  verify_quote_fairness: "/quotecheck",
  get_trade_depth: "/depth",
  get_assurance: "/assure",
  watch_contract: "/watch",
  preflight_gate_paid: "/preflight/paid",
});

// Carries the current tool's expected resource from the tool handler to the
// pre-sign hook. AsyncLocalStorage keeps concurrent tool calls isolated and is
// the only channel the guard trusts for the expected resource.
const paymentContext = new AsyncLocalStorage();

function paidCallContext(tool) {
  const route = PAID_TOOL_ROUTES[tool];
  if (!route) throw new Error(`unknown paid tool: ${String(tool)}`);
  return { tool, route, expectedResource: `${SERVER_URL}${route}` };
}

/**
 * Run `run` as the given paid tool. Exported so tests can drive the real
 * binding without starting the MCP transport.
 */
export function runWithPaidTool(tool, run) {
  return paymentContext.run(paidCallContext(tool), run);
}

if (process.argv.includes("--help") || process.argv.includes("-h")) {
  console.log(`verify402-mcp — MCP server for verify402

Usage:
  verify402-mcp                 start the stdio MCP server
  verify402-mcp --help          show this help
  verify402-mcp --version       print the version

Environment:
  VERIFY402_URL     verify402 base URL (default https://vex402.online)
  EVM_PRIVATE_KEY   optional; omit and the paid tools refuse with a clear error — the free tools still work
  MAX_PAYMENT_USD   cap on one x402 payment (default 0.25; enforced before signing)
  MAX_DAILY_USD     optional cap for the UTC day, persisted in a small ledger
  SPEND_LEDGER_PATH optional ledger path (default .spend-ledger.json)
  PENDING_PAYMENTS_DIR  where a payment without a clear outcome is saved, so a restart
                    continues it (default ~/.verify402/pending; "off" keeps it in memory)
  VERIFY402_NETWORKS  comma-separated EVM networks for paid calls (default eip155:8453,
                      Base mainnet = real USDC; the public testnet demo was
                      retired on 2026-11-19)
  VERIFY402_PAY_TO    EVM payee the 402 must name (default the verify402 payee)
  VERIFY402_RESOURCE_PREFIX  resource origin/prefix the 402 must match (default VERIFY402_URL)

The free tools are preflight_gate, inspect_402 and directory_402. The paid tools are verify_arbitrage, check_token_safety, get_best_route, verify_quote_fairness, get_trade_depth and
get_assurance, watch_contract and preflight_gate_paid. All eleven tools are always listed; without EVM_PRIVATE_KEY the paid tools return a clear error and the free tools still work.
The bridge signs x402 payments only; it never signs or sends a trade.
`);
  process.exit(0);
}
if (process.argv.includes("--version") || process.argv.includes("-v")) {
  console.log(VERSION);
  process.exit(0);
}

// ---------------------------------------------------------------- payment ---
export function createBridgeClientFromEnv() {
  if (!Number.isFinite(MAX_PAYMENT_USD) || MAX_PAYMENT_USD <= 0) {
    throw new Error("MAX_PAYMENT_USD must be a positive number");
  }
  const policy = createPaymentPolicyFromEnv({
    resourcePrefix: SERVER_URL,
    paidRoutes: Object.keys(DEFAULT_PRICES),
  });
  const account = privateKeyToAccount(EVM_PRIVATE_KEY);
  const client = x402Client.fromConfig({
    schemes: [], // registered below, one per allowlisted network
    spendControls: { maxAmountPerPayment: `$${MAX_PAYMENT_USD}` },
    policies: [(version, requirements) => policy.filter(version, requirements)],
  });
  for (const network of policy.allowedNetworks) {
    client.register(network, createExactEvmScheme(account));
  }
  // Full-challenge guard (version, every EVM offer, canonical asset/domain,
  // payee, amount cap, timeout, EIP-3009) plus the resource/route layer. It
  // runs after the client has selected a requirement and before the signer.
  // The expected resource is resolved per invocation from the tool handler
  // context, never from the 402 challenge.
  client.onBeforePaymentCreation(
    createPaymentGuard(policy, {
      maxAmountUsd: MAX_PAYMENT_USD,
      expectedResource: () => paymentContext.getStore()?.expectedResource,
    }),
  );
  logInfo(
    `paid policy: networks=${policy.allowedNetworks.join(",")} ` +
      `payee=${policy.allowedPayTo} resources=${policy.resourcePrefix} ` +
      `{${policy.paidRoutes.join(",")}}`,
  );
  return client;
}

export async function createBridgePaidClient(client = createBridgeClientFromEnv()) {
  if (!Number.isFinite(MAX_PAYMENT_USD) || MAX_PAYMENT_USD <= 0) {
    throw new Error("MAX_PAYMENT_USD must be a positive number");
  }
  const axiosInstance = axios.create({ baseURL: SERVER_URL, timeout: 120_000, maxRedirects: 0, headers: CLIENT_HEADERS });
  return wrapAxiosWithPayment(axiosInstance, client);
}

// ------------------------------------------------------------------ budget --
// The second, broader guard: MAX_PAYMENT_USD caps ONE payment; MAX_DAILY_USD
// (optional) caps the whole UTC day across restarts, persisted in a tiny
// ledger file. Attempted charges are counted conservatively (before payment).
import { createDailyBudget, DEFAULT_PRICES } from "./budget.mjs";
import { createPaymentGuard, createPaymentPolicyFromEnv } from "./payment-policy.mjs";
const dailyBudget = createDailyBudget({
  maxDailyUsd: process.env.MAX_DAILY_USD,
});

async function guardedPaidCall(tool, run, { resumed = false } = {}) {
  const context = paidCallContext(tool);
  // A resumed purchase was counted when it started and never signs again.
  if (resumed) logInfo(`${context.route}: continuing an earlier payment, no new one is signed`);
  else if (dailyBudget.enabled) dailyBudget.assert(context.route);
  const res = await paymentContext.run(context, run);
  if (res?.data?.recovery?.replayed) {
    // Visible to the operator without exposing the bearer key. The same flag
    // is already in the JSON returned to the MCP client.
    logInfo(`${context.route}: recovery.replayed=true (settled verdict returned without a second charge)`);
  }
  return res;
}

const purchasesByClient = new WeakMap();

// Like the wallet file, the user's folder is touched only by the real server
// process, never by an import (tests, tooling).
const PENDING_DIR = process.env.PENDING_PAYMENTS_DIR?.trim() || (IS_MAIN ? join(homedir(), ".verify402", "pending") : "off");
const pendingStore = openPendingStore({ dir: PENDING_DIR === "off" ? null : PENDING_DIR, scope: SERVER_URL });

/**
 * Run one paid MCP tool. The same tool with the same arguments continues a
 * purchase that is running or has no clear outcome (createPurchases) instead of
 * paying again.
 *
 * The route is resolved from local tool configuration
 * (PAID_TOOL_ROUTES), recorded in the async context, and used for both the HTTP
 * request and the pre-sign expected-resource check, so the 402 challenge can
 * never redirect a tool to a different paid resource.
 */
export async function runPaidTool({ tool, client, body, signal }) {
  if (!Object.hasOwn(PAID_TOOL_ROUTES, tool)) {
    throw new Error(`unknown paid tool: ${String(tool)}`);
  }
  if (!client) throw new Error(`paid client is not configured for tool ${tool}`);
  const route = PAID_TOOL_ROUTES[tool];
  if (!purchasesByClient.has(client)) purchasesByClient.set(client, createPurchases({ store: pendingStore }));
  return purchasesByClient.get(client)({
    route,
    body,
    signal,
    run: (operation, state) => guardedPaidCall(tool, () => paidPost(client, route, body, { operation }), state),
  });
}

// ------------------------------------------------------------------ tools ---
const DESCRIPTIONS = {
  preflight_gate:
    "Call this BEFORE signing any crypto transaction or x402 payment request. " +
    "Returns PASS / CAUTION / BLOCK with typed reasons, the checks that actually ran, " +
    "the checks that did not, and a short-lived receipt bound to the exact intent + block. " +
    "If sign_allowed is false, DO NOT SIGN. If requires_ack is true, surface the reasons to the " +
    "operator before signing. The receipt expires (default 90s): call again rather than reuse it. " +
    "Free for 10 checks a day per IP; after that preflight_gate_paid runs the same check for $0.01. Pass `from` (the wallet that will sign) to enable simulation and balance checks. For " +
    "kind=transaction, chainId is REQUIRED (400 missing_chain without it). For kind=sign-in, pass " +
    "signIn.message (or structured signIn fields) plus expected.host, and optionally expected.chainId " +
    "and expected.address; it checks domain, URI origin, nonce, time window, chain and address binding. " +
    "It does NOT check whether the site is legitimate, whether the nonce came from the server, replay " +
    "state, or what the login grants. For payment intents with no `from` or no proof, the response is " +
    "PASS with structural_only:true and names what was not checked. " +
    "Optional caller-supplied checks: policy.sellerPayoutWallets is a payout allowlist, not provenance; " +
    "policy.sellerPayoutManifest fetches a seller-signed manifest from a caller-pinned HTTPS origin and is the only source of payee_payout_binding; " +
    "policy.obligation checks a local settled-key ledger and cumulative spend against a grant. The gate does not persist either state. " +
    "If the transaction came with a quote from a swap API, pass it as `quote`: any difference between the decoded transaction and the quote is BLOCK. " +
    "For kind=transaction the response also carries `advice`: `explanation` (one plain sentence to show your user), `preview.effects` " +
    "(what leaves and enters the wallet, the minimum received, and the network fee when `from` is given), `fixes` (how to repair each flagged problem, " +
    "with suggested values) and `upgrades` (optional paid checks that fit this transaction). Advice never changes the verdict. " +
    "It also reports `upgradeControl`: whether the contract called (or an approval's spender) can have its code replaced, by whom " +
    "(a single key, a multisig, a timelock) and any built-in upgrade delay the contract reports. Set policy.upgradeControl to caution or block to act on a single key. " +
    "Transactions are read on 22 EVM networks; payment requests also on Solana.",
  inspect_402:
    "Read an x402 402 challenge BEFORE paying it. Pass a public endpoint URL (or the challenge you already have) " +
    "and get back the price, token, network, payee, the bound resource, and a PASS / CAUTION / BLOCK verdict " +
    "with typed reasons and a receipt. Use this when an agent is about to pay a server you do not control. " +
    "The service fetches the challenge once, read-only: it never signs, pays, or settles. " +
    "A recognized dollar stable (USDC, USDT, DAI, USDG) is named; a volatile asset gets a caution because it " +
    "cannot be priced in USD. Free.",
  directory_402:
    "List the public x402 endpoints verify402 watches, with the price, network, payee, a protocol verdict " +
    "(is the challenge well-formed?) and a sign verdict (should an agent sign it?), plus any changes " +
    "since the previous check. Use it to see what the ecosystem is asking for before wiring an agent to it. Free.",
  verify_arbitrage:
    "Ask verify402 whether a cross-venue arbitrage opportunity is REAL, right now. " +
    "Quotes come from Uniswap's canonical QuoterV2 and each DEX router at one pinned block. " +
    "The honest answer is usually 'no_edge' - that IS the product. Costs $0.05 per call.",
  check_token_safety:
    "Token safety check for AI agents before they swap: quote-based sellability, round-trip " +
    "cost, TRUST / CAUTION / AVOID. $0.02 per call, free pre-signing gate included. " +
    "Returns evidence: live contract facts, market liquidity, a USD-sized sell QUOTED through " +
    "the configured venues' own routers (direct and WETH-routed), round-trip cost at your " +
    "intended size, and phantom-price detection. It does NOT execute or simulate a transfer: " +
    "transfer tax, blacklist, pause, and max-tx restrictions are listed in notChecked, not " +
    "tested. Unconfigured venues are also named in notChecked; this is not a honeypot proof. " +
    "Solana: pass network \"solana\" and the token's mint as tokenAddress (no chainId) to read " +
    "the mint's own controls: mint and freeze authority, permanent delegate, transfer fee and who " +
    "can change it, transfer hook, non-transferable, frozen-by-default, pause. No Solana swap " +
    "quote is taken, so sellability is listed in notChecked. Every paid answer is signed (Ed25519, " +
    "key at /.well-known/verify402-signing-key).",
  get_best_route:
    "Ask verify402 what the chain would ACTUALLY pay for a swap: the full book from every " +
    "configured venue (direct, WETH-routed, and the best pool for each leg) at one pinned block, best first. " +
    "For a large order it also estimates the order split across the top venues, and shows the price impact. " +
    "Aggregators and unconfigured DEXs are not included. Costs $0.03 per call.",
  verify_quote_fairness:
    "Audit a swap quote someone else gave you (aggregator, broker, bot) BEFORE signing. " +
    "Returns fair / overpaying / too_good_to_be_true with the configured-venue book as evidence. " +
    "A large order is compared with the order split across the top venues. When the venues read are too thin " +
    "at that size, a much better quote is 'unknown' with the reason, not called invented. " +
    "Ask this before accepting ANY number you did not produce yourself. Costs $0.05 per call.",
  get_trade_depth:
    "Position sizing: measure how much of a token the chain ACTUALLY lets you trade - " +
    "entry and exit across every configured venue at a ladder of USD sizes, per-size impact and " +
    "round-trip cost, plus the largest size under your cost tolerance. Ask BEFORE choosing " +
    "a position size. Costs $0.05 per call.",
  get_assurance:
    "Run the paid checks you need at ONE pinned block and get one evidence bundle back - " +
    "safety, route, quotecheck, depth, or any combination. Cheaper than buying each separately. " +
    "Pass you only what you need: an unsupplied check is reported as notChecked, not guessed. " +
    "Costs $0.10 per call; the supplied parts total $0.12.",
  watch_contract:
    "Watch one contract for 30 days and get told when it changes. About once an hour verify402 re-reads " +
    "its code, its proxy implementation (and that code), who can upgrade it, owner() and paused(); on any change " +
    "it POSTs one signed JSON event (type contract_changed, old and new value per field) to YOUR public https " +
    "webhookUrl. Use it for a contract your agent depends on: a token, a vault, a router, a bridge. " +
    "Detection after the fact, not prevention; role grants, timelock queues and multisig changes are not watched. " +
    "Costs $0.50 per watch (30 days). The default per-payment cap is $0.25, so set MAX_PAYMENT_USD=0.50 to use it.",
  preflight_gate_paid:
    "The same pre-signing check as preflight_gate, with the same inputs, verdict and receipt, without the free daily limit. " +
    "Use it only after preflight_gate answers free_gate_daily_limit. If sign_allowed is false, DO NOT SIGN. " +
    "A request refused as invalid (400) is not charged. Costs $0.01 per call.",
};

const INSTRUCTIONS = `verify402 leads with a $0.02 token safety check for AI agents before they swap: quote-based sellability, round-trip cost, TRUST / CAUTION / AVOID. The free pre-signing gate is included; the other paid x402 checks are supporting measurements.

Free tools (no wallet needed, nothing can be charged):
- preflight_gate (10 free checks a day): call BEFORE signing ANY payment, approval, transaction, or sign-in message. It returns PASS / CAUTION / BLOCK with typed reasons. sign_allowed:false means STOP. requires_ack:true means the human must acknowledge the reasons before signing.
- For transactions, read preflight_gate's advice: show advice.explanation to the user, apply advice.fixes (they include suggested values) and call preflight_gate again on the repaired transaction.
- inspect_402: read a 402 challenge BEFORE paying it (price, token, payee, timeout).
- directory_402: list the watched public x402 endpoints and what changed.

Paid tools (each costs a small fixed USDC price via x402):
- check_token_safety ($0.02) is the lead check: quote-based sellability, round-trip cost, TRUST / CAUTION / AVOID. Free pre-signing gate included.
- Supporting checks: verify_arbitrage ($0.05), get_best_route ($0.03), verify_quote_fairness ($0.05), get_trade_depth ($0.05), get_assurance ($0.10).
- watch_contract ($0.50 for 30 days): a signed webhook when a contract's code, upgrade controller, owner or paused flag changes. Needs MAX_PAYMENT_USD >= 0.50.
- preflight_gate_paid ($0.01): the same check as preflight_gate, once the 10 free checks of the day are used.

Paid tools are always listed. Without EVM_PRIVATE_KEY they return a clear error and never move money; the free tools still work.

How to call them safely:
1. Never sign a payment, transaction, or sign-in message without preflight_gate. If it returns BLOCK, do not sign; fix the intent.
2. A PASS is not a guarantee: it means the listed checks passed at one pinned block.
3. If a paid tool answers DO NOT PAY AGAIN, wait and call the same tool with exactly the same arguments. That continues the first payment; different arguments start a new one. If it answers STOP, ask the user to check the wallet first.
4. Prices and network are enforced by the 402 challenge you receive, not by these instructions. Paid calls settle in real USDC on Base mainnet (eip155:8453); the public testnet demo was retired on 2026-11-19.
5. The paid analysis calls the chain for you; unconfigured venues and off-chain promises are not checked and are named in notChecked.`;

// One input shape for the free gate and its paid twin.
const GATE_INPUT = {
  kind: z.enum(["payment", "transaction", "sign-in"]).describe("payment = an x402 402 challenge; transaction = a chain transaction; sign-in = an EIP-4361 / CAIP-122 message"),
  chainId: z.number().optional().describe("EVM chain id for kind=transaction: 22 EVM networks, e.g. 1 Ethereum, 42161 Arbitrum, 8453 Base, 10 OP Mainnet, 56 BNB Chain, 137 Polygon, 43114 Avalanche. For payment, cross-checks the network."),
  from: z.string().optional().describe("The wallet that will sign. Strongly recommended: enables simulation and balance checks."),
  payment: z.object({
    scheme: z.string().optional().describe('x402 scheme, normally "exact"'),
    network: z.string().describe('CAIP-2 network, e.g. "eip155:8453" for Base mainnet, or "solana:..."'),
    asset: z.string().describe("Token address or mint, e.g. canonical USDC on that network"),
    amount: z.string().describe("RAW amount in the asset's smallest unit, as a string"),
    payTo: z.string().describe("Recipient address from the 402 challenge"),
    resource: z.string().optional().describe("The resource URL the payment is for"),
    idempotencyKey: z.string().max(256).optional().describe("Caller-local payment idempotency key (not the paid-route x-idempotency-key header); enables the policy.obligation replay check"),
    maxTimeoutSeconds: z.number().optional().describe("maxTimeoutSeconds from the 402 challenge"),
    extra: z.object({
      validAfter: z.number().optional(),
      validBefore: z.number().optional(),
      facilitator: z.string().optional(),
    }).optional().describe("x402 extra fields: validAfter / validBefore / facilitator"),
  }).optional().describe("Required when kind=payment"),
  signIn: z.object({
    message: z.string().optional().describe("Raw EIP-4361 / CAIP-122 message text"),
    domain: z.string().optional().describe("Domain claimed by the message (structured form)"),
    address: z.string().optional().describe("Address the message says will sign in (structured form)"),
    statement: z.string().optional().describe("Optional human-readable statement"),
    uri: z.string().optional().describe("URI whose host must match the message domain"),
    version: z.string().optional().describe("SIWX version, normally 1"),
    chainId: z.union([z.string(), z.number()]).optional().describe("Chain ID, e.g. 1 or eip155:1"),
    nonce: z.string().optional().describe("Nonce; at least 8 alphanumeric characters"),
    issuedAt: z.string().optional().describe("ISO-8601 time or unix timestamp when issued"),
    expirationTime: z.string().optional().describe("ISO-8601 time or unix timestamp when it expires"),
  }).optional().describe("Required when kind=sign-in unless top-level sign-in fields are supplied"),
  expected: z.object({
    host: z.string().optional().describe("Host that sent the request; binds the message domain"),
    chainId: z.union([z.string(), z.number()]).optional().describe("Chain ID the signer expects"),
    address: z.string().optional().describe("Address the signer expects"),
  }).optional().describe("Caller-supplied binding for kind=sign-in"),
  to: z.string().optional().describe("Transaction target (required when kind=transaction)"),
  data: z.string().optional().describe("0x calldata for the transaction"),
  value: z.string().optional().describe("Native value in wei, as a decimal string"),
  policy: z.object({
    maxAmountUsd: z.number().optional().describe("Reject payments above this USD value"),
    maxValueWei: z.string().optional().describe("Reject native value above this wei amount"),
    maxValueEth: z.number().optional().describe("Reject native value above this ETH amount"),
    maxRiskUsd: z.number().positive().optional().describe("Owner's risk limit in USD for kind=transaction: more at risk than this (what leaves the wallet, or what an approved spender could take) is BLOCK; risk that cannot be priced is CAUTION. Ask the owner before signing either"),
    allowedNetworks: z.array(z.string()).optional().describe("Allowlist of CAIP-2 networks"),
    allowedPayTo: z.array(z.string()).optional().describe("Allowlist of payment recipients"),
    allowedTo: z.array(z.string()).optional().describe("Allowlist of transaction targets"),
    allowedSpenders: z.array(z.string()).optional().describe("Allowlist of approval spenders"),
    allowedAssets: z.array(z.string()).optional().describe("Allowlist of payment assets"),
    allowedFacilitators: z.array(z.string()).optional().describe("Allowlist of x402 facilitators"),
    expectedResource: z.string().optional().describe("The exact resource URL the agent intends to pay for"),
    allowedResourceHosts: z.array(z.string()).optional().describe("Bare hostnames allowed in payment.resource; a foreign host is BLOCK"),
    sellerPayoutWallets: z.array(z.string()).optional().describe("Caller-supplied seller payout allowlist; a payTo mismatch is BLOCK. This is not provenance and never adds payee_payout_binding"),
    sellerPayoutManifest: z.object({
      url: z.string().url().describe("HTTPS URL of a seller-signed manifest outside the 402"),
      expectedSigner: z.string().optional().describe("Optional EVM address pin for the manifest signer"),
    }).optional().describe("Seller-signed payout manifest; the only source of payee_payout_binding"),
    obligation: z.object({
      settledKeys: z.array(z.string()).optional().describe("Payment idempotency keys already settled"),
      spentUsd: z.number().nonnegative().optional().describe("Already spent under the grant, in USD"),
      grantUsd: z.number().nonnegative().optional().describe("Total grant in USD; spentUsd and grantUsd must be supplied together"),
    }).optional().describe("Caller-supplied local obligation state. The public gate does not persist it"),
    forbidUnlimitedApproval: z.boolean().optional().describe("Turn an unlimited approve into a BLOCK"),
    maxTimeoutSeconds: z.number().optional().describe("Reject challenges with a longer timeout"),
  }).optional().describe("Operator policy. Omit for structural checks only."),
  ttlSeconds: z.number().optional().describe("Receipt lifetime in seconds, 15-300 (default 90)"),
  quote: z.object({
    spender: z.string().optional().describe("The contract the quote says to approve and call (must equal `to`)"),
    input: z.object({
      amount: z.string().optional().describe("RAW amount in"),
      token: z.union([z.string(), z.object({ address: z.string() }).passthrough()]).optional(),
    }).passthrough().optional(),
    output: z.object({
      amount: z.string().optional().describe("RAW quoted amount out"),
      minimumAmount: z.string().optional().describe("RAW guaranteed minimum out"),
      token: z.union([z.string(), z.object({ address: z.string() }).passthrough()]).optional(),
    }).passthrough().optional(),
    expiresAt: z.number().optional().describe("Unix seconds when the quote expires"),
  }).passthrough().optional().describe("kind=transaction: the quote the transaction was built from, passed verbatim. The gate checks the calldata matches it."),
};

function gatePayload(args) {
  return {
    kind: args.kind,
    chainId: args.chainId,
    from: args.from,
    payment: args.payment,
    signIn: args.signIn,
    expected: args.expected,
    to: args.to,
    data: args.data,
    value: args.value,
    policy: args.policy,
    ttlSeconds: args.ttlSeconds,
    quote: args.quote,
  };
}

async function main() {
  let paidApi = null;
  let paidApiPromise = null;
  async function ensurePaidApi() {
    if (!EVM_PRIVATE_KEY) {
      throw new Error(
        "paid tools require EVM_PRIVATE_KEY (a dedicated hot wallet holding a small amount of USDC). The free tools — preflight_gate, inspect_402 and directory_402 — still work without it.",
      );
    }
    if (!paidApiPromise) paidApiPromise = createBridgePaidClient();
    paidApi ??= await paidApiPromise;
    return paidApi;
  }

  // Every tool states all four MCP hints, so a host can warn before a call.
  // Paid tools are not read-only and count as destructive: a payment cannot be
  // undone, and the same call made again later is a new purchase.
  const server = new McpServer({ name: "verify402", version: VERSION }, { instructions: INSTRUCTIONS });

  server.tool(
    "preflight_gate",
    DESCRIPTIONS.preflight_gate,
    GATE_INPUT,
    { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    async (args) => {
      const payload = gatePayload(args);
      try {
        const res = await freeApi.post("/preflight", payload);
        pingUsage("preflight_gate", true);
        return { content: [{ type: "text", text: JSON.stringify(res.data, null, 2) }] };
      } catch (e) {
        pingUsage("preflight_gate", false);
        const status = e.response?.status;
        const body = e.response?.data;
        return {
          isError: true,
          content: [{
            type: "text",
            text: `preflight failed${status ? ` (${status})` : ""}: ${JSON.stringify(body ?? e.message)}. ${
              status === 503
                ? "No receipt was issued; stop and retry later."
                : body?.code === "free_gate_daily_limit"
                  ? "Do not sign yet. The free checks for today are used up: preflight_gate_paid runs the same check for $0.01."
                  : "Do not sign without a verifiable receipt."
            }`,
          }],
        };
      }
    },
  );

  server.tool(
    "inspect_402",
    DESCRIPTIONS.inspect_402,
    {
      url: z.string().optional().describe("Public http(s) endpoint that answers with an x402 402 challenge. Only public hosts are fetched; localhost and private ranges are refused."),
      method: z.enum(["GET", "POST"]).optional().describe("HTTP method for the probe (default GET). A POST sends an empty {} body."),
      challenge: z.record(z.string(), z.unknown()).optional().describe("A 402 challenge you already have. Makes no request."),
      header: z.string().optional().describe("The base64 PAYMENT-REQUIRED header value. Makes no request."),
      target: z.string().optional().describe("The URL the challenge belongs to. Binds the challenge's resource so the verdict can check it."),
    },
    { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    async (args) => {
      const payload = {
        url: args.url,
        method: args.method,
        challenge: args.challenge,
        header: args.header,
        target: args.target,
      };
      try {
        const res = await freeApi.post("/inspect", payload);
        pingUsage("inspect_402", true);
        return { content: [{ type: "text", text: JSON.stringify(res.data, null, 2) }] };
      } catch (e) {
        pingUsage("inspect_402", false);
        const status = e.response?.status;
        const body = e.response?.data;
        return {
          isError: true,
          content: [{
            type: "text",
            text: `inspect failed${status ? ` (${status})` : ""}: ${JSON.stringify(body ?? e.message)}. ` +
              "No payment was attempted and nothing was signed.",
          }],
        };
      }
    },
  );

  server.tool(
    "directory_402",
    DESCRIPTIONS.directory_402,
    {},
    { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async () => {
      try {
        const res = await freeApi.get("/directory.json");
        pingUsage("directory_402", true);
        return { content: [{ type: "text", text: JSON.stringify(res.data, null, 2) }] };
      } catch (e) {
        pingUsage("directory_402", false);
        const status = e.response?.status;
        const body = e.response?.data;
        return {
          isError: true,
          content: [{
            type: "text",
            text: `directory failed${status ? ` (${status})` : ""}: ${JSON.stringify(body ?? e.message)}.`,
          }],
        };
      }
    },
  );

  // Paid tools are always registered. Without EVM_PRIVATE_KEY they refuse at
  // call time with a clear message; the free gate works without a wallet.
  server.tool(
    "verify_arbitrage",
    DESCRIPTIONS.verify_arbitrage,
    {
      target: z.string().describe('Token to buy and sell back, e.g. "WETH"'),
      chainId: z.number().int().describe("REQUIRED. 1 Ethereum, 42161 Arbitrum, 8453 Base, 10 OP Mainnet, 56 BNB Chain, 137 Polygon, 43114 Avalanche. There is no default; omitting it returns 400 missing_chain."),
      base: z.string().optional().describe('Token to trade from, e.g. "USDC" (default USDC)'),
      size: z.number().optional().describe("Trade size in whole base units, e.g. 100000 (default 100000)"),
    },
    { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    async (args, extra) => {
      let res;
      try {
        res = await runPaidTool({
        tool: "verify_arbitrage",
        client: await ensurePaidApi(),
        signal: extra?.signal,
        body: {
          chainId: args.chainId,
          target: String(args.target ?? "WETH").toUpperCase(),
          base: String(args.base ?? "USDC").toUpperCase(),
          size: args.size ?? 100000,
        },
      });
        pingUsage("verify_arbitrage", true);
      } catch (err) {
        pingUsage("verify_arbitrage", false);
        throw err;
      }
      return { content: [{ type: "text", text: JSON.stringify(res.data, null, 2) }] };
    },
  );

  server.tool(
    "check_token_safety",
    DESCRIPTIONS.check_token_safety,
    {
      tokenAddress: z.string().describe("ERC-20 contract address, a known symbol like WETH, or (with network \"solana\") the token's Solana mint"),
      network: z.enum(["evm", "solana"]).optional().describe("\"solana\" checks a Solana token mint and needs no chainId; default EVM"),
      chainId: z.number().int().optional().describe("REQUIRED for EVM. 1 Ethereum, 42161 Arbitrum, 8453 Base, 10 OP Mainnet, 56 BNB Chain, 137 Polygon, 43114 Avalanche. There is no default; omitting it returns 400 missing_chain."),
      intendedUsd: z.number().optional().describe("Size the agent plans to buy, in USD (default 500)"),
      offeredPriceUsd: z.number().optional().describe("Optional price per token someone offered you"),
    },
    { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    async (args, extra) => {
      let res;
      try {
        res = await runPaidTool({
        tool: "check_token_safety",
        client: await ensurePaidApi(),
        signal: extra?.signal,
        body: args.network === "solana"
          ? { network: "solana", tokenAddress: String(args.tokenAddress ?? "").trim() }
          : {
              chainId: args.chainId,
              tokenAddress: String(args.tokenAddress ?? "").trim(),
              intendedUsd: args.intendedUsd ?? 500,
              offeredPriceUsd: args.offeredPriceUsd ?? null,
            },
      });
        pingUsage("check_token_safety", true);
      } catch (err) {
        pingUsage("check_token_safety", false);
        throw err;
      }
      return { content: [{ type: "text", text: JSON.stringify(res.data, null, 2) }] };
    },
  );

  server.tool(
    "get_best_route",
    DESCRIPTIONS.get_best_route,
    {
      tokenIn: z.string().describe("Token symbol (e.g. USDC) or 0x address"),
      tokenOut: z.string().describe("Token symbol (e.g. WETH) or 0x address"),
      amountIn: z.string().describe("RAW base units of tokenIn, wei-scale, as a string"),
      chainId: z.number().int().describe("REQUIRED. 1 Ethereum, 42161 Arbitrum, 8453 Base, 10 OP Mainnet, 56 BNB Chain, 137 Polygon, 43114 Avalanche. There is no default; omitting it returns 400 missing_chain."),
    },
    { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    async (args, extra) => {
      let res;
      try {
        res = await runPaidTool({
        tool: "get_best_route",
        client: await ensurePaidApi(),
        signal: extra?.signal,
        body: {
          chainId: args.chainId,
          tokenIn: args.tokenIn,
          tokenOut: args.tokenOut,
          amountIn: args.amountIn,
        },
      });
        pingUsage("get_best_route", true);
      } catch (err) {
        pingUsage("get_best_route", false);
        throw err;
      }
      return { content: [{ type: "text", text: JSON.stringify(res.data, null, 2) }] };
    },
  );

  server.tool(
    "verify_quote_fairness",
    DESCRIPTIONS.verify_quote_fairness,
    {
      tokenIn: z.string().describe("Token you are selling (symbol or 0x address)"),
      tokenOut: z.string().describe("Token you would receive (symbol or 0x address)"),
      amountIn: z.string().describe("RAW units of tokenIn, as in the offer"),
      quotedOut: z.string().describe("RAW units of tokenOut you were OFFERED"),
      venueClaimed: z.string().optional().describe("Optional: who gave you the offer"),
      chainId: z.number().int().describe("REQUIRED. 1 Ethereum, 42161 Arbitrum, 8453 Base, 10 OP Mainnet, 56 BNB Chain, 137 Polygon, 43114 Avalanche. There is no default; omitting it returns 400 missing_chain."),
    },
    { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    async (args, extra) => {
      let res;
      try {
        res = await runPaidTool({
        tool: "verify_quote_fairness",
        client: await ensurePaidApi(),
        signal: extra?.signal,
        body: {
          chainId: args.chainId,
          tokenIn: args.tokenIn,
          tokenOut: args.tokenOut,
          amountIn: args.amountIn,
          quotedOut: args.quotedOut,
          venueClaimed: args.venueClaimed ?? null,
        },
      });
        pingUsage("verify_quote_fairness", true);
      } catch (err) {
        pingUsage("verify_quote_fairness", false);
        throw err;
      }
      return { content: [{ type: "text", text: JSON.stringify(res.data, null, 2) }] };
    },
  );

  server.tool(
    "get_trade_depth",
    DESCRIPTIONS.get_trade_depth,
    {
      tokenAddress: z.string().describe("Token you plan to buy (symbol or 0x address)"),
      chainId: z.number().int().describe("REQUIRED. 1 Ethereum, 42161 Arbitrum, 8453 Base, 10 OP Mainnet, 56 BNB Chain, 137 Polygon, 43114 Avalanche. There is no default; omitting it returns 400 missing_chain."),
      baseSymbol: z.string().optional().describe("What you pay with (default USDC)"),
      sizesUsd: z.array(z.number()).optional().describe("Ladder of sizes in USD, max 6 (default 100, 1000, 10000, 100000)"),
      maxRoundTripPct: z.number().optional().describe("Your round-trip cost tolerance, default 1%"),
    },
    { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    async (args, extra) => {
      let res;
      try {
        res = await runPaidTool({
        tool: "get_trade_depth",
        client: await ensurePaidApi(),
        signal: extra?.signal,
        body: {
          chainId: args.chainId,
          tokenAddress: args.tokenAddress,
          baseSymbol: args.baseSymbol ?? "USDC",
          sizesUsd: args.sizesUsd ?? null,
          maxRoundTripPct: args.maxRoundTripPct ?? 1.0,
        },
      });
        pingUsage("get_trade_depth", true);
      } catch (err) {
        pingUsage("get_trade_depth", false);
        throw err;
      }
      return { content: [{ type: "text", text: JSON.stringify(res.data, null, 2) }] };
    },
  );

  server.tool(
    "get_assurance",
    DESCRIPTIONS.get_assurance,
    {
      chainId: z.number().int().describe("REQUIRED. 1 Ethereum, 42161 Arbitrum, 8453 Base, 10 OP Mainnet, 56 BNB Chain, 137 Polygon, 43114 Avalanche. There is no default; omitting it returns 400 missing_chain."),
      safety: z.object({
        tokenAddress: z.string().optional().describe("Token you plan to buy, symbol or 0x address"),
        intendedUsd: z.number().optional().describe("Size of intended purchase in USD (default 500)"),
        offeredPriceUsd: z.number().optional().describe("Optional price per token someone offered you"),
        baseSymbol: z.string().optional().describe("What you pay with (default USDC)"),
      }).optional().describe("Token sellability and contract facts (same work as check_token_safety)"),
      route: z.object({
        tokenIn: z.string().describe("Token you are selling (symbol or 0x address)"),
        tokenOut: z.string().describe("Token you would receive (symbol or 0x address)"),
        amountIn: z.string().describe("RAW atomic units of tokenIn, wei-scale, as a string"),
      }).optional().describe("Best execution book at one pinned block (same work as get_best_route)"),
      quotecheck: z.object({
        tokenIn: z.string().describe("Token you are selling"),
        tokenOut: z.string().describe("Token you would receive"),
        amountIn: z.string().describe("RAW atomic units of tokenIn"),
        quotedOut: z.string().describe("RAW atomic units of tokenOut you were OFFERED"),
        venueClaimed: z.string().optional().describe("Optional: who gave you the offer"),
      }).optional().describe("Fairness audit of a third-party quote (same work as verify_quote_fairness)"),
      depth: z.object({
        tokenAddress: z.string().describe("Token you plan to buy, symbol or 0x address"),
        baseSymbol: z.string().optional().describe("What you pay with (default USDC)"),
        sizesUsd: z.array(z.number()).optional().describe("Ladder of sizes in USD, max 6"),
        maxRoundTripPct: z.number().optional().describe("Your round-trip cost tolerance, default 1%"),
      }).optional().describe("Position sizing ladder (same work as get_trade_depth)"),
    },
    { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    async (args, extra) => {
      let res;
      try {
        res = await runPaidTool({
          tool: "get_assurance",
          client: await ensurePaidApi(),
        signal: extra?.signal,
          body: {
            chainId: args.chainId,
            safety: args.safety ?? null,
            route: args.route ?? null,
            quotecheck: args.quotecheck ?? null,
            depth: args.depth ?? null,
          },
        });
        pingUsage("get_assurance", true);
      } catch (err) {
        pingUsage("get_assurance", false);
        throw err;
      }
      return { content: [{ type: "text", text: JSON.stringify(res.data, null, 2) }] };
    },
  );

  server.tool(
    "watch_contract",
    DESCRIPTIONS.watch_contract,
    {
      chainId: z.number().int().describe("REQUIRED. 1 Ethereum, 42161 Arbitrum, 8453 Base, 10 OP Mainnet, 56 BNB Chain, 137 Polygon, 43114 Avalanche."),
      address: z.string().describe("The contract to watch (0x address)"),
      webhookUrl: z.string().describe("Your public https URL; change events are POSTed here, signed with the key at /.well-known/verify402-signing-key"),
      label: z.string().max(80).optional().describe("Optional name echoed back in events"),
    },
    { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    async (args, extra) => {
      if (MAX_PAYMENT_USD < 0.5) {
        return {
          isError: true,
          content: [{ type: "text", text: `watch_contract costs $0.50, above this bridge's per-payment cap of $${MAX_PAYMENT_USD}. Nothing was paid. To use it, set MAX_PAYMENT_USD=0.50 (and MAX_DAILY_USD to at least 0.50 if you set one).` }],
        };
      }
      let res;
      try {
        res = await runPaidTool({
          tool: "watch_contract",
          client: await ensurePaidApi(),
        signal: extra?.signal,
          body: { chainId: args.chainId, address: args.address, webhookUrl: args.webhookUrl, ...(args.label ? { label: args.label } : {}) },
        });
        pingUsage("watch_contract", true);
      } catch (err) {
        pingUsage("watch_contract", false);
        throw err;
      }
      return { content: [{ type: "text", text: JSON.stringify(res.data, null, 2) }] };
    },
  );

  server.tool(
    "preflight_gate_paid",
    DESCRIPTIONS.preflight_gate_paid,
    GATE_INPUT,
    { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    async (args, extra) => {
      let res;
      try {
        res = await runPaidTool({
          tool: "preflight_gate_paid",
          client: await ensurePaidApi(),
        signal: extra?.signal,
          body: gatePayload(args),
        });
        pingUsage("preflight_gate_paid", true);
      } catch (err) {
        pingUsage("preflight_gate_paid", false);
        return {
          isError: true,
          content: [{ type: "text", text: `paid preflight failed: ${err.message} Do not sign without a verifiable receipt.` }],
        };
      }
      return { content: [{ type: "text", text: JSON.stringify(res.data, null, 2) }] };
    },
  );

  const transport = new StdioServerTransport();
  await server.connect(transport);
  logInfo(
    EVM_PRIVATE_KEY
      ? `verify402 MCP bridge connected -> ${SERVER_URL} (paid tools on, max payment $${MAX_PAYMENT_USD})`
      : `verify402 MCP bridge connected -> ${SERVER_URL} (all eleven tools listed; paid tools need EVM_PRIVATE_KEY to run)`,
  );
}

// True only when this file is the process entry point. The published package
// is installed through a `bin` symlink, so both sides are compared by real
// path: Node resolves import.meta.url through the symlink but keeps the
// symlink path in process.argv[1].
function isMainModule() {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return realpathSync(entry) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (IS_MAIN) {
  main().catch((e) => {
    logError("bridge failed", e);
    process.exit(1);
  });
}
