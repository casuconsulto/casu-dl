// vendored from delegate-fetch-js/src/httpfetch.js — edit there, then bun scripts/sync-vendor.mjs
// guarded http fetch: every hop ssrf-checked, byte-capped,
// statuses classify wall/permanent/transient as python v0.1.0.
import {writeFileSync} from "node:fs";
import * as ssrf from "./ssrf.js";
import {permanent, transient, wall} from "./errors.js";
export const USER_AGENT = "Mozilla/5.0 (compatible; delegate-fetch/0.2; +https://casuconsulto.click)";
export const WALL_STATUSES = [401, 403, 407, 429];
export function classifyStatus(status, url) {
  const host = ssrf.hostOf(url);
  if (WALL_STATUSES.includes(status)) return wall(`${host} answered http ${status} — wall for this instance`);
  if (status >= 500) return transient(`${host} answered http ${status}`);
  return permanent(`${host} answered http ${status}`);
}
async function hop(url, {timeout, accept, fetchImpl}) {
  await ssrf.checkUrl(url);
  let resp;
  try {
    resp = await fetchImpl(url, {redirect: "manual", signal: AbortSignal.timeout(timeout * 1000),
      headers: {"user-agent": USER_AGENT, accept}});
  } catch (e) { throw transient(`fetch failed: ${e.message || e}`); }
  return resp;
}
export async function fetchGuarded(url, {maxBytes, timeout = 30, accept = "*/*", fetchImpl = fetch} = {}) {
  let current = url;
  for (let i = 0; i < 6; i++) {
    const resp = await hop(current, {timeout, accept, fetchImpl});
    if ([301,302,303,307,308].includes(resp.status)) { current = new URL(resp.headers.get("location") || "", current).href; continue; }
    if (resp.status !== 200) throw classifyStatus(resp.status, current);
    const data = Buffer.from(await resp.arrayBuffer());
    if (data.length > maxBytes) throw permanent(`response over the ${maxBytes} byte cap — refused`);
    return {finalUrl: current, contentType: resp.headers.get("content-type") || "", data};
  }
  throw permanent("too many redirects");
}
export async function fetchToFile(url, path, {maxBytes, timeout = 120, fetchImpl = fetch} = {}) {
  let current = url;
  for (let i = 0; i < 6; i++) {
    const resp = await hop(current, {timeout, accept: "*/*", fetchImpl});
    if ([301,302,303,307,308].includes(resp.status)) { current = new URL(resp.headers.get("location") || "", current).href; continue; }
    if (resp.status !== 200) throw classifyStatus(resp.status, current);
    const data = Buffer.from(await resp.arrayBuffer());
    if (data.length > maxBytes) throw permanent("that file is over the download cap — refused");
    writeFileSync(path, data);
    return data.length;
  }
  throw permanent("too many redirects");
}
