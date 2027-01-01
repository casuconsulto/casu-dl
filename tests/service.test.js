import {test, expect} from "bun:test";
import {createHmac} from "node:crypto";
import {verify, invoke, makeHandler, VERSION} from "../src/service.js";
import {join, dirname} from "node:path";
import {fileURLToPath} from "node:url";
import {download, fitFile, DlError, MAX_ATTACH_BYTES} from "../src/dl.js";

function sign(secret, method, path, body, ts, nonce) {
  const mac = createHmac("sha256", secret);
  mac.update(`${ts}.${nonce}.${method}.${path}.`);
  mac.update(body);
  return {"x-casu-timestamp": String(ts), "x-casu-nonce": nonce,
    "x-casu-signature": mac.digest("hex")};
}
test("hmac verify: good, replay, stale, tampered", () => {
  const now = 1800000000, body = Buffer.from("{}");
  const h = sign("s3cret", "POST", "/toy/invoke", body, now, "n1");
  expect(verify("s3cret", h, "POST", "/toy/invoke", body, now)).toBe(true);
  expect(verify("s3cret", h, "POST", "/toy/invoke", body, now)).toBe(false); // replay
  const stale = sign("s3cret", "POST", "/toy/invoke", body, now - 301, "n2");
  expect(verify("s3cret", stale, "POST", "/toy/invoke", body, now)).toBe(false);
  const bad = sign("s3cret", "POST", "/toy/invoke", Buffer.from("x"), now, "n3");
  expect(verify("s3cret", bad, "POST", "/toy/invoke", body, now)).toBe(false);
  expect(verify("", h, "POST", "/toy/invoke", body, now)).toBe(false);
});
test("invoke envelope and declared failure wording", async () => {
  const ok = async () => ({caption: "dl — instagram · 1 file · 0.1mb · u",
    files: [{name: "a.jpg", data: Buffer.from("jpeg")}]});
  const [status, out] = await invoke(
    {verb: "dl", params: {url: "u", format: "image"}}, ok);
  expect(status).toBe(200);
  expect(out.files[0].data_b64).toBe(Buffer.from("jpeg").toString("base64"));
  const fail = async () => { throw new DlError("nope"); };
  const [s2, o2] = await invoke({verb: "dl", params: {url: "u"}}, fail);
  expect(s2).toBe(400);
  expect(o2.error).toBe("dl failed — nope");
  const [s3] = await invoke({verb: "wat", params: {}}, ok);
  expect(s3).toBe(400);
});
test("download rejects bad format before touching network", async () => {
  await expect(download("https://example.com/x", "zip"))
    .rejects.toThrow(/format must be/);
});
test("fitFile passes small, refuses uncompressible big", async () => {
  const small = await fitFile("a.jpg", Buffer.from("x"), "/tmp");
  expect(small.data.length).toBe(1);
  await expect(fitFile("a.bin", Buffer.alloc(MAX_ATTACH_BYTES + 1), "/tmp"))
    .rejects.toThrow(/over discord/);
});

