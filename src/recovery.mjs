// Recovery + evidence bundle for verify402's paid routes.
//
// The failure mode an external agent (SameDayDesk, MoltJobs) described and we
// promised to fix: payment settles, the HTTP response is lost, and a retry
// would charge twice. This module implements the honest recovery contract:
//
//   * The caller sends `x-idempotency-key` (or `idempotency-key`) on the FIRST
//     call of an operation.
//   * If that key has a settled verdict on file — fresh within the TTL — a
//     replay returns the SAME verdict without requiring another payment.
//   * TTL is short (10 min), replays are capped (3), the store is small.
//   * The key is the ONLY replay credential. It is caller-chosen and secret;
//     anyone who presents it can replay the verdict for free, so callers should
//     not log it publicly. No header-derived payer identity is trusted here.
//   * There is no content-hash companion alias. A content hash is public, so
//     deriving a second credential from it turns "known body" into "free read".
//     A token returned only in the original response cannot help a caller whose
//     response was lost, which is the whole point of recovery. The original key
//     is the only secret that survives a lost response, so it is the only one.
//   * A settled record always retains the settlement-promoted payer (when the
//     facilitator supplied one) as `verified_payer` for audit. It is not used to
//     authorize a replay from an unverified header.
//
// Every paid response also carries a standard evidence bundle:
//   requestHash (sha256 of the canonical request), responseHash (sha256 of the
//   response body excluding evidence_bundle/recovery keys), pinned block, mode,
//   timestamps. Receivers can recompute and verify both hashes; the canonical
//   form is: JSON keys sorted recursively, no whitespace (see canonicalStable).

import { createHash, randomUUID } from "node:crypto";

export const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000;   // 10 minutes
export const IDEMPOTENCY_MAX_REPLAYS = 3;
export const IDEMPOTENCY_MAX_KEYS = 1000;

// The idempotency key is a bearer credential: anyone who presents it can replay
// a settled verdict until the TTL/replay cap. Reject low-entropy keys before
// they can be used, while keeping "no key" exactly as it was.
const UUID_V4_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UUID_SHAPE_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const URL_SAFE_KEY_RE = /^[A-Za-z0-9_-]+$/;
const MIN_IDEMPOTENCY_KEY_LENGTH = 32;
const MIN_IDEMPOTENCY_DISTINCT = 16;

const SEQUENTIAL_SOURCES = [
  "0123456789",
  "abcdefghijklmnopqrstuvwxyz",
  "abcdefghijklmnopqrstuvwxyz0123456789",
  "abcdefghijklmnopqrstuvwxyz1234567890",
  "0123456789abcdefghijklmnopqrstuvwxyz",
];

function isRepeatedBlock(value) {
  for (let size = 1; size <= value.length / 2; size++) {
    if (value.length % size !== 0) continue;
    if (value.slice(0, size).repeat(value.length / size) === value) return true;
  }
  return false;
}

function isSequentialPattern(value) {
  const lower = value.toLowerCase();
  return SEQUENTIAL_SOURCES.some((source) => {
    const repeated = source.repeat(Math.ceil(lower.length / source.length) + 1);
    return repeated.includes(lower) || [...repeated].reverse().join("").includes(lower);
  });
}

/**
 * Validate a caller-supplied idempotency key.
 *
 * Accepted:
 *   - a UUID v4, or
 *   - at least 32 URL-safe base64/hex characters with at least 16 distinct
 *     characters, not a repeated block and not a sequential pattern.
 *
 * Returns `{ ok: true, key }` or `{ ok: false, message }`. The message never
 * contains the key.
 */
export function validateIdempotencyKey(raw) {
  const key = String(raw ?? "").trim();
  if (!key) return { ok: false, message: "idempotency key is empty" };
  if (UUID_V4_RE.test(key)) return { ok: true, key };
  if (UUID_SHAPE_RE.test(key)) {
    return {
      ok: false,
      message:
        "idempotency key must be a UUID v4; use crypto.randomUUID() (or at least 32 URL-safe random characters with at least 16 distinct characters)",
    };
  }

  if (key.length < MIN_IDEMPOTENCY_KEY_LENGTH) {
    return {
      ok: false,
      message:
        "idempotency key is too short; use crypto.randomUUID() or at least 32 URL-safe characters (A-Z, a-z, 0-9, _, -) with at least 16 distinct characters",
    };
  }
  if (!URL_SAFE_KEY_RE.test(key)) {
    return {
      ok: false,
      message:
        "idempotency key must be URL-safe (A-Z, a-z, 0-9, _, -); use crypto.randomUUID() or a base64url/hex value",
    };
  }
  if (new Set(key).size < MIN_IDEMPOTENCY_DISTINCT) {
    return {
      ok: false,
      message:
        "idempotency key has too little entropy; use crypto.randomUUID() or a random value with at least 16 distinct characters",
    };
  }
  if (isRepeatedBlock(key) || isSequentialPattern(key)) {
    return {
      ok: false,
      message:
        "idempotency key looks sequential or repeated; use crypto.randomUUID() or a cryptographically random value",
    };
  }
  return { ok: true, key };
}
// Once an answer can no longer be replayed (window over, or replays used), a
// tombstone is kept for this long: which payment bought it, and its hash. The
// paywall re-arms (anything else would be a free-measure loophole), but the 402
// says "already paid" before anything is signed (alreadyPaid), and an answer
// bought again carries a typed `recovery.remeasured` signal.
// Feedback: prismdeadlines, Oct 2026; x402 #4774, Dec 2026.
export const IDEMPOTENCY_REMEASURE_MS = 6 * 60 * 60 * 1000;  // 6 hours

const settled = new Map();    // key -> entry (shared between aliases; settled flag gates replayability)
// key -> { responseHash, settledAt, expiredAt, reason, requestHash, settlement, payment }
const tombstones = new Map();
const MAX_TOMBSTONES = 4000;

