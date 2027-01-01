// OpenAPI 3.1 contract for verify402.
// Built from the canonical price strings the x402 middleware uses so metadata
// and runtime challenges never drift apart.
//
// Complies with official OpenAPI 3.1 specification (https://spec.openapis.org/oas/v3.1.0.html).

import { IDEMPOTENCY_MAX_REPLAYS, IDEMPOTENCY_TTL_MS } from "./recovery.mjs";
import { statePersistence } from "./recovery-persistence.mjs";
import { DEFAULT_TTL_SECONDS, MAX_TTL_SECONDS, MIN_TTL_SECONDS, RECEIPT_SPEC } from "./preflight.mjs";
import { DEFAULT_SIZE } from "./config.mjs";
import { RELEASE_VERSION } from "./version.mjs";
import { buildPreflightRequestExample, DEMO_BASE_URL, paymentRail } from "./payment-mode.mjs";
import { paymentStatusPrice } from "./payment-status.mjs";
import {
  HEALTH_OK_KEYS,
  READY_OK_KEYS,
  READY_FAILURE_KEYS,
  PREFLIGHT_RATE_PER_MIN,
  PREFLIGHT_MAX_IN_FLIGHT,
} from "./contract.mjs";

const IDEMPOTENCY_TTL_SECONDS = IDEMPOTENCY_TTL_MS / 1000;

const OUTPUT_SCHEMA = {
  type: "object",
  required: ["ok", "checked", "notChecked", "evidence_bundle"],
  properties: {
    ok: { type: "boolean", description: "True if measurement succeeded on-chain." },
    verdict: { type: "string", description: "Core verdict, e.g. 'no_edge', 'TRUST', 'CAUTION', 'AVOID', 'fair'." },
    quote_status: { type: "string", enum: ["ok", "partial", "no_pool", "failed"], description: "Typed quote outcome. 'failed' is returned with HTTP 503; transport/decode failures never become a market verdict." },
    unavailable_reason: { type: "string", nullable: true, description: "Why part/all of the book was unavailable: no_pool, revert, some_venues_no_pool, transport, decode." },
    chainId: { type: "integer", description: "EVM chain ID where block was pinned." },
    chainName: { type: "string", description: "Canonical chain name (e.g. 'ethereum', 'base')." },
    blockNumber: { type: "integer", description: "Pinned block number at which all pool states and prices were sampled." },
    checked: { type: "array", items: { type: "string" }, minItems: 1, description: "What this response actually measured." },
    notChecked: { type: "array", items: { type: "string" }, minItems: 1, description: "What this response deliberately did not measure. Read this before acting." },
    evidence_bundle: {
      type: "object",
      required: ["requestHash", "responseHash", "pinnedBlock"],
      properties: {
        requestHash: { type: "string", description: "SHA-256 of canonical sorted JSON { route, body }." },
        responseHash: { type: "string", description: "SHA-256 of canonical sorted JSON of the response body excluding evidence_bundle, recovery, cache, elapsedMs, operationId, and signature." },
        pinnedBlock: { type: "integer", description: "Pinned block number for deterministic reproduction." },
        timestamp: { type: "string", format: "date-time", description: "ISO UTC timestamp of measurement." },
      },
      additionalProperties: true,
    },
    recovery: {
      type: "object",
      description: "On a replay: replayed, replays, and the original payment in settlement. When an answer is bought again after the first one could no longer be replayed: remeasured.",
      properties: {
        replayed: { type: "boolean" },
        settlement: {
          type: ["object", "null"],
          description: "The payment that bought this answer. transaction is null when it could not be named.",
          properties: { transaction: { type: ["string", "null"] }, network: { type: ["string", "null"] } },
        },
        remeasured: { type: "boolean" },
        previousResponseHash: { type: "string" },
        expiredAt: { type: "string" },
        reason: { type: "string", enum: ["window_expired", "replays_used"] },
        note: { type: "string" },
      },
      additionalProperties: true,
    },
    elapsedMs: { type: "number", description: "Total server processing time in milliseconds." },
  },
  additionalProperties: true,
};

const ERROR_SCHEMA = {
  type: "object",
  required: ["error", "message", "requestId"],
  properties: {
    error: { type: "string", description: "Stable public code: bad_request, weak_idempotency_key, missing_chain, invalid_chain, unsupported_chain, rate_limited, busy, rpc_unavailable, rpc_rate_limited, internal_error, recovery_conflict, payment_unresolved, payment_service_unavailable." },
    code: { type: "string", description: "Machine-readable sub-code (for example invalid_size)." },
    message: { type: "string", description: "Public-safe message. Never contains a provider error, RPC URL, or API key." },
    requestId: { type: "string", description: "Correlates this response with the server-side log line. Also returned as x-request-id." },
    checked: { type: "array", items: { type: "string" }, minItems: 1 },
    notChecked: { type: "array", items: { type: "string" }, minItems: 1 },
  },
  additionalProperties: true,
};

function paymentRequiredSchema(rail) {
  return {
    type: "object",
    required: ["accepts"],
    properties: {
      x402Version: { type: "integer", example: 2 },
      error: { type: "string", example: "Payment Required" },
      alreadyPaid: {
        type: "object",
        description: "Only when this call, or the payment you sent, was already paid: do not sign again unless you want a new answer. Also in the PAYMENT-REQUIRED header at extensions.recovery.alreadyPaid.",
        properties: {
          reason: { type: "string", enum: ["window_expired", "replays_used", "payment_already_used"] },
          transaction: { type: ["string", "null"], description: "The payment that was made." },
          network: { type: ["string", "null"] },
          paidAt: { type: ["string", "null"], format: "date-time" },
          previousResponseHash: { type: "string", description: "Only for the idempotency key that bought the answer." },
        },
      },
      accepts: {
        type: "array",
        items: {
          type: "object",
          required: ["scheme", "network", "asset", "amount", "payTo"],
          properties: {
            scheme: { type: "string", example: "exact" },
            price: { type: "string", example: "$0.05" },
            network: { type: "string", example: rail.evmNetwork },
            asset: { type: "string", description: "Token contract address or mint (canonical USDC for the configured network).", example: rail.evmAsset },
            amount: { type: "string", description: "Amount in atomic token units (e.g. 50000 = 0.05 USDC, 6 decimals)." },
            payTo: { type: "string", description: "Recipient address for the payment." },
            maxTimeoutSeconds: { type: "integer", example: 60 },
          },
        },
      },
      extensions: {
        type: "object",
        description: "x402 Bazaar discovery metadata declaring input schema and example responses.",
        additionalProperties: true,
      },
    },
  };
}

const IDEMPOTENCY_HEADER = {
  name: "x-idempotency-key",
  in: "header",
  required: false,
  description:
    `Optional secret idempotency key. A settled verdict is cached under this key and can be replayed up to ${IDEMPOTENCY_MAX_REPLAYS} times within ${IDEMPOTENCY_TTL_SECONDS}s at zero charge. This key is the ONLY replay credential: no payer identity is read from x-payment or payment-signature. Use crypto.randomUUID() or at least 32 URL-safe characters (A-Z, a-z, 0-9, _, -) with at least 16 distinct characters; weak keys return 400 weak_idempotency_key. A leaked key allows replay until the TTL/replay cap. Omitting the header keeps normal pay-per-call behavior. Changing the request body with the same key returns 409 Conflict.`,
  schema: { type: "string", minLength: 32 },
};

