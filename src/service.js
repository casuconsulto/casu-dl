#!/usr/bin/env bun
// casu-dl — the dl toy as its own service, javascript/bun
// (rewrite of service.py, oz ruling 2026-12-28; protocol
// unchanged, python stays as rollback until deploy flip).
//
// loopback only, hmac-signed seam scheme (signature over
// timestamp.nonce.method.path.body, ±300s, nonce replay cache).
// secret: CLOWN_TOY_SECRET here, MU_TOY_DL_SECRET in the clown
// env — same value, per-toy, never shared. unset = fail closed.
//
//   POST /toy/invoke    {request_id, verb, params, ctx} -> envelope
//   GET  /toy/healthz   -> {toy, version, ok}
//   GET  /toy/manifest  -> manifest.json as shipped
import {createHmac, timingSafeEqual} from "node:crypto";
import {readFileSync} from "node:fs";
import {dirname, join} from "node:path";
import {fileURLToPath} from "node:url";
import {download, DlError} from "./dl.js";

export const TOY = "dl";
export const VERSION = "2.0.0";
const nonces = new Map();

export function verify(secret, headers, method, path, body,
    now = Math.floor(Date.now() / 1000)) {
  if (!secret) return false;
  const h = {};
  for (const [k, v] of Object.entries(headers || {})) h[k.toLowerCase()] = v;
  const ts = h["x-casu-timestamp"] || "";
  const nonce = h["x-casu-nonce"] || "";
  const sig = h["x-casu-signature"] || "";
  if (!ts || !nonce || !sig || nonce.length > 128) return false;
  const tsInt = Number(ts);
  if (!Number.isInteger(tsInt)) return false;
  if (tsInt < now - 300 || tsInt > now + 300) return false;
  const mac = createHmac("sha256", secret);
  mac.update(`${ts}.${nonce}.${method}.${path}.`);
  mac.update(body);
  const expected = Buffer.from(mac.digest("hex"));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given))
    return false;
  for (const [n, exp] of nonces) if (exp < now) nonces.delete(n);
  if (nonces.has(nonce)) return false;
  nonces.set(nonce, now + 600);
  return true;
}

export async function invoke(payload, downloader = download) {
  const verb = payload?.verb;
  if (verb !== "dl") {
    // python !r wording parity: 'wat' / None / 123
    const shown = typeof verb === "string" ? `'${verb}'`
      : verb === null || verb === undefined ? "None" : String(verb);
    return [400, {error: `dl failed — unknown verb ${shown}`}];
  }
  const params = payload.params || {};
  const url = String(params.url || "").trim();
  const fmt = params.format || "auto";
  let caption, files;
  try {
    ({caption, files} = await downloader(url, fmt));
  } catch (e) {
    if (e instanceof DlError)
      return [400, {error: `dl failed — ${e.message}`}];
    throw e;
  }
  return [200, {text: caption, ephemeral: false, silent: false,
    files: files.map(f => ({name: f.name,
      data_b64: Buffer.from(f.data).toString("base64")})),
    voice: null, followups: []}];
}

export function makeHandler({secret, manifestPath, downloader = download}) {
  return async req => {
    const url = new URL(req.url);
    const path = url.pathname;
    const body = Buffer.from(await req.arrayBuffer());
    const headers = Object.fromEntries(req.headers.entries());
    if (!verify(secret, headers, req.method, path, body))
      return Response.json({error: "unauthorized"}, {status: 401});
    if (req.method === "GET" && path === "/toy/healthz")
      return Response.json({toy: TOY, version: VERSION, ok: true});
    if (req.method === "GET" && path === "/toy/manifest") {
      try {
        return Response.json(JSON.parse(readFileSync(manifestPath, "utf8")));
      } catch {
        return Response.json({error: "manifest missing"}, {status: 500});
      }
    }
    if (req.method === "POST" && path === "/toy/invoke") {
      let payload;
      try { payload = JSON.parse(body.toString("utf8")); }
      catch {
        return Response.json({error: "dl failed — malformed request"},
          {status: 400});
      }
      const t0 = performance.now();
      try {
        const [status, out] = await invoke(payload, downloader);
        console.log(`dl invoke rid=${payload.request_id} ` +
          `u=${payload.ctx?.user_id} c=${payload.ctx?.channel_id} ` +
          `status=${status} ${Math.round(performance.now() - t0)}ms`);
        return Response.json(out, {status});
      } catch (e) {
        console.error(`dl invoke crashed rid=${payload.request_id}`, e);
        return Response.json({error: "internal"}, {status: 500});
      }
    }
    return Response.json({error: "no such route"}, {status: 404});
  };
}

if (import.meta.main) {
  const secret = process.env.CLOWN_TOY_SECRET || "";
  if (!secret) {
    console.error("CLOWN_TOY_SECRET unset — refusing to start (fail closed)");
    process.exit(2);
  }
  const port = Number(process.env.CASU_DL_PORT || 8028);
  const manifestPath = join(dirname(fileURLToPath(import.meta.url)),
    "../manifest.json");
  Bun.serve({hostname: "127.0.0.1", port,
    fetch: makeHandler({secret, manifestPath})});
  console.log(`casu-dl ${VERSION} listening 127.0.0.1:${port}`);
}
