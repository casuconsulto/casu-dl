// casu-dl downloader, javascript/bun (oz ruling 2026-12-28:
// javascript runtime everywhere possible). the download core
// is delegate-fetch's media adapter, vendored (src/vendor,
// sync via scripts/sync-vendor.mjs) — platform adapters own
// their service logic, this layer owns discord fitting:
// 24 MiB per attachment, 10 files, plain lowercase failures.
// public urls only, no cookies, no credentials, ever.
import {mkdtempSync, writeFileSync, readFileSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join, extname} from "node:path";
import {Media} from "./vendor/adapters/media.js";
import {Context} from "./vendor/adapters/base.js";
import * as ssrf from "./vendor/ssrf.js";
// fake-ip egress dns (vm 198.18.0.0/15) allowlist, operator-set
if (process.env.SSRF_ALLOW_CIDRS)
  ssrf.setAllowCidrs(process.env.SSRF_ALLOW_CIDRS.split(","));

export const MAX_ATTACH_BYTES = 24 * 1024 * 1024;
export const MAX_FILES = 10;
export const FORMATS = ["auto", "video", "audio", "image", "text"];
export class DlError extends Error {}

async function run(cmd, timeoutSecs) {
  const proc = Bun.spawn(cmd, {stdout: "pipe", stderr: "pipe"});
  const timer = setTimeout(() => proc.kill(), timeoutSecs * 1000);
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(), new Response(proc.stderr).text(),
    proc.exited]);
  clearTimeout(timer);
  return {out, err, code};
}

export async function compressVideo(path, workdir, runner = run) {
  const out = join(workdir, "compressed.mp4");
  const probe = await runner(["ffprobe", "-v", "quiet", "-show_entries",
    "format=duration", "-of", "csv=p=0", path], 30);
  let duration = parseFloat(probe.out.trim());
  if (!duration || duration < 1) duration = 60;
  const targetKbps = Math.max(200,
    Math.floor(MAX_ATTACH_BYTES * 8 / duration / 1000 * 0.92));
  const audioKbps = targetKbps > 400 ? 96 : 64;
  const proc = await runner(["ffmpeg", "-y", "-i", path,
    "-vf", "scale='min(854,iw)':-2", "-c:v", "libx264",
    "-preset", "veryfast", "-b:v", `${targetKbps - audioKbps}k`,
    "-maxrate", `${targetKbps - audioKbps}k`,
    "-bufsize", `${targetKbps * 2}k`, "-c:a", "aac",
    "-b:a", `${audioKbps}k`, "-movflags", "+faststart", out], 240);
  if (proc.code !== 0)
    throw new DlError("too big for discord and compression failed");
  return out;
}

export async function shrinkImage(path, workdir, runner = run) {
  const out = join(workdir, "shrunk.jpg");
  const proc = await runner(["ffmpeg", "-y", "-i", path,
    "-vf", "scale='min(2048,iw)':-2", "-q:v", "4", out], 120);
  if (proc.code !== 0)
    throw new DlError("too big for discord and shrinking failed");
  return out;
}

export async function fitFile(name, data, workdir, runner = run) {
  if (data.length <= MAX_ATTACH_BYTES) return {name, data};
  const ext = extname(name).toLowerCase();
  const path = join(workdir, `in${ext || ".bin"}`);
  writeFileSync(path, data);
  let fitted;
  if ([".mp4", ".webm", ".mov", ".mkv", ".m4v"].includes(ext))
    fitted = await compressVideo(path, workdir, runner);
  else if ([".jpg", ".jpeg", ".png", ".webp"].includes(ext))
    fitted = await shrinkImage(path, workdir, runner);
  else
    throw new DlError(`that file is ${Math.floor(data.length / 1048576)}mb ` +
      "— over discord's 25mb attachment cap and not compressible by mu");
  const outData = readFileSync(fitted);
  if (outData.length > MAX_ATTACH_BYTES)
    throw new DlError("still over discord's 25mb cap after compression — " +
      "source is too long/large for an attachment");
  return {name: name.replace(/\.[^.]+$/, extname(fitted)), data: outData};
}

// -> {caption, files: [{name, data}]} or throw DlError
export async function download(url, fmt = "auto", {media = null, runner = run} = {}) {
  if (!FORMATS.includes(fmt))
    throw new DlError(`format must be one of: ${FORMATS.join(", ")}`);
  const m = media || new Media();
  const workdir = mkdtempSync(join(tmpdir(), "mu-dl-"));
  try {
    let result;
    try {
      result = await m.run({url, format: fmt},
        new Context({caps: m.defaultCaps, workdir}));
    } catch (e) {
      throw new DlError(cleanError(e, url));
    }
    const files = [];
    for (const a of result.artifacts.slice(0, MAX_FILES))
      files.push(await fitFile(a.name, a.data, workdir, runner));
    if (!files.length) throw new DlError("download produced no files");
    const platform = result.metadata.platform || "dl";
    const totalMb = files.reduce((s, f) => s + f.data.length, 0) / 1048576;
    const caption = fmt === "text"
      ? `dl — ${platform} post as text · ${url}`
      : `dl — ${platform} · ${files.length} file${files.length !== 1 ? "s" : ""} · ${totalMb.toFixed(1)}mb · ${url}`;
    return {caption, files};
  } finally {
    rmSync(workdir, {recursive: true, force: true});
  }
}

export function cleanError(e, url) {
  const msg = String(e.message || e);
  if (e.failure_class === "wall")
    return `${msg} — mu only fetches public stuff, no cookies, no credentials`;
  return msg.slice(0, 300);
}
