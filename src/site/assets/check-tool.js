/* verify402: runs a free check from a page's own form and prints the answer on
   the slip beside it. Everything from the server is written as text, never HTML. */
(function () {
  "use strict";

  var form = document.querySelector("form[data-check]");
  var slip = document.getElementById("slip");
  if (!form || !slip) return;

  var kind = form.getAttribute("data-check");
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
      PASS: "The request matches what you said you expect to pay.",
      CAUTION: "Stop and read the reasons before you pay.",
      BLOCK: "Do not pay this request."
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
    resource_identity_unverified: ["We can't confirm that this site is the one you meant to pay. Fill in the site you expect to check it.", ""]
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

  function rowsFor(data) {
    var rows = [];
    if (kind === "endpoint") {
      var opts = data.options || [];
      var a = (opts[0] && opts[0].accept) || {};
      if (a.priceUsd != null) rows.push(["Price", "$" + Number(a.priceUsd).toFixed(6).replace(/(\.\d\d\d*?)0+$/, "$1") + (a.token ? " " + a.token : "")]);
      else if (a.amount != null) rows.push(["Price", a.amount + " raw units"]);
      if (a.network) rows.push(["Network", networkName(a.network)]);
      if (a.payTo) rows.push(["Pays", short(a.payTo)]);
      if (opts.length > 1) rows.push(["Ways to pay", String(opts.length)]);
    } else {
      if (data.block && data.block.number != null) rows.push(["Block", "#" + data.block.number]);
      if (data.receipt && data.receipt.id) rows.push(["Receipt", short(data.receipt.id)]);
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
    slip.appendChild(el("p", "slip-say", SENTENCE[kind][word] || "Read the reasons below."));
    var story = String(advice.explanation || "").split(/(?<=\.)\s+/).filter(function (t) { return t && !/policy\.|bytecode|^Do not sign\.$/.test(t); }).join(" ");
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
    list("Who is involved", (Array.isArray(advice.involved) ? advice.involved : []).map(function (x) {
      var flags = Array.isArray(x.flags) ? x.flags : [];
      return {
        tone: flags.length ? "warn" : "good", mark: flags.length ? "!" : "✓",
        text: (x.label || short(x.address)) + (x.kind && x.kind !== "unknown" ? " (" + x.kind + ")" : "") + ": " + (flags.length ? flags.join(". ") : "nothing unusual found")
      };
    }));
    list("What to do", (Array.isArray(advice.fixes) ? advice.fixes : []).map(function (f) {
      return { tone: "", mark: "→", text: PLAIN[f.for] ? PLAIN[f.for][1] : String(f.action || "").replace(/`/g, "") };
    }).filter(function (f) { return f.text; }));

    [["What was checked", data.checked], ["What was not checked", data.notChecked]].forEach(function (pair) {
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
  }

  form.addEventListener("submit", function (event) {
    event.preventDefault();
    var request;
    try {
      request = build[kind]();
    } catch (e) {
      say(e.message, true);
      if (e.field && field(e.field)) field(e.field).focus();
      return;
    }
    run.disabled = true;
    run.textContent = "Checking…";
    say("Reading live data. This takes a few seconds.");
    var stop = new AbortController();
    var timer = setTimeout(function () { stop.abort(); }, 45000);
    fetch(request[0], {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(request[1]),
      signal: stop.signal
    }).then(function (res) {
      return res.text().then(function (text) {
        var data = null;
        try { data = JSON.parse(text); } catch (e) { /* not JSON: handled below */ }
        if (res.status === 429) {
          throw new Error(/per day/.test(text)
            ? "You have used today's 10 free checks. Come back tomorrow, or run the same check from code for $0.01."
            : "Too many checks at once. Wait a minute and try again.");
        }
        if (!res.ok || !data || !data.verdict) {
          throw new Error((data && (data.message || data.error)) || "The service answered with an error (" + res.status + "). Try again in a minute.");
        }
        print(data);
        say("Done. Nothing was signed or paid.");
        // Bring the answer into view only when its top is off the screen.
        var top = slip.getBoundingClientRect().top;
        if (top < 80 || top > window.innerHeight - 160) slip.scrollIntoView({ block: "start", behavior: "smooth" });
      });
    }).catch(function (e) {
      var text = e.name === "AbortError" ? "No answer after 45 seconds. Try again."
        : e instanceof TypeError ? "Could not reach the service. Check your connection and try again."
          : e.message;
      printError(text);
      say(text, true);
    }).finally(function () {
      clearTimeout(timer);
      run.disabled = false;
      run.textContent = runLabel;
    });
  });

  var sample = form.querySelector("[data-sample]");
  if (sample) {
    sample.addEventListener("click", function () {
      var values = JSON.parse(sample.getAttribute("data-sample"));
      Object.keys(values).forEach(function (name) { if (field(name)) field(name).value = values[name]; });
      say("Example filled in. Press the button to check it.");
      run.focus();
    });
  }

  // A link such as /x402-endpoint-checker?url=https://… arrives filled in.
  var given = new URLSearchParams(location.search).get("url");
  if (kind === "endpoint" && given && /^https?:\/\//i.test(given)) field("url").value = given;
})();