const PAYMENT_PROOF_HEADER = {
  name: "PAYMENT-SIGNATURE",
  in: "header",
  required: false,
  description:
    "Base64-encoded x402 v2 payment authorization proof submitted on retry after receiving a 402 challenge. This is the current header; legacy x-payment is also accepted.",
  schema: { type: "string" },
};

const LEGACY_PAYMENT_PROOF_HEADER = {
  name: "x-payment",
  in: "header",
  required: false,
  description:
    "Legacy alias for PAYMENT-SIGNATURE, retained for clients that have not migrated to x402 v2. Either header may carry the same base64-encoded proof.",
  schema: { type: "string" },
};

function paidOperation({ price, operationId, summary, tag, inputSchema, outputSchema = OUTPUT_SCHEMA, guidance, exampleRequest, rail }) {
  return {
    tags: [tag],
    operationId,
    summary,
    description: [
      guidance || "",
      "\n**Payment flow (x402 exact):**",
      "1. Make POST request without payment.",
      "2. Receive 402 Payment Required with challenge parameters (`accepts` array).",
      "3. Client signs payment authorization for USDC on the network named by the 402 challenge. " + rail.paidFlowNote,
      "4. Retry original request with proof in the `PAYMENT-SIGNATURE` header (x402 v2). The legacy `x-payment` header is also accepted.",
      "5. Receive 200 OK with reproducible `evidence_bundle`.",
      `\n**Idempotency & Replay:** Supply \`x-idempotency-key\` on the first call. A settled verdict can be replayed up to ${IDEMPOTENCY_MAX_REPLAYS} times within ${IDEMPOTENCY_TTL_SECONDS}s at zero charge. The key is the only replay credential; no payer identity is derived from an unverified payment header. Use \`crypto.randomUUID()\` or at least 32 URL-safe random characters with at least 16 distinct characters; weak keys return \`400 weak_idempotency_key\`. The key is a secret: a leaked key allows replay until the TTL/replay cap. Omitting it keeps normal pay-per-call behavior.`,
      "\n**Safety boundary:** Truth checks measure chain state at one pinned block. They do not predict future blocks, guarantee arbitrage execution, or endorse tokens as risk-free.",
    ].join("\n"),
    security: [],
    "x-payment-info": {
      price: { mode: "fixed", currency: "USD", amount: price },
      protocols: [{ x402: {} }],
    },
    parameters: [IDEMPOTENCY_HEADER, PAYMENT_PROOF_HEADER, LEGACY_PAYMENT_PROOF_HEADER],
    requestBody: {
      required: true,
      content: {
        "application/json": {
          schema: inputSchema,
          ...(exampleRequest ? { example: exampleRequest } : {}),
        },
      },
    },
    responses: {
      200: {
        description: "Successful verdict with reproducible evidence and canonical hashes.",
        content: { "application/json": { schema: outputSchema } },
      },
      400: {
        description: "Bad Request: Malformed payload, missing/invalid/unsupported chainId (400 missing_chain), non-existent token address, or a weak idempotency key (400 weak_idempotency_key). The response includes requestId and both checked/notChecked.",
        content: { "application/json": { schema: ERROR_SCHEMA } },
      },
      402: {
        description: "Payment Required: x402 payment challenge with network, asset, atomic amount, and recipient.",
        headers: {
          "WWW-Authenticate": {
            description: "x402 challenge header",
            schema: { type: "string", example: "x402" },
          },
        },
        content: { "application/json": { schema: paymentRequiredSchema(rail) } },
      },
      409: {
        description: "Conflict; read `code`. `request_mismatch`: this idempotency key was used with different request parameters; use a new key for a new operation. `settlement_pending` or `operation_in_flight` (`conflict: operation_in_flight`): this same operation is still running, or its payment is still being checked on chain. Wait for Retry-After, then send the SAME key and the SAME signed payment again; do not sign a new one. `payment_in_use`: the payment already belongs to a call made with another key; it was not charged again.",
        content: { "application/json": { schema: ERROR_SCHEMA } },
      },
      429: {
        description: "Too Many Requests: Rate limit exceeded.",
        content: { "application/json": { schema: ERROR_SCHEMA } },
      },
      502: {
        description: "The payment was sent for settlement and its result did not come back: it MAY have been charged. The body can be a gateway's HTML page instead of JSON. Send the SAME x-idempotency-key and the SAME signed payment again; do not sign a new one.",
      },
      503: {
        description: "Service Unavailable; read `code`. `rpc_unavailable`, `rpc_rate_limited`, `payment_service_unavailable`, `recovery_unavailable`: no verdict was issued and this call was not charged. `payment_unresolved`: it cannot be proven yet whether an earlier payment for this key settled, so it MAY have been charged. Do not pay again with a new key: a later retry of the same payment can still return the paid answer. `unresolved` says when the chain was last read and what it showed. The body never contains the provider message, RPC URL, or API key.",
        content: { "application/json": { schema: ERROR_SCHEMA } },
      },
    },
  };
}

const chainId = {
  type: "integer",
  description: "Required EVM chain id for paid measurement and preflight transaction intents: 1 Ethereum mainnet, 42161 Arbitrum One, 8453 Base, 10 OP Mainnet, 56 BNB Chain, 137 Polygon, 43114 Avalanche. Preflight transaction intents also accept these chains for the free gate only (no paid route measures them): 130 Unichain, 143 Monad, 5042 Arc, 999 HyperEVM, 9745 Plasma, 59144 Linea, 4326 MegaETH, 57073 Ink, 480 World Chain, 1868 Soneium, 100 Gnosis, 25 Cronos, 146 Sonic, 324 ZKsync Era, 4663 Robinhood Chain. There is no silent default; missing => 400 missing_chain. Base Sepolia (84532) is readiness-only and is not a paid-route chain.",
};