// ------------------------------------------------------------- durability --
// When RECOVERY_DB_PATH is set, the maps above are write-through backed by a
// SQLite store (src/recovery-store.mjs): a staged record is committed to disk
// BEFORE the settlement call, and promotion/abandon/expiry are mirrored, so a
// restart cannot cause a double charge. Without the variable, behavior is
// exactly the historical memory-only one (all existing semantics and tests).
import {
  initRecoveryStore, loadRecoveryFromDb, listStagedEntries,
  stageEntry, promoteEntry, abandonEntry, evictEntry, updateEntry,
  tombstoneSet as storeTombstoneSet, tombstoneDelete as storeTombstoneDelete,
  storeHealth,
} from "./recovery-store.mjs";
import { logError, logWarn } from "./log.mjs";

const RECOVERY_DB_PATH = process.env.RECOVERY_DB_PATH || null;
let storeReady = false;
if (RECOVERY_DB_PATH) {
  const opened = initRecoveryStore(RECOVERY_DB_PATH);
  if (opened.ok) {
    storeReady = true;
    const loaded = loadRecoveryFromDb();
    if (loaded) {
      // The alias rows are the authority for alias membership after a restart;
      // entry objects stay shared per operation, exactly like in memory.
      for (const [opId, entry] of loaded.entries) {
        entry.aliases = loaded.aliases.get(opId) || [];
        for (const k of entry.aliases) settled.set(k, entry);
      }
      for (const [k, t] of loaded.tombstones) tombstones.set(k, t);
    }
  } else {
    logError(
      `REFUSING memory-only fallback: the recovery store failed to open (${opened.error?.message ?? opened.error}). Paid routes will fail closed (503 recovery_unavailable) until it is healthy.`,
    );
  }
}

export function recoveryStoreHealth() {
  return { ...storeHealth(), ready: storeReady };
}

// A staged entry may only be dropped/aged out when its payment is KNOWN not to
// have settled. In memory-only mode there is no durable state to protect, so
// the historical TTL applies; in durable mode only a definitive on-chain
// reconciliation ("not settled") may expire a staged record — anything else
// stays pending (fail closed) rather than risking a second payment.
function entryCanExpire(e) {
  // A settlement attempt that was dispatched, and an operation whose outcome
  // cannot be proven, are never aged out on a timer: the record may be the
  // only copy of a paid response. This applies in every mode, including the
  // memory-only demo, where it is the one protection against "expire into
  // charge again".
  if (e.state === "settling" || e.state === "stuck") return false;
  if (!storeReady) return true;
  return e.reconciled === "not_settled";
}

function dropEntryFromMemory(e) {
  for (const a of e.aliases) {
    if (settled.get(a) === e) settled.delete(a);
    inFlight.delete(a);
  }
}
// In-process request reservations. This closes the concurrent-request window:
// the first same-key request reserves the key before the paywall, and a second
// request gets a typed pending response instead of doing the work twice.
// Reservations are process-local and disappear on restart, like the records.
const inFlight = new Map();   // key -> { token, requestHash, at }
// Staged entries live at most this long before being silently dropped. A
// staged record was never settled — if the settle outcome is lost (SettleError,
// transport loss in our own tests, facilitator outage), the record MUST NOT
// become replayable: fail closed, not free. Feedback: SameDayDesk trace against
// cd59b105 (recovery recorded before settlement success), Oct 2026.
export const IDEMPOTENCY_STAGE_TTL_MS = 5 * 60 * 1000;
// How long the chain must stay unreadable before an operation is called stuck.
export const UNREADABLE_LIMIT_MS = 5 * 60 * 1000;
// Declared in the 402, so it holds on every path, restarts included: no
// operation is called unresolved sooner than this after it was staged.
export const UNRESOLVED_NOT_BEFORE_MS = IDEMPOTENCY_STAGE_TTL_MS + UNREADABLE_LIMIT_MS;

// The waiting terms, stated in the 402 so a buyer reads them BEFORE signing
// (x402 #4293). Built from the same constants the server runs on, so the terms
// and the behaviour cannot drift. `info` is static: clients echo it back and the
// SDK refuses a payment whose echo differs from what was offered.
export function recoveryTerms() {
  return {
    info: {
      idempotencyHeader: "x-idempotency-key",
      replayWindowSeconds: IDEMPOTENCY_TTL_MS / 1000,
      maxReplays: IDEMPOTENCY_MAX_REPLAYS,
      inFlight: { status: 409, conflict: "operation_in_flight", retryAfterSeconds: 1 },
      // Without a restart, the payment chain is first read after this long.
      firstChainReadAfterSeconds: IDEMPOTENCY_STAGE_TTL_MS / 1000,
      // If the chain cannot be read, the 503 comes no earlier than this, and
      // only while the caller keeps retrying.
      unprovable: { status: 503, code: "payment_unresolved", notBeforeSeconds: UNRESOLVED_NOT_BEFORE_MS / 1000 },
    },
    schema: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        idempotencyHeader: { type: "string" },
        replayWindowSeconds: { type: "integer" },
        maxReplays: { type: "integer" },
        inFlight: { type: "object" },
        firstChainReadAfterSeconds: { type: "integer" },
        unprovable: { type: "object" },
      },
      required: ["idempotencyHeader", "firstChainReadAfterSeconds", "unprovable"],
    },
  };
}
// `signature` is added to the answer after it is staged (server.mjs sendSigned).
const PROJECTED_KEYS = ["evidence_bundle", "recovery", "elapsedMs", "cache", "operationId", "signature"];

// ONE projection. Every hash verify402 advertises or stores comes from this
// function: the evidence bundle a receiver recomputes, the record used for
// promotion, and the published replayResponseHash. Two projections that drift
// apart by a single key make every advertised hash unverifiable, so there is
// exactly one place that decides what the hash covers.
export function projectionCore(payload) {
  const core = { ...payload };
  for (const k of PROJECTED_KEYS) delete core[k];
  return core;
}

function projectionHash(payload) {
  return sha256Hex(canonicalStable(projectionCore(payload)));
}

// Injectable clock for tests.
let nowFn = () => Date.now();
export function _setNow(fn) { nowFn = fn; }

// Canonical stringify: keys sorted recursively, no whitespace. The same
// function is documented (in README) as the way to recompute hashes, so it
// must stay plain and deterministic.
export function canonicalStable(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return "[" + value.map(canonicalStable).join(",") + "]";
  const keys = Object.keys(value).sort();
  return "{" + keys.map((k) => JSON.stringify(k) + ":" + canonicalStable(value[k])).join(",") + "}";
}

