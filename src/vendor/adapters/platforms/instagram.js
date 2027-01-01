// vendored from delegate-fetch-js/src/adapters/platforms/instagram.js — edit there, then bun scripts/sync-vendor.mjs
// instagram platform adapter: post endpoints only.
//
// scope (oz, 2026-12-28): the downloader deals with actual post
// endpoints — /p/<code>/, /reel/<code>/, /tv/<code>/. profiles,
// stories, highlights, tags are refused loud; enumerating an
// account is the caller's job, feeding post urls one at a time.
//
// route, reverse-engineered from the logged-out page (2026-12-28,
// proven byte-identical against a browser-pulled carousel):
// seed an anonymous session on the homepage (csrftoken/mid
// cookies), then fetch the post page with those cookies. the
// page carries a prefetched relay payload
// (xig_polaris_media.if_not_gated_logged_out) with every
// carousel child and its image candidates. no login, no
// credentials, no upstream tool: gallery-dl's logged-out route
// is 401-dead and yt-dlp discards image-only entries, so this
// is own code on purpose — one small parser to maintain when
// instagram renames a field, instead of a stale dependency.
//
// failure classes: shell page / login redirect / gated payload
// = wall (another instance may not be walled); private/removed
// shapes and non-post urls = permanent; network/5xx = transient.
import {permanent, transient, wall} from "../../errors.js";
import * as ssrf from "../../ssrf.js";

// instagram serves the logged-out post payload to browser-shaped
// requests and a shell to bot-shaped ones; this is the public
// page a logged-out browser gets, fetched as one.
export const INSTAGRAM_UA =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 " +
  "(KHTML, like Gecko) Chrome/120.0 Safari/537.36";

