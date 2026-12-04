// Emergency stop: a short list of contracts that must not receive a signature
// right now (an exploited router, a drainer contract, a hijacked spender).
// While a contract is flagged, every transaction intent that calls it,
// approves it as a spender, or sends funds to it gets BLOCK with
// contract_flagged_unsafe, within one request of the flag being set.
//
// Who can flag:
//   - the operator (VERIFY402_ADVISORY_TOKEN), any contract;
//   - a contract owner holding an owner key (VERIFY402_ADVISORY_KEYS, a JSON
//     file of { name, tokenSha256, contracts: [{ chainId, address }] }), only
//     the contracts listed for that key.
// Keys are stored as sha256 hashes only; the plain key never touches disk here.
//
// Lookups read the database on every call (an indexed primary-key read), so a
// flag set by one process is seen by every other process at once.
//
// What it does not do: flag anything on its own, judge whether a flag is
// right, or protect a signature made without asking the gate.

import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { createHash, timingSafeEqual } from "node:crypto";

export const ADVISORY_SPEC = "verify402/advisory@1";
export const ADVISORY_REASON_CODE = "contract_flagged_unsafe";
const MAX_REASON = 280;
const LIFTED_SHOWN_MS = 30 * 24 * 60 * 60 * 1000;

export class AdvisoryError extends Error {
  constructor(status, code, message) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const sha256 = (s) => createHash("sha256").update(String(s)).digest();

export function normalizeAddress(value) {
  const s = String(value ?? "").trim();
  return /^0x[0-9a-fA-F]{40}$/.test(s) ? s.toLowerCase() : null;
}

function cleanReason(value) {
  const s = String(value ?? "")
    .replace(/[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁦-⁩]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return s.slice(0, MAX_REASON);
}

// ── store ───────────────────────────────────────────────────────────────

export function openAdvisoryStore(path = ":memory:") {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS advisories (
      chain_id INTEGER NOT NULL,
      address TEXT NOT NULL,
      reason TEXT NOT NULL,
      source TEXT NOT NULL,
      flagged_at INTEGER NOT NULL,
      lifted_at INTEGER,
      lifted_by TEXT,
      PRIMARY KEY (chain_id, address)
    );
    CREATE TABLE IF NOT EXISTS advisory_log (
      at INTEGER NOT NULL,
      action TEXT NOT NULL,
      chain_id INTEGER NOT NULL,
      address TEXT NOT NULL,
      source TEXT NOT NULL,
      reason TEXT
    );
  `);
  const q = {
    upsert: db.prepare(`INSERT INTO advisories (chain_id, address, reason, source, flagged_at, lifted_at, lifted_by)
                        VALUES (?, ?, ?, ?, ?, NULL, NULL)
                        ON CONFLICT (chain_id, address) DO UPDATE SET
                          reason = excluded.reason, source = excluded.source,
                          flagged_at = excluded.flagged_at, lifted_at = NULL, lifted_by = NULL`),
    lift: db.prepare("UPDATE advisories SET lifted_at = ?, lifted_by = ? WHERE chain_id = ? AND address = ? AND lifted_at IS NULL"),
    active: db.prepare("SELECT * FROM advisories WHERE chain_id = ? AND address = ? AND lifted_at IS NULL"),
    listActive: db.prepare("SELECT * FROM advisories WHERE lifted_at IS NULL ORDER BY flagged_at DESC"),
    listLifted: db.prepare("SELECT * FROM advisories WHERE lifted_at IS NOT NULL AND lifted_at > ? ORDER BY lifted_at DESC"),
    log: db.prepare("INSERT INTO advisory_log (at, action, chain_id, address, source, reason) VALUES (?, ?, ?, ?, ?, ?)"),
  };
  return {
    flag({ chainId, address, reason, source, now = Date.now() }) {
      const a = normalizeAddress(address);
      if (!a) throw new AdvisoryError(400, "invalid_address", "address must be a 0x contract address");
      const r = cleanReason(reason);
      if (!r) throw new AdvisoryError(400, "missing_reason", "reason is required (one short sentence, shown to every agent that is stopped)");
      q.upsert.run(chainId, a, r, source, now);
      q.log.run(now, "flag", chainId, a, source, r);
      return publicAdvisory(q.active.get(chainId, a));
    },
    lift({ chainId, address, source, now = Date.now() }) {
      const a = normalizeAddress(address);
      if (!a) throw new AdvisoryError(400, "invalid_address", "address must be a 0x contract address");
      const changed = Number(q.lift.run(now, source, chainId, a).changes) > 0;
      if (changed) q.log.run(now, "lift", chainId, a, source, null);
      return changed;
    },
    active(chainId, address) {
      const a = normalizeAddress(address);
      if (!a || !Number.isInteger(chainId)) return null;
      const row = q.active.get(chainId, a);
      return row ? publicAdvisory(row) : null;
    },
    list({ now = Date.now() } = {}) {
      return {
        active: q.listActive.all().map(publicAdvisory),
        recentlyLifted: q.listLifted.all(now - LIFTED_SHOWN_MS).map(publicAdvisory),
      };
    },
    close() { db.close(); },
  };
}

export function publicAdvisory(row) {
  if (!row) return null;
  return {
    chainId: Number(row.chain_id),
    address: row.address,
    status: row.lifted_at == null ? "active" : "lifted",
    reason: row.reason,
    flaggedBy: row.source,
    flaggedAt: new Date(Number(row.flagged_at)).toISOString(),
    ...(row.lifted_at != null ? { liftedAt: new Date(Number(row.lifted_at)).toISOString(), liftedBy: row.lifted_by } : {}),
  };
}

// ── the gate's view ─────────────────────────────────────────────────────
// The server installs its store at start-up; with none installed (tests,
// library use) nothing is ever flagged.

let installed = null;
export function setAdvisoryStore(store) { installed = store; }
export function advisoryStoreInstalled() { return installed != null; }

export function activeAdvisory(chainId, address) {
  if (!installed) return null;
  try {
    return installed.active(chainId, address);
  } catch {
    return null;
  }
}

// ── keys ────────────────────────────────────────────────────────────────

export function loadAdvisoryKeys({ operatorToken = "", keysFile = "", keysJson = null } = {}) {
  let owners = [];
  const raw = keysJson ?? (keysFile ? readFileSync(keysFile, "utf8") : null);
  if (raw) {
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed)) throw new Error("advisory keys must be a JSON array");
    owners = parsed.map((k, i) => {
      const name = String(k?.name ?? "").trim();
      const hash = String(k?.tokenSha256 ?? "").trim().toLowerCase();
      if (!name || !/^[0-9a-f]{64}$/.test(hash)) throw new Error(`advisory key #${i + 1} needs a name and a 64-hex tokenSha256`);
      const contracts = new Set((Array.isArray(k.contracts) ? k.contracts : []).map((c) => {
        const a = normalizeAddress(c?.address);
        if (!a || !Number.isInteger(c?.chainId)) throw new Error(`advisory key "${name}" has a bad contract entry`);
        return `${c.chainId}:${a}`;
      }));
      if (!contracts.size) throw new Error(`advisory key "${name}" lists no contracts`);
      return { name, hash: Buffer.from(hash, "hex"), contracts };
    });
  }
  const operator = operatorToken ? sha256(operatorToken) : null;
  return {
    configured: Boolean(operator || owners.length),
    authorize(bearer) {
      if (!bearer) return null;
      const given = sha256(bearer);
      if (operator && timingSafeEqual(given, operator)) return { kind: "operator", name: "verify402" };
      for (const o of owners) {
        if (timingSafeEqual(given, o.hash)) return { kind: "owner", name: o.name, contracts: o.contracts };
      }
      return null;
    },
  };
}

export function mayAct(who, chainId, address) {
  if (!who) return false;
  if (who.kind === "operator") return true;
  return who.kind === "owner" && who.contracts.has(`${chainId}:${normalizeAddress(address)}`);
}

export function sourceLabel(who) {
  return who.kind === "operator" ? "verify402" : `${who.name} (contract owner)`;
}
