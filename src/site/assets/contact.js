/* The contact form. It writes the message on the slip and hands it to the
   visitor's own email. This page sends nothing and stores nothing. */
(function (root) {
  "use strict";
  var TOPICS = {
    question: { subject: "A question", ask: "Your question", fields: [] },
    paid: { subject: "I paid and got no answer", ask: "What happened?", fields: ["tx", "when", "called"] },
    wrong: { subject: "A wrong answer", ask: "Why do you think it is wrong?", fields: ["checked", "answered"] },
    review: { subject: "Payment review", ask: "What worries you most?", fields: ["endpoint"] }
  };
  var NAMES = { tx: "Transaction", when: "When", called: "Page or address called", checked: "What I checked", answered: "What it answered", endpoint: "Endpoint" };

  // The email, from the answers that belong to the chosen topic only.
  function write(topic, values) {
    var t = TOPICS[topic] || TOPICS.question;
    var rows = t.fields.map(function (f) { return [NAMES[f], String(values[f] || "").trim()]; }).filter(function (r) { return r[1]; });
    var text = String(values.message || "").trim();
    var body = rows.map(function (r) { return r[0] + ": " + r[1]; }).join("\n");
    return { subject: "verify402: " + t.subject, title: t.subject, rows: rows, text: text, body: body + (body && text ? "\n\n" : "") + text };
  }
  // A transaction number looks like a private key. It is fine in its own field
  // and inside an explorer link, and refused anywhere else.
  function secretField(topic, values) {
    var t = TOPICS[topic] || TOPICS.question, found = null;
    t.fields.concat("message").some(function (f) {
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
  var status = form.querySelector(".tool-status"), to = form.getAttribute("data-contact");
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
    return write(now, v);
  }

  form.addEventListener("input", function () { say(""); draw(); });
  form.addEventListener("change", function () { say(""); draw(); });
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var mail = ready();
    if (!mail) return;
    location.href = "mailto:" + to + "?subject=" + encodeURIComponent(mail.subject) + "&body=" + encodeURIComponent(mail.body.replace(/\n/g, "\r\n"));
    say("Your email app should open with the message in it. If nothing opens, use Gmail or copy the message.");
  });
  form.querySelector("[data-gmail]").addEventListener("click", function () {
    var mail = ready();
    if (!mail) return;
    window.open("https://mail.google.com/mail/?view=cm&fs=1&to=" + encodeURIComponent(to) + "&su=" + encodeURIComponent(mail.subject) + "&body=" + encodeURIComponent(mail.body), "_blank", "noopener");
    say("Gmail opens in a new tab with the message in it. Press Send there.");
  });
  form.querySelector("[data-copy-mail]").addEventListener("click", function () {
    var mail = ready();
    if (!mail) return;
    var done = function () { say("Copied. Paste it in an email to " + to + "."); };
    var failed = function () { say("Your browser did not allow the copy. Select the text on the slip instead.", true); };
    if (!navigator.clipboard) return failed();
    navigator.clipboard.writeText(mail.subject + "\n\n" + mail.body).then(done, failed);
  });
  form.querySelectorAll("button[disabled]").forEach(function (b) { b.disabled = false; });
  // A link such as /contact#paid opens on that topic.
  var asked = form.querySelector('[name=topic][value="' + location.hash.slice(1).replace(/[^a-z]/g, "") + '"]');
  if (asked) asked.checked = true;
  draw();
})(typeof window === "undefined" ? globalThis : window);
