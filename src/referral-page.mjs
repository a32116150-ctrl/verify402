// /referral: the two rewards, your link and your numbers, and the rules in
// plain words. Same dark shell as the token pages; the wallet part runs in
// /assets/referral.js.

import { PAID_PER_FREE } from "./rewards.mjs";
import { PAY_STYLE, WEB_REPORT_PRICE } from "./tokencheck-page.mjs";

export function renderReferralPage() {
  const nth = PAID_PER_FREE + 1;
  return `${PAY_STYLE}${REF_STYLE}<div class="tp rf"><div class="wrap">
  <nav class="tp-crumb" aria-label="Breadcrumb"><a href="/token">Token report</a><span aria-hidden="true">/</span><span>Rewards</span></nav>

  <header class="tp-bar rf-hero">
    <div>
      <p class="tp-label">Rewards</p>
      <h1>Share verify402. Get free reports.</h1>
      <p class="rf-lead">Every time someone buys a token report through your link, you get a full report free. And every ${nth}th report you buy is on us. Rewards are full reports, worth ${WEB_REPORT_PRICE} each.</p>
    </div>
    <ul class="rf-two">
      <li><b>1 free</b><span>for every friend who buys</span></li>
      <li><b>Every ${nth}th</b><span>report you buy is free</span></li>
    </ul>
  </header>

  <div class="tp-grid">
    <div class="tp-main">
      <section class="tp-panel rf-pad" aria-labelledby="rf-how">
        <h2 class="tp-label" id="rf-how">How it works</h2>
        <ol class="rf-steps">
          <li><span>1</span><div><h3>Get your link</h3><p>Connect the wallet you pay with. Your link is ready at once, even before you buy anything.</p></div></li>
          <li><span>2</span><div><h3>Share it</h3><p>Post it, send it, or share a report: every report you share already carries your link, and so does the "Post on X" button. Friends can also type your code at checkout.</p></div></li>
          <li><span>3</span><div><h3>Get a free report for each friend who buys</h3><p>When someone opens your link and buys a report, a free report is added to your wallet. It shows on the checkout card next time you check a token.</p></div></li>
        </ol>
      </section>

      <section class="tp-panel rf-pad" aria-labelledby="rf-loyal">
        <h2 class="tp-label" id="rf-loyal">Every ${nth}th report is free</h2>
        <div class="rf-dots" aria-label="Buy ${PAID_PER_FREE}, the next one is free">
          ${Array.from({ length: PAID_PER_FREE }, (_, i) => `<span class="paid">${i + 1}</span>`).join("")}<span class="free">Free</span>
        </div>
        <p class="rf-note">Buy ${PAID_PER_FREE} reports with the same wallet and the next one is free, then it starts again. No sign-up: the count follows your wallet.</p>
      </section>

      <section class="tp-panel rf-pad" aria-labelledby="rf-use">
        <h2 class="tp-label" id="rf-use">Using a free report</h2>
        <p class="rf-text">Open any token and press <b>Unlock the full report</b>. If your wallet has a free report, the button says so. Your wallet asks you to sign a short message that names the token: it is not a payment, costs nothing and needs no gas. If the check cannot run, the free report stays in your wallet.</p>
      </section>

      <section class="tp-panel rf-pad" aria-labelledby="rf-rules">
        <h2 class="tp-label" id="rf-rules">The rules</h2>
        <ul class="rf-rules">
          <li>Rewards are free full token reports. They are not money: they cannot be cashed out, sold or moved to another wallet.</li>
          <li>A friend counts when they pay for a report with a different wallet from yours, after opening your link. If they buy on another device, they can type your code in the "Have a referral code?" box at checkout.</li>
          <li>One free report for each report bought through your link. No limit on how many you can earn.</li>
          <li>Free reports do not expire while the service runs.</li>
          <li>Reports bought with free reports do not count toward the every-${nth}th reward or earn referral rewards.</li>
          <li>We may cancel rewards that come from fake or self-made purchases, and may change or end the programme; rewards already earned stay usable.</li>
        </ul>
      </section>
    </div>

    <aside class="tp-side">
      <div class="tp-buy rf-card" id="rf-me">
        <p class="tp-label">Your link</p>
        <div data-rf="out">
          <p class="rf-muted">Connect the wallet you pay with (Base or Solana) to get your link and see your rewards. Connecting only shares your address.</p>
          <div class="rf-btns">
            <button class="tp-pay" type="button" data-rf="connect">Base wallet</button>
            <button class="tp-pay rf-sol" type="button" data-rf="connect-sol">Solana wallet</button>
          </div>
          <p class="rf-muted" data-rf="sol-msg"></p>
        </div>
        <div data-rf="in" hidden>
          <div class="rf-link"><span class="mono" data-rf="link"></span></div>
          <p class="rf-muted">Your code: <b class="mono" data-rf="code"></b> · friends can type it at checkout.</p>
          <div class="rf-btns">
            <button class="tp-pay" type="button" data-rf="copy">Copy my link</button>
            <a class="rp-btn rf-btn" data-rf="x" href="#" target="_blank" rel="noopener">Post on X</a>
          </div>
          <dl class="rf-stats">
            <div><dt>Free reports ready</dt><dd data-rf="credits">0</dd></div>
            <div><dt>Friends who bought</dt><dd data-rf="friends">0</dd></div>
            <div><dt>Reports you bought</dt><dd data-rf="paid">0</dd></div>
            <div><dt>Next free report in</dt><dd data-rf="until">${PAID_PER_FREE}</dd></div>
          </dl>
          <p class="rf-muted"><span class="mono" data-rf="wallet"></span></p>
        </div>
      </div>
      <p class="tp-trust">Rewards follow the wallet you pay with. No account, no email.</p>
    </aside>
  </div>
  </div></div>
  <script type="module" src="/assets/referral.js"></script>`;
}

