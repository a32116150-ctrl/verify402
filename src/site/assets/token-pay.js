// /token/pay: one full token report, paid with the visitor's own browser wallet.
//
// The visitor signs ONE USDC transfer authorization (EIP-3009, the x402
// "exact" scheme) for the exact price, to our payout wallet, on Base. No token
// approval, no gas: the x402 facilitator submits it, and only after the report
// is ready (a failed check answers >= 400, so nothing is settled).
// No libraries: the wallet's own eth_signTypedData_v4 does the signing.

const box = document.getElementById("tk-pay-box");
const btn = document.getElementById("tk-pay");
const out = document.getElementById("tk-status");
const price = btn?.dataset.price || "";
let label = btn ? btn.textContent : "";
// Already connected from the menu: the button only needs to say "Pay".
window.addEventListener("v402:wallet", (e) => {
  if (!btn) return;
  label = e.detail?.address ? `Pay ${price}` : `Connect wallet and pay ${price}`;
  if (!btn.disabled) btn.textContent = label;
});

const say = (text, state = "") => { out.textContent = text; out.dataset.state = state; };
const b64encode = (s) => btoa(Array.from(new TextEncoder().encode(s), (b) => String.fromCharCode(b)).join(""));
const b64decode = (s) => new TextDecoder().decode(Uint8Array.from(atob(s), (c) => c.charCodeAt(0)));
const usdc = (raw) => (Number(BigInt(raw)) / 1e6).toFixed(2);
const hex = (bytes) => "0x" + Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");

const BASE_CHAINS = {
  8453: { chainName: "Base", rpcUrls: ["https://mainnet.base.org"], blockExplorerUrls: ["https://basescan.org"] },
  84532: { chainName: "Base Sepolia", rpcUrls: ["https://sepolia.base.org"], blockExplorerUrls: ["https://sepolia.basescan.org"] },
};

async function useChain(eth, chainId) {
  const want = "0x" + chainId.toString(16);
  if ((await eth.request({ method: "eth_chainId" })) === want) return;
  try {
    await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: want }] });
  } catch (e) {
    if (e?.code !== 4902 || !BASE_CHAINS[chainId]) throw e;
    await eth.request({
      method: "wallet_addEthereumChain",
      params: [{ chainId: want, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, ...BASE_CHAINS[chainId] }],
    });
  }
}

async function finish(res) {
  let j = null;
  try { j = await res.json(); } catch {}
  if (res.ok && j?.url) {
    say("Paid. Opening your report…", "good");
    window.location.assign(j.url);
    return true;
  }
  if (res.status === 402) {
    let why = "";
    try { why = JSON.parse(b64decode(res.headers.get("payment-required") || "")).error || ""; } catch {}
    const plain = /insufficient_balance/.test(why)
      ? "this wallet does not have enough USDC on Base"
      : /expired|valid_before|valid_after/.test(why)
        ? "the signature expired"
        : /signature/.test(why)
          ? "the wallet's signature was not accepted"
          : "it was refused";
    say(`The payment did not go through: ${plain}. You were not charged.`, "bad");
  } else if (res.status === 400) {
    say(`We could not check this token: ${j?.message || "the address looks wrong"}. You were not charged.`, "bad");
  } else if (res.status === 429) {
    say("Too many checks at once. Wait a minute and try again. You were not charged.", "bad");
  } else {
    say("The token checker is busy right now. You were not charged. Please try again in a minute.", "bad");
  }
  return false;
}

async function pay() {
  const eth = window.ethereum;
  if (!eth) {
    say("No wallet found in this browser. Install MetaMask, Coinbase Wallet, Rabby or Phantom, or on a phone open this page inside your wallet app's browser.", "bad");
    return;
  }
  const body = JSON.stringify({ chain: box.dataset.chain, address: box.dataset.address });
  const post = (headers = {}) => fetch("/token/report", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });

  say("Getting the price…");
  const first = await post();
  if (first.status !== 402) { await finish(first); return; }
  const required = JSON.parse(b64decode(first.headers.get("payment-required")));
  const req = (required.accepts || []).find((a) => a.scheme === "exact" && String(a.network).startsWith("eip155:"));
  if (!req) { say("This payment option is not available right now. You were not charged.", "bad"); return; }
  const chainId = Number(req.network.split(":")[1]);

  say("Connect your wallet in the window that opened…");
  const [from] = await eth.request({ method: "eth_requestAccounts" });
  window.dispatchEvent(new CustomEvent("v402:connected", { detail: from }));
  await useChain(eth, chainId);

  const balance = BigInt(await eth.request({
    method: "eth_call",
    params: [{ to: req.asset, data: "0x70a08231" + from.slice(2).toLowerCase().padStart(64, "0") }, "latest"],
  }));
  if (balance < BigInt(req.amount)) {
    say(`This wallet has ${usdc(balance)} USDC on Base. You need ${usdc(req.amount)} USDC on Base to pay. You were not charged.`, "bad");
    return;
  }

  const now = Math.floor(Date.now() / 1000);
  const authorization = {
    from,
    to: req.payTo,
    value: String(req.amount),
    validAfter: "0",
    validBefore: String(now + (req.maxTimeoutSeconds || 300)),
    nonce: hex(crypto.getRandomValues(new Uint8Array(32))),
  };
  const typed = {
    types: {
      EIP712Domain: [
        { name: "name", type: "string" }, { name: "version", type: "string" },
        { name: "chainId", type: "uint256" }, { name: "verifyingContract", type: "address" },
      ],
      TransferWithAuthorization: [
        { name: "from", type: "address" }, { name: "to", type: "address" }, { name: "value", type: "uint256" },
        { name: "validAfter", type: "uint256" }, { name: "validBefore", type: "uint256" }, { name: "nonce", type: "bytes32" },
      ],
    },
    primaryType: "TransferWithAuthorization",
    domain: { name: req.extra?.name, version: req.extra?.version, chainId, verifyingContract: req.asset },
    message: authorization,
  };

  say(`Confirm the ${usdc(req.amount)} USDC payment in your wallet…`);
  const signature = await eth.request({ method: "eth_signTypedData_v4", params: [from, JSON.stringify(typed)] });

  say("Payment signed. Checking the token, this takes about 10 seconds…");
  const payment = {
    x402Version: required.x402Version ?? 2,
    resource: required.resource,
    accepted: req,
    payload: { authorization, signature },
    ...(required.extensions ? { extensions: required.extensions } : {}),
  };
  await finish(await post({ "PAYMENT-SIGNATURE": b64encode(JSON.stringify(payment)) }));
}

btn?.addEventListener("click", async () => {
  btn.disabled = true;
  btn.textContent = "Working…";
  try {
    await pay();
  } catch (e) {
    if (e?.code === 4001) say("You cancelled in your wallet. Nothing was paid.", "bad");
    else say(`Something went wrong: ${e?.message || e}. You were not charged.`, "bad");
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
});
