// What happened to one signed USDC payment (EIP-3009) on an EVM chain.
//
// The token's authorizationState(payer, nonce) says only that the authorization
// is spent. Paying spends it, and so does cancelAuthorization, which moves no
// money. The two are told apart by the event the token wrote:
// AuthorizationUsed or AuthorizationCanceled, both indexed by payer and nonce.
//
// readAuthorization() answers { status }:
//   "paid"       it paid; `transaction` is the payment
//   "cancelled"  the payer cancelled it; it can never pay
//   "expired"    unused at a block past validBefore; it can never pay
//   "pending"    unused, and it can still pay; or cancelled so recently that a
//                chain reorganisation could still undo it. `cancellation` then
//                names that transaction. The status stays "pending" because
//                recovery frees the key on anything else.
// and throws when the chain cannot prove one of these. It never guesses.

import { createPublicClient, http } from "viem";

export const AUTHORIZATION_USED = "0x98de503528ee59b575ef0c0a2576a82497bfc029a5685b209e9ec333479b10a5";
export const AUTHORIZATION_CANCELED = "0x1cdd46ff242716cdaa72d159d339a485b3438398348d68f09d7c8c0a59353d81";

const ABI = [{
  name: "authorizationState",
  type: "function",
  stateMutability: "view",
  inputs: [{ name: "authorizer", type: "address" }, { name: "nonce", type: "bytes32" }],
  outputs: [{ name: "used", type: "bool" }],
}];

const SPAN = 5000n;        // blocks per log request
const SMALL_SPAN = 190n;   // some public nodes refuse more than 200
const MAX_SPANS = 12;      // about 3 hours of Base blocks (0.2 s each) per check
const SIGNED_BEFORE_DEADLINE = 3600; // seconds, when the caller does not know
export const FINALITY_SECONDS = 60; // of chain time, before "it can never pay" is said
const START_SLACK = 60;    // start up to this many seconds early

// Some nodes refuse event searches when they are busy. Without the event a spent
// payment stays unproven and its key blocked, so a public node is asked too.
const PUBLIC_LOG_NODES = {
  8453: "https://base-rpc.publicnode.com",
  84532: "https://base-sepolia-rpc.publicnode.com",
};
const publicReaders = new Map();
export function publicLogReaders(chainId) {
  const url = process.env.PAYMENT_LOG_RPC_URL || PUBLIC_LOG_NODES[chainId];
  if (!url || process.env.TEST_OFFLINE === "1") return [];
  if (!publicReaders.has(chainId)) {
    publicReaders.set(chainId, createPublicClient({ transport: http(url, { retryCount: 0, timeout: 5_000 }) }));
  }
  return [publicReaders.get(chainId)];
}

const hex = (n) => `0x${n.toString(16)}`;

// The event of this authorization in one block range, or null. Every reader is
// tried; a range no reader serves is an error, never "no event".
async function eventIn(readers, filter, from, to) {
  let failure;
  for (const span of [to - from + 1n, SMALL_SPAN]) {
    for (const reader of readers) {
      try {
        for (let at = from; at <= to; at += span) {
          const end = at + span - 1n < to ? at + span - 1n : to;
          const logs = await reader.request({ method: "eth_getLogs", params: [{ ...filter, fromBlock: hex(at), toBlock: hex(end) }] });
          if (!Array.isArray(logs)) throw new Error("unexpected eth_getLogs result");
          const log = logs.find((l) => l?.removed !== true && (l?.topics?.[0] === AUTHORIZATION_USED || l?.topics?.[0] === AUTHORIZATION_CANCELED));
          if (log) return log;
        }
        return null;
      } catch (e) {
        failure = e;
      }
    }
    if (to - from + 1n <= SMALL_SPAN) break;
  }
  throw new Error("the token's payment events could not be read", { cause: failure });
}

// A block at or just before a time. The block rate is measured, never assumed:
// Base went from one block every 2 s to five a second.
async function blockAt(client, head, now, time) {
  if (head <= 1000n) return 0n;
  const timeOf = async (n) => Number((await client.getBlock({ blockNumber: n })).timestamp);
  let [hi, hiTime, lo, loTime] = [head, now, 0n, null];
  let rate = Math.max((now - await timeOf(head - 1000n)) / 1000, 0.001);
  for (let i = 0; i < 48 && hi - lo > 1n; i += 1) {
    if (loTime !== null) rate = Math.max((hiTime - loTime) / Number(hi - lo), 0.001);
    let probe = i < 12 ? hi - BigInt(Math.ceil((hiTime - time + START_SLACK / 2) / rate)) : (hi + lo) / 2n;
    if (probe <= lo) probe = loTime === null ? lo + 1n : (hi + lo) / 2n;
    if (probe >= hi) probe = hi - 1n;
    const at = await timeOf(probe);
    if (at > time) { [hi, hiTime] = [probe, at]; continue; }
    [lo, loTime] = [probe, at];
    if (time - at <= START_SLACK) break;
  }
  return lo;
}

/**
 * @param {object} client viem public client of the payment chain
 * @param {{token: string, payer: string, nonce: string, validBefore?: number|null, sinceSeconds?: number|null}} payment
 *   sinceSeconds: a time (unix) at or before which the payment was signed
 * @param {{logReaders?: object[]}} [options] more clients to ask for events
 */
export async function readAuthorization(client, { token, payer, nonce, validBefore = null, sinceSeconds = null }, { logReaders = [] } = {}) {
  // Both facts come from one block. The token refuses the authorization once
  // block.timestamp reaches validBefore, so "unused" at such a block is proof it
  // can never settle. Our own clock, or an older block, proves nothing.
  const block = await client.getBlock({ blockTag: "latest" });
  const now = Number(block.timestamp);
  const at = { blockNumber: Number(block.number), coveredThrough: now * 1000 };
  const spent = await client.readContract({
    address: token, abi: ABI, functionName: "authorizationState", args: [payer, nonce], blockNumber: block.number,
  });
  if (!spent) {
    return { status: Number(validBefore) > 0 && now >= Number(validBefore) ? "expired" : "pending", ...at };
  }

  const early = sinceSeconds ? 900 : SIGNED_BEFORE_DEADLINE;
  const times = [sinceSeconds, Number(validBefore) > 0 ? Number(validBefore) - early : null];
  const since = Math.min(now, ...times.filter((n) => Number.isFinite(n) && n > 0));
  let from = await blockAt(client, block.number, now, since);
  const filter = {
    address: token,
    topics: [[AUTHORIZATION_USED, AUTHORIZATION_CANCELED], `0x${payer.slice(2).toLowerCase().padStart(64, "0")}`, nonce.toLowerCase()],
  };
  for (let i = 0; i < MAX_SPANS && from <= block.number; i += 1, from += SPAN) {
    const to = from + SPAN - 1n < block.number ? from + SPAN - 1n : block.number;
    const log = await eventIn([client, ...logReaders], filter, from, to);
    if (log) {
      if (log.topics[0] === AUTHORIZATION_CANCELED) {
        const cancelled = await client.getBlock({ blockNumber: BigInt(log.blockNumber) });
        if (now - Number(cancelled.timestamp) < FINALITY_SECONDS) {
          return { status: "pending", cancellation: log.transactionHash ?? null, ...at };
        }
      }
      return {
        status: log.topics[0] === AUTHORIZATION_USED ? "paid" : "cancelled",
        transaction: typeof log.transactionHash === "string" ? log.transactionHash : null,
        ...at,
      };
    }
  }
  throw new Error("the authorization is spent, but no event says whether it paid or was cancelled");
}
