/* verify402: runs a free check from a page's own form and prints the answer on
   the slip beside it. Everything from the server is written as text, never HTML. */
(function () {
  "use strict";

  var form = document.querySelector("form[data-check]");
  var slip = document.getElementById("slip");
  if (!form || !slip) return;

  var kind = form.getAttribute("data-check");
  // What the answer is about. Fixed on a single-purpose page; on the
  // paste-anything form it follows what was pasted.
  var view = kind;
  var checkedAs = "", statement = "";
  var status = form.querySelector(".tool-status");
  var run = form.querySelector('button[type="submit"]');
  var runLabel = run.textContent;
  var ADDRESS = /^0x[0-9a-fA-F]{40}$/;
  var USDC_BASE = "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913";
  // <form data-network="solana"> checks a Solana payment instead of a Base one.
  var SOLANA = form.getAttribute("data-network") === "solana";
  var PAYEE = SOLANA ? /^[1-9A-HJ-NP-Za-km-z]{32,44}$/ : ADDRESS;

  function el(tag, cls, text) {
    var node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function field(name) { return form.elements[name]; }
  function value(name) { return field(name) ? field(name).value.trim() : ""; }
  function say(text, isError) {
    status.textContent = text;
    status.classList.toggle("is-error", Boolean(isError));
  }
  function short(a) {
    a = String(a || "");
    return a.length > 20 ? a.slice(0, 8) + "…" + a.slice(-6) : a;
  }
  // Stops the check and points at the field that needs fixing.
  function wrong(name, text) {
    var e = new Error(text);
    e.field = name;
    return e;
  }

  // Dollars typed by a person to USDC raw units (6 decimals), without floats.
  function rawUsdc(text) {
    var m = /^(\d{1,12})(?:\.(\d{1,6}))?$/.exec(text.replace(/^\$/, ""));
    if (!m) return null;
    var raw = (m[1] + (m[2] || "").padEnd(6, "0")).replace(/^0+/, "");
    return raw || null;
  }

  var build = {
    any: function () { return buildAny(); },
    endpoint: function () {
      var url = value("url");
      if (!/^https?:\/\/\S+$/i.test(url)) throw wrong("url", "Paste the full address, starting with https://");
      return ["/inspect", { url: url, method: value("method") || "GET" }];
    },
    approval: function () {
      var token = value("token"), spender = value("spender"), from = value("from"), limit = value("limit");
      if (!ADDRESS.test(token)) throw wrong("token", "The token address is 0x followed by 40 characters.");
      if (!ADDRESS.test(spender)) throw wrong("spender", "The spender address is 0x followed by 40 characters.");
      if (from && !ADDRESS.test(from)) throw wrong("from", "Use your public wallet address (0x and 40 characters). Never paste a private key.");
      var policy = { forbidUnlimitedApproval: true };
      if (limit) {
        if (!(Number(limit) > 0)) throw wrong("limit", "The limit must be a dollar amount above 0.");
        policy.maxRiskUsd = Number(limit);
      }
      var body = {
        kind: "transaction", chainId: Number(value("chain")), to: token, value: "0", policy: policy,
        data: "0x095ea7b3" + spender.toLowerCase().slice(2).padStart(64, "0") + "f".repeat(64)
      };
      if (from) body.from = from;
      return ["/preflight", body];
    },
    payment: function () {
      var amount = rawUsdc(value("amount")), cap = Number(value("cap")), host = value("host").toLowerCase();
      if (!amount) throw wrong("amount", "Type the amount in dollars, for example 0.05");
      if (!PAYEE.test(value("payTo"))) throw wrong("payTo", SOLANA ? "A Solana address is 32 to 44 letters and numbers." : "The address being paid is 0x followed by 40 characters.");
      if (!/^https?:\/\/\S+$/i.test(value("resource"))) throw wrong("resource", "Paste the full address of what is being sold, starting with https://");
      if (!(cap > 0)) throw wrong("cap", "Type the most you would pay, for example 0.25");
      var policy = { maxAmountUsd: cap };
      host = host.replace(/^https?:\/\//, "").replace(/\/.*$/, "");
      if (host) policy.allowedResourceHosts = [host];
      return ["/preflight", {
        kind: "payment", policy: policy,
        payment: {
          scheme: "exact", amount: amount,
          network: SOLANA ? "solana:5eykt4UsFv8P8NJdTREpY1vzqKqZKvdp" : "eip155:8453",
          asset: SOLANA ? "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v" : USDC_BASE,
          payTo: value("payTo"), resource: value("resource"), maxTimeoutSeconds: 60
        }
      }];
    }
  };

  // ── the paste-anything form ─────────────────────────────────────────────
  // detect.js says what the text is; this decides which questions are missing.
  var ANY = kind === "any" && typeof window.v402detect === "function";
  var seen = form.querySelector("[data-seen]");
  var CANNOT = {
    blind: "This asks for a blind signature: the text hides what it does, and it can hide anything. Do not sign it.",
    signed: "This transaction is already signed. Do not share it: anyone who has it can send it. Check the request before you sign it.",
    past: "This transaction already happened, so it can no longer be stopped. Paste the next one before you sign it.",
    message: "This is a plain message with no site or token in it that we can check. If you did not start it yourself, do not sign it."
  };
  var SECRET = {
    phrase: "That looked like a wallet recovery phrase. We erased it here and sent nothing. Never type those words into any website: whoever has them owns the wallet.",
    key: "That looked like a private key. We erased it here and sent nothing. Never paste a private key into any website: whoever has it owns the wallet.",
    hash: "That is either a private key or the number of a past transaction. They look the same, so we erased it and sent nothing. To check a payment, paste the request before you sign it.",
    login: "That link has a user name or password inside it. We erased it here and sent nothing."
  };

  function currentPaste() { return window.v402detect(value("text")); }
  function role() {
    var picked = form.querySelector('input[name="role"]:checked');
    return picked ? picked.value : "token";
  }
  // The groups of extra questions each kind of paste needs.
  function missing(d) {
    if (d.type === "url") return ["method"];
    if (d.type === "address") return role() === "spender" ? ["role", "token", "chain", "from"] : ["role"];
    if (nftControl(d.data)) return [];
    if (d.type === "calldata") return ["to", "chain", "from"];
    if (d.type === "transaction") return [d.to ? "" : "to", d.chainId ? "" : "chain", d.from ? "" : "from"].filter(Boolean);
    if (d.type === "signin") return ["host"];
    return [];
  }
  // setApprovalForAll: who gets control of a whole collection, or "".
  function nftControl(data) {
    var m = /^0xa22cb465[0-9a-f]{24}([0-9a-f]{40})([0-9a-f]{64})/i.exec(data || "");
    return m && /[1-9a-f]/i.test(m[2]) ? "0x" + m[1] : "";
  }
  var OWN_RULES = " It came with its own rules, which we ignore: whoever wrote it could have chosen them.";
  function describe(d) {
    if (d.type === "transaction" && d.rulesIgnored) return "A transaction." + OWN_RULES;
    switch (d.type) {
      case "url": return "A link. We open it once, without paying, and read what it asks for.";
      case "token": return "A token. The next page shows what it could do to a buyer.";
      case "address": return "An address. Tell us what it is.";
      case "calldata": return "Transaction data. We need two more things from the same wallet screen.";
      case "transaction":
        return d.signature === "approval" ? "A permit: a signature that lets someone take tokens later. We check the approval it creates."
          : d.signature === "payment" ? "A payment you sign instead of sending. We check the transfer it makes."
            : "A transaction from your wallet.";
      case "signin": return "A sign-in message" + (d.domain ? " that names " + d.domain : "") + ".";
      case "challenge": return "A payment request.";
      case "request": return "A payment request." + (d.rulesIgnored ? OWN_RULES : "");
      case "typed": return d.warn || "A signature request" + (d.name ? " (" + d.name + ")" : "") + " we cannot judge yet.";
      case "signed": case "past": case "message": case "blind": return CANNOT[d.type];
      case "unknown": return d.why || "We don't recognise this. Paste a link, an address, or the data your wallet shows.";
      default: return "";
    }
  }
  function refuseSecret(d) {
    form.querySelectorAll("input[type=text], input[type=url], textarea").forEach(function (f) { f.value = ""; });
    notChecked("Keep that secret", SECRET[d.why] || SECRET.key, "Nothing was sent", true);
    slip.setAttribute("data-state", "refused");
    say(SECRET[d.why] || SECRET.key, true);
  }
  // The slip always speaks about what is in the form now. Any change takes the
  // old answer away and makes a check still on its way worthless.
  var turn = 0, inFlight = null;
  function outdated() {
    turn++;
    if (inFlight) { inFlight.abort(); inFlight = null; }
    if (/^(PASS|CAUTION|BLOCK)\b/.test(status.textContent)) say("");
    // The warning about a secret stays until something new is pasted.
    if (slip.getAttribute("data-state") === "refused" && !value("text")) return;
    if (slip.classList.contains("is-example") || slip.getAttribute("data-state") === "waiting") return;
    notChecked("Not checked yet", "This changed since the last answer. Press the button to check it.", "Waiting", false);
    slip.setAttribute("data-state", "waiting");
  }
  function notChecked(word, text, right, bad) {
    start(right);
    slip.appendChild(el("p", "slip-word small" + (bad ? " bad" : ""), word));
    slip.appendChild(el("p", "slip-say", text));
  }
  function refresh() {
    outdated();
    var d = currentPaste();
    if (d.type === "secret") { refuseSecret(d); d = { type: "empty" }; } else say("");
    var groups = missing(d);
    form.querySelectorAll("[data-group]").forEach(function (g) {
      g.hidden = groups.indexOf(g.getAttribute("data-group")) < 0;
    });
    seen.textContent = describe(d);
    // The box grows with what is pasted, so nobody has to drag it.
    var box = field("text");
    if (box.style) { box.style.height = "auto"; box.style.height = Math.min(box.scrollHeight + 2, 320) + "px"; }
    return d;
  }
  function need(name, test, text) {
    if (!test(value(name))) throw wrong(name, text);
    return value(name);
  }
  var isAddress = function (v) { return ADDRESS.test(v); };

  function buildAny() {
    var d = refresh();
    checkedAs = statement = "";
    if (d.type === "empty") throw wrong("text", status.textContent || "Paste something first: a link, an address, or the data your wallet shows.");
    if (d.type === "typed") throw wrong("text", d.warn || "We cannot give a verdict on this kind of signature yet, so treat it as not checked. Sign it only if you started it yourself and know the site.");
    if (CANNOT[d.type] || d.type === "unknown") throw wrong("text", describe(d));
    if (d.type === "token" || (d.type === "address" && role() === "token")) return { go: "/token/check?q=" + encodeURIComponent(d.q || d.address) };
    if (d.type === "url") { view = "endpoint"; return ["/inspect", { url: d.url, method: value("method") || "GET" }]; }
    if (d.type === "challenge") { view = "endpoint"; return ["/inspect", d.body]; }
    if (d.type === "request") { view = "payment"; return ["/preflight", d.body]; }
    if (d.type === "signin") {
      view = "signin";
      var host = need("host", function (h) { return /^(https?:\/\/)?[a-z0-9-]+(\.[a-z0-9-]+)+(:\d+)?(\/\S*)?$/i.test(h) || /^(https?:\/\/)?localhost(:\d+)?$/i.test(h); }, "Type the site as you see it in your browser's address bar, for example example.com.");
      // All words between the account and the first technical line.
      statement = d.message.replace(/\r\n?/g, "\n").trim().split("\n").slice(2).join("\n").split(/^[ \t]*(?:URI|Version|Chain ID|Nonce|Issued At):/im)[0].trim();
      if (statement.length > 1200) statement = statement.slice(0, 1200) + "… (this goes on: read all of it before you sign)";
      return ["/preflight", { kind: "sign-in", signIn: { message: d.message }, expected: { host: host } }];
    }
    view = "transaction";
    if (nftControl(d.data)) {
      var nft = wrong("text", "This gives " + short(nftControl(d.data)) + " control of every NFT you own in this collection, now and later. Drainer sites ask for exactly this. Sign it only on a marketplace you opened yourself.");
      nft.stop = true;
      throw nft;
    }
    var from = d.from || value("from");
    if (from && !isAddress(from)) throw wrong("from", "Use your public wallet address (0x and 40 characters). Never paste a private key.");
    var body = { kind: "transaction", value: d.value || "0", policy: { forbidUnlimitedApproval: true } };
    if (d.type === "address") {
      body.to = need("token", isAddress, "The token address is 0x followed by 40 characters.");
      body.data = "0x095ea7b3" + d.address.toLowerCase().slice(2).padStart(64, "0") + "f".repeat(64);
      checkedAs = "An approval with no limit";
    } else {
      body.to = d.to || need("to", isAddress, "Paste the contract your wallet is about to talk to. It is 0x followed by 40 characters.");
      body.data = d.data;
      if (d.signature) checkedAs = d.signature === "approval" ? "The approval this signature creates" : "The transfer this signature makes";
    }
    body.chainId = d.chainId || Number(need("chain", Boolean, "Choose the network your wallet shows."));
    if (from) body.from = from;
    return ["/preflight", body];
  }

  var TONE = { PASS: "good", CAUTION: "warn", BLOCK: "bad" };
  var SENTENCE = {
    endpoint: {
      PASS: "The price tag checks out. This does not prove who owns the address being paid.",
      CAUTION: "Read the reasons before paying: some of it could not be confirmed.",
      BLOCK: "Do not pay this request."
    },
    approval: {
      PASS: "The checks that ran found nothing wrong at this moment.",
      CAUTION: "Stop and read the reasons before you sign.",
      BLOCK: "Do not sign this approval."
    },
    payment: {
      PASS: "The checks that ran found nothing wrong at this moment.",
      CAUTION: "Stop and read the reasons before you pay.",
      BLOCK: "Do not pay this request."
    },
    transaction: {
      PASS: "The checks that ran found nothing wrong at this moment.",
      CAUTION: "Stop and read the reasons before you sign.",
      BLOCK: "Do not sign this."
    },
    signin: {
      PASS: "The message names the site you typed, and it is recent. Check that your address bar shows that same site.",
      CAUTION: "Stop and read the reasons before you sign.",
      BLOCK: "Do not sign in with this message."
    }
  };

  // The service answers in developer words. These are the same reasons for a
  // person filling in a form; a code not listed here keeps its own message.
  var PLAIN = {
    unlimited_approval: ["The amount has no limit, so the spender can take all of this token, now and later.", "Approve only the amount this trade needs."],
    approval_unverified_spender: ["We can't confirm who this spender is.", "Compare the spender's address with the one on the project's own site."],
    simulation_skipped_no_from: ["We could not try it out first, because no wallet was given.", "Add your public wallet address and check again."],
    risk_unmeasured: ["We could not measure the dollars at risk, so your limit could not be applied.", "Do not sign until you know the amount."],
    target_not_contract: ["There is no token at that address on this network.", "Check the token address and the network."],
    token_metadata_unavailable: ["That address does not answer like a normal token.", ""],
    amount_over_policy: ["It asks for more than the most you would pay.", ""],
    burn_address: ["The money would go to a dead address that nobody controls.", ""],
    resource_host_not_allowed: ["What is being sold is on a different site from the one you expect.", ""],
    resource_identity_unverified: ["We can't confirm that this site is the one you meant to pay. Fill in the site you expect to check it.", ""],
    not_402: ["This link did not ask for a payment when we opened it. We did not judge the site itself.", "If it only answers to POST, change how it is called and check again."],
    non_canonical_asset: ["This token is not the official USDC.", "Check the coin's address with the seller before paying."],
    multiple_payees: ["Different options pay different wallets.", "Pay only the wallet you can confirm with the seller."],
    resource_mismatch: ["The price tag is for a different link from the one you pasted.", ""],
    resource_host_mismatch: ["What is being sold is on a different site from the link you pasted.", ""],
    simulation_revert: ["We tried it out and it fails, so you would pay the network fee and get nothing.", ""],
    unrecognized_calldata: ["We can't read what this transaction does.", "Do not sign it unless the project tells you exactly what it is."],
    permit_risk: ["This lets someone move your tokens later without asking again.", ""],
    recipient_is_router: ["The tokens would go to an exchange's own contract, where they are usually lost.", ""],
    zero_min_out: ["This swap accepts any price, even zero.", "Set a minimum amount to receive."],
    swap_recipient_mismatch: ["What you buy would go to a different wallet from the one paying.", ""],
    native_value_with_token_call: ["It also sends the network's own coin to the contract. A real token never needs that.", "Do not sign it."],
    spender_not_allowed: ["The spender is not one you allowed.", ""],
    other_option_blocked: ["One of the other ways to pay is dangerous.", "Do not pay with any option marked “do not pay”."],
    options_not_checked: ["There are more than four ways to pay. We checked the first four only.", ""],
    siwx_ambiguous_message: ["The message is written so that it can be read in two ways.", "Do not sign it."],
    siwx_resources_granted: ["This does more than log you in: it lists things the site may get access to.", "Sign it only if you want to give that access."],
    siwx_domain_mismatch: ["The message signs you in to a different site from the one you named.", "Close the page. Open the real site by typing its address."],
    siwx_uri_origin_mismatch: ["The message names two different sites.", ""],
    siwx_domain_unbound: ["No site was given to compare the message with.", ""],
    siwx_nonce_missing_or_weak: ["The one-time code in the message is missing or too short, so the message could be used twice.", ""],
    siwx_expired_or_stale: ["The message is out of date, or does not say when it ends.", "Ask the site for a new one."]
  };

  // A link that cannot be read is common and harmless. Say what happened.
  var NO_PRICE = "This link asks for no payment, so there is nothing here to check. We don't judge websites. If this one asks you to sign something, paste that here before you sign.";
  var LINK = {
    invalid_challenge: NO_PRICE, no_challenge: NO_PRICE, no_accepts: NO_PRICE,
    redirect_refused: "This link sends visitors to another address. Paste the final one: for safety we do not follow it.",
    response_too_large: "This is an ordinary page or file, not a price tag. There is nothing to check.",
    fetch_timeout: "The site did not answer in time. Try again in a minute.",
    fetch_failed: "We could not open this link. Check the address.",
    unresolvable_host: "There is no site at this address. Check the spelling.",
    blocked_host: "This address is on a private network, so we do not open it.",
    invalid_url: "This link is not complete. It starts with https:// and has no user name in it."
  };

  // The name the service has on file for the spender, or "" when it has none.
  function knownSpender(advice) {
    var hit = (Array.isArray(advice.involved) ? advice.involved : []).filter(function (x) {
      return Array.isArray(x.roles) && x.roles.indexOf("spender") >= 0 && x.label && !/^0x/i.test(x.label) && !(x.flags || []).length;
    })[0];
    return hit ? hit.label : "";
  }

  var NETWORKS = { "eip155:8453": "Base", "eip155:1": "Ethereum", "eip155:42161": "Arbitrum One", "eip155:137": "Polygon", "eip155:10": "Optimism", "eip155:56": "BNB Chain", "eip155:84532": "Base Sepolia (test money)" };
  function networkName(id) {
    var key = String(id || "");
    return NETWORKS[key] || (key.indexOf("solana:5eykt") === 0 ? "Solana" : key);
  }

  // What was asked, kept for the lines on the slip that depend on it.
  var asked = null, limitReached = false;

  // One next step, the one that fits this answer.
  function nextStep() {
    if (view === "endpoint" || view === "payment") {
      offer("Is this your own paid link? A person can test one route from end to end and write down what breaks.", "Route Check, $190", "/audit");
    } else if (asked && /^0x095ea7b3/.test(asked.data || "") && asked.to.toLowerCase() !== USDC_BASE.toLowerCase()) {
      offer("Not sure about the token itself? The score is free. The full report with the evidence is $0.25.", "Check the token", "/token/check?q=" + encodeURIComponent(asked.to));
    } else {
      offer("Your AI agent can ask this before every signature.", "Add it to your agent", "/mcp");
    }
  }
  function offer(hint, label, where) {
    var box = el("div", "slip-next"), a = el("a", "textlink", label);
    a.href = where;
    box.appendChild(el("p", "", hint));
    box.appendChild(a);
    slip.appendChild(box);
  }

  function rowsFor(data) {
    var rows = [];
    if (checkedAs) rows.push(["Checked as", checkedAs]);
    if (statement && view === "signin") rows.push(["You would agree to", statement]);
    if (view === "endpoint") {
      var opts = data.options || [];
      var a = (opts[0] && opts[0].accept) || {};
      if (a.priceUsd != null) rows.push(["Price", "$" + Number(a.priceUsd).toFixed(6).replace(/(\.\d\d\d*?)0+$/, "$1") + (a.token ? " " + a.token : "")]);
      else if (a.amount != null) rows.push(["Price", a.amount + " raw units"]);
      if (a.network) rows.push(["Network", networkName(a.network)]);
      if (a.payTo) rows.push(["Pays", short(a.payTo)]);
      if (opts.length > 1) opts.slice(1).forEach(function (o, i) {
        var b = o.accept || {};
        rows.push(["Option " + (i + 2), (b.priceUsd != null ? "$" + Number(Number(b.priceUsd).toFixed(6)) : "Unknown price") + " on " + networkName(b.network) + (o.verdict === "BLOCK" ? ", do not pay" : "")]);
      });
    } else {
      // A transaction always says what is at stake, or that we do not know.
      if ((view === "transaction" || view === "approval") && !(data.advice && data.advice.risk && data.advice.risk.summary)) {
        rows.push(["Money at risk", asked && asked.from ? "Could not be measured" : "Unknown. Add your public address to measure it"]);
      }
    }
    return rows;
  }

  function list(title, items) {
    if (!items.length) return;
    slip.appendChild(el("h3", "", title));
    var ul = el("ul", "slip-lines");
    items.forEach(function (it) {
      var li = el("li", it.tone);
      li.appendChild(el("i", "", it.mark));
      li.appendChild(el("span", "", it.text));
      ul.appendChild(li);
    });
    slip.appendChild(ul);
  }

  function start(right) {
    slip.textContent = "";
    slip.removeAttribute("data-state");
    slip.classList.remove("is-example", "is-printing");
    void slip.offsetWidth; // restart the print animation
    slip.classList.add("is-printing");
    var top = el("div", "slip-top");
    top.appendChild(el("b", "", "verify[402]"));
    top.appendChild(el("span", "", right));
    slip.appendChild(top);
  }

  function print(data) {
    var word = String(data.verdict || "UNKNOWN").toUpperCase();
    var advice = data.advice && typeof data.advice === "object" ? data.advice : {};
    start("Live result");
    slip.appendChild(el("p", "slip-word " + (TONE[word] || "warn"), word));
    slip.appendChild(el("p", "slip-say", (SENTENCE[view] || {})[word] || "Read the reasons below."));
    var story = String(advice.explanation || "").replace(/\.\s+/g, ".\n").split("\n").filter(function (t) { return t && !/policy\.|bytecode|^Do not sign\.$/.test(t); }).join(" ");
    if (story) slip.appendChild(el("p", "slip-note", story));
    if (advice.risk && advice.risk.summary) slip.appendChild(el("p", "slip-say", advice.risk.summary));

    var rows = rowsFor(data);
    if (rows.length) {
      var dl = el("dl", "slip-rows");
      rows.forEach(function (r) {
        var d = el("div");
        d.appendChild(el("dt", "", r[0]));
        d.appendChild(el("dd", "", r[1]));
        dl.appendChild(d);
      });
      slip.appendChild(dl);
    }

    list("Why", (Array.isArray(data.reasons) ? data.reasons : []).map(function (r) {
      var block = String(r.severity || "").toLowerCase() === "block";
      return { tone: block ? "bad" : "warn", mark: "!", text: r.code === "approval_unverified_spender" && knownSpender(advice) ? "The spender is " + knownSpender(advice) + ". It is still your decision whether to trust it with this token." : PLAIN[r.code] ? PLAIN[r.code][0] : r.message || r.code || "" };
    }));
    list("What to do", (Array.isArray(advice.fixes) ? advice.fixes : []).map(function (f) {
      return { tone: "", mark: "→", text: PLAIN[f.for] ? PLAIN[f.for][1] : String(f.action || "").replace(/`/g, "") };
    }).filter(function (f) { return f.text; }));
    list("Who is involved", (Array.isArray(advice.involved) ? advice.involved : []).map(function (x) {
      var flags = Array.isArray(x.flags) ? x.flags : [];
      return {
        tone: flags.length ? "warn" : "good", mark: flags.length ? "!" : "✓",
        text: (x.label || short(x.address)) + (x.kind && x.kind !== "unknown" ? " (" + x.kind + ")" : "") + ": " + (flags.length ? flags.join(". ") : "nothing unusual found")
      };
    }));

    nextStep();

    var proof = [];
    if (data.block && data.block.number != null) proof.push("Block " + data.block.number);
    if (data.receipt && data.receipt.id) proof.push("receipt " + short(data.receipt.id));
    [["What was checked", (data.checked || []).concat(proof)], ["What was not checked", data.notChecked]].forEach(function (pair) {
      if (!Array.isArray(pair[1]) || !pair[1].length) return;
      var d = el("details");
      d.appendChild(el("summary", "", pair[0]));
      d.appendChild(el("p", "", pair[1].join(", ")));
      slip.appendChild(d);
    });
    var raw = el("details");
    raw.appendChild(el("summary", "", "Full answer for developers"));
    raw.appendChild(el("pre", "", JSON.stringify(data, null, 2)));
    slip.appendChild(raw);
  }

  function printError(text) {
    start("No result");
    slip.appendChild(el("p", "slip-word small", "No answer"));
    slip.appendChild(el("p", "slip-say", text));
    slip.appendChild(el("p", "slip-note", "Nothing was checked, so treat this as not safe to sign yet."));
    if (limitReached) offer("An agent or a script can go on now, for $0.01 a check, with no account.", "Set it up", "/mcp");
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    // Every side field is searched before anything else can stop the check, so
    // a secret in the wrong box is always wiped and never just "not a site".
    var spill = Array.prototype.slice.call(form.querySelectorAll('input[type="text"], input[type="url"]')).map(function (box) {
      return window.v402secret(box.value.trim(), box.getAttribute("name") || "");
    }).filter(Boolean)[0];
    if (spill) { refuseSecret({ why: spill }); return; }
    var request;
    try {
      request = build[kind]();
    } catch (e) {
      // A refused secret has already printed its own slip.
      if (!(ANY && currentPaste().type === "empty")) notChecked(e.stop ? "Stop" : "Not checked", e.message, "No verdict", Boolean(e.stop));
      say(e.message, true);
      if (e.field && field(e.field)) field(e.field).focus();
      return;
    }
    if (request.go) { location.href = request.go; return; }
    // The last look, at the exact body about to leave. Whatever a field was
    // called and however deep it sits, a secret stops here. A sign-in message
    // was read line by line already, because its one-time code looks like a key.
    var leak = window.v402secret(view === "signin" && ANY ? request[1].expected : request[1], "");
    if (leak) { refuseSecret({ why: leak }); return; }
    asked = request[1];
    limitReached = false;
    var mine = ++turn;
    run.disabled = true;
    run.textContent = "Checking…";
    say("Reading live data. This takes a few seconds.");
    var stop = new AbortController();
    if (inFlight) inFlight.abort();
    inFlight = stop;
    var timer = setTimeout(function () { stop.abort(); }, 45000);
    fetch(request[0], {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(request[1]),
      signal: stop.signal
    }).then(function (res) {
      return res.text().then(function (text) {
        if (mine !== turn) return;
        var data = null;
        try { data = JSON.parse(text); } catch (e) { /* not JSON: handled below */ }
        if (res.status === 429) {
          limitReached = /per day/.test(text);
          throw new Error(/per day/.test(text)
            ? "You have used today's 10 free checks. You get 10 more tomorrow."
            : "Too many checks at once. Wait a minute and try again.");
        }
        var link = view === "endpoint" && data && LINK[data.code || data.error];
        if (!res.ok && link) throw new Error(link + (link === NO_PRICE && request[1].method === "GET" ? " For a paid API, set how the link is called to POST." : ""));
        if (!res.ok || !data || !data.verdict) {
          throw new Error((data && (data.message || data.error)) || "The service answered with an error (" + res.status + "). Try again in a minute.");
        }
        print(data);
        // The word itself is spoken, so nobody has to see the slip to get it.
        var word = String(data.verdict).toUpperCase();
        say(word + ". " + ((SENTENCE[view] || {})[word] || "") + " Nothing was signed or paid.");
        // Bring the answer into view only when its top is off the screen.
        var top = slip.getBoundingClientRect().top;
        if (top < 80 || top > window.innerHeight - 160) slip.scrollIntoView({ block: "start", behavior: "smooth" });
      });
    }).catch(function (e) {
      if (mine !== turn) return;
      var text = e.name === "AbortError" ? "No answer after 45 seconds. Try again."
        : e instanceof TypeError ? "Could not reach the service. Check your connection and try again."
          : e.message;
      printError(text);
      say(text, true);
    }).finally(function () {
      clearTimeout(timer);
      if (inFlight && inFlight !== stop) return; // a newer check owns the button
      inFlight = null;
      run.disabled = false;
      run.textContent = runLabel;
    });
  });

  function fill(values) {
    Object.keys(values).forEach(function (name) { if (field(name)) field(name).value = values[name]; });
  }

  var sample = form.querySelector("[data-sample]");
  if (sample) {
    sample.addEventListener("click", function () {
      var values = JSON.parse(sample.getAttribute("data-sample"));
      fill(values);
      outdated();
      say("Example filled in. Press the button to check it.");
      run.focus();
    });
  }

  form.addEventListener("input", function (event) { if (!ANY || event.target !== field("text")) outdated(); });
  form.addEventListener("change", function (event) { if (event.target.tagName === "SELECT") outdated(); });
  if (ANY) {
    field("text").addEventListener("input", refresh);
    form.querySelectorAll('input[name="role"]').forEach(function (r) { r.addEventListener("change", refresh); });
    document.querySelectorAll("[data-try]").forEach(function (b) {
      b.addEventListener("click", function () {
        var now = Date.now(), stamp = function (ms) { return new Date(ms).toISOString().slice(0, 19) + "Z"; };
        fill(JSON.parse(b.getAttribute("data-try").replace("{now}", stamp(now - 60000)).replace("{later}", stamp(now + 600000))));
        refresh();
        form.requestSubmit();
      });
    });
    // The home page hands its paste over inside this tab. Nothing travels in
    // the address, so no link from another site can start a check here.
    var carried = null;
    try { carried = sessionStorage.getItem("v402-paste"); sessionStorage.removeItem("v402-paste"); } catch (e) { /* storage is off */ }
    if (carried) {
      field("text").value = carried;
      var first = refresh();
      if (!missing(first).filter(function (g) { return g !== "method" && g !== "from"; }).length) form.requestSubmit();
      else { var next = form.querySelector("[data-group]:not([hidden]) input, [data-group]:not([hidden]) select"); if (next) next.focus(); }
    }
  }

  // The button works only once this script does. Without it the browser would
  // send the form itself, with everything in it, as part of the page address.
  run.disabled = false;

  // A link such as /x402-endpoint-checker?url=https://… arrives filled in.
  var given = new URLSearchParams(location.search).get("url");
  if (kind === "endpoint" && given && /^https?:\/\//i.test(given)) field("url").value = given;
})();
