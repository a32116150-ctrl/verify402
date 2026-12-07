// "Connect wallet" in the masthead of every page.
//
// Connecting only reads the wallet's address (eth_requestAccounts). It never
// asks for a signature, an approval or a transaction; payments happen only on
// a page that says so (/token/pay), one exact amount at a time.
//
// Wallets are found the modern way (EIP-6963: every installed wallet
// announces itself with its name and icon), so a visitor with MetaMask AND
// Phantom chooses which one to use instead of whichever grabbed
// window.ethereum first.
//
// This file is the ONE place that knows whether a wallet is connected, for
// both kinds: an EVM wallet (Base, Ethereum…) and a Solana wallet (Phantom,
// Solflare, Backpack; connected by the pay page through v402Wallet.setSolana).
// "Disconnect" ends both: it forgets them in this browser, asks the wallet to
// drop this site's permission (so the next "Connect" asks again), tells every
// open tab, and announces { address: null } so pages clear what they showed.

const KEY = "v402.wallet";
const KEY_RDNS = "v402.wallet.rdns";
const KEY_SOL = "v402.solwallet";
const KEY_SOL_NAME = "v402.solwallet.name";
// Referral: a ?ref= code in any link is remembered in this browser (not your own).
try {
  const ref = new URLSearchParams(location.search).get("ref")?.toLowerCase();
  if (ref && /^[a-z0-9]{8}$/.test(ref) && ref !== localStorage.getItem("v402.myref")) localStorage.setItem("v402.ref", ref);
} catch {}
const store = {
  get: (k) => { try { return localStorage.getItem(k); } catch { return null; } },
  set: (k, v) => { try { localStorage.setItem(k, v); } catch {} },
  del: (...ks) => { for (const k of ks) try { localStorage.removeItem(k); } catch {} },
};
const btn = document.querySelector("[data-wallet]");
const label = btn?.querySelector("[data-wallet-label]");
const head = btn?.closest(".site-head");
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const clean = (s) => String(s ?? "").replace(/[<>&"']/g, "");
const same = (a, b) => String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase();

// ── wallet discovery ──────────────────────────────────────────────────────
const found = new Map(); // rdns -> { info, provider }
window.addEventListener("eip6963:announceProvider", (e) => {
  const d = e.detail;
  if (d?.info?.rdns && d.provider) found.set(d.info.rdns, d);
});
window.dispatchEvent(new Event("eip6963:requestProvider"));
const settle = () => new Promise((r) => setTimeout(r, 150)); // let wallets answer

// Solana wallets (Wallet Standard), so Disconnect can end their session too.
const solFound = [];
const addSol = (...ws) => { for (const w of ws) if (w?.features?.["standard:connect"] && !solFound.includes(w)) solFound.push(w); return () => {}; };
window.addEventListener("wallet-standard:register-wallet", (e) => { try { e.detail({ register: addSol }); } catch {} });
try { window.dispatchEvent(new CustomEvent("wallet-standard:app-ready", { detail: { register: addSol } })); } catch {}
let solWallet = null; // the Solana wallet object connected in this page, if any

let chosen = null; // the EVM provider in use
let onAccounts = null; // its one accountsChanged listener
async function listWallets() {
  await settle();
  const list = [...found.values()];
  if (!list.length && window.ethereum) list.push({ info: { rdns: "injected", name: "Browser wallet", icon: "" }, provider: window.ethereum });
  return list;
}

// ── popover ───────────────────────────────────────────────────────────────
let pop = null;
function closePop() { if (pop && !pop.hidden) { pop.hidden = true; pickWaiter?.(null); } }
function popover(html) {
  if (!pop) {
    pop = document.createElement("div");
    pop.className = "wallet-pop";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "Wallet");
    (head ?? document.body).appendChild(pop);
    document.addEventListener("click", (e) => {
      if (pop.hidden || pop.contains(e.target) || btn?.contains(e.target) || e.target.closest?.("#tk-pay")) return;
      closePop();
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") closePop(); });
  }
  pop.innerHTML = html;
  pop.hidden = false;
  return pop;
}
const noWallet = () => popover(`<b>No wallet found in this browser.</b>
  <span>Install MetaMask, Coinbase Wallet, Rabby or Phantom, then reload this page. On a phone, open this site inside your wallet app's browser.</span>`);

let pickWaiter = null;
/** Resolve the EVM provider to use: the remembered one, the only one, or the visitor's pick. */
async function pickProvider({ ask = true } = {}) {
  if (chosen) return chosen;
  const list = await listWallets();
  if (!list.length) { if (ask) noWallet(); return null; }
  const saved = store.get(KEY_RDNS);
  const keep = list.find((w) => w.info.rdns === saved) ?? (list.length === 1 ? list[0] : null);
  if (keep) return use(keep);
  if (!ask) return null;
  pickWaiter?.(null); // a picker already open is replaced, never left hanging
  const p = popover(`<b>Choose your wallet</b>
    <div class="wallet-list">${list.map((w, i) => `<button type="button" data-i="${i}">${w.info.icon?.startsWith("data:image/") ? `<img src="${clean(w.info.icon)}" alt="" width="28" height="28">` : '<span class="wallet-noicon"></span>'}<span>${clean(w.info.name)}</span></button>`).join("")}</div>
    <span class="small">Connecting only shares your address. Nothing is signed yet.</span>`);
  return new Promise((resolve) => {
    pickWaiter = (v) => { pickWaiter = null; resolve(v); };
    p.querySelectorAll("[data-i]").forEach((b) => b.addEventListener("click", () => {
      const w = list[Number(b.dataset.i)];
      pickWaiter = null; // resolve with the pick, not with "closed"
      p.hidden = true;
      resolve(use(w));
    }));
  });
}
function detach() {
  if (chosen && onAccounts) chosen.removeListener?.("accountsChanged", onAccounts);
  chosen = null;
  onAccounts = null;
}
function use(w) {
  if (chosen === w.provider) return chosen;
  detach(); // an earlier wallet stops talking to this page
  chosen = w.provider;
  store.set(KEY_RDNS, w.info.rdns);
  onAccounts = (accounts) => {
    if (!store.get(KEY)) return; // not connected here: the wallet's own switch is none of our business
    if (accounts?.[0]) { store.set(KEY, accounts[0]); render(); announce(); } else forgetEvm();
  };
  chosen.on?.("accountsChanged", onAccounts);
  return chosen;
}

// ── state shown in the masthead ───────────────────────────────────────────
function current() {
  const evm = store.get(KEY), sol = store.get(KEY_SOL);
  if (evm) return { address: evm, kind: "evm" };
  if (sol) return { address: sol, kind: "solana" };
  return { address: null, kind: null };
}
// Small phones: shorter words, so the header fits on one line (see site.css).
const narrow = window.matchMedia?.("(max-width: 400px)");
function render(busy = "") {
  if (!btn) return;
  const { address } = current();
  const small = !!narrow?.matches;
  if (busy) { label.textContent = small ? "…" : busy; return; }
  if (address) {
    btn.dataset.connected = "";
    label.textContent = small ? `${address.slice(0, 6)}…` : short(address);
    btn.title = address;
    btn.setAttribute("aria-label", `Wallet ${address}`);
  } else {
    delete btn.dataset.connected;
    label.textContent = small ? "Connect" : "Connect wallet";
    btn.removeAttribute("title");
    btn.setAttribute("aria-label", "Connect wallet");
  }
}
narrow?.addEventListener?.("change", () => render());
function announce() {
  const c = current();
  window.dispatchEvent(new CustomEvent("v402:wallet", { detail: { address: c.address, kind: c.kind, evm: store.get(KEY), solana: store.get(KEY_SOL) } }));
}

function forgetEvm() {
  const p = chosen;
  store.del(KEY, KEY_RDNS);
  detach();
  // Ask the wallet to drop this site, so the next "Connect" really asks.
  // MetaMask and Rabby support it; wallets that do not simply ignore it.
  p?.request?.({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] }).catch?.(() => {});
  render(); announce();
}
async function forgetAll() {
  const sol = solWallet ?? solFound.find((w) => w.name === store.get(KEY_SOL_NAME));
  store.del(KEY_SOL, KEY_SOL_NAME);
  solWallet = null;
  try { await sol?.features?.["standard:disconnect"]?.disconnect(); } catch {}
  // Revoke against the provider we know, or the remembered one if this page never touched it.
  if (!chosen && store.get(KEY)) await pickProvider({ ask: false }).catch(() => null);
  forgetEvm();
}

async function connect() {
  const provider = await pickProvider();
  if (!provider) return null;
  render("Connecting…");
  try {
    const [address] = await provider.request({ method: "eth_requestAccounts" });
    if (!address) throw new Error("The wallet did not share an address.");
    store.set(KEY, address);
    render(); announce();
    return address;
  } catch (e) {
    render();
    if (e?.code === 4001) return null; // the visitor said no
    if (e?.code === -32002) { popover(`<b>Your wallet is already asking.</b><span>Open the wallet extension and answer the request there.</span>`); return null; }
    popover(`<b>Could not connect.</b><span>${clean(e?.message || e)}</span>`);
    return null;
  }
}

function details() {
  const { address, kind } = current();
  const p = popover(`<b>Wallet connected</b>
    <span class="mono"></span>
    <span class="small">${kind === "solana" ? "Solana wallet. " : ""}Connecting only shares your address. We never ask for approvals; you sign a payment only when you buy a report, for the exact price shown.</span>
    <button class="btn sm ghost" type="button" data-wallet-off>Disconnect</button>`);
  p.querySelector(".mono").textContent = address;
  p.querySelector("[data-wallet-off]").addEventListener("click", async (e) => {
    e.currentTarget.disabled = true;
    p.hidden = true;
    await forgetAll();
  });
}

btn?.addEventListener("click", () => {
  if (pop && !pop.hidden) return closePop();
  if (current().address) details();
  else connect();
});

// Another tab connected or disconnected: follow it.
window.addEventListener("storage", (e) => {
  if (![KEY, KEY_SOL, null].includes(e.key)) return;
  if (e.key === KEY && !e.newValue) detach();
  closePop();
  render(); announce();
});

// For the pages that pay (/token/pay, /referral): the same wallet state.
window.v402Wallet = {
  async provider() { return pickProvider(); },
  /** Connect the EVM wallet (asks if needed). Throws on a refusal, like the wallet does. */
  async connect() {
    const provider = await pickProvider();
    if (!provider) return null;
    const [address] = await provider.request({ method: "eth_requestAccounts" });
    if (!address) return null;
    store.set(KEY, address);
    render(); announce();
    return { provider, address };
  },
  /** The pay page connected a Solana wallet: show it here, so Disconnect ends it too. */
  setSolana(address, wallet) {
    if (!address) return;
    solWallet = wallet ?? solWallet;
    store.set(KEY_SOL, address);
    if (wallet?.name) store.set(KEY_SOL_NAME, wallet.name);
    render(); announce();
  },
  current,
  disconnect: forgetAll,
};

// Restore a connection made on an earlier page, without opening the wallet.
// The remembered account must still be shared by the wallet; if it is not, we
// forget it rather than silently switching to some other account.
(async () => {
  render();
  const saved = store.get(KEY);
  if (saved) {
    const provider = await pickProvider({ ask: false });
    let accounts = [];
    try { accounts = provider ? await provider.request({ method: "eth_accounts" }) : []; } catch {}
    if (!accounts.some((a) => same(a, saved))) { store.del(KEY, KEY_RDNS); detach(); }
  }
  const sol = store.get(KEY_SOL);
  if (sol) {
    await settle();
    const w = solFound.find((x) => x.name === store.get(KEY_SOL_NAME));
    // A silent connect only succeeds if the wallet still trusts this site; it never opens a prompt.
    let ok = false;
    try {
      const r = w ? await w.features["standard:connect"].connect({ silent: true }) : null;
      ok = !!r?.accounts?.some((a) => same(a.address, sol));
      if (ok) solWallet = w;
    } catch {}
    if (!ok) store.del(KEY_SOL, KEY_SOL_NAME);
  }
  render(); announce();
})();
