/* The contact form. It shows the message on the slip while it is written, and
   sends it to us when the visitor presses Send. Nothing leaves before that. */
(function (root) {
  "use strict";
  var TOPICS = {
    question: { subject: "A question", ask: "Your question", fields: [] },
    paid: { subject: "I paid and got no answer", ask: "What happened?", fields: ["tx", "when", "called"] },
    wrong: { subject: "A wrong answer", ask: "Why do you think it is wrong?", fields: ["checked", "answered"] },
    review: { subject: "Payment review", ask: "What worries you most?", fields: ["plan", "endpoint"] }
  };
  var NAMES = { tx: "Transaction", when: "When", called: "Page or address called", checked: "What I checked", answered: "What it answered", plan: "Review", endpoint: "Endpoint" };

  // The message, from the answers that belong to the chosen topic only.
  function write(topic, values) {
    var t = TOPICS[topic] || TOPICS.question;
    var rows = t.fields.map(function (f) { return [NAMES[f], String(values[f] || "").trim()]; }).filter(function (r) { return r[1]; });
    var text = String(values.message || "").trim();
    var body = rows.map(function (r) { return r[0] + ": " + r[1]; }).join("\n");
    return { title: t.subject, rows: rows, text: text, body: body + (body && text ? "\n\n" : "") + text };
  }
  // A transaction number looks like a private key. It is fine in its own field
  // and inside an explorer link, and refused anywhere else.
  function secretField(topic, values) {
    var t = TOPICS[topic] || TOPICS.question, found = null;
    t.fields.concat("message", "email").some(function (f) {
      var text = String(values[f] || "").replace(/\/(tx|transaction)\/[0-9A-Za-z]+/g, "/$1/");
      var why = root.v402secret(text, "", f === "tx");
      if (why) found = { field: f, why: why };
      return found;
    });
    return found;
  }
  root.v402contact = { write: write, secretField: secretField };

  var form = root.document && document.querySelector("[data-contact]");
  if (!form) return;
  var q = function (s) { return document.querySelector(s); };
  var status = form.querySelector(".tool-status"), send = form.querySelector("[type=submit]"), sending = false;
  var topic = function () { return form.querySelector("[name=topic]:checked").value; };
  var values = function () {
    var v = {};
    form.querySelectorAll("[data-field]").forEach(function (el) { v[el.getAttribute("data-field")] = el.value; });
    return v;
  };
  function say(text, bad) { status.textContent = text; status.classList.toggle("is-error", !!bad); }

  function draw() {
    var now = topic(), hole = now === "security";
    form.querySelectorAll("[data-for]").forEach(function (el) { el.hidden = el.getAttribute("data-for").split(" ").indexOf(now) < 0; });
    q("[data-slip=letter]").hidden = hole;
    q("[data-slip=sent]").hidden = true;
    q("[data-slip=hole]").hidden = !hole;
    if (hole) return;
    var mail = write(now, values()), rows = q("[data-out=rows]");
    q("[data-out=ask]").textContent = TOPICS[now].ask;
    q("[data-out=title]").textContent = mail.title;
    q("[data-out=text]").textContent = mail.text || "Your words appear here as you type.";
    q("[data-out=text]").classList.toggle("is-empty", !mail.text);
    rows.textContent = "";
    rows.hidden = !mail.rows.length;
    mail.rows.forEach(function (r) {
      var row = document.createElement("div"), dt = document.createElement("dt"), dd = document.createElement("dd");
      dt.textContent = r[0]; dd.textContent = r[1];
      row.appendChild(dt); row.appendChild(dd); rows.appendChild(row);
    });
  }

  // Nothing leaves the page before this has looked at every answer.
  function ready() {
    var v = values(), now = topic(), leak = secretField(now, v);
    if (leak) {
      var el = form.querySelector('[data-field="' + leak.field + '"]');
      el.value = ""; draw(); el.focus();
      say(leak.why === "hash"
        ? "That could be a private key, so we erased it here. If it is a transaction, use the link from the block explorer."
        : "That looked like a wallet secret. We erased it here and nothing was sent. Never share it with anyone, us included.", true);
      return null;
    }
    if (!v.message.trim()) {
      form.querySelector("[data-field=message]").focus();
      say("Write a few words first.", true);
      return null;
    }
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/.test(v.email.trim())) {
      form.querySelector("[data-field=email]").focus();
      say("Write your email address, so we can answer you.", true);
      return null;
    }
    return { topic: now, email: v.email.trim(), body: write(now, v).body, website: form.elements.website.value };
  }

  function sent(mail, answer) {
    form.querySelectorAll("[data-field]").forEach(function (el) { if (el.getAttribute("data-field") !== "email" && el.tagName !== "SELECT") el.value = ""; });
    draw();
    q("[data-slip=letter]").hidden = true;
    q("[data-slip=sent]").hidden = false;
    q("[data-out=email]").textContent = mail.email;
    say(answer.delivered ? "Sent. Your message is in our inbox." : "We have your message. Our email is slow right now, so it can take a little longer to be read.");
  }
  function failed(code) {
    var why = {
      invalid_email: "That email address does not look right. Check it and send again.",
      message_too_long: "That is too long to send here. Shorten it, or use the email address below.",
      rate_limited: "That was a lot of messages at once. Wait a minute and send again.",
      contact_daily_limit: "The form has reached its limit for today. Please use the email address below."
    };
    say((why[code] || "It was not sent. Try again, or use the email address below.") + " Your text is still here.", true);
  }

  form.addEventListener("input", function () { say(""); draw(); });
  form.addEventListener("change", function () { say(""); draw(); });
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (sending || topic() === "security") return;
    var mail = ready();
    if (!mail) return;
    var stop = new AbortController(), timer = setTimeout(function () { stop.abort(); }, 25000);
    sending = true; send.disabled = true; send.textContent = "Sending"; say("");
    fetch("/contact/send", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(mail), signal: stop.signal })
      .then(function (r) { return r.json().then(function (a) { if (r.ok && a.ok) sent(mail, a); else failed(a.code || a.error); }); })
      .catch(function () { failed(); })
      .then(function () { clearTimeout(timer); sending = false; send.disabled = false; send.textContent = "Send message"; });
  });
  send.disabled = false;
  // A link such as /contact#paid opens on that topic, /contact#review-590 also
  // picks the review.
  var hash = /^#([a-z]+)(?:-(\d+))?$/.exec(location.hash) || [];
  var asked = hash[1] && form.querySelector('[name=topic][value="' + hash[1] + '"]');
  if (asked) asked.checked = true;
  var plan = hash[2] && form.querySelector('option[data-plan="' + hash[2] + '"]');
  if (plan) plan.selected = true;
  draw();
})(typeof window === "undefined" ? globalThis : window);
