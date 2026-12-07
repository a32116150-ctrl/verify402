// Every chain the token check covers, in one place: display name, block
// explorer, GeckoTerminal network (price chart) and address format. The
// private checker keeps the same list for its data sources.

const evm = (name, gt, explorer = null) => ({ name, kind: "evm", gt, explorer });
export const TOKEN_CHAINS = {
  solana: { name: "Solana", kind: "solana", gt: "solana", explorer: "https://solscan.io" },
  ethereum: evm("Ethereum", "eth", "https://etherscan.io"),
  base: evm("Base", "base", "https://basescan.org"),
  bsc: evm("BNB Chain", "bsc", "https://bscscan.com"),
  arbitrum: evm("Arbitrum", "arbitrum", "https://arbiscan.io"),
  polygon: evm("Polygon", "polygon_pos", "https://polygonscan.com"),
  optimism: evm("OP Mainnet", "optimism", "https://optimistic.etherscan.io"),
  avalanche: evm("Avalanche", "avax", "https://snowtrace.io"),
  sonic: evm("Sonic", "sonic", "https://sonicscan.org"),
  berachain: evm("Berachain", "berachain", "https://berascan.com"),
  monad: evm("Monad", "monad", "https://monadscan.com"),
  hyperevm: evm("HyperEVM", "hyperevm", "https://hyperevmscan.io"),
  unichain: evm("Unichain", "unichain", "https://uniscan.xyz"),
  linea: evm("Linea", "linea", "https://lineascan.build"),
  mantle: evm("Mantle", "mantle", "https://mantlescan.xyz"),
  scroll: evm("Scroll", "scroll", "https://scrollscan.com"),
  zksync: evm("zkSync Era", "zksync", "https://era.zksync.network"),
  abstract: evm("Abstract", "abstract", "https://abscan.org"),
  worldchain: evm("World Chain", "world-chain", "https://worldscan.org"),
  soneium: evm("Soneium", "soneium", "https://soneium.blockscout.com"),
  cronos: evm("Cronos", "cro", "https://cronoscan.com"),
  robinhood: evm("Robinhood Chain", "robinhood"),
  arc: evm("Arc", "arc"),
  plasma: evm("Plasma", "plasma", "https://plasmascan.to"),
  opbnb: evm("opBNB", "opbnb"),
  tron: { name: "Tron", kind: "tron", gt: "tron", explorer: "https://tronscan.org" },
  sui: { name: "Sui", kind: "sui", gt: "sui-network", explorer: "https://suiscan.xyz/mainnet" },
  ton: { name: "TON", kind: "ton", gt: "ton", explorer: "https://tonviewer.com" },
  starknet: { name: "Starknet", kind: "starknet", gt: "starknet-alpha", explorer: "https://voyager.online" },
  aptos: { name: "Aptos", kind: "aptos", gt: "aptos", explorer: "https://explorer.aptoslabs.com" },
};
export const CHAIN_KEYS = Object.keys(TOKEN_CHAINS);
export const CHAIN_NAME = Object.fromEntries(Object.entries(TOKEN_CHAINS).map(([k, v]) => [k, v.name]));
/** "Solana, Ethereum, Base, BNB Chain, … and N more" for page copy. */
export const CHAINS_SHORT = "Solana, Ethereum, Base, BNB Chain, Arbitrum, Polygon, Sui, TON, Tron, Starknet";
export const CHAINS_COUNT = CHAIN_KEYS.length;

const HEX64 = (s) => `0x${s.replace(/^0x/i, "").toLowerCase().padStart(64, "0")}`;
/** The address in the form the checker uses, or null if it does not fit the chain. */
export function normalizeTokenAddress(chain, raw) {
  const a = String(raw ?? "").trim();
  const c = TOKEN_CHAINS[chain];
  if (!c) return null;
  if (c.kind === "solana") return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a) ? a : null;
  if (c.kind === "evm") return /^0x[0-9a-fA-F]{40}$/.test(a) ? a.toLowerCase() : null;
  if (c.kind === "tron") return /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(a) ? a : null;
  if (c.kind === "ton") return /^[EU]Q[A-Za-z0-9_-]{46}$/.test(a) ? a : null;
  if (c.kind === "starknet") return /^0x[0-9a-fA-F]{1,64}$/.test(a) ? HEX64(a) : null;
  const m = a.match(/^(0x[0-9a-fA-F]{1,64})::(\w+)::(\w+)$/);
  if (m) return `${c.kind === "sui" ? HEX64(m[1]) : m[1].toLowerCase()}::${m[2]}::${m[3]}`;
  return c.kind === "aptos" && /^0x[0-9a-fA-F]{1,64}$/.test(a) ? HEX64(a) : null;
}