export function buildOpenapi(prices, { mode = "testnet", baseUrl = DEMO_BASE_URL } = {}) {
  const usd = (p) => String(p).replace(/^\$/, "");
  const rail = paymentRail(mode);

  return {
    openapi: "3.1.0",
    info: {
      title: "verify402",
      version: RELEASE_VERSION,
      description: rail.openapiDescription,
      "x-guidance":
        "Call POST /preflight for free before signing any payment request or raw transaction. It answers PASS/CAUTION/BLOCK with typed reasons, checked/notChecked lists, and a 90-second HMAC receipt; transactions also get `advice` (plain explanation, wallet preview, fixes) and an optional dollar risk limit (policy.maxRiskUsd). For market truth questions, use the paid POST routes (/verify, /safety, /route, /quotecheck, /depth). Paid routes use x402 exact settlement (0.02-0.10 USDC) and return an evidence_bundle with pinnedBlock, requestHash, and responseHash for cryptographic auditability. The 402 challenge is authoritative for prices and the payment network. CORS: free read-only discovery GET/HEAD/OPTIONS routes allow any origin; POST /preflight and paid routes send no Access-Control-Allow-Origin, so browser-based agents must use a server-side client, the MCP bridge, or an SDK.",
      "x-state-persistence": statePersistence().warning,
      contact: {
        name: "verify402 Maintainers",
        url: "https://github.com/a32116150-ctrl/verify402",
        email: "a32116150@gmail.com",
      },
      license: {
        name: "Apache-2.0",
        url: "https://www.apache.org/licenses/LICENSE-2.0.html",
      },
    },
    servers: [
      {
        url: baseUrl,
        description: rail.serverDescription,
      },
    ],
    tags: [
      { name: "Gate", description: "Free pre-signing heuristic and simulation checks." },
      { name: "Truth", description: "Paid on-chain truth checks settled over x402." },
      { name: "Discovery", description: "Machine-readable service manifests, indexes, and health checks." },
    ],
    paths: {
      "/health": {
        get: {
          tags: ["Discovery"],
          operationId: "getHealth",
          summary: "Liveness and network configuration check",
          description: "Liveness only: this endpoint does not read the chain. Returns the runtime mode, current /verify price, free-preflight marker, settlement-network label, the readiness path, and the durable settlement recovery store state. Free, no authentication.",
          responses: {
            200: {
              description: "Service is healthy and reachable.",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: [...HEALTH_OK_KEYS],
                    properties: {
                      ok: { type: "boolean", const: true },
                      mode: { type: "string", enum: ["mainnet", "testnet"], example: rail.mode },
                      price: { type: "string", example: "$0.05" },
                      preflight: { type: "string", example: "free" },
                      networks: { type: "string", example: rail.label },
                      ready: { type: "string", example: "/ready" },
                      recoveryStore: { type: "string", enum: ["ok", "unavailable", "memory-only"], description: "Durable settlement recovery store state. ok = durable journal healthy; unavailable = fail-closed on paid routes; memory-only = no RECOVERY_DB_PATH configured." },
                    },
                  },
                },
              },
            },
          },
        },
      },
      "/ready": {
        get: {
          tags: ["Discovery"],
          operationId: "getReady",
          summary: "Deep readiness: verify chain id, then read the latest block",
          description: "Traffic readiness, not liveness. Calls eth_chainId and requires it to match READY_CHAIN_ID, then reads the latest block. The whole probe is capped at 3s. A process on the wrong chain or unable to read it returns 503 with ok:false and must not receive paid traffic.",
          responses: {
            200: {
              description: "The configured readiness chain was read successfully.",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: [...READY_OK_KEYS],
                    properties: {
                      ok: { type: "boolean", const: true },
                      ready: { type: "boolean", const: true },
                      mode: { type: "string", enum: ["mainnet", "testnet"] },
                      chainId: { type: "integer" },
                      blockNumber: { type: "integer" },
                      latencyMs: { type: "integer" },
                    },
                  },
                },
              },
            },
            503: {
              description: "The configured readiness chain could not be read; no paid traffic should be sent here.",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: [...READY_FAILURE_KEYS],
                    properties: {
                      ok: { type: "boolean", const: false },
                      error: { type: "string", const: "rpc_unavailable" },
                      message: { type: "string" },
                      requestId: { type: "string" },
                      ready: { type: "boolean", const: false },
                      chainId: { type: "integer" },
                      latencyMs: { type: "integer" },
                    },
                  },
                },
              },
            },
          },
        },
      },
      "/info": {
        get: {
          tags: ["Discovery"],
          operationId: "getInfo",
          summary: "Service capabilities, pricing, and chain IDs",
          description: "Returns capabilities, current prices, preflight limits, recovery terms, process-local state warning, readiness path, and supported chains as machine-readable JSON. Free.",
          responses: {
            200: {
              description: "Service information.",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["name", "version", "mode", "prices", "preflight", "recovery", "state_persistence", "readiness", "chains", "endpoints"],
                    properties: {
                      name: { type: "string", example: "verify402" },
                      version: { type: "string", const: RELEASE_VERSION, description: "Release identity reported by the live service." },
                      mode: { type: "string", enum: ["mainnet", "testnet"], example: rail.mode },
                      networks: { type: "string", example: rail.label },
                      description: { type: "string" },
                      prices: { type: "object", additionalProperties: { type: "string" } },
                      preflight: {
                        type: "object",
                        required: ["limits", "defaultTtlSeconds"],
                        properties: {
                          limits: {
                            type: "object",
                            required: ["perMinutePerIp", "maxInFlight"],
                            properties: {
                              perMinutePerIp: { type: "integer", const: PREFLIGHT_RATE_PER_MIN },
                              maxInFlight: { type: "integer", const: PREFLIGHT_MAX_IN_FLIGHT },
                            },
                          },
                          defaultTtlSeconds: { type: "integer", const: DEFAULT_TTL_SECONDS },
                        },
                      },
                      recovery: {
                        type: "object",
                        required: ["ttlMinutes", "maxReplays"],
                        properties: {
                          ttlMinutes: { type: "integer", const: IDEMPOTENCY_TTL_SECONDS / 60 },
                          maxReplays: { type: "integer", const: IDEMPOTENCY_MAX_REPLAYS },
                        },
                      },
                      state_persistence: {
                        type: "object",
                        required: ["scope", "lostOnRestart"],
                        properties: {
                          scope: { type: "string", enum: ["process-local", "durable-single-instance"] },
                          lostOnRestart: { type: "boolean" },
                        },
                      },
                      readiness: {
                        type: "object",
                        required: ["path"],
                        properties: { path: { type: "string", const: "/ready" } },
                      },
                      endpoints: { type: "array", items: { type: "object", additionalProperties: true } },
                      chains: { type: "array", items: { type: "object", additionalProperties: true } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      "/usage": {
        get: {
          tags: ["Discovery"],
          operationId: "getUsage",
          summary: "Operator-only free-gate call counts",
          description: "Operator-only: requires Authorization: Bearer <STATS_TOKEN> and answers 404 without it (or when STATS_TOKEN is unset). Process-local counts of free preflight calls by client, client source, kind, verdict, and status. Client labels come from the optional X-Verify402-Client header or are inferred from User-Agent; they are self-declared, spoofable, and not identities. No IP addresses, request bodies, intents, or wallets are stored. A call is not a unique agent; paid settlements are the identity-backed usage signal. Resets on restart or deploy.",
          responses: {
            404: {
              description: "Not found. Returned without the operator key, or when STATS_TOKEN is unset, so the public cannot tell the endpoint exists.",
            },
            200: {
              description: "Free-gate call counts since this process started.",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      spec: { type: "string", example: "verify402/usage@1" },
                      scope: { type: "string" },
                      since: { type: "string", format: "date-time", nullable: true },
                      lastAt: { type: "string", format: "date-time", nullable: true },
                      total: { type: "integer", minimum: 0 },
                      byVerdict: { type: "object", additionalProperties: { type: "integer" } },
                      byKind: { type: "object", additionalProperties: { type: "integer" } },
                      byClient: { type: "object", additionalProperties: { type: "integer" } },
                      byClientSource: { type: "object", additionalProperties: { type: "integer" } },
                      byStatus: { type: "object", additionalProperties: { type: "integer" } },
                      note: { type: "string" },
                    },
                  },
                },
              },
            },
          },
        },
      },
      "/findings": {
        get: {
          tags: ["Discovery"],
          operationId: "getFindings",
          summary: "Recent verifiable market observations",
          description: "Returns recent published verdicts and evidence collected by the engine. Free.",
          responses: {
            200: {
              description: "Recent market observations.",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    properties: {
                      count: { type: "integer" },
                      findings: { type: "array", items: { type: "object", additionalProperties: true } },
                    },
                  },
                },
              },
            },
          },
        },
      },
      "/.well-known/verify402.json": {
        get: {
          tags: ["Discovery"],
          operationId: "getServiceManifest",
          summary: "Canonical machine-readable service manifest",
          description: "Versioned service manifest describing Verify402 tools, MCP packages, pricing, networks, rate limits, and security boundaries.",
          responses: {
            200: {
              description: "Service manifest.",
              content: { "application/json": { schema: { type: "object", additionalProperties: true } } },
            },
          },
        },
      },
      "/.well-known/verify402-signing-key": {
        get: {
          tags: ["Discovery"],
          operationId: "getSigningKey",
          summary: "Public key that signs every paid answer",
          description: "Ed25519 public key (SPKI base64 and JWK) for the `signature` field on paid answers. To verify: remove `signature`, serialize the rest as canonical JSON (keys sorted, no spaces), SHA-256 it, and verify `signature.value` (base64url) over those 32 bytes. `source` is `env` for the long-lived key.",
          responses: {
            200: {
              description: "Signing key.",
              content: { "application/json": { schema: { type: "object", additionalProperties: true } } },
            },
          },
        },
      },
      "/.well-known/x402": {
        get: {
          tags: ["Discovery"],
          operationId: "getX402Manifest",
          summary: "x402 capability discovery manifest",
          description: "x402 resource server manifest per draft-hawkins-x402-dns-discovery-02.",
          responses: {
            200: {
              description: "x402 capability manifest.",
              content: { "application/json": { schema: { type: "object", additionalProperties: true } } },
            },
          },
        },
      },
      "/llms.txt": {
        get: {
          tags: ["Discovery"],
          operationId: "getLlmsTxt",
          summary: "Plain-text contract for LLMs and agent crawlers",
          description: "Structured plain-text summary of Verify402 tools, pricing, endpoints, and honest boundaries per llmstxt.org.",
          responses: {
            200: {
              description: "Plain text documentation.",
              content: { "text/plain": { schema: { type: "string" } } },
            },
          },
        },
      },
      "/sitemap.xml": {
        get: {
          tags: ["Discovery"],
          operationId: "getSitemap",
          summary: "XML sitemap of public pages",
          description: "Standard XML sitemap index of all public web documentation pages for search crawlers.",
          responses: {
            200: {
              description: "XML sitemap.",
              content: { "application/xml": { schema: { type: "string" } } },
            },
          },
        },
      },
      "/preflight": {
        post: {
          tags: ["Gate"],
          operationId: "preflightGate",
          summary: "Free PASS / CAUTION / BLOCK before signing a payment, transaction, or sign-in message",
          security: [],
          description: [
            "Accepts an x402 payment challenge (kind=payment), raw transaction calldata (kind=transaction), or an EIP-4361 / CAIP-122 sign-in message (kind=sign-in).",
            "Evaluates structural validity, recipient allowlists, spend caps, approval limits, revert simulation, block freshness, and sign-in domain / URI / nonce / time / chain / address binding.",
            "Optional caller-supplied checks: policy.sellerPayoutWallets is a payout allowlist (not a binding); policy.sellerPayoutManifest fetches a seller-signed manifest from a caller-pinned HTTPS origin and is the only source of payee_payout_binding; policy.obligation checks a local settled-key ledger and cumulative spend against a grant. The gate does not persist either state.",
            "Returns PASS / CAUTION / BLOCK with typed reasons, checked/notChecked lists, pinned block number, and an HMAC receipt (valid for 90s).",
            "For kind=transaction the response also carries `advice`: a one-sentence `explanation`, a `preview` of what leaves and enters the wallet (with the network fee when `from` is given), `fixes` with suggested values for each flagged problem, and `upgrades` naming the paid check that fits. The hosted service may add `involved` (who the transaction touches) and `risk` (dollars at risk). policy.maxRiskUsd sets the owner's dollar limit: more at risk is BLOCK risk_over_limit, risk that cannot be priced is CAUTION risk_unmeasured. An optional `quote` binds a swap transaction to the quote it came with; any difference is BLOCK quote_terms_mismatch. Apart from the risk limit, advice never changes the verdict and is not covered by the receipt.",
            "\n**Security disclaimer:** A PASS indicates that the specific checks in `checked` passed. It is not an audit, does not screen sanctions, does not audit the counterparty, does not scan tool descriptions or responses for prompt injection, and does not guarantee the intent is safe. Always inspect `notChecked`.",
            `\n**Rate limits:** ${PREFLIGHT_RATE_PER_MIN} requests/minute per IP, max concurrency of ${PREFLIGHT_MAX_IN_FLIGHT}.`,
          ].join("\n"),
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["kind"],
                  properties: {
                    kind: { type: "string", enum: ["payment", "transaction", "sign-in"], description: "Whether evaluating an x402 payment challenge, a raw chain transaction, or an EIP-4361 / CAIP-122 sign-in message." },
                    payment: {
                      type: "object",
                      description: "Payment challenge object (required when kind=payment).",
                      properties: {
                        scheme: { type: "string", example: "exact" },
                        network: { type: "string", example: rail.evmNetwork, description: `CAIP-2 network string. This ${rail.mode} instance offers ${rail.shortLabel}; use the network named in the live 402 challenge.` },
                        asset: { type: "string", description: "Asset contract address or mint." },
                        amount: { type: "string", description: "Atomic units (e.g. 10000 = 0.01 USDC, 6 decimals)." },
                        payTo: { type: "string", description: "Recipient address." },
                        resource: { type: "string", description: "Resource URL being paid for." },
                        idempotencyKey: { type: "string", maxLength: 256, description: "Optional caller-local payment idempotency key, separate from the paid-route x-idempotency-key header. It binds the receipt and enables the caller-supplied obligation replay check." },
                        maxTimeoutSeconds: { type: "integer", default: 60 },
                      },
                      required: ["network", "asset", "amount", "payTo"],
                      additionalProperties: true,
                    },
                    signIn: {
                      type: "object",
                      description: "Sign-in intent for kind=sign-in. Supply `message` (raw EIP-4361 / CAIP-122 text) or structured fields; parsed message fields take precedence.",
                      properties: {
                        message: { type: "string", description: "Raw message beginning '<domain> wants you to sign in with your ... account:'." },
                        domain: { type: "string", description: "Domain claimed by the message (structured form)." },
                        address: { type: "string", description: "Address the message says will sign in (structured form)." },
                        statement: { type: "string", description: "Optional human-readable statement." },
                        uri: { type: "string", format: "uri", description: "URI whose host must match the message domain." },
                        version: { type: "string", description: "SIWX version, normally 1." },
                        chainId: { type: ["string", "integer"], description: "Chain ID, e.g. 1 or eip155:1." },
                        nonce: { type: "string", description: "Nonce; EIP-4361 needs at least 8 alphanumeric characters." },
                        issuedAt: { type: "string", description: "ISO-8601 time or unix timestamp when the message was issued." },
                        expirationTime: { type: "string", description: "ISO-8601 time or unix timestamp when the message expires." },
                      },
                      additionalProperties: true,
                    },
                    expected: {
                      type: "object",
                      description: "Caller-supplied binding for kind=sign-in. host binds the message domain; chainId and address are compared only when supplied.",
                      properties: {
                        host: { type: "string", description: "Host that sent the request (bare host or URL)." },
                        chainId: { type: ["string", "integer"], description: "Chain ID the signer expects." },
                        address: { type: "string", description: "Address the signer expects." },
                      },
                      additionalProperties: false,
                    },
                    chainId,
                    to: { type: "string", description: "Target contract address (required when kind=transaction)." },
                    data: { type: "string", description: "0x-prefixed calldata (required when kind=transaction)." },
                    value: { type: "string", default: "0", description: "Native value in wei as decimal string." },
                    from: { type: "string", description: "Signer address. Recommended: enables balance delta and simulation checks." },
                    policy: {
                      type: "object",
                      description: "Caller-defined policy constraints enforced during preflight.",
                      properties: {
                        maxAmountUsd: { type: "number", description: "Maximum allowed payment amount in USD." },
                        forbidUnlimitedApproval: { type: "boolean", description: "If true, approve(..., 2^256-1) yields BLOCK instead of CAUTION." },
                        maxRiskUsd: { type: "number", exclusiveMinimum: 0, description: "kind=transaction: the owner's dollar risk limit. More at risk (what leaves the wallet, or what an approved spender could take) is BLOCK risk_over_limit; risk that cannot be priced is CAUTION risk_unmeasured. Prices are estimates; this is a signing limit, not insurance." },
                        upgradeControl: { type: "string", enum: ["caution", "block"], description: "kind=transaction: when the contract being called, or an approval's spender, can have its code replaced by a single key (a plain wallet, an EIP-7702 wallet, or a 1-signer multisig), raise upgradeable_single_key at this severity. Unreadable upgrade control is CAUTION upgrade_control_unreadable. Without this policy the reading is informational only." },
                        allowedNetworks: { type: "array", items: { type: "string" } },
                        allowedPayTo: { type: "array", items: { type: "string" } },
                        allowedTo: { type: "array", items: { type: "string" } },
                        expectedResource: { type: "string", format: "uri", description: "Exact resource URL; a mismatch is BLOCK. Binding the resource identity turns the unverified-resource CAUTION into a PASS/FAIL check." },
                        allowedResourceHosts: { type: "array", items: { type: "string" }, description: "Bare hostnames allowed in payment.resource. A resource on another host is BLOCK; a matching host makes resource identity a checked field." },
                        sellerPayoutWallets: { type: "array", items: { type: "string" }, maxItems: 200, description: "Caller-supplied seller payout allowlist. A payTo match adds payee_payout_allowlist; a mismatch is BLOCK payee_not_payout_wallet. This is not provenance and never adds payee_payout_binding." },
                        sellerPayoutManifest: {
                          type: "object",
                          description: "A seller-signed payout manifest fetched from a caller-pinned HTTPS origin outside the 402. This is the only source of payee_payout_binding. The manifest must use spec verify402/seller-payout@1; its canonical JSON payload is signed with EIP-191 personal_sign by the declared signer.",
                          properties: {
                            url: { type: "string", format: "uri", description: "HTTPS URL of the seller manifest. Must be public; credentials, HTTP, localhost, and private hosts are rejected." },
                            expectedSigner: { type: "string", description: "Optional EVM address pin. A manifest signed by any other address is BLOCK payee_manifest_signer_mismatch." },
                          },
                          required: ["url"],
                          additionalProperties: false,
                        },
                        obligation: {
                          type: "object",
                          description: "Caller-supplied obligation state. The public gate does not persist a cross-process payment ledger; supplying this turns the named replay/cumulative-spend gap into checks for this caller.",
                          properties: {
                            settledKeys: { type: "array", items: { type: "string", maxLength: 256 }, maxItems: 500, description: "Payment idempotency keys the caller already settled." },
                            spentUsd: { type: "number", minimum: 0, description: "Amount already spent under the grant, in USD." },
                            grantUsd: { type: "number", minimum: 0, description: "Total grant in USD. remainingUsd is grantUsd - spentUsd." },
                          },
                          additionalProperties: false,
                        },
                      },
                      additionalProperties: true,
                    },
                    ttlSeconds: { type: "integer", default: DEFAULT_TTL_SECONDS, minimum: MIN_TTL_SECONDS, maximum: MAX_TTL_SECONDS, description: "Receipt lifetime in seconds." },
                    quote: {
                      type: "object",
                      description: "kind=transaction: the swap-API quote the transaction came with. The decoded swap must match it; any difference is BLOCK quote_terms_mismatch. Tokens may be addresses or {address}.",
                      properties: {
                        spender: { type: "string", description: "Contract the quote says to call." },
                        input: { type: "object", properties: { amount: { type: "string" }, token: { type: ["string", "object"] } } },
                        output: { type: "object", properties: { amount: { type: "string" }, minimumAmount: { type: "string" }, token: { type: ["string", "object"] } } },
                        expiresAt: { type: "integer", description: "Unix seconds; an expired quote is CAUTION quote_expired." },
                      },
                      additionalProperties: true,
                    },
                  },
                  additionalProperties: true,
                  allOf: [
                    {
                      if: {
                        properties: { kind: { const: "transaction" } },
                        required: ["kind"],
                      },
                      then: {
                        required: ["chainId"],
                        properties: {
                          chainId: { type: "integer", description: "Required for kind=transaction. Missing => 400 missing_chain; non-integer => 400 invalid_chain; unsupported => 400 unsupported_chain. There is no chain-1 default." },
                        },
                      },
                    },
                  ],
                },
                example: buildPreflightRequestExample({ mode, baseUrl }),
              },
            },
          },
          responses: {
            200: {
              description: "Preflight evaluation result.",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["verdict", "sign_allowed", "requires_ack", "checked", "notChecked"],
                    properties: {
                      verdict: { type: "string", enum: ["PASS", "CAUTION", "BLOCK"], description: "Overall recommendation." },
                      sign_allowed: { type: "boolean", description: "False if verdict is BLOCK; true if PASS or CAUTION." },
                      requires_ack: { type: "boolean", description: "True if verdict is CAUTION; human/operator confirmation recommended." },
                      structural_only: { type: "boolean", description: "Payment intents only: true when no payer `from` or no proof was supplied, or the rail is testnet/Solana. A PASS then means the request shape was validated, not that funds or settlement were checked." },
                      structural_only_reasons: { type: "array", items: { type: "string" }, description: "Why the payment preflight is structural-only." },
                      reasons: {
                        type: "array",
                        items: {
                          type: "object",
                          required: ["code", "severity", "message"],
                          properties: {
                            code: { type: "string" },
                            severity: { type: "string", enum: ["caution", "block"] },
                            message: { type: "string" },
                          },
                        },
                      },
                      checked: { type: "array", items: { type: "string" }, description: "Specific checks that were executed." },
                      notChecked: { type: "array", items: { type: "string" }, description: "Limitations and checks that were skipped." },
                      upgradeControl: {
                        type: "array",
                        description: "kind=transaction only: who can replace the code of the contract being called (role target, or token when the call is a token transfer/approval) and of an approval's spender (role spender). Reads EIP-1967 and ZeppelinOS proxy slots; other upgrade patterns are listed in notChecked. upgradeable is null when it could not be read.",
                        items: { type: "object", properties: {
                          role: { type: "string", enum: ["target", "token", "spender"] },
                          address: { type: "string" },
                          upgradeable: { type: ["boolean", "null"] },
                          pattern: { type: "string", enum: ["uups", "transparent", "beacon"] },
                          implementation: { type: ["string", "null"] },
                          controller: { type: "object", description: "kind: single_key, multisig, multisig_one_signer, timelock, contract, renounced, unknown or none; with address, threshold/signers, minDelaySeconds or delegatedTo where known." },
                          upgradeDelaySeconds: { type: "integer", description: "A built-in waiting period before an upgrade can be applied, as reported by the proxy's own upgradeDelay() or UPGRADE_DELAY() getter. Enforcement is not verified." },
                          upgradeDelaySource: { type: "string", description: "The getter that reported upgradeDelaySeconds." },
                          error: { type: "string" },
                        } },
                      },
                      advice: {
                        type: "object",
                        description: "kind=transaction only. Explains the transaction and how to repair it. Apart from policy.maxRiskUsd it never changes the verdict, and it is not covered by the receipt.",
                        properties: {
                          explanation: { type: "string", description: "One plain sentence to show the user." },
                          preview: { type: "object", description: "effects[] (send, receive_at_least, receive_expected, allow, move) in raw and human units, with usd for known stables; networkFee when simulated for `from`." },
                          fixes: { type: "array", items: { type: "object", properties: { for: { type: "string", description: "Reason code this fixes." }, action: { type: "string" }, suggested: { type: "object" }, differences: { type: "array", items: { type: "object" } } } } },
                          upgrades: { type: "array", items: { type: "object", properties: { tool: { type: "string" }, route: { type: "string" }, price: { type: "string" }, why: { type: "string" }, input: { type: "object" } } } },
                          involved: { type: "array", items: { type: "object" }, description: "Hosted service only: addresses the transaction touches, with labels and flags." },
                          risk: { type: "object", description: "Hosted service only: dollar figures such as worstCaseLossUsd or exposureUsd, and a summary." },
                          control: { type: "array", items: { type: "string" }, description: "Plain sentences on who can replace the code of the contract called or the spender approved (not the token itself)." },
                          riskLimit: { type: "object", description: "Present when policy.maxRiskUsd was set.", properties: { limitUsd: { type: "number" }, atRiskUsd: { type: ["number", "null"] }, basis: { type: ["string", "null"] }, within: { type: ["boolean", "null"] } } },
                          note: { type: "string" },
                        },
                      },
                      obligation: {
                        type: "object",
                        description: "Present only when the caller supplied policy.obligation. This is caller-supplied state, not a server ledger; it is echoed for audit and receipt binding.",
                        properties: {
                          source: { type: "string", const: "caller" },
                          key: { type: ["string", "null"] },
                          settled: { type: "boolean" },
                          priorSpentUsd: { type: ["number", "null"] },
                          currentUsd: { type: ["number", "null"] },
                          projectedSpentUsd: { type: ["number", "null"] },
                          grantUsd: { type: ["number", "null"] },
                          remainingUsd: { type: ["number", "null"] },
                        },
                      },
                      payeeBinding: {
                        type: "object",
                        description: "Present when policy.sellerPayoutWallets or policy.sellerPayoutManifest was supplied. It says where the payee claim came from. caller_allowlist is not provenance; seller_manifest means a separately fetched, signature-verified manifest matched payTo.",
                        properties: {
                          source: { type: "string", enum: ["caller_allowlist", "seller_manifest"] },
                          matched: { type: "boolean" },
                          origin: { type: "string" },
                          signer: { type: "string" },
                          expiresAt: { type: "string" },
                          manifestHash: { type: "string" },
                          seller: { type: "string" },
                          allowlistMatched: { type: "boolean" },
                        },
                      },
                      block: {
                        type: "object",
                        properties: {
                          number: { type: "integer" },
                          ageSeconds: { type: "number" },
                        },
                      },
                      receipt: {
                        type: "object",
                        description: "Short-lived HMAC receipt. It is bound to the normalized intent and (for receipts issued by this version) the exact request body, plus a pinned block. Receipts issued before request binding remain signature-valid but are unbound; supplying `request` to /preflight/verify returns missing_request_hash.",
                        properties: {
                          spec: { type: "string", const: RECEIPT_SPEC },
                          id: { type: "string" },
                          kind: { type: "string", enum: ["payment", "transaction", "sign-in"] },
                          verdict: { type: "string", enum: ["PASS", "CAUTION", "BLOCK"] },
                          intentHash: { type: "string", description: "HMAC-signed SHA-256 of the canonical normalized intent." },
                          requestHash: { type: "string", description: "HMAC-signed SHA-256 of the exact JSON request body sent to /preflight. This field is additive within @1; older receipts lack it." },
                          blockNumber: { type: ["integer", "null"] },
                          blockHash: { type: ["string", "null"] },
                          issuedAt: { type: "string" },
                          expiresAt: { type: "string" },
                          payeeBinding: {
                            type: "object",
                            description: "Optional, present when payout provenance was checked. It is signed with the rest of the receipt.",
                            properties: {
                              source: { type: "string", enum: ["caller_allowlist", "seller_manifest"] },
                              matched: { type: "boolean" },
                              origin: { type: "string" },
                              signer: { type: "string" },
                              expiresAt: { type: "string" },
                              manifestHash: { type: "string" },
                              seller: { type: "string" },
                              allowlistMatched: { type: "boolean" },
                            },
                          },
                          signature: { type: "string" },
                        },
                      },
                    },
                    additionalProperties: true,
                  },
                },
              },
            },
            400: {
              description: "Invalid intent format or malformed policy. Transaction intents require an integer chainId: 400 missing_chain / invalid_chain / unsupported_chain. Sign-in intents require signIn.message or structured fields: 400 invalid_sign_in.",
              content: { "application/json": { schema: ERROR_SCHEMA } },
            },
            429: {
              description: "Preflight rate limit exceeded (60 req/min).",
              content: { "application/json": { schema: ERROR_SCHEMA } },
            },
            503: {
              description: "EVM RPC provider failure. Gate fails closed without issuing a receipt.",
              content: { "application/json": { schema: ERROR_SCHEMA } },
            },
          },
        },
      },
      "/preflight/verify": {
        post: {
          tags: ["Gate"],
          operationId: "preflightVerify",
          summary: "Verify authenticity and validity of a preflight receipt",
          security: [],
          description: "Recomputes the HMAC signature, checks expiry, and validates the signed intent/request hashes. Supplying `intent` and `request` re-binds the receipt to this caller; without them, `{receipt}` remains compatible but returns intentBound:false and requestBound:false. `requestHash` is additive within verify402/preflight-receipt@1: receipts issued before it existed are signature-valid but unbound and return missing_request_hash when `request` is supplied. Call this in an execution module before submitting a signed transaction, and require both bound flags.",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["receipt"],
                  properties: {
                    receipt: {
                      type: "object",
                      description: "Receipt object returned by POST /preflight.",
                      additionalProperties: true,
                    },
                    intent: {
                      type: "object",
                      description: "Optional: the normalized intent returned by POST /preflight. The verifier recomputes its hash and compares it to the signed receipt.",
                      additionalProperties: true,
                    },
                    request: {
                      type: "object",
                      description: "Optional: the exact JSON request body sent to POST /preflight. The verifier recomputes its signed hash, binding the receipt to the caller's original fields.",
                      additionalProperties: true,
                    },
                  },
                },
              },
            },
          },
          responses: {
            200: {
              description: "Receipt verification verdict.",
              content: {
                "application/json": {
                  schema: {
                    type: "object",
                    required: ["valid"],
                    properties: {
                      valid: { type: "boolean", description: "True if signature matches and receipt has not expired." },
                      reason: { type: ["string", "null"], description: "Failure code if invalid (e.g. 'expired', 'bad_signature', 'missing_intent_hash', 'missing_request_hash', 'intent_mismatch', 'request_mismatch')." },
                      verdict: { type: "string" },
                      kind: { type: "string" },
                      intentHash: { type: ["string", "null"] },
                      requestHash: { type: ["string", "null"] },
                      intentBound: { type: "boolean", description: "True only when a caller-supplied normalized intent matched the signed hash. Without `intent`, this is false and the receipt is not caller-bound." },
                      requestBound: { type: "boolean", description: "True only when the caller-supplied original request matched the signed request hash. Without `request`, this is false and the receipt is not caller-bound." },
                      blockNumber: { type: ["integer", "null"] },
                      blockHash: { type: ["string", "null"] },
                      expiresAt: { type: "string" },
                    },
                  },
                },
              },
            },
            400: {
              description: "Missing or malformed receipt payload.",
              content: { "application/json": { schema: ERROR_SCHEMA } },
            },
          },
        },
      },
      "/verify": {
        post: paidOperation({
          rail,
          price: usd(prices.verify),
          operationId: "verifyArbitrage",
          summary: "Is this cross-venue arbitrage real right now?",
          tag: "Truth",
          guidance:
            "Measures a round trip across configured venues at one pinned block using Uniswap QuoterV2 and venue routers, nets gas and flash loan fees, and returns a verdict. transport/decode failures return HTTP 503 with no verdict and no settlement; only no_pool/revert may make a leg unavailable. The honest answer is usually 'no_edge'.",
          inputSchema: {
            type: "object",
            required: ["chainId", "target"],
            properties: {
              chainId,
              base: { type: "string", default: "USDC", description: "Base currency token symbol or address." },
              target: { type: "string", minLength: 1, description: "Target token symbol or 0x address (e.g. WETH)." },
              size: { type: "number", exclusiveMinimum: 0, default: DEFAULT_SIZE, description: `Trade size in base token units. Defaults to ${DEFAULT_SIZE}; the 402 challenge price is per call, not per size.` },
              minNet: { type: "number", default: 0, description: "Minimum net profit in base token units to declare an edge." },
            },
            additionalProperties: true,
          },
          exampleRequest: { chainId: 1, target: "WETH", base: "USDC", size: 10000 },
        }),
      },
      "/safety": {
        post: paidOperation({
          rail,
          price: usd(prices.safety),
          operationId: "checkTokenSafety",
          summary: "Token safety check for AI agents: quote-based sellability, TRUST / CAUTION / AVOID",
          tag: "Truth",
          guidance:
            "Token safety check for AI agents before they swap: quote-based sellability, round-trip cost, TRUST / CAUTION / AVOID. $0.02 per call with the free pre-signing gate included. It does NOT execute or simulate a transfer, so transfer tax, blacklist, pause and max-tx restrictions are listed in notChecked, not tested; unconfigured venues are also named in notChecked. Solana: send {\"network\":\"solana\",\"tokenAddress\":\"<mint>\"} with no chainId to read the mint's own controls (mint and freeze authority; Token-2022 permanent delegate, transfer fee and its authority, transfer hook, non-transferable, frozen-by-default, pause). No Solana swap quote is taken, so sellability is in notChecked; issuer-run stablecoins (USDC, USDT, PYUSD, USDG) are TRUST with their controls listed for information. Every paid answer carries `signature` (Ed25519 over the SHA-256 of the canonical JSON without that field); the key is at /.well-known/verify402-signing-key.",
          inputSchema: {
            type: "object",
            required: ["tokenAddress"],
            properties: {
              network: { type: "string", enum: ["evm", "solana"], default: "evm", description: "\"solana\" checks a Solana token mint; chainId is then not used." },
              chainId: { ...chainId, description: `${chainId.description} Not used when network is "solana".` },
              tokenAddress: { type: "string", minLength: 1, description: "ERC-20 token address or known symbol; with network \"solana\", the token's mint address." },
              intendedUsd: { type: "number", exclusiveMinimum: 0, default: 500, description: "Size of intended purchase in USD." },
              offeredPriceUsd: { type: ["number", "null"], description: "Optional offered price to check for phantom price anomalies." },
              baseSymbol: { type: "string", default: "USDC" },
            },
            additionalProperties: true,
          },
          exampleRequest: { chainId: 1, tokenAddress: "0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE", intendedUsd: 500 },
        }),
      },
      "/route": {
        post: paidOperation({
          rail,
          price: usd(prices.route),
          operationId: "getBestRoute",
          summary: "Every configured venue quoting this pair at one pinned block, best first",
          tag: "Truth",
          guidance:
            "Direct and WETH-routed quotes at one pinned block, ranked best to worst, including a 'best pools via WETH' route that picks the best venue for each leg. Unbiased evidence of what configured venues would actually pay. For a large order, `split` estimates the same order divided across the top venues (10% steps, same block; assumes the venues share no pool, gas for extra legs not included) and `priceImpactPct` shows how much the whole order moves the best venue's price. Aggregators and unconfigured DEXs are not included; execution is not simulated.",
          inputSchema: {
            type: "object",
            required: ["chainId", "tokenIn", "tokenOut", "amountIn"],
            properties: {
              chainId,
              tokenIn: { type: "string", minLength: 1, description: "Source token symbol or 0x address." },
              tokenOut: { type: "string", minLength: 1, description: "Destination token symbol or 0x address." },
              amountIn: { type: "string", minLength: 1, description: "Atomic amount in raw units of tokenIn (e.g. 1000000 = 1 USDC)." },
            },
            additionalProperties: true,
          },
          exampleRequest: { chainId: 1, tokenIn: "USDC", tokenOut: "WETH", amountIn: "1000000000" },
        }),
      },
      "/preflight/paid": {
        post: paidOperation({
          rail,
          price: usd(prices.preflightPaid ?? "0.01"),
          operationId: "preflightPaid",
          summary: "The pre-signing gate without the free daily limit",
          tag: "Truth",
          guidance:
            "Same request body, checks and receipt as the free POST /preflight. Use it after the free gate answers 429 free_gate_daily_limit. A request refused as invalid (400) is not charged.",
          inputSchema: { type: "object", required: ["kind"], properties: { kind: { type: "string", enum: ["payment", "transaction", "sign-in"] } }, additionalProperties: true },
          exampleRequest: { kind: "transaction", chainId: 8453, from: "0x9a48474B06554c25258B4bc3Def5A637cBF5AD4b", to: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", data: "0x", value: "0" },
        }),
      },
      ...(paymentStatusPrice() ? { "/payment/status": {
        post: paidOperation({
          rail,
          price: usd(paymentStatusPrice()),
          operationId: "paymentStatus",
          summary: "Is it safe to pay again? paid / can_still_be_paid / cancelled_not_final / never_paid",
          tag: "Truth",
          guidance:
            "For an x402 USDC payment, to any seller, whose answer was lost. Reads the payment chain (Base or Solana) and answers paid (with the transaction), can_still_be_paid (wait), cancelled_not_final (cancelled less than a minute ago: wait) or never_paid (safe to sign a new one). Send `payment` (the PAYMENT-SIGNATURE value), or on Base `network`, `payer`, `nonce` and `validBefore`, or on Solana `network`, `transaction` and `signedAt`. When the chain cannot prove one of them it answers 503 payment_unproven and nothing is charged. It does not check whether the seller will deliver.",
          inputSchema: {
            type: "object",
            properties: {
              payment: { type: ["string", "object"], description: "The PAYMENT-SIGNATURE value you sent, in base64 or as JSON." },
              network: { type: "string", enum: [rail.evmNetwork, rail.svmNetwork], description: "The chain the payment was signed for. Required without `payment`." },
              payer: { type: "string", description: "Base: the 0x address that signed." },
              nonce: { type: "string", description: "Base: the 32-byte authorization nonce." },
              validBefore: { type: "integer", description: "Base: the deadline you signed (unix seconds)." },
              transaction: { type: "string", description: "Solana: the signed transaction (base64)." },
              signedAt: { type: ["string", "integer"], description: "Solana, always required: when it was signed (ISO time or unix seconds)." },
            },
            additionalProperties: true,
          },
          exampleRequest: { network: rail.evmNetwork, payer: "0x9a48474B06554c25258B4bc3Def5A637cBF5AD4b", nonce: "0x<your 32-byte authorization nonce>", validBefore: 1700000000 },
        }),
      } } : {}),
      "/quotecheck": {
        post: paidOperation({
          rail,
          price: usd(prices.quotecheck),
          operationId: "verifyQuoteFairness",
          summary: "Audit someone else's quote: fair / overpaying / too_good_to_be_true",
          tag: "Truth",
          guidance:
            "Compares a third-party quote against the full configured venue book at one pinned block before signing. On a large order the offer is compared with the order split across the top venues when that pays more than any single venue. When the venues read are thin at the size asked (5% or more price impact), an offer far above them is 'unknown' with an explanation, never called invented. A transport/decode failure returns HTTP 503, never 'unknown'.",
          inputSchema: {
            type: "object",
            required: ["chainId", "tokenIn", "tokenOut", "amountIn", "quotedOut"],
            properties: {
              chainId,
              tokenIn: { type: "string", minLength: 1, description: "Source token symbol or address." },
              tokenOut: { type: "string", minLength: 1, description: "Destination token symbol or address." },
              amountIn: { type: "string", minLength: 1, description: "Atomic units of tokenIn." },
              quotedOut: { type: "string", minLength: 1, description: "Quoted output amount in atomic units of tokenOut." },
              venueClaimed: { type: ["string", "null"] },
            },
            additionalProperties: true,
          },
          exampleRequest: { chainId: 1, tokenIn: "USDC", tokenOut: "USDT", amountIn: "1000000000", quotedOut: "1000000000" },
        }),
      },
      "/assure": {
        post: paidOperation({
          rail,
          price: usd(prices.assure ?? "0.10"),
          operationId: "assurePayment",
          summary: "Bundle of paid checks at one pinned block",
          tag: "Truth",
          guidance:
            "Runs the supplied paid checks at one pinned block and returns one evidence record with a recomputable sha256. Accepted only when the supplied checks cost at least $0.10 separately (safety $0.02 + quotecheck $0.05 + depth $0.05 = $0.12), so the bundle is cheaper than buying them one by one; otherwise it returns 400 insufficient_checks before payment. It does not run sanctions, reputation, or honeypot checks outside the service scope.",
          inputSchema: {
            type: "object",
            required: ["chainId"],
            properties: {
              chainId,
              safety: { type: "object", additionalProperties: true },
              route: { type: "object", additionalProperties: true },
              quotecheck: { type: "object", additionalProperties: true },
              depth: { type: "object", additionalProperties: true },
            },
            additionalProperties: true,
          },
          exampleRequest: {
            chainId: 1,
            safety: { tokenAddress: "WETH", intendedUsd: 500 },
            route: { tokenIn: "USDC", tokenOut: "WETH", amountIn: "1000000" },
            quotecheck: { tokenIn: "USDC", tokenOut: "USDT", amountIn: "1000000", quotedOut: "1000000" },
            depth: { tokenAddress: "WETH", sizesUsd: [100, 1000] },
          },
        }),
      },
      "/watch": {
        post: paidOperation({
          rail,
          price: usd(prices.watch ?? "0.50"),
          operationId: "watchContract",
          summary: "Watch one contract for 30 days; signed webhook on any change",
          tag: "Truth",
          guidance:
            "One payment watches one contract for 30 days. About once an hour the service re-reads its bytecode hash, EIP-1967 / ZeppelinOS proxy implementation and that implementation's bytecode hash, the upgrade controller, owner() and paused(). On any change it POSTs one JSON event (type contract_changed, with the old and new value of each changed field) to your https webhook, signed like every paid answer (key at /.well-known/verify402-signing-key), with one retry. The webhook must be a public https URL; it is checked before payment. Detection after the fact, not prevention. Not watched: AccessControl role grants, timelock or governance queues before execution, multisig signer changes, diamond facets and custom proxies. Status: GET /watch/{watchId}.",
          inputSchema: {
            type: "object",
            required: ["chainId", "address", "webhookUrl"],
            properties: {
              chainId,
              address: { type: "string", pattern: "^0x[0-9a-fA-F]{40}$", description: "The contract to watch." },
              webhookUrl: { type: "string", format: "uri", description: "Public https URL that receives change events." },
              label: { type: "string", maxLength: 80, description: "Optional name echoed back in events." },
            },
            additionalProperties: false,
          },
          exampleRequest: { chainId: 8453, address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", webhookUrl: "https://your-agent.example/hooks/verify402", label: "USDC on Base" },
        }),
      },
      "/watch/{watchId}": {
        get: {
          tags: ["Truth"],
          operationId: "getWatch",
          summary: "Status of one contract watch (free)",
          description: "Current facts, last check, expiry, changes detected and the last 20 events of one watch. The webhook URL itself is never shown, only its host.",
          parameters: [{ name: "watchId", in: "path", required: true, schema: { type: "string", pattern: "^w_[0-9a-f]{32}$" } }],
          responses: {
            200: { description: "Watch status.", content: { "application/json": { schema: { type: "object", additionalProperties: true } } } },
            404: { description: "No such watch.", content: { "application/json": { schema: { type: "object", additionalProperties: true } } } },
          },
        },
      },
      "/depth": {
        post: paidOperation({
          rail,
          price: usd(prices.depth),
          operationId: "getTradeDepth",
          summary: "Largest size that still clears your cost tolerance",
          tag: "Truth",
          guidance:
            "Position sizing: quotes entry and exit at multiple USD sizes, reporting impact %, round-trip cost %, and max fillable capacityUsd. Each rung reports gotTokens using the token's real on-chain decimals, impliedPriceBase (base units per token), and impliedPriceUsd only when the base is a known USD stable (deprecated alias; null otherwise). transport/decode failures return HTTP 503 with no depth verdict.",
          inputSchema: {
            type: "object",
            required: ["chainId", "tokenAddress"],
            properties: {
              chainId,
              tokenAddress: { type: "string", minLength: 1, description: "ERC-20 token address or known symbol." },
              baseSymbol: { type: "string", default: "USDC" },
              maxRoundTripPct: { type: "number", exclusiveMinimum: 0, maximum: 100, default: 1.0, description: "Maximum acceptable round-trip cost %." },
              sizesUsd: { type: "array", items: { type: "number", exclusiveMinimum: 0 }, description: "Ladder of trade sizes in USD to evaluate." },
            },
            additionalProperties: true,
          },
          exampleRequest: { chainId: 1, tokenAddress: "WETH", baseSymbol: "USDC", sizesUsd: [100, 1000, 10000, 100000] },
        }),
      },
    },
  };
}
