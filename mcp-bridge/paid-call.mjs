// One paid operation = one idempotency key and at most one signed payment.
//
// The key is a bearer credential (see README/recovery docs), so it is never
// logged or returned to the MCP client. After a lost response the server either
// replays the paid answer for the same key, or says what is still unclear:
//
//   * network/timeout/gateway failure: retry with the SAME key
//   * 409 operation_in_flight: wait and ask again with the SAME key
//   * 503 payment_unresolved: stop; the outcome cannot be proven yet
//   * 409 request_mismatch and other 4xx: never retried
//   * 402 after a payment was signed: the same signature is sent again
//     (x402-client.mjs). A second payment is never signed for one operation.
//
// When a call ends without a clear outcome the operation stays `open`. The
// caller keeps it and passes it back, so asking again continues the first
// payment instead of starting a second one.

import { randomUUID } from "node:crypto";

export const DEFAULT_RETRIES = 2;
// MCP clients usually give a tool call 60 seconds. Wait well inside that, then
// hand back a clear "ask again later" instead of being cut off.
export const DEFAULT_MAX_WAIT_MS = 20_000;

const RETRYABLE_CODES = new Set([
  "ECONNABORTED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "EPIPE",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ERR_NETWORK",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_SOCKET",
]);

const RETRYABLE_STATUS = new Set([502, 503, 504]);

// A 5xx with one of these codes was answered before any settlement.
const NOT_CHARGED_CODES = new Set([
  "rpc_unavailable",
  "rpc_rate_limited",
  "internal_error",
  "busy",
  "recovery_unavailable",
  "payment_service_unavailable",
]);

/** The state of one purchase. Never logged; pending-store.mjs may save it. */
export class PaidOperation {
  constructor(idempotencyKey = randomUUID()) {
    this.idempotencyKey = idempotencyKey;
    this.signed = null; // { header, authorization }, set by wrapAxiosWithPayment
    this.unclear = false; // a signed payment may have gone through
    this.open = false; // the caller must reuse this operation
    this.saved = false; // on disk, so a restart does not forget it
    this.onSigned = null; // called before the signed payment is sent
  }

  toJSON() {
    return { open: this.open, signed: Boolean(this.signed) };
  }
}

export class PaidCallError extends Error {
  constructor(message, { code, cause }) {
    super(message, { cause });
    this.name = "PaidCallError";
    this.code = code;
    this.response = cause?.response;
  }
}

const bodyOf = (error) => {
  const data = error?.response?.data;
  return data && typeof data === "object" ? data : {};
};

/** The server is still working out what happened to this same operation. */
export function isPending(error) {
  if (error?.response?.status !== 409) return false;
  const { conflict, code } = bodyOf(error);
  return conflict === "operation_in_flight" || code === "operation_in_flight" || code === "settlement_pending";
}

export function isUnresolved(error) {
  return error?.response?.status === 503 && bodyOf(error).code === "payment_unresolved";
}

export function isRetryable(error) {
  if (isUnresolved(error)) return false;
  const status = error?.response?.status;
  if (status != null) return RETRYABLE_STATUS.has(status);
  if (RETRYABLE_CODES.has(error?.code)) return true;
  // Axios tags transport failures as isAxiosError with no response. Anything
  // else (bad config, programmer error) is not retried.
  return error?.isAxiosError === true;
}

function mayHaveBeenCharged(error) {
  const status = error?.response?.status;
  if (status == null) return true;
  if (status < 500) return false;
  return status === 502 || status === 504 || !NOT_CHARGED_CODES.has(bodyOf(error).code);
}

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function retryAfterMs(error) {
  const headers = error?.response?.headers;
  const seconds = Number(headers?.get?.("retry-after") ?? headers?.["retry-after"]);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 0;
}

function paymentLine(operation) {
  const a = operation.signed?.authorization;
  if (!a?.nonce) return "";
  return ` Payment: ${a.value} raw USDC units from ${a.from} to ${a.to}, authorization nonce ${a.nonce}.`;
}

const askAgain = (operation) =>
  `Call the same tool again with exactly the same arguments: that continues this payment and does not start a new one. ${
    operation.saved
      ? "It is saved on this computer, so this also works after a restart."
      : "It is remembered only while this MCP server keeps running, so do not restart it before then."
  }`;

