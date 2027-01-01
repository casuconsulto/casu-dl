// vendored from delegate-fetch-js/src/adapters/article.js — edit there, then bun scripts/sync-vendor.mjs
// article-text: public page -> readable markdown-ish text.
// drop chrome, prefer article/main, bot check = wall, empty =
// permanent. public only.
import {permanent, wall} from "../errors.js";
import * as ssrf from "../ssrf.js";
import {fetchGuarded} from "../httpfetch.js";
import {Adapter} from "./base.js";
const SKIP = new Set(["script","style","noscript","nav","header","footer","aside","form","svg","button","select","textarea"]);
const BLOCK = new Set(["p","div","section","article","main","li","tr","h1","h2","h3","h4","h5","h6","blockquote","pre"]);
export function decodeEntities(s) {
  return s.replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");
}
export function extract(htmlText) {
  let title = "", inTitle = false, skip = 0, artDepth = 0, sawArticle = false, heading = null;
  const parts = [];
  const tokenRe = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)\/?>|([^<]+)/g;
  let m;
  while ((m = tokenRe.exec(htmlText))) {
    if (m[4] !== undefined) {
      const data = decodeEntities(m[4]);
      if (inTitle) { title += data; continue; }
      if (skip) continue;
      let text = data.trim();
      if (!text) continue;
      if (heading) text = `\n\n${"#".repeat(+heading[1])} ${text}\n\n`;
      parts.push([artDepth > 0, text + " "]);
      continue;
    }
    if (!m[2]) continue;
    const closing = m[1] === "/", tag = m[2].toLowerCase();
    if (tag === "title") inTitle = !closing;
    if (SKIP.has(tag)) skip = Math.max(0, skip + (closing ? -1 : 1));
    if (tag === "article" || tag === "main") { artDepth = Math.max(0, artDepth + (closing ? -1 : 1)); if (!closing) sawArticle = true; }
    if (["h1","h2","h3"].includes(tag)) heading = closing ? null : tag;
    if (BLOCK.has(tag)) parts.push([artDepth > 0, "\n\n"]);
  }
  const clean = t => t.replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n")
    .split("\n").map(l => l.trim()).join("\n").trim();
  if (sawArticle) {
    const chosen = parts.filter(([a]) => a).map(([, t]) => t);
    if (chosen.join("").trim().length >= 200) return [title.trim(), clean(chosen.join(""))];
  }
  return [title.trim(), clean(parts.map(([, t]) => t).join(""))];
}
export class ArticleText extends Adapter {
  kind = "article-text"; version = "1";
  description = "public article/post page as readable text";
  schema = {url: ["str", true, null], max_bytes: ["int", false, null]};
  defaultCaps = {max_bytes: 2 * 1024 * 1024, max_html_bytes: 8 * 1024 * 1024, timeout_secs: 30};
  constructor({fetchFn = null} = {}) { super(); this.fetchFn = fetchFn; }
  sourceKey(p) { return ssrf.hostOf(p.url || "") || this.kind; }
  async validateValues(p) { p.url = (await ssrf.checkUrl(p.url, {resolve: false})).href; return p; }
  async run(payload, ctx) {
    const url = payload.url;
    const fetchFn = this.fetchFn || ((u, o) => fetchGuarded(u, o));
    const {finalUrl, contentType, data} = await fetchFn(url, {
      maxBytes: ctx.cap("max_html_bytes"), timeout: ctx.cap("timeout_secs"),
      accept: "text/html,application/xhtml+xml,text/plain"});
    if (contentType && !["html", "text/plain", "xml"].some(t => contentType.includes(t)))
      throw permanent(`not an article page: ${contentType}`);
    const htmlText = data.toString("utf8");
    const [title, text] = extract(htmlText);
    if (text.length < 80) {
      const low = htmlText.toLowerCase();
      if (["captcha","are you a robot","verify you are human","enable javascript"].some(w => low.includes(w)))
        throw wall(`${ssrf.hostOf(url)} served a bot check to this instance`);
      throw permanent("no readable article text there (login/paywall, most likely) — public content only");
    }
    const body = `${title ? `# ${title}\n\n` : ""}${text}\n\nsource: ${finalUrl}\n`;
    const encoded = Buffer.from(body);
    if (encoded.length > ctx.cap("max_bytes", payload.max_bytes))
      throw permanent("article text over the byte cap — refused");
    const slug = (title || ssrf.hostOf(url)).toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
    return {artifacts: [{name: `${slug.slice(0, 60) || "article"}.md`, data: encoded, content_type: "text/markdown"}],
      metadata: {title, source_url: finalUrl, chars: text.length}};
  }
}
