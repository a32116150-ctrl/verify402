// "Connect wallet" in the masthead of every page.
//
// Connecting only reads the wallet's address (eth_requestAccounts). It never
// asks for a signature, an approval or a transaction; payments happen only on
// a page that says so (/token/pay), one exact amount at a time.
//
// Wallets are found the modern way (EIP-6963: every installed wallet
// announces itself with its name and icon), so a visitor with MetaMask AND
// Phantom chooses which one to use instead of whichever grabbed
// window.ethereum first. The choice and the address are remembered in this
// browser; "Disconnect" forgets them here.

const KEY = "v402.wallet";
// Referral: a ?ref= code in any link is remembered in this browser (not your own).
try {
  const ref = new URLSearchParams(location.search).get("ref")?.toLowerCase();
  if (ref && /^[a-z0-9]{8}$/.test(ref) && ref !== localStorage.getItem("v402.myref")) localStorage.setItem("v402.ref", ref);
} catch {}
const KEY_RDNS = "v402.wallet.rdns";
const btn = document.querySelector("[data-wallet]");
const label = btn?.querySelector("[data-wallet-label]");
const head = btn?.closest(".site-head");
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const clean = (s) => String(s ?? "").replace(/[<>&"']/g, "");

// ── wallet discovery ──────────────────────────────────────────────────────
const found = new Map(); // rdns -> { info, provider }
window.addEventListener("eip6963:announceProvider", (e) => {
  const d = e.detail;
  if (d?.info?.rdns && d.provider) found.set(d.info.rdns, d);
});
window.dispatchEvent(new Event("eip6963:requestProvider"));
const settle = () => new Promise((r) => setTimeout(r, 120)); // let wallets answer

let chosen = null; // the provider in use
async function listWallets() {
  await settle();
  const list = [...found.values()];
  if (!list.length && window.ethereum) list.push({ info: { rdns: "injected", name: "Browser wallet", icon: "" }, provider: window.ethereum });
  return list;
}

// ── popover ───────────────────────────────────────────────────────────────
let pop = null;
function popover(html) {
  if (!pop) {
    pop = document.createElement("div");
    pop.className = "wallet-pop";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "Wallet");
    head.appendChild(pop);
    document.addEventListener("click", (e) => {
      if (pop.hidden || pop.contains(e.target) || btn.contains(e.target) || e.target.closest?.("#tk-pay")) return;
      pop.hidden = true;
      pickWaiter?.(null);
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !pop.hidden) { pop.hidden = true; pickWaiter?.(null); } });
  }
  pop.innerHTML = html;
  pop.hidden = false;
  return pop;
}
const noWallet = () => popover(`<b>No wallet found in this browser.</b>
  <span>Install MetaMask, Coinbase Wallet, Rabby or Phantom, then reload this page. On a phone, open this site inside your wallet app's browser.</span>`);

let pickWaiter = null;
/** Resolve the provider to use: the remembered one, the only one, or the visitor's pick. */
async function pickProvider({ ask = true } = {}) {
  if (chosen) return chosen;
  const list = await listWallets();
  if (!list.length) { if (ask) noWallet(); return null; }
  const saved = localStorage.getItem(KEY_RDNS);
  const keep = list.find((w) => w.info.rdns === saved) ?? (list.length === 1 ? list[0] : null);
  if (keep) return use(keep);
  if (!ask) return null;
  const p = popover(`<b>Choose your wallet</b>
    <div class="wallet-list">${list.map((w, i) => `<button type="button" data-i="${i}">${w.info.icon?.startsWith("data:image/") ? `<img src="${clean(w.info.icon)}" alt="" width="28" height="28">` : '<span class="wallet-noicon"></span>'}<span>${clean(w.info.name)}</span></button>`).join("")}</div>
    <span class="small">Connecting only shares your address. Nothing is signed yet.</span>`);
  return new Promise((resolve) => {
    pickWaiter = (v) => { pickWaiter = null; resolve(v); };
    p.querySelectorAll("[data-i]").forEach((b) => b.addEventListener("click", () => {
      p.hidden = true;
      pickWaiter?.(use(list[Number(b.dataset.i)]));
    }));
  });
}
function use(w) {
  chosen = w.provider;
  localStorage.setItem(KEY_RDNS, w.info.rdns);
  chosen.on?.("accountsChanged", (accounts) => {
    if (!localStorage.getItem(KEY)) return;
    if (accounts[0]) { localStorage.setItem(KEY, accounts[0]); show(accounts[0]); } else forget();
  });
  return chosen;
}

// ── masthead button ──────────────────────────────────────────────────────
function show(address) {
  if (btn) {
    if (address) {
      btn.dataset.connected = "";
      label.textContent = short(address);
      btn.title = address;
    } else {
      delete btn.dataset.connected;
      label.textContent = "Connect wallet";
      btn.removeAttribute("title");
    }
  }
  window.dispatchEvent(new CustomEvent("v402:wallet", { detail: { address: address || null } }));
}
function forget() {
  localStorage.removeItem(KEY);
  localStorage.removeItem(KEY_RDNS);
  chosen = null;
  show(null);
}

async function connect() {
  const provider = await pickProvider();
  if (!provider) return null;
  label.textContent = "Connecting…";
  try {
    const [address] = await provider.request({ method: "eth_requestAccounts" });
    localStorage.setItem(KEY, address);
    show(address);
    return address;
  } catch (e) {
    show(localStorage.getItem(KEY));
    if (e?.code !== 4001) popover(`<b>Could not connect.</b><span>${clean(e?.message || e)}</span>`);
    return null;
  }
}

function details(address) {
  const p = popover(`<b>Wallet connected</b>
    <span class="mono"></span>
    <span class="small">Connecting only shares your address. We never ask for approvals; you sign a payment only when you buy a report, for the exact price shown.</span>
    <button class="btn sm ghost" type="button" data-wallet-off>Disconnect</button>`);
  p.querySelector(".mono").textContent = address;
  p.querySelector("[data-wallet-off]").addEventListener("click", () => { forget(); p.hidden = true; });
}

btn?.addEventListener("click", () => {
  const saved = localStorage.getItem(KEY);
  if (btn.dataset.connected !== undefined && saved) details(saved);
  else connect();
});

// For pages that pay (/token/pay): the same chosen wallet, connected.
window.v402Wallet = {
  async provider() { return pickProvider(); },
  async connect() {
    const provider = await pickProvider();
    if (!provider) return null;
    const [address] = await provider.request({ method: "eth_requestAccounts" });
    localStorage.setItem(KEY, address);
    show(address);
    return { provider, address };
  },
};

// Restore a connection made on an earlier page, without opening the wallet.
(async () => {
  const saved = localStorage.getItem(KEY);
  if (!saved) return show(null);
  const provider = await pickProvider({ ask: false });
  if (!provider) return show(null);
  try {
    const accounts = await provider.request({ method: "eth_accounts" });
    const still = accounts.find((a) => a.toLowerCase() === saved.toLowerCase()) ?? accounts[0];
    if (still) { localStorage.setItem(KEY, still); show(still); } else forget();
  } catch { show(null); }
})();