export function sha256Hex(str) {
  return createHash("sha256").update(str).digest("hex");
}

// sha256 over the canonical form of the request that produced the verdict.
export function requestHash(route, body) {
  return sha256Hex(canonicalStable({ route, body: body ?? {} }));
}

// Stage a verdict under a caller key. THE RECORD IS NOT REPLAYABLE YET: the
// caller must either pay through x402 (the `onAfterSettle` hook in server.mjs
// promotes the entry once the facilitator confirms the settlement), or run in
// BYPASS mode (settledNow: true, local testing only — loud warnings upstream).
//
// One key, one entry. The old content-hash companion is deliberately gone: a
// companion key derived from public request content is a second credential, and
// it made a settled verdict readable by anyone who could reproduce the body.
//
// Every operation gets a server-generated `operationId`, embedded in the
// response under `recovery.operationId` (excluded from the projection hash).
// The settlement hook promotes by THAT identity — never by response bytes
// alone, because two different operations can produce byte-identical output
// (review: NSPG13 on x402-foundation/x402#3848, Oct 2026).
// The responseHash is computed from a copy of payload with `recovery.operationId`
// removed, so it stays stable across operations that embed their own identity.
export function recordSettlement(key, payload, _companionKey = null, {
  settledNow = false,
  requestHash: operationRequestHash = null,
  operationId = randomUUID(),
  // How to re-check this payment on-chain if the process restarts before the
  // settle hook fires. Shape: { chainId, token, payer, nonce, validBefore,
  // network }. Extracted by server.mjs from the verified x-payment header —
  // never part of the response payload or its hash.
  paymentRef = null,
} = {}) {
  // The projection strips `recovery` (and `operationId`) entirely, so the hash
  // is stable regardless of what operationId the caller or server attaches.
  const responseHash = projectionHash(payload);

  // Embed the operation identity in the response so the settlement hook can
  // match it exactly. `recovery` is excluded from the projection, so this
  // does not change responseHash.
  payload.recovery = { ...(payload.recovery || {}), operationId };
  const t = nowFn();
  const entry = {
    payload, responseHash, operationId,
    requestHash: operationRequestHash,
    verified_payer: null,
    settlement: null,
    settled: settledNow ? true : false,
    // Lifecycle: "staged" -> "settling" -> "settled", or "stuck".
    // `settling` is written by the onBeforeSettle hook, before the facilitator
    // call; `stuck` means the outcome can be proven on neither side.
    state: settledNow ? "settled" : "staged",
    // Filled in by the settle hooks: null before dispatch, "unknown" once the
    // dispatch-without-result marker is written, then "success"/"failed" when
    // the facilitator result is handled. Never inferred from caller headers.
    settleOutcome: null,
    stagedAt: t,
    settledAt: settledNow ? t : null,
    replays: 0,
    aliases: [key].filter(Boolean),
    paymentRef: paymentRef ?? null,
  };
  // WRITE-AHEAD: the staged record is committed to disk here — BEFORE the x402
  // middleware submits the settlement (which happens after this handler
  // returns). If the journaling fails, the paid route fails closed (503
  // recovery_unavailable) instead of reaching an unrecorded settlement.
  stageEntry(entry); // no-op when the store is disabled; throws when enabled+broken
  // staged-entry GC: drop staged records that were never promoted — but only
  // when their payment is known not to have settled (reconciliation), never
  // "silently expire into charge again" while the outcome is unknown.
  for (const [k, e] of settled) {
    if (!e.settled && t - e.stagedAt > IDEMPOTENCY_STAGE_TTL_MS && entryCanExpire(e)) {
      dropEntryFromMemory(e);
      evictEntry(e.operationId);
    }
  }
  if (settled.size >= IDEMPOTENCY_MAX_KEYS && !settled.has(key)) {
    // drop the oldest entry; the store is a cache, not a ledger. Only an
    // entry that may expire may be evicted: an unresolved staged payment
    // cannot be discarded to make room.
    for (const k of settled.keys()) {
      const oe = settled.get(k);
      if (oe && entryCanExpire(oe)) {
        if (oe.settled) {
          retire(oe, "window_expired");
        } else {
          for (const a of oe.aliases) if (settled.get(a) === oe) settled.delete(a);
          evictEntry(oe.operationId);
        }
        break;
      }
    }
  }
  for (const k of entry.aliases) {
    // A fresh settlement re-opens the window. Until it has settled, the
    // earlier payment is still the last one that bought an answer.
    if (settledNow) forgetTombstone(k);
    inFlight.delete(k);
    settled.set(k, entry);
  }
  return { responseHash, operationId };
}

// Is this payment already behind another operation? One payment buys one
// answer: without this, the same proof sent at once under two keys leaves a
// second record that the chain would later report as paid.
export function paymentInUse(ref) {
  return uniqueEntries().some((e) => samePayment(ref, e.paymentRef));
}

function samePayment(a, b) {
  if (!a || !b) return false;
  return Boolean((a.nonce && b.nonce && String(b.nonce).toLowerCase() === String(a.nonce).toLowerCase()
      && String(b.payer).toLowerCase() === String(a.payer).toLowerCase())
    || (a.txHash && b.txHash === a.txHash));
}

const settlementOf = (entry) => ({
  transaction: entry.settlement?.transaction ?? null,
  network: entry.settlement?.network ?? null,
});

// A settled answer that can no longer be replayed. The tombstone is written
// first: a crash in between leaves both, never neither.
function retire(entry, reason) {
  const t = nowFn();
  for (const [key, old] of tombstones) if (t - old.expiredAt > IDEMPOTENCY_REMEASURE_MS) forgetTombstone(key);
  const { nonce, payer, txHash } = entry.paymentRef ?? {};
  for (const key of entry.aliases) {
    if (settled.get(key) === entry) settled.delete(key);
    while (tombstones.size >= MAX_TOMBSTONES) forgetTombstone(tombstones.keys().next().value);
    const tombstone = {
      responseHash: entry.responseHash, settledAt: entry.settledAt, expiredAt: t,
      reason, requestHash: entry.requestHash ?? null, settlement: settlementOf(entry),
      payment: nonce || txHash ? { nonce, payer, txHash } : null,
    };
    tombstones.set(key, tombstone);
    storeTombstoneSet(key, tombstone);
  }
  evictEntry(entry.operationId);
}

