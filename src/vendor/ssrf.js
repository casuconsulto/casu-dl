// vendored from delegate-fetch-js/src/ssrf.js — edit there, then bun scripts/sync-vendor.mjs
// ssrf guard: http/https only, no url credentials, host resolves
// only to public addresses, redirects re-validated per hop.
// dns-to-non-public is wall (fake-ip egress proxy dns, e.g. vm
// 198.18.0.0/15); operator allowlist via ssrf_allow_cidrs.
// residual (named, as python): dns checked then client resolves
// again; rebinding pinning needs custom tls, not done.
import {lookup} from "node:dns/promises";
import {permanent, transient, wall} from "./errors.js";
import {parseIp, isGlobal, inCidr} from "./ip.js";
export let allowCidrs = [];
export function setAllowCidrs(cidrs) { allowCidrs = [...(cidrs || [])]; }
export let resolver = async host => (await lookup(host, {all: true})).map(a => a.address);
export function setResolver(fn) { resolver = fn; }
export function hostOf(url) { try { return new URL(url).hostname.toLowerCase(); } catch { return ""; } }
export async function checkUrl(url, {resolve = true} = {}) {
  url = String(url || "").trim().replace(/^<|>$/g, "");
  if (!url || /\s/.test(url)) throw permanent("give me one url, no spaces");
  let parsed;
  try { parsed = new URL(url); } catch { throw permanent("that url does not parse"); }
  if (!["http:", "https:"].includes(parsed.protocol)) throw permanent("http/https urls only");
  if (parsed.username || parsed.password) throw permanent("urls with credentials in them are refused");
  const host = parsed.hostname.toLowerCase().replace(/\.$/, "");
  if (!host) throw permanent("that url has no host");
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal"))
    throw permanent("local/internal hosts are refused");
  const ip = parseIp(host.replace(/^\[|\]$/g, ""));
  if (ip) {
    if (!isGlobal(ip)) throw permanent("private/loopback addresses are refused");
    return parsed;
  }
  if (!resolve) return parsed;
  let addresses;
  try { addresses = await resolver(host); } catch { throw transient(`can't resolve ${host}`); }
  if (!addresses?.length) throw transient(`can't resolve ${host}`);
  for (const addr of addresses) {
    if (isGlobal(addr)) continue;
    if (allowCidrs.some(c => inCidr(addr, c))) continue;
    throw wall(`${host} resolves to a non-public address here — refused`);
  }
  return parsed;
}