const REF_STYLE = `<style>
.rf-pad { padding: 20px; }
.rf-hero { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 24px 48px; align-items: center; padding: 28px; }
.rf-hero h1 { margin-top: 10px; font: 800 clamp(30px, 3.4vw, 46px)/1.02 var(--display); letter-spacing: -.03em; color: var(--paper); }
.rf-lead { margin-top: 12px; max-width: 60ch; font-size: 16px; color: var(--mut); }
.rf-two { list-style: none; display: grid; gap: 1px; background: var(--edge); border: 1px solid var(--edge); min-width: 260px; }
.rf-two li { background: var(--ink); padding: 14px 18px; display: grid; gap: 2px; }
.rf-two b { font: 800 26px/1 var(--display); color: var(--accent); letter-spacing: -.02em; }
.rf-two span { font-size: 13px; color: var(--mut); }
.rf-steps { list-style: none; display: grid; gap: 0; margin-top: 12px; border-top: 1px solid var(--edge); }
.rf-steps li { display: grid; grid-template-columns: 40px 1fr; gap: 14px; padding: 16px 0; border-bottom: 1px solid var(--edge); }
.rf-steps li > span { width: 32px; height: 32px; border-radius: 50%; display: grid; place-items: center; background: var(--accent); color: var(--accent-ink); font: 800 14px var(--sans); }
.rf-steps h3 { font: 700 17px/1.3 var(--sans); color: var(--paper); }
.rf-steps p, .rf-text, .rf-note { font-size: 15px; line-height: 1.55; color: var(--mut); margin-top: 4px; }
.rf-text b { color: var(--paper); }
.rf-dots { display: flex; gap: 8px; margin-top: 16px; }
.rf-dots span { width: 54px; height: 54px; display: grid; place-items: center; font: 800 16px var(--display); border: 1px solid var(--edge); color: var(--paper); }
.rf-dots .free { width: auto; padding: 0 16px; background: var(--accent); color: var(--accent-ink); border-color: var(--accent); }
.rf-note { margin-top: 12px; }
.rf-rules { margin-top: 12px; padding-left: 18px; display: grid; gap: 10px; font-size: 14px; line-height: 1.55; color: var(--mut); }
.rf-card { gap: 14px; }
.rf-sol { background: #fff; border: 1px solid var(--ink); }
.rf-muted { font-size: 14px; color: var(--muted); overflow-wrap: anywhere; }
.rf-link { padding: 12px; background: #fff; border: 1px solid var(--line); font-size: 15px; overflow-wrap: anywhere; }
.rf-btns { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; margin-top: 10px; }
.rf-btn { display: grid; place-items: center; min-height: 56px; border: 1px solid var(--ink); background: #fff; color: var(--ink); font: 700 15px var(--sans); text-decoration: none; }
.rf-btn:hover { background: var(--ink); color: var(--paper); }
.rf-stats { display: grid; grid-template-columns: 1fr 1fr; gap: 1px; margin: 14px 0 10px; background: var(--line); border: 1px solid var(--line); }
.rf-stats div { background: #fff; padding: 12px; }
.rf-stats dt { font-size: 12px; color: var(--muted); }
.rf-stats dd { margin: 4px 0 0; font: 800 26px/1 var(--display); letter-spacing: -.02em; }
.rf-stats div:first-child dd { color: var(--green); }
[data-rf][hidden] { display: none; }
@media (max-width: 860px) { .rf-hero { grid-template-columns: 1fr; } }
</style>`;