function forgetTombstone(key) {
  if (tombstones.delete(key)) storeTombstoneDelete(key);
}

function liveTombstone(key) {
  const t = tombstones.get(key);
  if (!t) return null;
  if (nowFn() - t.expiredAt <= IDEMPOTENCY_REMEASURE_MS) return t;
  forgetTombstone(key);
  return null;
}

// Was this call, or this exact payment, already paid for? Asked only when a 402
// is about to go out, so a buyer reads it before signing again. By key: the
// caller holds the secret, so it also gets the hash of its answer. By payment:
// anyone can present a proof, so only what the chain already shows is said.
export function alreadyPaid({ key = null, requestHash: operationRequestHash = null, ref = null } = {}) {
  const describe = (reason, settledAt, settlement, extra = {}) => ({
    reason,
    transaction: settlement?.transaction ?? null,
    network: settlement?.network ?? null,
    paidAt: settledAt ? new Date(settledAt).toISOString() : null,
    ...extra,
  });
  const own = key ? liveTombstone(key) : null;
  if (own && (!own.requestHash || !operationRequestHash || own.requestHash === operationRequestHash)) {
    return describe(own.reason ?? "window_expired", own.settledAt, own.settlement, { previousResponseHash: own.responseHash });
  }
  if (!ref) return null;
  const entry = uniqueEntries().find((e) => e.settled && samePayment(ref, e.paymentRef));
  if (entry) return describe("payment_already_used", entry.settledAt, entry.settlement);
  for (const k of [...tombstones.keys()]) {
    const t = liveTombstone(k);
    if (t && samePayment(ref, t.payment)) return describe("payment_already_used", t.settledAt, t.settlement);
  }
  return null;
}

// Promote a staged record to settled. Called from the x402 `onAfterSettle`
// hook with the final response body and the facilitator's settle result.
// Promotion requires ALL of:
//   1. the body names an operationId (fail closed without it),
//   2. a confirmed settlement (success + transaction reference),
//   3. exactly one staged entry with that operationId,
//   4. the projected bytes still match that entry (additional check),
//   5. if the entry already carries a verified payer, the settlement must agree.
// The settlement's payer is stored as `verified_payer` for audit. It does not
// authorize replays from a raw header; the caller's key does that.
// Response-hash equality alone is never enough: two operations can legitimately
// return identical bytes, and settling one must not promote the other.
export function promoteSettlement(body, settlement) {
  let obj = null;
  if (body && typeof Buffer !== "undefined" && Buffer.isBuffer(body)) {
    try { obj = JSON.parse(body.toString("utf8")); } catch { return 0; }
  } else if (typeof body === "string") {
    try { obj = JSON.parse(body); } catch { return 0; }
  } else if (body && typeof body === "object") {
    obj = body;
  }
  if (!obj) return 0;

  const opId = obj?.recovery?.operationId;
  if (typeof opId !== "string" || !opId) return 0;
  if (!settlement || settlement.ok !== true) return 0;
  if (typeof settlement.transaction !== "string" || !settlement.transaction) return 0;

  const h = projectionHash(obj);
  const matches = [];
  for (const e of new Set(settled.values())) {
    if (e.operationId === opId) matches.push(e);
  }
  if (matches.length !== 1) return 0;           // ambiguous or unknown: fail closed
  const e = matches[0];
  if (e.settled) return 0;
  // The success hook may follow a normal "unknown" dispatch. It must never
  // override a recorded failure or an unrecognized outcome.
  if (e.settleOutcome === "failed"
      || (e.settleOutcome != null && e.settleOutcome !== "unknown" && e.settleOutcome !== "success")) return 0;
  if (e.responseHash !== h) return 0;           // bytes changed since staging

  const payer = typeof settlement.payer === "string" && settlement.payer.trim()
    ? settlement.payer.trim().toLowerCase()
    : null;
  if (e.verified_payer && e.verified_payer !== payer) return 0;

  const t = nowFn();
  e.settled = true;
  e.state = "settled";
  e.settledAt = t;
  e.verified_payer = payer;
  e.identity = payer ? "settlement_payer" : "settlement_only";
  e.settleOutcome = "success";
  e.settlement = {
    transaction: settlement.transaction,
    network: settlement.network ?? null,
    payer: settlement.payer ?? null,
  };
  for (const a of e.aliases) forgetTombstone(a);
  // Mirror to the durable store (best-effort): if this write fails, the row
  // stays 'staged' on disk, so a restart answers pending — fail closed, never
  // double-chargeable — and the unhealthy flag 503s paid routes meanwhile.
  promoteEntry(e.operationId, e);
  return 1;
}

// Reserve a key for one in-process request. Returns:
//   { token }                 this request owns the key
//   { pending: true }         another request is already working on it
//   { conflict: "request_mismatch" } same key, different request content
//   null                      no key supplied
// A reservation is released when the server ends the response (never because the
// caller hung up), when the verdict is staged, or when the process restarts. It is not a durable lock.
export function reserveRecovery({ key, requestHash: operationRequestHash = null } = {}) {
  if (!key) return null;
  const t = nowFn();
  const existing = inFlight.get(key);
  if (existing) {
    if (operationRequestHash && existing.requestHash && operationRequestHash !== existing.requestHash) {
      return { conflict: "request_mismatch" };
    }
    if (t - existing.at <= IDEMPOTENCY_STAGE_TTL_MS) return { pending: true };
    inFlight.delete(key); // stale reservation; let a retry proceed
  }
  const token = randomUUID();
  inFlight.set(key, { token, requestHash: operationRequestHash, at: t });
  return { token };
}

// Release only the reservation this request owns. A late finish from an old
// request must not clear a newer reservation for the same key.
export function releaseRecovery(key, token) {
  const existing = key ? inFlight.get(key) : null;
  if (!existing) return false;
  if (token && existing.token !== token) return false;
  inFlight.delete(key);
  return true;
}