const POST_PATH = /^\/(?:[^/?#]+\/)?(p|reel|reels|tv)\/([^/?#]+)\/?$/;
const CDN_SUFFIXES = ["cdninstagram.com", "fbcdn.net"];

// shortcode -> numeric media pk (instagram's base64-ish alphabet)
export function shortcodePk(code) {
  const table = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let pk = 0n;
  for (const c of String(code).slice(0, 28)) {
    const i = table.indexOf(c);
    if (i < 0) throw permanent(`bad instagram shortcode: ${code}`);
    pk = pk * 64n + BigInt(i);
  }
  return pk.toString();
}

export function parsePostUrl(url) {
  let parsed;
  try { parsed = new URL(url); } catch { throw permanent(`not a url: ${url}`); }
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (host !== "instagram.com" && !host.endsWith(".instagram.com") && host !== "instagr.am")
    throw permanent(`not an instagram url: ${host}`);
  const m = POST_PATH.exec(parsed.pathname);
  if (!m)
    throw permanent(
      "instagram adapter takes post endpoints only " +
      "(/p/<code>/, /reel/<code>/, /tv/<code>/); " +
      "profiles/stories/highlights are the caller's to enumerate");
  return {kind: m[1] === "p" ? "post" : "reel", code: m[2]};
}

// candidates are url-only; size lives in the stp param.
// no _s<w>x<h> segment = original, else largest declared size.
export function bestImageUrl(candidates) {
  let best = null, bestScore = -1;
  for (const c of candidates || []) {
    if (!c?.url) continue;
    let score = 0;
    try {
      const stp = new URL(c.url).searchParams.get("stp") || "";
      const m = /_s(\d+)x(\d+)/.exec(stp);
      score = m ? Number(m[1]) * Number(m[2]) : Number.MAX_SAFE_INTEGER;
    } catch { continue; }
    if (score > bestScore) { best = c.url; bestScore = score; }
  }
  return best;
}

export function bestVideoUrl(versions) {
  let best = null, bestScore = -1;
  for (const v of versions || []) {
    if (!v?.url) continue;
    const score = (v.width || 0) * (v.height || 0);
    if (score > bestScore) { best = v.url; bestScore = score; }
  }
  return best;
}

// page html -> media info object, or throw classified.
// exported for tests against saved payload fixtures.
export function parsePostPage(html, code) {
  let media = null;
  for (const m of html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)) {
    if (!m[1].includes("xig_polaris_media")) continue;
    let data;
    try { data = JSON.parse(m[1]); } catch { continue; }
    const walk = o => {
      if (!o || typeof o !== "object" || media) return;
      if (o.xig_polaris_media) { media = o.xig_polaris_media; return; }
      for (const v of Object.values(o)) walk(v);
    };
    walk(data);
    if (media) break;
  }
  if (!media)
    throw wall("instagram served the shell page, no post payload — wall for this instance");
  const info = media.if_not_gated_logged_out;
  if (!info) {
    const ruling = media.gating_ruling || {};
    const why = [ruling.title, ruling.description].filter(Boolean).join(": ");
    // age-restricted is content gating, same logged-out on every
    // instance: permanent for a public-only adapter, not a wall
    // (walls trip breakers and re-delegate pointlessly).
    if (/age-restricted/i.test(why))
      throw permanent(`instagram age-restricted that post logged-out (${why}) — public-only adapter cannot fetch it`);
    throw wall(`instagram gated that post logged-out${why ? ` (${why})` : ""} — wall for this instance`);
  }
  if (code && info.code && info.code !== code)
    throw transient(`instagram payload code ${info.code} != requested ${code}`);
  return info;
}

// info -> ordered items [{code, mediaType, imageUrl, videoUrl,
// width, height}]. carousel children in display order; a plain
// post/reel is a one-item list.
export function mediaItems(info) {
  const children = Array.isArray(info.carousel_media) && info.carousel_media.length
    ? info.carousel_media : [info];
  return children.map(c => ({
    code: c.code || info.code,
    mediaType: c.media_type, // 1 image, 2 video, 8 carousel
    imageUrl: bestImageUrl(c.image_versions2?.candidates) || c.display_uri || null,
    videoUrl: bestVideoUrl(c.video_versions),
    width: c.original_width || null,
    height: c.original_height || null,
  }));
}

export class Instagram {
  constructor({fetchImpl = fetch} = {}) {
    this.fetchImpl = fetchImpl;
    this.jar = new Map();
    this.seeded = false;
  }
  cookieHeader() { return [...this.jar].map(([k, v]) => `${k}=${v}`).join("; "); }
  storeCookies(resp) {
    for (const sc of resp.headers.getSetCookie?.() || []) {
      const [kv] = sc.split(";");
      const i = kv.indexOf("=");
      if (i > 0) this.jar.set(kv.slice(0, i), kv.slice(i + 1));
    }
  }
  async get(url, {maxBytes, timeout, headers = {}} = {}) {
    let current = url;
    for (let hop = 0; hop < 6; hop++) {
      await ssrf.checkUrl(current);
      let resp;
      try {
        resp = await this.fetchImpl(current, {
          redirect: "manual",
          signal: AbortSignal.timeout((timeout || 30) * 1000),
          headers: {"user-agent": INSTAGRAM_UA,
            "accept-language": "en-US,en;q=0.9",
            cookie: this.cookieHeader(), ...headers},
        });
      } catch (e) { throw transient(`instagram fetch failed: ${e.message || e}`); }
      this.storeCookies(resp);
      if ([301, 302, 303, 307, 308].includes(resp.status)) {
        const loc = resp.headers.get("location") || "";
        if (loc.includes("/accounts/login"))
          throw wall("instagram redirected to login — wall for this instance");
        current = new URL(loc, current).href;
        continue;
      }
      if (resp.status === 404) throw permanent("instagram post not found (removed or bad code)");
      if ([401, 403, 429].includes(resp.status))
        throw wall(`instagram answered http ${resp.status} — wall for this instance`);
      if (resp.status >= 500) throw transient(`instagram answered http ${resp.status}`);
      if (resp.status !== 200) throw permanent(`instagram answered http ${resp.status}`);
      const data = Buffer.from(await resp.arrayBuffer());
      if (maxBytes && data.length > maxBytes)
        throw permanent(`instagram response over the ${maxBytes} byte cap — refused`);
      return {finalUrl: current, data};
    }
    throw permanent("instagram: too many redirects");
  }
  async seed(timeout) {
    if (this.seeded) return;
    await this.get("https://www.instagram.com/", {maxBytes: 4 * 1024 * 1024, timeout,
      headers: {accept: "text/html"}});
    this.seeded = true;
  }
  // post url -> {info, items} with metadata; downloads nothing.
  async fetchPost(url, {timeout = 30} = {}) {
    const {code} = parsePostUrl(url);
    const nav = {accept: "text/html,application/xhtml+xml",
      "sec-fetch-dest": "document", "sec-fetch-mode": "navigate",
      "sec-fetch-site": "none", "upgrade-insecure-requests": "1"};
    const attempt = async () => {
      await this.seed(timeout);
      // ruling check: part of the logged-out sequence; without
      // it the post page comes back as shell (probed 2026-12-28)
      await this.get("https://www.instagram.com/api/v1/web/" +
        `get_ruling_for_content/?content_type=MEDIA&target_id=${shortcodePk(code)}`,
        {maxBytes: 1024 * 1024, timeout, headers: {
          "x-ig-app-id": "936619743392459", "x-asbd-id": "359341",
          "x-ig-www-claim": "0", origin: "https://www.instagram.com",
          accept: "*/*"}}).catch(() => null);
      const page = await this.get(`https://www.instagram.com/p/${code}/`,
        {maxBytes: 8 * 1024 * 1024, timeout, headers: nav});
      return parsePostPage(page.data.toString("utf8"), code);
    };
    let info;
    try { info = await attempt(); }
    catch (e) {
      // one reseed: anonymous sessions age out / get walled
      if (e.failure_class !== "wall") throw e;
      this.seeded = false; this.jar.clear();
      info = await attempt();
    }
    return {info, items: mediaItems(info)};
  }
  async downloadItem(item, {format = "auto", maxBytes, timeout = 120} = {}) {
    const wantVideo = format === "video" || (format === "auto" && item.mediaType === 2);
    const url = wantVideo ? (item.videoUrl || item.imageUrl) : item.imageUrl;
    if (!url) throw permanent(`instagram item ${item.code} has no ${wantVideo ? "video" : "image"} url`);
    const host = new URL(url).hostname.toLowerCase();
    if (!CDN_SUFFIXES.some(s => host === s || host.endsWith("." + s)))
      throw permanent(`instagram media url on unexpected host: ${host}`);
    const {data} = await this.get(url, {maxBytes, timeout,
      headers: {referer: "https://www.instagram.com/"}});
    const isVideo = wantVideo && url === item.videoUrl;
    return {data, ext: isVideo ? "mp4" : "jpg",
      contentType: isVideo ? "video/mp4" : "image/jpeg"};
  }
  // media-kind shape: (url, format, caps) -> {artifacts, metadata}
  // artifacts are {name, data, content_type}; core packages/caps.
  async download(url, format, caps) {
    const {info, items} = await this.fetchPost(url,
      {timeout: Math.min(60, caps.timeout_secs)});
    if (format === "text") {
      const author = info.user?.username || "instagram";
      const lines = [`# post by ${author}`, "",
        (info.caption?.text || "").trim(), "", "## metadata", "",
        `- author: ${author}`, `- code: ${info.code}`,
        `- taken_at: ${info.taken_at || ""}`,
        `- likes: ${info.like_count ?? ""}`,
        `- comments: ${info.comment_count ?? ""}`,
        `- items: ${items.length}`, `- source: ${url}`, ""];
      const data = Buffer.from(lines.join("\n"));
      return {artifacts: [{name: `instagram-${info.code}.md`, data,
        content_type: "text/markdown"}],
        metadata: {platform: "instagram", title: `post by ${author}`,
          source_url: url, files: 1, bytes: data.length,
          author, code: info.code, format: "text"}};
    }
    let chosen = items;
    if (format === "image") chosen = items.filter(i => i.mediaType !== 2 || i.imageUrl);
    if (format === "video") chosen = items.filter(i => i.mediaType === 2);
    if (!chosen.length)
      throw permanent(`instagram post has no ${format} media`);
    chosen = chosen.slice(0, caps.max_files);
    const artifacts = [];
    let total = 0;
    for (const [index, item] of chosen.entries()) {
      const file = await this.downloadItem(item,
        {format, maxBytes: caps.max_bytes, timeout: caps.timeout_secs});
      total += file.data.length;
      if (total > caps.max_bytes)
        throw permanent("download over the byte cap — refused");
      const stem = chosen.length > 1
        ? `instagram-${info.code}-${index + 1}` : `instagram-${info.code}`;
      artifacts.push({name: `${stem}.${file.ext}`, data: file.data,
        content_type: file.contentType});
    }
    return {artifacts, metadata: {
      platform: "instagram", title: `post by ${info.user?.username || "instagram"}`,
      source_url: url, files: artifacts.length, bytes: total,
      author: info.user?.username || null, code: info.code,
      taken_at: info.taken_at || null,
      caption: info.caption?.text || null,
      items: items.length, truncated: items.length > chosen.length}};
  }
}