/** Explorer page for a wallet (kind "account") or the token itself ("token"); null when the chain has none we trust. */
export function explorerUrl(chain, address, kind = "account") {
  const c = TOKEN_CHAINS[chain];
  if (!c?.explorer || !address) return null;
  const a = encodeURIComponent(address);
  switch (c.kind) {
    case "solana": return `${c.explorer}/${kind === "token" ? "token" : "account"}/${a}`;
    case "tron": return `${c.explorer}/#/${kind === "token" ? "token20" : "address"}/${a}`;
    case "sui": return `${c.explorer}/${kind === "token" ? "coin" : "account"}/${a}`;
    case "ton": return `${c.explorer}/${a}`;
    case "starknet": return `${c.explorer}/${kind === "token" ? "token" : "contract"}/${a}`;
    case "aptos": return `${c.explorer}/${kind === "token" && address.includes("::") ? "coin" : "account"}/${a}?network=mainnet`;
    default: return `${c.explorer}/${kind === "token" ? "token" : "address"}/${a}`;
  }
}

// ── which chain is this address on? ─────────────────────────────────────
// Words in a pasted link that name the chain (Dexscreener, explorers, launchpads).
const HINTS = [
  [/dexscreener\.com\/([a-z]+)\//i, (m) => m[1].toLowerCase()],
  [/geckoterminal\.com\/([a-z_-]+)\//i, (m) => ({ eth: "ethereum", polygon_pos: "polygon", avax: "avalanche", "sui-network": "sui", "starknet-alpha": "starknet", cro: "cronos", "world-chain": "worldchain" })[m[1].toLowerCase()] ?? m[1].toLowerCase()],
  [/etherscan\.io|uniswap|\beth(ereum)?\b/i, () => "ethereum"],
  [/arbiscan|arbitrum/i, () => "arbitrum"], [/polygonscan|polygon/i, () => "polygon"],
  [/optimistic\.etherscan|optimism/i, () => "optimism"], [/snowtrace|avalanche|traderjoe/i, () => "avalanche"],
  [/bscscan|four\.meme|pancake|\bbsc\b|\bbnb\b/i, () => "bsc"], [/basescan|\/base\/|\bbase\b|zora|clanker/i, () => "base"],
  [/tronscan|sunpump|\btron\b/i, () => "tron"], [/suiscan|suivision|\bsui\b/i, () => "sui"],
  [/tonviewer|tonscan|ston\.fi|dedust|\bton\b/i, () => "ton"], [/voyager|starkscan|starknet|ekubo|avnu/i, () => "starknet"],
  [/aptoslabs|aptos/i, () => "aptos"], [/solscan|solana|birdeye|jup\.ag|raydium/i, () => "solana"],
];
export function chainHint(text) {
  for (const [re, f] of HINTS) {
    const m = String(text).match(re);
    if (m) { const c = f(m); if (TOKEN_CHAINS[c]) return c; }
  }
  return null;
}

/**
 * Pull a token out of pasted text: { address, candidates } where candidates are
 * the chains whose format fits, best guess first. null when nothing fits.
 */
export function findTokenAddress(text) {
  const t = String(text ?? "");
  const hint = chainHint(t);
  const order = (list) => (hint && list.includes(hint) ? [hint, ...list.filter((c) => c !== hint)] : list);
  let m = t.match(/(0x[0-9a-fA-F]{1,64}::\w+::\w+)/);
  if (m) return { address: m[1], candidates: order(["sui", "aptos"]) };
  m = t.match(/(?<![0-9a-fA-F])(0x[0-9a-fA-F]{50,64})(?![0-9a-fA-F])/);
  if (m) return { address: m[1], candidates: order(["starknet", "aptos"]) };
  m = t.match(/(?<![0-9a-fA-F])(0x[0-9a-fA-F]{40})(?![0-9a-fA-F])/);
  if (m) return { address: m[1], candidates: order(CHAIN_KEYS.filter((c) => TOKEN_CHAINS[c].kind === "evm")) };
  m = t.match(/(?<![A-Za-z0-9_-])([EU]Q[A-Za-z0-9_-]{46})(?![A-Za-z0-9_-])/);
  if (m) return { address: m[1], candidates: ["ton"] };
  const words = t.match(/[1-9A-HJ-NP-Za-km-z]{32,44}/g) ?? [];
  const tron = words.find((w) => /^T[1-9A-HJ-NP-Za-km-z]{33}$/.test(w));
  if (tron) return { address: tron, candidates: order(["tron", "solana"]) };
  const sol = words.find((x) => !/^[a-z]+$/i.test(x));
  if (sol) return { address: sol, candidates: ["solana"] };
  return null;
}

/**
 * Settle the chain: the visitor's pick, else the only fitting chain, else the
 * fitting chain where Dexscreener sees the most liquidity for this address.
 * `elsewhere` names the chains it trades on that we do not check; chain is
 * null only when it trades on none we do (the caller says so, never guesses).
 */
export async function resolveTokenChainDetail(found, { chosen = "", fetchImpl = fetch } = {}) {
  const c = String(chosen || "").toLowerCase();
  if (TOKEN_CHAINS[c] && found.candidates.includes(c)) return { chain: c, elsewhere: [] };
  if (found.candidates.length === 1) return { chain: found.candidates[0], elsewhere: [] };
  try {
    const r = await fetchImpl(`https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(found.address)}`, { signal: AbortSignal.timeout(4_000) });
    const pairs = r.ok ? (await r.json())?.pairs ?? [] : [];
    const liq = new Map();
    const other = new Set();
    for (const p of pairs) {
      if (String(p.baseToken?.address ?? "").toLowerCase() !== found.address.toLowerCase()) continue;
      if (!found.candidates.includes(p.chainId)) { if (p.chainId) other.add(String(p.chainId)); continue; }
      liq.set(p.chainId, (liq.get(p.chainId) ?? 0) + (Number(p.liquidity?.usd) || 0));
    }
    const best = [...liq.entries()].sort((a, b) => b[1] - a[1])[0];
    if (best) return { chain: best[0], elsewhere: [] };
    if (other.size) return { chain: null, elsewhere: [...other] };
  } catch {}
  return { chain: found.candidates[0], elsewhere: [] };
}

/**
 * Before a pay page offers a report for (chain, address): is the token really
 * there? A 0x address is valid on every EVM chain, so a link can name the
 * wrong one (SOLVE lives on Elysium; its Ethereum page could only fail).
 *   { status: "ok" }                          trades here, or nothing says otherwise
 *   { status: "moved", chain }                trades only on another chain we check
 *   { status: "elsewhere", chains }           trades only on chains we do not check
 *   { status: "no_contract" }                 no market anywhere and no code here
 * Any outage of the data sources answers "ok": this never blocks a real token.
 */
export async function tokenWhere(chain, address, { fetchImpl = fetch, rpcUrl = null } = {}) {
  if (TOKEN_CHAINS[chain]?.kind !== "evm" || !/^0x[0-9a-fA-F]{40}$/.test(String(address))) return { status: "ok" };
  let pairs = null;
  try {
    const r = await fetchImpl(`https://api.dexscreener.com/latest/dex/tokens/${encodeURIComponent(address)}`, { signal: AbortSignal.timeout(4_000) });
    if (r.ok) pairs = ((await r.json())?.pairs ?? []).filter((p) => String(p.baseToken?.address ?? "").toLowerCase() === address.toLowerCase());
  } catch {}
  if (!pairs) return { status: "ok" }; // market data unreachable: never block
  if (pairs.some((p) => p.chainId === chain)) return { status: "ok" };
  // No market on this chain. Where we can read the chain, a contract that
  // exists here wins (same address on several chains is common).
  let code = null;
  if (rpcUrl) {
    try {
      const r = await fetchImpl(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_getCode", params: [address, "latest"] }), signal: AbortSignal.timeout(5_000) });
      code = r.ok ? (await r.json())?.result ?? null : null;
    } catch {}
    if (typeof code === "string" && code !== "0x") return { status: "ok" };
  }
  const liq = new Map(), other = new Set();
  for (const p of pairs) {
    if (TOKEN_CHAINS[p.chainId]?.kind === "evm") liq.set(p.chainId, (liq.get(p.chainId) ?? 0) + (Number(p.liquidity?.usd) || 0));
    else if (p.chainId) other.add(String(p.chainId));
  }
  const best = [...liq.entries()].sort((a, b) => b[1] - a[1])[0];
  if (best) return { status: "moved", chain: best[0] };
  if (other.size) return { status: "elsewhere", chains: [...other] };
  if (code === "0x") return { status: "no_contract" };
  return { status: "ok" };
}

export async function resolveTokenChain(found, opts = {}) {
  const { chain } = await resolveTokenChainDetail(found, opts);
  return chain ?? found.candidates[0];
}