// Drop a staged entry when the settlement is explicitly known to have failed.
// The caller can then retry with the same key instead of waiting for the
// stage TTL. A settled entry is never removed here.
export function abandonSettlement(body) {
  let obj = null;
  if (body && typeof Buffer !== "undefined" && Buffer.isBuffer(body)) {
    try { obj = JSON.parse(body.toString("utf8")); } catch { return 0; }
  } else if (typeof body === "string") {
    try { obj = JSON.parse(body); } catch { return 0; }
  } else if (body && typeof body === "object") {
    obj = body;
  }
  const opId = obj?.recovery?.operationId;
  if (typeof opId !== "string" || !opId) return 0;
  let removed = 0;
  for (const [k, e] of settled) {
    if (e.operationId === opId && !e.settled) {
      // Record the outcome before deleting. If the durable delete fails, the
      // surviving row says "failed", so a restart can never replay it.
      e.settleOutcome = "failed";
      updateEntry(opId, e);
      dropEntryFromMemory(e);
      abandonEntry(opId); // durable mirror; a failed delete leaves the row pending (fail closed)
      removed = 1;
    }
  }
  return removed;
}

// Resolve the durable settle outcome. Legacy rows predating this field are only
// trusted as "dispatched, outcome unknown" when they carry the dispatch marker
// written by markSettling (state `settling` + `settlingAt`). Anything else fails
// closed: no stored-response replay from an unrecorded settle outcome.
function settleOutcomeOf(entry) {
  if (entry.settleOutcome === "unknown" || entry.settleOutcome === "success" || entry.settleOutcome === "failed") {
    return entry.settleOutcome;
  }
  if (entry.state === "settling" && Number.isFinite(entry.settlingAt)) return "unknown";
  return "none";
}

// Decide what an incoming request may do with an idempotency key. Returns
// `{ hit }` (replay), `{ pending }` (settlement still unresolved),
// `{ conflict }` (reject BEFORE payment or replay), or null (not recoverable
// — continue to the paywall).
//
// Authorization is possession of the original key, full stop. The key is bound
// to the operation's request fingerprint, so reusing it for different content
// is a conflict rather than a wrong answer. No payer scope is read from
// `x-payment`, `payment-signature`, or any other caller-controlled header:
// `authorization.from` is unverified at this layer, and treating it as an
// identity was C-1. The settled record's `verified_payer` comes only from the
// facilitator's settlement result.
export function lookupRecovery({
  key,
  requestHash: operationRequestHash = null,
} = {}) {
  const entry = key ? settled.get(key) : null;
  if (!entry) return null;
  if (operationRequestHash && entry.requestHash && operationRequestHash !== entry.requestHash) {
    return { conflict: "request_mismatch" };
  }
  // Absolute safety gate: a recorded facilitator failure is never replayable,
  // even if another code path later marked the row settled.
  if (entry.settleOutcome === "failed") {
    return { pending: "payment_unresolved", reason: "settlement_failed" };
  }
  if (entry.settleOutcome != null
      && entry.settleOutcome !== "unknown" && entry.settleOutcome !== "success") {
    return { pending: "payment_unresolved", reason: "invalid_settle_outcome" };
  }
  if (!entry.settled) {
    if (entry.state === "stuck") {
      // Neither side provable: retain the record, keep the key blocked, and
      // answer 503 payment_unresolved (no Retry-After: the block is not time
      // based). The operator has been alarmed by markStuck().
      return {
        pending: "payment_unresolved",
        operationId: entry.operationId,
        reason: entry.stuckReason || "settlement outcome could not be proven",
        // The 402 states the earliest this can happen; this is when it did.
        unresolved: {
          operationId: entry.operationId,
          resource: entry.payload?.evidence_bundle?.route ?? null,
          stagedAt: new Date(entry.stagedAt).toISOString(),
          unresolvedAt: entry.stuckAt ? new Date(entry.stuckAt).toISOString() : null,
          // "Looked and still unknown" is not "nobody has looked since".
          lastCheckedAt: entry.lastCheck ? new Date(entry.lastCheck.at).toISOString() : null,
          lastCheckResult: entry.lastCheck?.result ?? "never_checked",
          lastCheckNumber: entry.lastCheck?.number ?? 0,
          // Chain time the last check read up to; null when it read nothing.
          lookupCoveredThrough: entry.lastCheck?.coveredThrough ? new Date(entry.lastCheck.coveredThrough).toISOString() : null,
        },
      };
    }
    // A durable `settling` marker with outcome "unknown" means the settlement
    // was dispatched before the crash (timeout / lost hook) and the stored
    // response is the only copy of the result. If this rail cannot be re-read,
    // fail closed on *charging* (never call the facilitator or run the handler
    // again) but fail open on delivery: promote once and replay that exact
    // stored response. A recorded "failed" or any other outcome stays blocked.
    if (entry.state === "settling" && entry.payload
        && nowFn() - entry.stagedAt <= IDEMPOTENCY_STAGE_TTL_MS
        && settleOutcomeOf(entry) === "unknown"
        && (!paymentChecker || !isCheckablePaymentRef(entry.paymentRef))) {
      const ref = entry.paymentRef ?? {};
      const t = nowFn();
      entry.settleOutcome = "unknown";
      entry.settled = true;
      entry.state = "settled";
      entry.settledAt = t;
      entry.settlement = {
        transaction: null,
        network: ref.network ?? null,
        payer: null,
        reconciled: "dispatched_settling_unreadable_rail",
        note: "promoted after restart: settlement was dispatched before the crash and the rail could not be re-read; stored response replayed once, no second settlement attempted",
      };
      promoteEntry(entry.operationId, entry);
      notifyRecovered(entry);
      const promotedHit = replayFor(key);
      if (promotedHit) return { hit: promotedHit };
    }
    // A staged entry means the handler ran and its settlement is still
    // unresolved (or failed without an explicit failure hook). Do not let a
    // retry do the work again while that outcome is unknown.
    //
    // Durable mode: a staged entry whose stage TTL has passed must NOT simply
    // expire into "charge again". The payment may already have settled (lost
    // settle hook). The entry stays pending and a reconciliation check —
    // EIP-3009 authorizationState on the token contract — decides: consumed
    // => promote to settled (replayable); past validBefore and not consumed
    // => definitive not-settled, expire; check unavailable/failed => stay
    // pending (the route answers recovery_unavailable rather than pay again).
    if (nowFn() - entry.stagedAt > IDEMPOTENCY_STAGE_TTL_MS && !entryCanExpire(entry)) {
      return { pending: "reconciliation_required", stale: true, operationId: entry.operationId };
    }
    if (nowFn() - entry.stagedAt > IDEMPOTENCY_STAGE_TTL_MS) {
      dropEntryFromMemory(entry);
      evictEntry(entry.operationId);
      return null;
    }
    return { pending: "settlement_pending" };
  }
  const hit = replayFor(key);
  return hit ? { hit } : null;
}

