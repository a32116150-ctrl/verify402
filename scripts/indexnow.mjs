// Tell IndexNow search engines (Bing, Yandex, Naver, Seznam...) about our pages.
// Reads the live sitemap and POSTs every URL to the official endpoint.
// Usage: node scripts/indexnow.mjs [extra-url ...]
// The key is public by design: it is served at https://vex402.online/<key>.txt.
const HOST = "vex402.online";
const KEY = "b626c15ed9b328381807962af1843fa9";
const keyLocation = `https://${HOST}/${KEY}.txt`;

const live = await fetch(keyLocation).then((r) => r.text()).catch(() => "");
if (live.trim() !== KEY) {
  console.error(`key file not live at ${keyLocation}; deploy first`);
  process.exit(1);
}
const xml = await fetch(`https://${HOST}/sitemap.xml`).then((r) => r.text());
const urls = [...new Set([...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]).concat(process.argv.slice(2)))]
  .filter((u) => new URL(u).host === HOST);
const r = await fetch("https://api.indexnow.org/indexnow", {
  method: "POST",
  headers: { "content-type": "application/json; charset=utf-8" },
  body: JSON.stringify({ host: HOST, key: KEY, keyLocation, urlList: urls }),
});
console.log(`IndexNow: submitted ${urls.length} URLs -> HTTP ${r.status} ${r.status === 200 || r.status === 202 ? "(accepted)" : await r.text()}`);