function explain(error, operation) {
  const status = error?.response?.status;
  const data = bodyOf(error);
  const said = typeof data.message === "string" ? ` Server: ${data.message}` : "";

  if (isUnresolved(error)) {
    const contact = typeof data.unresolved?.contact === "string" ? ` Contact: ${data.unresolved.contact}` : "";
    return new PaidCallError(
      `DO NOT PAY AGAIN. The server cannot yet prove whether this payment went through. ${askAgain(operation)} The paid answer can still arrive.${paymentLine(operation)}${contact}`,
      { code: "payment_unresolved", cause: error },
    );
  }
  if (operation.open) {
    return new PaidCallError(
      `DO NOT PAY AGAIN. The payment was sent and its result is not known yet (${status ? `HTTP ${status}` : error.message}). Wait about 5 minutes. ${askAgain(operation)}${paymentLine(operation)}`,
      { code: "payment_pending", cause: error },
    );
  }
  if (status === 402 && operation.signed && data.alreadyPaid) {
    const tx = typeof data.alreadyPaid.transaction === "string" ? ` (transaction ${data.alreadyPaid.transaction})` : "";
    return new PaidCallError(
      `This payment went through${tx}, but the server no longer keeps its answer. No second payment was signed. The next call is a NEW purchase.${paymentLine(operation)}`,
      { code: "payment_answer_gone", cause: error },
    );
  }
  if (status === 402 && operation.signed) {
    return operation.unclear
      ? new PaidCallError(
          `STOP: check the wallet before calling again. The server has no open record of this payment any more: either it was never taken, or it went through and the answer is no longer stored. No second payment was signed. The next call is a NEW purchase.${paymentLine(operation)}`,
          { code: "payment_record_gone", cause: error },
        )
      : new PaidCallError(`The payment was refused (HTTP 402) and no answer was sold.${said}${paymentLine(operation)}`, {
          code: "payment_refused",
          cause: error,
        });
  }
  return said ? new PaidCallError(`${error.message}.${said}`, { code: data.code, cause: error }) : error;
}

/**
 * POST a paid operation with one idempotency key.
 *
 * @param {{post: Function}} paidApi - x402-wrapped axios instance (or a fake)
 * @param {string} route
 * @param {object} body
 * @param {{idempotencyKey?: string, operation?: PaidOperation, retries?: number, maxWaitMs?: number, sleep?: Function}} options
 * @returns {Promise<object>} the final axios response
 */
export async function paidPost(paidApi, route, body, {
  idempotencyKey,
  operation = new PaidOperation(idempotencyKey),
  retries = DEFAULT_RETRIES,
  maxWaitMs = DEFAULT_MAX_WAIT_MS,
  sleep = delay,
} = {}) {
  let failures = 0;
  let polls = 0;
  let waited = 0;
  for (;;) {
    let error;
    try {
      const response = await paidApi.post(route, body, {
        headers: { "x-idempotency-key": operation.idempotencyKey },
        paidOperation: operation,
      });
      // The payer hands back a 402 on the paid request as a normal response.
      // It is not an answer.
      if (response?.status !== 402) {
        operation.open = false;
        return response;
      }
      error = Object.assign(new Error("Request failed with status code 402"), { response, isAxiosError: true });
    } catch (caught) {
      error = caught;
    }

    if (isPending(error) || isUnresolved(error)) operation.unclear = true;
    else if (operation.signed && mayHaveBeenCharged(error)) operation.unclear = true;

    let wait = null;
    if (isPending(error)) {
      const next = Math.max(retryAfterMs(error), 1000 * 2 ** polls++);
      if (waited + next <= maxWaitMs) wait = next;
    } else if (isRetryable(error) && failures < retries) {
      wait = 250 * ++failures;
    }
    if (wait != null) {
      waited += wait;
      await sleep(wait);
      continue;
    }

    // A 402 or a mismatch is the server's final word on this key. Anything else
    // after an unclear payment leaves the operation open.
    const final = error?.response?.status === 402 || bodyOf(error).code === "request_mismatch";
    operation.open = operation.unclear && !final;
    throw explain(error, operation);
  }
}

// ------------------------------------------------------------- purchases ---
const ANSWER_KEPT_MS = 10 * 60_000;

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).filter((k) => value[k] !== undefined).sort()
      .map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * Remembers purchases that are running or have no clear outcome, so the same
 * question asked again continues the first payment.
 *
 *   * asked twice at the same time: one payment, both get the answer
 *   * asked again after an unclear outcome: same key, same signature
 *   * the client gave up waiting and the answer came later: the answer is kept
 *     ten minutes and handed over once
 *   * the bridge restarted before a clear outcome: with a `store`
 *     (pending-store.mjs) the signed payment is saved before it is sent, and
 *     the next process continues it. Without one, a restart forgets it.
 */
export function createPurchases({ now = Date.now, store = null } = {}) {
  const entries = new Map();

  return async function purchase({ route, body, signal, run }) {
    const id = `${route} ${stable(body)}`;
    let entry = entries.get(id);
    if (entry?.answer) {
      entries.delete(id);
      store?.remove(id);
      if (now() - entry.answeredAt < ANSWER_KEPT_MS) return entry.answer;
      entry = null;
    }
    if (entry?.running) {
      entry.signals.push(signal);
      return entry.running;
    }
    const saved = entry ? null : store?.load(id);
    const resumed = Boolean(entry || saved);
    if (!entry) entries.set(id, (entry = { operation: saved ?? new PaidOperation() }));
    const current = entry;
    current.operation.onSigned = () => { current.operation.saved = store?.save(id, current.operation) ?? false; };
    current.signals = [signal];
    current.running = (async () => run(current.operation, { resumed }))();
    try {
      const answer = await current.running;
      if (current.signals.every((s) => s?.aborted)) {
        current.answer = answer;
        current.answeredAt = now();
      } else {
        entries.delete(id);
        store?.remove(id);
      }
      return answer;
    } catch (error) {
      if (!current.operation.open) {
        entries.delete(id);
        store?.remove(id);
      }
      throw error;
    } finally {
      current.running = null;
    }
  };
}
