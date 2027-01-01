// vendored from delegate-fetch-js/src/ip.js — edit there, then bun scripts/sync-vendor.mjs
// ip parsing / cidr / global check (python ipaddress is_global parity
// for the ranges that matter: private, loopback, link-local,
// multicast, reserved, documentation, cgnat, benchmarking).
export function parseIp(str) {
  str = String(str).trim().toLowerCase();
  if (str.includes(":")) {
    let s = str;
    if (s.startsWith("::ffff:") && s.includes(".")) { const v4 = parseIp(s.slice(7)); return v4; }
    const [left, right] = s.split("::");
    let parts;
    if (right === undefined) parts = s.split(":");
    else {
      const l = left ? left.split(":") : [], r = right ? right.split(":") : [];
      parts = [...l, ...Array(8 - l.length - r.length).fill("0"), ...r];
    }
    if (parts.length !== 8) return null;
    let n = 0n;
    for (const p of parts) { if (!/^[0-9a-f]{1,4}$/.test(p)) return null; n = (n << 16n) | BigInt(parseInt(p, 16)); }
    return {version: 6, value: n, bits: 128};
  }
  const parts = str.split(".");
  if (parts.length !== 4) return null;
  let n = 0n;
  for (const p of parts) { if (!/^\d{1,3}$/.test(p) || +p > 255) return null; n = (n << 8n) | BigInt(+p); }
  return {version: 4, value: n, bits: 32};
}
export function inCidr(ipStr, cidr) {
  const ip = typeof ipStr === "object" ? ipStr : parseIp(ipStr);
  const [base, bitsStr] = String(cidr).split("/");
  const net = parseIp(base);
  if (!ip || !net || ip.version !== net.version) return false;
  const bits = bitsStr === undefined ? ip.bits : parseInt(bitsStr, 10);
  if (bits === 0) return true;
  const shift = BigInt(ip.bits - bits);
  return (ip.value >> shift) === (net.value >> shift);
}
const NON_GLOBAL_V4 = ["0.0.0.0/8","10.0.0.0/8","100.64.0.0/10","127.0.0.0/8",
  "169.254.0.0/16","172.16.0.0/12","192.0.0.0/24","192.0.2.0/24","192.88.99.0/24",
  "192.168.0.0/16","198.18.0.0/15","198.51.100.0/24","203.0.113.0/24",
  "224.0.0.0/4","240.0.0.0/4","255.255.255.255/32"];
const NON_GLOBAL_V6 = ["::/128","::1/128","64:ff9b::/96","100::/64","2001::/32",
  "2001:2::/48","2001:db8::/32","2001:10::/28","fc00::/7","fe80::/10","ff00::/8"];
export function isGlobal(ipStr) {
  const ip = typeof ipStr === "object" ? ipStr : parseIp(ipStr);
  if (!ip) return false;
  const ranges = ip.version === 4 ? NON_GLOBAL_V4 : NON_GLOBAL_V6;
  return !ranges.some(c => inCidr(ip, c));
}
