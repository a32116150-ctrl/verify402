# AI Agent Integration & Hot Wallet Setup Guide

> **Quick Summary:** Connect Claude Desktop, Cursor, Windsurf, Cline, OpenCode, or custom autonomous agents to **verify402** via the npm package [`verify402-mcp`](https://www.npmjs.com/package/verify402-mcp).

---

## 1. Quick Verification (Terminal Test)

Run the published npm binary once directly to verify connectivity:

```bash
npx -y verify402-mcp --help
```

---

## 2. Choosing Your Mode

| Feature | Free Mode | Paid Mode |
|---|---|---|
| **Requires Wallet?** | ❌ No | ✅ Yes (Dedicated hot wallet) |
| **Requires Private Key?** | ❌ No | ✅ Yes (`EVM_PRIVATE_KEY`) |
| **Requires Crypto / Gas?** | ❌ No | ✅ Yes (a little USDC + ETH on Base mainnet) |
| **Tools Included** | All eleven listed; the three free ones work (`preflight_gate`, `inspect_402`, `directory_402`); paid tools refuse clearly | All eleven (`preflight_gate`, `inspect_402`, `directory_402`, `verify_arbitrage`, `check_token_safety`, `get_best_route`, `verify_quote_fairness`, `get_trade_depth`, `get_assurance`, `watch_contract`, `preflight_gate_paid`) |
| **Cost** | **$0.00** | $0.01 – $0.10 per call via x402 (individual checks $0.02-$0.05); `watch_contract` $0.50 for 30 days |

### What verify402 can do

verify402 answers one question before an agent signs, pays or swaps: *is this
what it claims to be?* It never signs or sends a trade.

**Free (no wallet, no key):**

| tool | what it does |
|---|---|
| `preflight_gate` | Checks a payment request, swap or approval before signing: PASS / CAUTION / BLOCK with typed reasons, plain-words advice, dollars at risk, and a short-lived signed receipt. 22 EVM networks plus Solana x402 payments. |
| `inspect_402` | Reads a 402 payment challenge without paying: price, token, network, payee, bound resource, and a verdict. |
| `directory_402` | Lists the public x402 endpoints verify402 watches, with their verdicts and recorded changes. |

**Swaps the free gate reads step by step:** Uniswap V2, V3 and V4 through
SwapRouter, SwapRouter02 and the Universal Router, batched calls included. It
follows the funds to the final recipient, the enforced minimum and any fee.
Pass the `quote` the transaction was built from and a changed token, amount or
minimum is BLOCK. If one step cannot be read, the answer is CAUTION and names
that step; it is never PASS.

```json
{ "kind": "transaction", "from": "0xSigner",
  "transaction": { "chainId": 8453, "to": "0xRouter", "data": "0x…", "value": "0" },
  "quote": { "spender": "0xRouter",
    "input": { "token": "0xTokenIn", "amount": "100000000" },
    "output": { "token": "0xTokenOut", "amount": "59300000000000000", "minimumAmount": "59000000000000000" } } }
```

**Paid per call in USDC via x402, no subscription** (the MCP bridge pays on Base; the HTTP API also takes Solana):

| tool | price | what it does |
|---|---|---|
| `check_token_safety` | $0.02 | Can this token be sold back at a realistic size, and what does the round trip cost? TRUST / CAUTION / AVOID. |
| `get_best_route` | $0.03 | Which exchange pays the most for this swap right now, with the quote from each exchange it reads and the price impact. |
| `verify_quote_fairness` | $0.05 | Is the price a broker, bot or aggregator offered honest? fair / overpaying / too_good_to_be_true. |
| `get_trade_depth` | $0.05 | How big can I trade before the round trip eats me? Per-size impact and capacity. |
| `verify_arbitrage` | $0.05 | Is this claimed arbitrage real after fees, gas and flash-loan cost? |
| `get_assurance` | $0.10 | Bundles any of the checks above into one evidence record at one pinned block, with a recomputable hash. |
| `watch_contract` | $0.50 | Watches one contract for 30 days; about once an hour re-reads its code, proxy implementation, upgrade admin, owner and paused state, and POSTs a signed event to your webhook when any of them changes. |
| `preflight_gate_paid` | $0.01 | The same check as the free `preflight_gate`, once the 10 free checks of the day are used. |

Paid answers read live prices on **7 networks**: Ethereum, Base, Arbitrum,
OP Mainnet, BNB Chain, Polygon and Avalanche.

### Exchanges read on-chain

The paid price checks ask each exchange's own on-chain quoter or router
directly, at one pinned block, with no outside price feed in between.
**13 exchanges** are read:

| network | exchanges read |
|---|---|
| Ethereum | Uniswap V2, V3, V4 · SushiSwap V2, V3 · Curve (main pools: 3pool, tricrypto, TriCRV) |
| Base | Uniswap V2, V3, V4 · PancakeSwap V3 · Aerodrome classic and Slipstream · WOOFi |
| Arbitrum | Uniswap V2, V3, V4 · SushiSwap V2 · PancakeSwap V3 · Camelot V3 · WOOFi |
| OP Mainnet | Uniswap V2, V3, V4 · Velodrome classic and Slipstream · WOOFi |
| BNB Chain | PancakeSwap V2, V3 · Lista V3 · Uniswap V3, V4 · WOOFi |
| Polygon | QuickSwap V2, V3 · SushiSwap V2 · Uniswap V2, V3, V4 · WOOFi |
| Avalanche | Trader Joe V1 · Pangolin · Pharaoh V3 · Uniswap V3, V4 · WOOFi |

**Not read yet:** DODO, Balancer, Trader Joe Liquidity Book, THENA, the newest
Velodrome pools, Uniswap V4 pools with hooks, and private market makers or RFQ
desks. Every paid answer names the venues it did not read in `notChecked`, so
an agent never mistakes "not read" for "checked".

---

## 3. Configuration by Agent Platform

### Claude Desktop
Edit your `claude_desktop_config.json`:
- **macOS:** `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows:** `%APPDATA%\Claude\claude_desktop_config.json`
- **Linux:** `~/.config/Claude/claude_desktop_config.json`

```json
{
  "mcpServers": {
    "verify402": {
      "command": "npx",
      "args": ["-y", "verify402-mcp@latest"],
      "env": {
        "VERIFY402_URL": "https://vex402.online"
      }
    }
  }
}
```

### Cursor
Open `.cursor/mcp.json` in your project root, or go to **Cursor Settings → MCP → Add New MCP Server**:
- **Name:** `verify402`
- **Type:** `command`
- **Command:** `npx -y verify402-mcp@latest`

### Windsurf
Edit `~/.codeium/windsurf/mcp_config.json`:
```json
{
  "mcpServers": {
    "verify402": {
      "command": "npx",
      "args": ["-y", "verify402-mcp@latest"],
      "env": {
        "VERIFY402_URL": "https://vex402.online"
      }
    }
  }
}
```

### Cline / Roo Code (VS Code Extension)
Open `cline_mcp_settings.json`:
```json
{
  "mcpServers": {
    "verify402": {
      "command": "npx",
      "args": ["-y", "verify402-mcp@latest"],
      "env": {
        "VERIFY402_URL": "https://vex402.online"
      }
    }
  }
}
```

---

## 4. Setting Up the Agent's Hot Wallet (Paid Mode Only)

If you want the agent to use paid truth checks:

### Step 1: Create a Throwaway Hot Wallet
- Create a new wallet in MetaMask/Rabby or run:
  ```bash
  cast wallet new
  ```
- **CRITICAL RULE**: Never use your main wallet, treasury, or cold storage.

### Step 2: Fund with a Little USDC on Base Mainnet
- Network: **Base mainnet (Chain ID 8453)**
- Asset: **USDC** (`0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913`)
- Send only what you are willing to spend; this rail is real money.
- The public Base Sepolia testnet demo was retired on 2026-11-19 (it served mainnet analysis for testnet USDC). Every paid call on the live service is on mainnet, in real USDC.
- Recommended starting balance: a small amount of USDC is enough for several calls.
- Typical check prices (real USDC on mainnet):
  - `get_best_route`: **$0.03**
  - `verify_arbitrage`: **$0.05**
  - `verify_quote_fairness`: **$0.05**
  - `get_trade_depth`: **$0.05**
  - `check_token_safety`: **$0.02**

### Step 3: Fund with a Little Gas
- Keep a small amount of **ETH on Base** for gas if your client needs approvals.

### Step 4: Add Environment Variables & Budget Caps
In your MCP config `env` block, add:
```json
"EVM_PRIVATE_KEY": "0xYOUR_HOT_WALLET_KEY",
"MAX_PAYMENT_USD": "0.25",
"MAX_DAILY_USD": "1.00",
"VERIFY402_NETWORKS": "eip155:8453",
"VERIFY402_PAY_TO": "0xAeEF086DD4e436c69d6d0F684b4c9F43392df9cb"
```

#### Security Guardrails Enforced Client-Side:
- **`MAX_PAYMENT_USD`**: Refuses any single 402 challenge higher than this amount before signing.
- **`MAX_DAILY_USD`**: Tracks cumulative daily spending and halts when the cap is reached.
- **USDC-Only Default**: Rejects payment requests in unknown or non-standard tokens.
- **Payee Whitelist**: Refuses payments to addresses other than `VERIFY402_PAY_TO`.

> **Mainnet is the default:** the live service at https://vex402.online settles real USDC on Base + Solana mainnet via Coinbase CDP. The bridge defaults to `VERIFY402_URL=https://vex402.online` and `VERIFY402_NETWORKS=eip155:8453`, with a dedicated hot wallet funded with a little USDC on Base. The public Base Sepolia testnet demo was retired on 2026-11-19; the only public endpoint is the mainnet service.

---

## 5. Agent Prompt Cookbook

Once configured, instruct your agent using these prompt patterns:

### Safe Execution & Preflight Gate
```text
I am about to execute this swap transaction on Base:
Calldata: <calldata>
To: <router_address>
Value: 0

Before executing, invoke verify402's preflight_gate. If the verdict is BLOCK or CAUTION with critical warnings, stop and warn me.
```

### Quote-Based Token Sellability
```text
Evaluate token 0x95aD61b0a150d79219dCF64E1E6Cc01f0B64C4cE using check_token_safety.
Use the quote-based sellability check at a realistic size, report the round-trip cost, and list notChecked (transfer tax, blacklist, pause, max-tx, unconfigured venues). Do not call it a honeypot proof.
```

### Arbitrage Verification
```text
I see a possible price discrepancy on WETH/USDC between Uniswap V3 and Aerodrome on Base.
Run verify_arbitrage to determine if this opportunity actually has an edge after fees and price impact.
```

### Quote Audit
```text
A bot offered to swap 5,000 USDC for 1.74 WETH. Run verify_quote_fairness to see if this is an honest market rate or an overpayment.
```

## CORS

Free read-only discovery (`GET`/`HEAD`/`OPTIONS`) allows any origin. `POST /preflight` and paid routes send no `Access-Control-Allow-Origin`; browser-based agents must use a server-side client, the MCP bridge, or an SDK.
