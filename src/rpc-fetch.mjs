// viem waits as long as a node's Retry-After header asks before it tries again
// or moves to the next node. One throttled free node answering "600" would hold
// a check for ten minutes. A long wait is dropped here, so viem's own short
// back-off applies and the next node is asked.
const MAX_WAIT_SECONDS = 1;

export async function rpcFetch(input, init) {
  const res = await fetch(input, init);
  const wait = res.headers.get("retry-after");
  if (wait === null || (/^\s*\d+\s*$/.test(wait) && Number(wait) <= MAX_WAIT_SECONDS)) return res;
  const headers = new Headers(res.headers);
  headers.delete("retry-after");
  // The body is already decoded by fetch; these would describe the raw one.
  headers.delete("content-encoding");
  headers.delete("content-length");
  return new Response(res.body, { status: res.status, statusText: res.statusText, headers });
}
