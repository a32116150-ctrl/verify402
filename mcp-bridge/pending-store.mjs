// Payments that were signed but have no clear outcome yet, one small file each,
// so a restart of the MCP server continues them instead of paying again.
//
// A file holds the idempotency key and the signed payment. The key is a secret
// (whoever has it can read the paid answer) and the signature can only pay the
// amount and payee it names, once. So: files are readable by this user only,
// never logged, and deleted as soon as the purchase has an answer.
//
// Saving is best effort. If the disk refuses, the call goes on and the payment
// is remembered in memory only, as before.

import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PaidOperation } from "./paid-call.mjs";
import { logInfo } from "./log.mjs";

// The server forgets a paid answer long before this. After a week the file can
// only confuse.
const KEPT_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * @param {{dir: string|null, scope: string, now?: () => number}} options
 *   scope: the server these payments belong to; another server never sees them
 */
export function openPendingStore({ dir, scope, now = Date.now }) {
  if (!dir) return null;
  const fileOf = (id) => join(dir, `${createHash("sha256").update(`${scope}\n${id}`).digest("hex")}.json`);
  const remove = (id) => { try { rmSync(fileOf(id), { force: true }); } catch { /* read again next time */ } };
  let warned = false;

  return {
    remove,
    save(id, operation) {
      const file = fileOf(id);
      const draft = `${file}.${randomUUID()}.tmp`;
      try {
        mkdirSync(dir, { recursive: true, mode: 0o700 });
        writeFileSync(draft, JSON.stringify({
          v: 1, savedAt: now(), idempotencyKey: operation.idempotencyKey, signed: operation.signed,
        }), { mode: 0o600, flush: true });
        renameSync(draft, file);
        return true;
      } catch (e) {
        try { rmSync(draft, { force: true }); } catch { /* nothing was written */ }
        if (!warned) logInfo(`an unfinished payment could not be saved (${e.code ?? "error"}); it is remembered only while this server runs`);
        warned = true;
        return false;
      }
    },
    load(id) {
      let saved;
      try {
        saved = JSON.parse(readFileSync(fileOf(id), "utf8"));
      } catch (e) {
        if (e.code !== "ENOENT") remove(id);
        return null;
      }
      const usable = saved?.v === 1 && typeof saved.idempotencyKey === "string"
        && typeof saved.signed?.header === "string" && now() - saved.savedAt < KEPT_MS;
      if (!usable) {
        remove(id);
        return null;
      }
      const operation = new PaidOperation(saved.idempotencyKey);
      operation.signed = saved.signed;
      operation.saved = true;
      // It was sent, or about to be, when that process ended.
      operation.unclear = true;
      operation.open = true;
      return operation;
    },
  };
}