// Look up a replayable verdict. Applies the settled gate, TTL and replay cap.
// Expired SETTLED keys move to the tombstone map instead of vanishing.
// Staged-but-unpromoted entries are invisible here.
export function replayFor(key) {
  const entry = settled.get(key);
  if (!entry || !entry.settled) {
    // staged entries age out only when their payment is known not settled:
    // nothing was ever settled, so there is no "lost verdict" to report.
    if (entry && !entry.settled && nowFn() - entry.stagedAt > IDEMPOTENCY_STAGE_TTL_MS && entryCanExpire(entry)) {
      dropEntryFromMemory(entry);
      evictEntry(entry.operationId);
    }
    if (!entry) return null;
    if (!entry.settled) return null;
  }
  if (nowFn() - entry.settledAt > IDEMPOTENCY_TTL_MS) {
    retire(entry, "window_expired");
    return null;
  }
  if (entry.replays >= IDEMPOTENCY_MAX_REPLAYS) {
    retire(entry, "replays_used");
    return null;
  }
  entry.replays += 1;
  updateEntry(entry.operationId, entry); // durable replay counter
  return {
    payload: entry.payload, responseHash: entry.responseHash, replays: entry.replays,
    settlement: settlementOf(entry), // the payment that bought this answer
  };
}

// Typed signal: if this key has a tombstone (verdict existed, window expired or
// replays used) we give the caller what it lost — the response hash —
// so the next remeasure can be flagged instead of silent. Tombstones expire.
export function expiredRecoveryInfo(key) {
  const t = liveTombstone(key);
  if (!t) return null;
  return {
    previousResponseHash: t.responseHash,
    expiredAt: new Date(t.expiredAt).toISOString(),
    reason: t.reason ?? "window_expired",
  };
}

// ------------------------------------------------- payment reconciliation --
// Staged entries whose settle outcome was lost must not silently expire into
// "charge again". The codebase's available ground truth is the token contract
// itself: x402 v2 "exact" on EVM settles via EIP-3009 transferWithAuthorization,
// and the USDC contract exposes `authorizationState(authorizer, nonce)` — a
// free view call. Consumed => paid (promote to settled) or cancelled by the
// payer (never settles); the token's own event tells which (evm-payment.mjs). Not
// consumed at a block whose own timestamp has reached validBefore => the
// authorization can never settle now (definitively safe to expire). Otherwise
// the outcome is genuinely unknown and the record stays pending. This server's
// clock is never evidence: it can run ahead of the chain. Solana staged records are re-checked
// by the payer's signature and the transaction's blockhash expiry
// (solana-payment.mjs); a Solana record without those fields (older records,
// undecodable transactions) still fails closed (stays pending).
//
// The checker is injected (server.mjs wires the viem public client); tests
// inject a stub. It receives the paymentRef recorded at stage time and
// resolves true or { settled: true, transaction } (settled), "expired" (the
// rail proved it can never settle) or { coveredThrough } (not settled up to that chain time), or rejects when the check cannot be made.
let paymentChecker = null;
export function setRecoveryPaymentChecker(fn) {
  paymentChecker = fn;
}

// A reference the checker can actually answer for. EVM needs the EIP-3009
// authorization; Solana needs the payer's signature and the blockhash
// (server.mjs + solana-payment.mjs). A Solana record staged with only a
// txHash (older records, or a transaction that could not be decoded) is
// treated exactly as before: unreadable rail, fail closed.
export function isCheckablePaymentRef(ref) {
  if (!ref) return false;
  if (ref.rail === "svm" || (ref.txHash && !ref.nonce)) {
    return Boolean(ref.payerSigner && ref.payerSignature && ref.recentBlockhash);
  }
  return true;
}

const reconciling = new Set();     // operationIds with an attempt in flight
const reconcileFailures = new Map(); // operationId -> last failure reason
const reconcileAttempts = new Map(); // operationId -> number of failed attempts
const reconcileFirstFailure = new Map(); // operationId -> timestamp of first failure

// Operator-visible counters. `stuck` is the one state in which neither side of
// the control-10 invariant can be proven, so it must be counted and surfaced,
// never silently aged out (spec 0.9, §5.1(7)).
let stuckTotal = 0;
let settlingTotal = 0;
let unattributedSettles = 0;

function uniqueEntries() {
  return [...new Set(settled.values())];
}

export function recoveryObservability() {
  let unresolved = 0;
  let settling = 0;
  let stuck = 0;
  for (const e of uniqueEntries()) {
    if (e.settled) continue;
    unresolved += 1;
    if (e.state === "settling") settling += 1;
    if (e.state === "stuck") stuck += 1;
  }
  return {
    durable: storeReady,
    unresolved,
    settling,
    stuck,
    stuckTotal,
    settlingTotal,
    unattributedSettles,
    reconcilerFailures: reconcileFailures.size,
  };
}

