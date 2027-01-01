// vendored from delegate-fetch-js/src/adapters/media.js — edit there, then bun scripts/sync-vendor.mjs
// media: mu /dl generalized. core manages the download (caps,
// packaging, failure classes); platform adapters own their
// service's logic. instagram has its own adapter (post
// endpoints only, own code, no upstream tool); other platforms
// fall back to yt-dlp/gallery-dl binaries on PATH (or
// FETCH_YTDLP / FETCH_GALLERY_DL paths) — no python interpreter
// in this service; missing tool = wall, route elsewhere.
// public only, ssrf guard, worker caps.
import {existsSync, readdirSync, statSync, readFileSync, unlinkSync} from "node:fs";
import {join, extname, basename} from "node:path";
import {permanent, transient, wall, FetchError} from "../errors.js";
import * as ssrf from "../ssrf.js";
import {fetchGuarded, fetchToFile} from "../httpfetch.js";
import {decodeEntities} from "./article.js";
import {Adapter} from "./base.js";
import {Instagram} from "./platforms/instagram.js";
export const FORMATS = ["auto","video","audio","image","text"];
export const PLATFORMS = {
  facebook: ["facebook.com","fb.watch","fb.com"], instagram: ["instagram.com","instagr.am"],
  youtube: ["youtube.com","youtu.be","youtube-nocookie.com"], tiktok: ["tiktok.com"],
  twitter: ["twitter.com","x.com","t.co"], reddit: ["reddit.com","redd.it"],
  vimeo: ["vimeo.com"], soundcloud: ["soundcloud.com"], twitch: ["twitch.tv"],
  threads: ["threads.net","threads.com"], pinterest: ["pinterest.com","pin.it"],
  tumblr: ["tumblr.com"], bsky: ["bsky.app"],
};
export const MEDIA_EXTS = {".mp4":"video",".webm":"video",".mov":"video",".mkv":"video",".m4v":"video",
  ".jpg":"image",".jpeg":"image",".png":"image",".gif":"image",".webp":"image",
  ".mp3":"audio",".ogg":"audio",".wav":"audio",".m4a":"audio",".flac":"audio",".opus":"audio"};
export const CONTENT_TYPES = {".mp4":"video/mp4",".webm":"video/webm",".mov":"video/quicktime",
  ".mkv":"video/x-matroska",".m4v":"video/x-m4v",".jpg":"image/jpeg",".jpeg":"image/jpeg",
  ".png":"image/png",".gif":"image/gif",".webp":"image/webp",".mp3":"audio/mpeg",".ogg":"audio/ogg",
  ".wav":"audio/wav",".m4a":"audio/mp4",".flac":"audio/flac",".opus":"audio/opus",".md":"text/markdown"};