const MANIFEST = join(dirname(fileURLToPath(import.meta.url)), "../manifest.json");
let nonceSeq = 0;
async function call(handler, secret, method, path, bodyObj, rawBody) {
  const body = rawBody !== undefined ? Buffer.from(rawBody)
    : bodyObj === undefined ? Buffer.alloc(0)
    : Buffer.from(JSON.stringify(bodyObj));
  const ts = Math.floor(Date.now() / 1000);
  const headers = sign(secret, method, path, body, ts, `t${++nonceSeq}`);
  const req = new Request(`http://127.0.0.1:8028${path}`,
    {method, headers, body: method === "GET" ? undefined : body});
  const resp = await handler(req);
  return [resp.status, await resp.json()];
}
test("handler routes: healthz, manifest, 404, malformed, invoke", async () => {
  const ok = async () => ({caption: "c",
    files: [{name: "a.jpg", data: Buffer.from("jpeg")}]});
  const h = makeHandler({secret: "s3cret", manifestPath: MANIFEST,
    downloader: ok});
  const [s1, health] = await call(h, "s3cret", "GET", "/toy/healthz");
  expect(s1).toBe(200);
  expect(health).toEqual({toy: "dl", version: VERSION, ok: true});
  const [s2, manifest] = await call(h, "s3cret", "GET", "/toy/manifest");
  expect(s2).toBe(200);
  expect(manifest.toy).toBe("dl");
  expect(manifest.version).toBe(VERSION);
  expect(manifest.commands[0].name).toBe("dl");
  const [s3, o3] = await call(h, "s3cret", "GET", "/nope");
  expect([s3, o3.error]).toEqual([404, "no such route"]);
  const [s4, o4] = await call(h, "s3cret", "POST", "/toy/invoke",
    undefined, "{not json");
  expect([s4, o4.error]).toEqual([400, "dl failed — malformed request"]);
  const [s5, o5] = await call(h, "s3cret", "POST", "/toy/invoke",
    {request_id: "r1", verb: "dl", params: {url: "u"}, ctx: {}});
  expect(s5).toBe(200);
  expect(o5).toEqual({text: "c", ephemeral: false, silent: false,
    files: [{name: "a.jpg", data_b64: Buffer.from("jpeg").toString("base64")}],
    voice: null, followups: []});
  const [s6, o6] = await call(h, "wrong", "GET", "/toy/healthz");
  expect([s6, o6.error]).toEqual([401, "unauthorized"]);
  const crash = makeHandler({secret: "s3cret", manifestPath: MANIFEST,
    downloader: async () => { throw new Error("boom"); }});
  const [s7, o7] = await call(crash, "s3cret", "POST", "/toy/invoke",
    {verb: "dl", params: {url: "u"}});
  expect([s7, o7.error]).toEqual([500, "internal"]);
  const missing = makeHandler({secret: "s3cret",
    manifestPath: "/nonexistent/manifest.json", downloader: ok});
  const [s8, o8] = await call(missing, "s3cret", "GET", "/toy/manifest");
  expect([s8, o8.error]).toEqual([500, "manifest missing"]);
});
test("verify edges: future, long nonce, missing headers", () => {
  const now = 1800000000, body = Buffer.alloc(0);
  const future = sign("s", "GET", "/toy/healthz", body, now + 301, "f1");
  expect(verify("s", future, "GET", "/toy/healthz", body, now)).toBe(false);
  const long = sign("s", "GET", "/toy/healthz", body, now, "x".repeat(129));
  expect(verify("s", long, "GET", "/toy/healthz", body, now)).toBe(false);
  expect(verify("s", {}, "GET", "/toy/healthz", body, now)).toBe(false);
  const edge = sign("s", "GET", "/toy/healthz", body, now - 300, "e1");
  expect(verify("s", edge, "GET", "/toy/healthz", body, now)).toBe(true);
});
test("download ssrf: private literal + credential url refused pre-network", async () => {
  await expect(download("http://127.0.0.1/x.mp4", "auto"))
    .rejects.toThrow(/private\/loopback/);
  await expect(download("https://user:pw@example.com/x.mp4", "auto"))
    .rejects.toThrow(/credentials/);
  await expect(download("ftp://example.com/x", "auto"))
    .rejects.toThrow(/http\/https/);
});
test("fitFile oversized image shrinks via ffmpeg runner, renames .jpg", async () => {
  const {writeFileSync} = await import("node:fs");
  const runner = async cmd => {
    expect(cmd[0]).toBe("ffmpeg");
    writeFileSync(cmd[cmd.length - 1], Buffer.from("small"));
    return {out: "", err: "", code: 0};
  };
  const fitted = await fitFile("big.png",
    Buffer.alloc(MAX_ATTACH_BYTES + 1), "/tmp", runner);
  expect(fitted.name).toBe("big.jpg");
  expect(fitted.data.toString()).toBe("small");
});