// The identity of a settlement proof, used ONLY to match a dispatched attempt
// to the record it belongs to. Never an authorization credential.
//
// Four independent handles, because a wrong match is a double charge and a
// missed match is a permanently blocked key:
//   rawHash  sha256 of the exact PAYMENT-SIGNATURE header bytes (exact)
//   envHash  sha256 of the decoded proof envelope (survives re-serialization)
//   nonce    the EIP-3009 authorization nonce (EVM exact)
//   txHash   sha256 of the signed transaction (Solana exact)
function paymentIdentityOf(input) {
  const ctxLike = input && (input.paymentPayload || input.transportContext) ? input : { paymentPayload: input };
  const p = ctxLike.paymentPayload || {};
  const auth = p?.payload?.authorization ?? p?.authorization ?? null;
  const rawHeader = ctxLike?.transportContext?.request?.paymentHeader;
  return {
    rawHash: typeof rawHeader === "string" && rawHeader ? sha256Hex(rawHeader) : null,
    envHash: sha256Hex(canonicalStable(p)),
    nonce: typeof auth?.nonce === "string" ? auth.nonce.toLowerCase() : null,
    txHash: typeof p?.payload?.transaction === "string" ? sha256Hex(p.payload.transaction) : null,
  };
}

/**
 * Record that a settlement attempt is about to be dispatched (the `settling`
 * state). Called from the x402 `onBeforeSettle` hook — i.e. BEFORE the
 * facilitator call — because a crash between the call and the recording must
 * not leave a record that reads as never-attempted.
 *
 * Returns `{ matched, operationId? }`. `matched: 0` means no staged record
 * carries this payment (usually a call without an idempotency key: there is
 * nothing to protect). More than one match is ambiguous and throws.
 *
 * In durable mode the write is strict: if it does not land, this throws, and
 * the caller MUST abort the settlement (the staged record already exists, so
 * the caller's retry is answered 409 rather than charged twice).
 */
export function markSettling(input) {
  const id = paymentIdentityOf(input);
  const matches = [];
  for (const e of uniqueEntries()) {
    if (e.settled || !e.paymentRef) continue;
    const ref = e.paymentRef;
    if (id.nonce && ref.nonce && String(ref.nonce).toLowerCase() === id.nonce) { matches.push(e); continue; }
    if (id.txHash && ref.txHash && ref.txHash === id.txHash) { matches.push(e); continue; }
    if (id.rawHash && ref.proofHash && ref.proofHash === id.rawHash) { matches.push(e); continue; }
    if (ref.envHash && ref.envHash === id.envHash) { matches.push(e); continue; }
  }
  if (matches.length === 0) {
    // Counted only when there was something to protect. Most paid calls carry
    // no idempotency key, so counting those would make the alarm meaningless:
    // the signal is "a settlement happened while unresolved records existed,
    // and it could not be attributed to one of them".
    const hadUnresolved = uniqueEntries().some((e) => !e.settled);
    if (hadUnresolved) unattributedSettles += 1;
    return { matched: 0, hadUnresolved };
  }
  if (matches.length > 1) {
    throw new Error("a settlement attempt matched more than one staged operation; refusing to guess");
  }
  const entry = matches[0];
  if (entry.state !== "settling" && entry.state !== "stuck") {
    entry.state = "settling";
    entry.settlingAt = nowFn();
    settlingTotal += 1;
  }
  // Dispatch happened; the facilitator's answer has not been received. This is
  // the ONLY journal state that may become an unreadable-rail replay.
  entry.settleOutcome = "unknown";
  if (storeReady && updateEntry(entry.operationId, entry) === false) {
    throw new Error("the settlement attempt could not be recorded before dispatch");
  }
  return { matched: 1, operationId: entry.operationId };
}

// Neither side provable: retain the record, keep the key blocked, alarm.
function markStuck(entry, reason) {
  if (entry.state === "stuck") return entry;
  entry.state = "stuck";
  entry.stuckAt = nowFn();
  entry.stuckReason = reason;
  stuckTotal += 1;
  updateEntry(entry.operationId, entry);
  logError(
    `ALARM recovery stuck: operation ${entry.operationId} (${reason}). ` +
    "The record is retained, the key stays blocked, and retries answer 503 payment_unresolved. " +
    "Resolve it by hand: check the payment rail for this operation's authorization.",
  );
  return entry;
}

// When the payment chain was last asked about this operation, and what it said:
// "unreadable" or "not_settled" (read, but the payment can still land). Checks
// of one operation never overlap (`reconciling`), so the number orders them; the
// time never goes back, even if this server's clock does.
function noteCheck(entry, at, result, coveredThrough = null) {
  const last = entry.lastCheck;
  entry.lastCheck = { number: (last?.number ?? 0) + 1, at: Math.max(at, last?.at ?? 0), result, coveredThrough };
  updateEntry(entry.operationId, entry);
}

// Typed reconciliation status for the paid routes:
//   "ok"        the record resolved (settled or definitively expired)
//   "inflight"  an attempt is running — answer 409 operation_in_flight
//   "failed"    the last attempt errored — still 409 (it can still resolve);
//               only a persistent failure escalates to "stuck"
//   "stuck"     neither side provable — 503 payment_unresolved, no Retry-After
//   "unknown"   no attempt recorded — kick one off
export function reconciliationState(operationId) {
  const entry = findStagedEntry(operationId);
  if (entry?.state === "stuck") return "stuck";
  if (reconciling.has(operationId)) return "inflight";
  return reconcileFailures.has(operationId) ? "failed" : "unknown";
}

function findStagedEntry(operationId) {
  for (const e of new Set(settled.values())) {
    if (e.operationId === operationId) return e.settled ? null : e;
  }
  return null;
}

// Promote a staged entry using on-chain evidence (no facilitator result
// exists — the settle hook was lost). The evidence is recorded in
// `settlement.reconciled`, with the transaction when the chain named it;
// replayable exactly like a hook-promoted entry.
function promoteReconciled(entry, ref, transaction) {
  const t = nowFn();
  entry.settled = true;
  entry.state = "settled";
  entry.settledAt = t;
  entry.verified_payer = typeof ref.payer === "string" ? ref.payer.toLowerCase() : null;
  entry.identity = entry.verified_payer ? "settlement_payer" : "settlement_only";
  entry.settleOutcome = "success";
  entry.settlement = {
    transaction,
    network: ref.network ?? null,
    payer: ref.payer ?? null,
    reconciled: ref.rail === "svm" ? "solana_transaction" : "eip3009_authorizationState",
    note: "promoted without the facilitator's answer: the payment chain shows this payment went through",
  };
  for (const a of entry.aliases) forgetTombstone(a);
  promoteEntry(entry.operationId, entry);
  notifyRecovered(entry);
}