const hostMatches = (host, suffix) => host === suffix || host.endsWith("." + suffix);
function platformKind(platform, path) {
  if (path.includes("/stories/") || path.includes("/story")) return "story";
  if (path.includes("/reel") || path.includes("/shorts/")) return "reel";
  if (["youtube","vimeo","twitch","tiktok"].includes(platform)) return "video";
  if (platform === "soundcloud") return "audio";
  if (["/p/","/posts/","/photo","/status/","/comments/"].some(p => path.includes(p))) return "post";
  return "page";
}
export async function classifyUrl(url) {
  const parsed = await ssrf.checkUrl(url);
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  const path = parsed.pathname.toLowerCase();
  const ext = extname(path);
  for (const [platform, suffixes] of Object.entries(PLATFORMS))
    if (suffixes.some(s => hostMatches(host, s)))
      return {platform, kind: platformKind(platform, path), url, host};
  if (ext in MEDIA_EXTS) return {platform: "direct", kind: MEDIA_EXTS[ext], url, host};
  return {platform: host.replace(/^www\./, "").split(".")[0], kind: "page", url, host};
}
export function slugify(text, fallback = "media", limit = 60) {
  return (text || "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, limit).replace(/^-|-$/g, "") || fallback;
}
export function postMarkdown(info, url) {
  const title = info.title || (info.description || "").slice(0, 80) || "post";
  const lines = [`# ${title}`, ""];
  const body = (info.description || "").trim();
  if (body && body !== title) lines.push(body, "");
  const meta = [];
  for (const [label, key] of [["author","uploader"],["author id","uploader_id"],["posted","upload_date"],
      ["platform","extractor"],["id","id"],["likes","like_count"],["views","view_count"],["comments","comment_count"]]) {
    const v = info[key];
    if (v !== null && v !== undefined && v !== "") meta.push(`- ${label}: ${v}`);
  }
  meta.push(`- source: ${url}`);
  lines.push("## metadata", "", ...meta, "");
  const comments = info.comments || [];
  if (comments.length) {
    lines.push(`## comments (${comments.length})`, "");
    for (const c of comments.slice(0, 200))
      lines.push(`- **${c.author || "?"}**${c.like_count ? ` (${c.like_count} likes)` : ""}: ${(c.text || "").trim()}`);
    lines.push("");
  }
  return lines.join("\n");
}
export function classifyToolError(stderr, platform) {
  const tail = (stderr || "").split("\n").filter(l => l.trim());
  let msg = tail.length ? tail[tail.length - 1] : "download failed";
  msg = msg.replace(/^ERROR:\s*/, "").trim();
  const low = msg.toLowerCase();
  const has = words => words.some(w => low.includes(w));
  if (has(["private video","private account","this post is private","age-restricted","age restricted","removed","no longer available","account has been terminated","copyright"]))
    return permanent(`${platform}: ${msg.slice(0, 300)}`);
  if (has(["sign in to confirm","not a bot","http error 403","http error 429","too many requests","blocked","login required","requires login","log in","cookies","captcha","rate-limit","rate limit"]))
    return wall(`${platform} is walling this instance: ${msg.slice(0, 240)}`);
  if (has(["timed out","timeout","connection","temporarily","http error 5","network","eof occurred"]))
    return transient(`${platform}: ${msg.slice(0, 300)}`);
  if (has(["unsupported url","no video formats","no media","not found","http error 404"]))
    return permanent(`${platform}: ${msg.slice(0, 300)}`);
  return transient(`${platform}: ${msg.slice(0, 300)}`);
}
function toolPath(envName, name) {
  if (process.env[envName]) return process.env[envName];
  return Bun.which(name);
}
export class Media extends Adapter {
  kind = "media"; version = "1";
  description = "public media download: url + format auto|video|audio|image|text";
  schema = {url: ["str", true, null], format: ["str", false, "auto"], max_bytes: ["int", false, null]};
  defaultCaps = {max_bytes: 300 * 1024 * 1024, max_files: 10, timeout_secs: 300};
  constructor({runner = null, fetchFn = null, fetchFileFn = null, instagram = null} = {}) {
    super(); this.runner = runner;
    this.fetchFn = fetchFn || ((u, o) => fetchGuarded(u, o));
    this.fetchFileFn = fetchFileFn || ((u, p, o) => fetchToFile(u, p, o));
    // platform dispatch table: a service with its own adapter
    // registers here; unregistered platforms use generic routes.
    this.platforms = {instagram: instagram || new Instagram()};
  }
  async available() {
    // instagram + direct routes need no external tool, so the
    // kind is available even where yt-dlp/gallery-dl are absent;
    // tool routes wall individually and re-delegate.
    return [true, ""];
  }
  sourceKey(p) { return ssrf.hostOf(p.url || "") || this.kind; }
  async validateValues(p) {
    if (!FORMATS.includes(p.format)) throw permanent(`format must be one of: ${FORMATS.join(", ")}`);
    await ssrf.checkUrl(p.url, {resolve: false});
    return p;
  }
  async runTool(cmd, timeout) {
    if (this.runner) return this.runner(cmd, timeout);
    let proc;
    try { proc = Bun.spawn(cmd, {stdout: "pipe", stderr: "pipe"}); }
    catch { throw wall(`${cmd[0]} isn't installed on this instance`); }
    const timer = setTimeout(() => proc.kill(), timeout * 1000);
    const [stdout, stderr, code] = await Promise.all([
      new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    clearTimeout(timer);
    if (code !== 0 && proc.signalCode) throw transient("download timed out — too big or too slow");
    return {returncode: code, stdout, stderr};
  }
  ytdlpBase(maxBytes) {
    const bin = this.runner ? "yt-dlp" : toolPath("FETCH_YTDLP", "yt-dlp");
    if (!bin) throw wall("yt-dlp not installed on this instance");
    return [bin, "--no-playlist", "--no-warnings", "--restrict-filenames",
      "--max-filesize", String(maxBytes), "--socket-timeout", "30", "--retries", "2",
      "--extractor-args", "youtube:player_client=tv,web_safari,android"];
  }
  workdirFiles(workdir) {
    const out = [];
    const walk = dir => {
      for (const name of readdirSync(dir).sort()) {
        const p = join(dir, name), st = statSync(p);
        if (st.isDirectory()) walk(p);
        else if (st.size > 0 && !/\.(part|ytdl|json)$/.test(name)) out.push(p);
      }
    };
    if (existsSync(workdir)) walk(workdir);
    return out;
  }
  async downloadYtdlp(url, workdir, audio, caps) {
    const fmt = audio ? "bestaudio[ext=m4a]/bestaudio" : "bestvideo[height<=1080]+bestaudio/best[height<=1080]/best";
    const cmd = [...this.ytdlpBase(caps.max_bytes), "-f", fmt, "--merge-output-format", "mp4",
      "-o", join(workdir, "%(id)s.%(ext)s"), url];
    if (audio) cmd.splice(1, 0, "-x", "--audio-format", "mp3");
    const proc = await this.runTool(cmd, caps.timeout_secs);
    const files = this.workdirFiles(workdir);
    if (proc.returncode !== 0 || !files.length) throw classifyToolError(proc.stderr, "the platform");
    return files;
  }
  async downloadGallery(url, workdir, caps) {
    const bin = this.runner ? "gallery-dl" : toolPath("FETCH_GALLERY_DL", "gallery-dl");
    if (!bin) throw wall("gallery-dl not installed on this instance");
    const cmd = [bin, "--no-mtime", "--range", `1-${caps.max_files}`, "-D", workdir,
      "-f", "{id|filename}.{extension}", url];
    const proc = await this.runTool(cmd, caps.timeout_secs);
    const files = this.workdirFiles(workdir);
    if (!files.length) throw classifyToolError(proc.stderr, "the platform");
    return files;
  }
  async metadata(url, caps, comments = false) {
    const cmd = [...this.ytdlpBase(caps.max_bytes), "--dump-single-json", "--skip-download"];
    if (comments) cmd.push("--write-comments", "--extractor-args", "youtube:max_comments=100,all,all,all");
    cmd.push(url);
    const proc = await this.runTool(cmd, Math.min(90, caps.timeout_secs));
    if (proc.returncode !== 0 || !(proc.stdout || "").trim()) throw classifyToolError(proc.stderr, "the platform");
    try { return JSON.parse(proc.stdout); } catch { throw transient("platform returned unreadable metadata"); }
  }
  async scrapePost(url) {
    const {data} = await this.fetchFn(url, {maxBytes: 2 * 1024 * 1024, timeout: 30});
    const page = data.toString("utf8");
    const info = {extractor: ssrf.hostOf(url)};
    for (const [prop, key] of [["og:title","title"],["og:description","description"]]) {
      const m = new RegExp(`<meta[^>]+property="${prop}"[^>]+content="([^"]*)"`).exec(page) ||
                new RegExp(`<meta[^>]+content="([^"]*)"[^>]+property="${prop}"`).exec(page);
      if (m) info[key] = decodeEntities(m[1]);
    }
    if (!info.description && !info.title)
      throw wall("no readable post text there — login wall for this instance, most likely");
    return info;
  }
  async postText(url, platform, caps) {
    let meta;
    try { meta = await this.metadata(url, caps, true); }
    catch (e) { if (e instanceof FetchError) meta = await this.scrapePost(url); else throw e; }
    const text = postMarkdown(meta, url);
    const title = meta.title || meta.id || "post";
    return {artifacts: [{name: `${slugify(`${platform}-${title}`)}.md`, data: Buffer.from(text), content_type: "text/markdown"}],
      metadata: {platform, title, source_url: url, format: "text"}};
  }
  package(platform, title, paths, url, caps) {
    paths = paths.slice(0, caps.max_files);
    const artifacts = []; let total = 0;
    paths.forEach((path, index) => {
      const size = statSync(path).size; total += size;
      if (total > caps.max_bytes) throw permanent("download over the byte cap — refused");
      const ext = extname(path).toLowerCase() || ".bin";
      let stem = slugify(title ? `${platform}-${title}` : platform);
      if (paths.length > 1) stem = `${stem}-${index + 1}`;
      artifacts.push({name: `${stem}${ext}`, data: readFileSync(path),
        content_type: CONTENT_TYPES[ext] || "application/octet-stream"});
    });
    if (!artifacts.length) throw transient("download produced no files");
    return {artifacts, metadata: {platform, title, source_url: url, files: artifacts.length, bytes: total}};
  }
  async run(payload, ctx) {
    const {url, format: fmt} = payload;
    const caps = {max_bytes: ctx.cap("max_bytes", payload.max_bytes),
      max_files: ctx.cap("max_files"), timeout_secs: ctx.cap("timeout_secs")};
    const info = await classifyUrl(url);
    const {platform, kind} = info, workdir = ctx.workdir;
    if (fmt === "text" && !this.platforms[platform])
      return this.postText(url, platform, caps);
    if (fmt === "auto" && kind === "post" && ["facebook","threads","bsky","tumblr"].includes(platform))
      return this.postText(url, platform, caps);
    if (platform === "direct") {
      const ext = extname(new URL(url).pathname) || ".bin";
      const path = join(workdir, `direct${ext}`);
      await this.fetchFileFn(url, path, {maxBytes: caps.max_bytes, timeout: caps.timeout_secs});
      const title = basename(new URL(url).pathname, ext);
      return this.package(platform, title, [path], url, caps);
    }
    const errors = [];
    // platform adapter first where one is registered for a post
    // endpoint; generic tool routes remain the fallback (and the
    // only route for platforms without an adapter yet).
    const adapter = this.platforms[platform];
    if (adapter && ["post","reel"].includes(kind) && fmt !== "audio") {
      try { return await adapter.download(url, fmt, caps); }
      catch (e) {
        errors.push(e);
        if (fmt === "text") return this.postText(url, platform, caps);
        if (e.failure_class === "permanent") throw e;
      }
    }
    let order = (["post","image"].includes(kind) && ["instagram","facebook","twitter","pinterest","tumblr","bsky"].includes(platform))
      ? ["gallery","ytdlp"] : ["ytdlp","gallery"];
    if (["audio","video"].includes(fmt)) order = ["ytdlp"];
    if (fmt === "image") order = ["gallery","ytdlp"];
    for (const route of order) {
      try {
        const paths = route === "ytdlp"
          ? await this.downloadYtdlp(url, workdir, fmt === "audio" || (fmt === "auto" && kind === "audio"), caps)
          : await this.downloadGallery(url, workdir, caps);
        let title = "";
        try { title = (await this.metadata(url, caps)).title || ""; } catch {}
        return this.package(platform, title, paths, url, caps);
      } catch (e) {
        errors.push(e);
        for (const p of this.workdirFiles(workdir)) try { unlinkSync(p); } catch {}
      }
    }
    if (fmt === "auto") {
      try { return await this.postText(url, platform, caps); }
      catch (e) { errors.push(e); }
    }
    for (const cls of ["wall","transient","permanent"])
      for (const e of errors) if (e.failure_class === cls) throw e;
    throw transient("download failed");
  }
}
