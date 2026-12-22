export interface Reason { code: string; severity: "block" | "caution"; message: string }
export interface Decision {
  allowed: boolean;
  verdict: "PASS" | "CAUTION" | "BLOCK";
  reasons: Reason[];
  notChecked: string[];
}
export interface LiveInput { paymentRequired: unknown; requirements: any; maxAmountUsd: number }
export type LiveCheck = (input: LiveInput) => Promise<{ verdict: string; reasons: Array<{ code: string; severity: string; message: string }> }>;
export interface GuardOptions {
  /** Most one payment may cost, in dollars. Default 1. */
  maxPerPaymentUsd?: number;
  /** Most that may be signed for in any 24 hours, in dollars. Default 5. */
  maxPerDayUsd?: number;
  /** Allowed networks. Default: every network with known USDC. */
  networks?: string[];
  /** Known seller wallets by host. */
  sellers?: Record<string, string | string[]>;
  onlyKnownSellers?: boolean;
  /** Hosts that use a new wallet for each payment. */
  rotatingSellers?: string[];
  /** Caution codes you accept in advance. A block cannot be accepted. */
  accept?: string[];
  /** Remember across restarts in this file. */
  file?: string;
  live?: LiveCheck | null;
  now?: () => number;
}
export interface Guard {
  /** Ask without signing or booking anything. */
  check(paymentRequired: unknown, requirements?: unknown, context?: { url?: string; purchaseId?: string }): Promise<Decision>;
  /** Put the guard in front of an x402 client's signature. */
  attach<C>(client: C): C;
  /** Wrap a paying fetch. */
  wrap(payingFetch: typeof fetch): (input: string | URL | Request, init?: RequestInit, options?: { purchaseId?: string }) => Promise<Response>;
  markPaid(purchaseId: string): void;
  markNotPaid(purchaseId: string): void;
  acceptSeller(host: string, network: string, payTo: string): void;
  /** Dollars signed for in the last 24 hours. */
  spentToday(): number;
}
export class GuardError extends Error { decision: Decision }
export const USDC: Readonly<Record<string, string>>;
export function createGuard(options?: GuardOptions): Guard;
export function liveGate(options?: { baseUrl?: string; policy?: Record<string, unknown>; timeoutMs?: number; fetchImpl?: typeof fetch }): LiveCheck;