// Told about every answer released without the facilitator's settle result, so
// work that normally starts at settlement (switching on a watch) still starts.
let onRecovered = null;
export function setRecoveredListener(fn) { onRecovered = fn; }
function notifyRecovered(entry) {
  try { onRecovered?.(entry.payload, entry.settlement); } catch (e) { logError("[recovery] recovered-answer listener failed", e); }
}

// An unresolved operation is not a verdict on the payment: the chain may become
// readable later. Each retry may ask it again, at most once per interval. Only
// the chain's answer moves the record; until then it stays blocked.
const RECHECK_INTERVAL_MS = 30 * 1000;
const lastRecheck = new Map(); // operationId -> time
export async function recheckUnresolved(operationId) {
  const t = nowFn();
  if (!operationId || t - (lastRecheck.get(operationId) ?? -Infinity) < RECHECK_INTERVAL_MS) return null;
  lastRecheck.set(operationId, t);
  const outcome = await reconcileStagedEntry(operationId);
  if (!findStagedEntry(operationId)) lastRecheck.delete(operationId);
  return outcome;
}

// Re-check one staged operation against the chain. Returns:
//   "settled"       payment found on-chain; promoted, replayable
//   "expired_safe"  the rail proved it can never settle; record expired
//   "pending"       not settled, not proven dead; outcome unknown
//   "failed"        the check errored — fail closed
//   "unavailable"   no checker / no paymentRef (e.g. Solana) — fail closed
export async function reconcileStagedEntry(operationId) {
  const entry = findStagedEntry(operationId);
  if (!entry) return "settled_or_gone";
  const ref = entry.paymentRef;
  const mayGiveUp = nowFn() - entry.stagedAt >= UNRESOLVED_NOT_BEFORE_MS;
  if (!isCheckablePaymentRef(ref) || !paymentChecker) {
    const reason = "this rail's payment cannot be re-checked (no reconciliable reference for the operation)";
    reconcileFailures.set(operationId, reason);
    if (mayGiveUp) {
      markStuck(entry, reason);
      return "stuck";
    }
    return "unavailable";
  }
  if (reconciling.has(operationId)) return "inflight";
  reconciling.add(operationId);
  try {
    const t = nowFn();
    let answer;
    try {
      // true = settled; "expired" = the rail proved it can never settle (EVM:
      // unused at a block past validBefore; Solana: blockhash dead at finalized
      // and not found); anything else = unknown, still pending.
      answer = await paymentChecker(ref);
    } catch (e) {
      const reason = e?.message ?? String(e);
      noteCheck(entry, nowFn(), "unreadable");
      reconcileFailures.set(operationId, reason);
      reconcileAttempts.set(operationId, (reconcileAttempts.get(operationId) || 0) + 1);
      if (!reconcileFirstFailure.has(operationId)) reconcileFirstFailure.set(operationId, t);
      logWarn(`recovery reconciliation failed for ${operationId}: ${reason}`);
      // A transient provider failure can still resolve, so it stays 409. Only
      // a persistent failure past the point where the outcome was knowable is
      // escalated to `stuck` (neither side provable, record retained, alarmed).
      const attempts = reconcileAttempts.get(operationId) || 0;
      const sinceFirst = t - (reconcileFirstFailure.get(operationId) || t);
      if (mayGiveUp && attempts >= 3 && sinceFirst >= UNREADABLE_LIMIT_MS) {
        markStuck(entry, `on-chain reconciliation failed ${attempts} times: ${reason}`);
        return "stuck";
      }
      return "failed";
    }
    reconcileFailures.delete(operationId);
    reconcileAttempts.delete(operationId);
    reconcileFirstFailure.delete(operationId);
    if (answer === true || answer?.settled === true) {
      promoteReconciled(entry, ref, answer.transaction ?? null);
      return "settled";
    }
    if (answer === "expired") {
      entry.reconciled = "not_settled";
      dropEntryFromMemory(entry);
      evictEntry(entry.operationId);
      return "expired_safe";
    }
    // A read that cannot say how far it reached is not evidence of absence.
    const coveredThrough = answer?.coveredThrough ?? null;
    noteCheck(entry, nowFn(), coveredThrough ? "not_settled" : "unreadable", coveredThrough);
    return "pending"; // outcome unknown: stays pending, fail closed
  } finally {
    reconciling.delete(operationId);
  }
}

// Startup pass: reconcile every staged record loaded from the store. Runs
// before listen() in server.mjs; bounded by the staged-row count (<= key cap).
export async function reconcileStagedOnStartup() {
  if (!storeReady) return 0;
  const staged = listStagedEntries();
  if (staged === null) return 0; // store read failed: unhealthy, lookups fail closed
  let n = 0;
  for (const e of staged) {
    if (e.settled) continue;
    const r = await reconcileStagedEntry(e.operationId);
    n += 1;
    if (r !== "settled") {
      logWarn(`recovery startup: staged operation ${e.operationId} reconciles as ${r}`);
    }
  }
  return n;
}

// Standard evidence bundle on every paid response. responseHash uses the SAME
// projection as recordSettlement (evidence_bundle, recovery, cache, elapsedMs
// excluded) — one projection everywhere, so any receiver recomputing per the
// documented recipe gets the same number from the first paid response, the
// replayed response and every response in between. (SameDayDesk: the two
// projections previously disagreed and the advertised hash was ambiguous.)
export function evidenceBundle({ route, body, pinnedBlock, payload }) {
  return {
    spec: "verify402/evidence-bundle@1",
    route,
    requestHash: requestHash(route, body),
    // Same projection as recordSettlement, by construction: a receiver that
    // re-runs the documented recipe on the body it received gets this number.
    responseHash: projectionHash(payload),
    pinnedBlock: pinnedBlock ?? null,
    mode: process.env.X402_MODE === "mainnet" ? "mainnet" : "testnet",
    createdAt: new Date().toISOString(),
    payment: { protocol: "x402", scheme: "exact", answerIn: "settlement response body" },
    recompute: "sha256 of sha256-canonical JSON (keys sorted, no whitespace) of the response body excluding evidence_bundle, recovery, cache, elapsedMs, operationId, and signature; requestHash covers { route, body }",
  };
}
