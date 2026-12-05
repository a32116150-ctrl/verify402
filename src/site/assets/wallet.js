// "Connect wallet" in the masthead of every page.
//
// Connecting only reads the wallet's address (eth_requestAccounts). It never
// asks for a signature, an approval or a transaction; payments happen only on
// a page that says so (/token/pay), one exact amount at a time. The address is
// remembered in this browser so the button stays connected between pages;
// "Disconnect" forgets it here (the wallet app keeps its own site list).

const KEY = "v402.wallet";
const btn = document.querySelector("[data-wallet]");
const label = btn?.querySelector("[data-wallet-label]");
const head = btn?.closest(".site-head");
const short = (a) => `${a.slice(0, 6)}…${a.slice(-4)}`;
const eth = () => window.ethereum;

let pop = null;
function popover(html) {
  if (!pop) {
    pop = document.createElement("div");
    pop.className = "wallet-pop";
    pop.setAttribute("role", "dialog");
    pop.setAttribute("aria-label", "Wallet");
    head.appendChild(pop);
    document.addEventListener("click", (e) => {
      if (pop.hidden || pop.contains(e.target) || btn.contains(e.target)) return;
      pop.hidden = true;
    });
    document.addEventListener("keydown", (e) => { if (e.key === "Escape") pop.hidden = true; });
  }
  pop.innerHTML = html;
  pop.hidden = false;
  return pop;
}

function show(address) {
  if (!btn) return;
  if (address) {
    btn.dataset.connected = "";
    label.textContent = short(address);
    btn.title = address;
  } else {
    delete btn.dataset.connected;
    label.textContent = "Connect wallet";
    btn.removeAttribute("title");
  }
  window.dispatchEvent(new CustomEvent("v402:wallet", { detail: { address: address || null } }));
}

async function connect() {
  const w = eth();
  if (!w) {
    popover(`<b>No wallet found in this browser.</b>
      <span>Install MetaMask, Coinbase Wallet, Rabby or Phantom, then reload this page. On a phone, open this site inside your wallet app's browser.</span>`);
    return;
  }
  label.textContent = "Connecting…";
  try {
    const [address] = await w.request({ method: "eth_requestAccounts" });
    localStorage.setItem(KEY, address);
    show(address);
  } catch (e) {
    show(null);
    if (e?.code !== 4001) popover(`<b>Could not connect.</b><span>${String(e?.message || e).replace(/[<&]/g, "")}</span>`);
  }
}

function details(address) {
  const p = popover(`<b>Wallet connected</b>
    <span class="mono"></span>
    <span class="small">Connecting only shares your address. We never ask for approvals; you sign a payment only when you buy a report, for the exact price shown.</span>
    <button class="btn sm ghost" type="button" data-wallet-off>Disconnect</button>`);
  p.querySelector(".mono").textContent = address;
  p.querySelector("[data-wallet-off]").addEventListener("click", () => {
    localStorage.removeItem(KEY);
    show(null);
    p.hidden = true;
  });
}

// A page that connected on its own (the pay button) tells the masthead.
window.addEventListener("v402:connected", (e) => {
  if (!e.detail) return;
  localStorage.setItem(KEY, e.detail);
  show(e.detail);
});

btn?.addEventListener("click", () => {
  const saved = localStorage.getItem(KEY);
  if (btn.dataset.connected !== undefined && saved) details(saved);
  else connect();
});

// Restore a connection made on an earlier page, without opening the wallet.
(async () => {
  const saved = localStorage.getItem(KEY);
  const w = eth();
  if (!saved || !w) return show(null);
  try {
    const accounts = await w.request({ method: "eth_accounts" });
    const still = accounts.find((a) => a.toLowerCase() === saved.toLowerCase()) ?? accounts[0];
    if (still) { localStorage.setItem(KEY, still); show(still); } else { localStorage.removeItem(KEY); show(null); }
  } catch { show(null); }
  w.on?.("accountsChanged", (accounts) => {
    if (!localStorage.getItem(KEY)) return;
    if (accounts[0]) { localStorage.setItem(KEY, accounts[0]); show(accounts[0]); } else { localStorage.removeItem(KEY); show(null); }
  });
})();
