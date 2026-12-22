"""casu-dl — the dl toy as its own service (casu-clown
PLATFORM-SPEC.md §8.3, generic invoke protocol §4.2).

extracted from casu-clown's clown/dl.py 2026-12-21: stateless pure
function download(url, fmt), heavy yt-dlp/gallery-dl subprocesses,
ssrf surface — none of that shares a process with mu's gateway
anymore. the clown router enforces gate/cooldown/heavy cap before
invoke; this service only downloads.

loopback only, hmac-signed with the seam scheme (signature over
timestamp.nonce.method.path.body, ±300s, nonce replay cache).
secret: CLOWN_TOY_SECRET here, MU_TOY_DL_SECRET in the clown env —
same value, per-toy, never shared. unset secret = fail closed.

endpoints:
  POST /toy/invoke    {request_id, verb, params, ctx} -> envelope
  GET  /toy/healthz   -> {toy, version, ok}
  GET  /toy/manifest  -> manifest.json as shipped

declared failures (DlError) return {error: "dl failed — …"} with
400, preserving the exact user-facing wording the in-process
handler produced ("<user>: dl failed — <reason>" after the router
prefixes the user name). anything else is a 500 with no detail —
the router renders toy-down in clown voice.
"""

import base64
import hashlib
import hmac
import json
import logging
import os
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import dl as dl_mod

TOY = "dl"
VERSION = "1.0.0"
PORT = int(os.environ.get("CASU_DL_PORT", "8028"))
SECRET = os.environ.get("CLOWN_TOY_SECRET", "")
MANIFEST_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)),
                             "manifest.json")

log = logging.getLogger("casu-dl")
_nonces = {}


def verify(secret, headers, method, path, body, now=None):
    """seam scheme mirror (casu-clown clown/seam.py sign +
    clown/registry.py verify_signature)."""
    if not secret:
        return False
    headers = {str(k).lower(): v for k, v in (headers or {}).items()}
    ts = headers.get("x-casu-timestamp", "")
    nonce = headers.get("x-casu-nonce", "")
    sig = headers.get("x-casu-signature", "")
    if not ts or not nonce or not sig or len(nonce) > 128:
        return False
    try:
        ts_int = int(ts)
    except (TypeError, ValueError):
        return False
    now = int(time.time()) if now is None else now
    if ts_int < now - 300 or ts_int > now + 300:
        return False
    mac = hmac.new(secret.encode(), digestmod=hashlib.sha256)
    mac.update(f"{ts}.{nonce}.{method}.{path}.".encode())
    mac.update(body)
    if not hmac.compare_digest(mac.hexdigest(), sig):
        return False
    for old in [n for n, e in _nonces.items() if e < now]:
        del _nonces[old]
    if nonce in _nonces:
        return False
    _nonces[nonce] = now + 600
    return True


def invoke(payload):
    """-> (status, envelope-or-error dict). pure; unit-tested."""
    verb = (payload or {}).get("verb")
    if verb != "dl":
        return 400, {"error": f"dl failed — unknown verb {verb!r}"}
    params = (payload or {}).get("params") or {}
    url = (params.get("url") or "").strip()
    fmt = params.get("format") or "auto"
    try:
        caption, files = dl_mod.download(url, fmt)
    except dl_mod.DlError as exc:
        return 400, {"error": f"dl failed — {exc}"}
    return 200, {
        "text": caption,
        "ephemeral": False,
        "silent": False,
        "files": [{"name": name,
                   "data_b64": base64.b64encode(data).decode()}
                  for name, data in files],
        "voice": None,
        "followups": [],
    }


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, fmt, *args):
        log.info("%s %s", self.command, self.path)

    def _send(self, status, obj):
        body = json.dumps(obj).encode()
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _handle(self, method):
        path = self.path.split("?", 1)[0]
        length = int(self.headers.get("content-length") or 0)
        body = self.rfile.read(length) if length else b""
        if not verify(SECRET, self.headers, method, path, body):
            return self._send(401, {"error": "unauthorized"})
        if method == "GET" and path == "/toy/healthz":
            return self._send(200, {"toy": TOY, "version": VERSION,
                                    "ok": True})
        if method == "GET" and path == "/toy/manifest":
            try:
                with open(MANIFEST_PATH, encoding="utf-8") as fh:
                    return self._send(200, json.load(fh))
            except OSError:
                return self._send(500, {"error": "manifest missing"})
        if method == "POST" and path == "/toy/invoke":
            try:
                payload = json.loads(body.decode("utf-8"))
            except (ValueError, UnicodeDecodeError):
                return self._send(400, {"error": "dl failed — "
                                        "malformed request"})
            rid = payload.get("request_id")
            ctx = payload.get("ctx") or {}
            t0 = time.monotonic()
            try:
                status, out = invoke(payload)
            except Exception:
                log.exception("dl invoke crashed rid=%s", rid)
                return self._send(500, {"error": "internal"})
            log.info("dl invoke rid=%s u=%s c=%s status=%s %.0fms",
                     rid, ctx.get("user_id"), ctx.get("channel_id"),
                     status, (time.monotonic() - t0) * 1000)
            return self._send(status, out)
        return self._send(404, {"error": "no such route"})

    def do_GET(self):
        self._handle("GET")

    def do_POST(self):
        self._handle("POST")


def main():
    logging.basicConfig(
        level=logging.INFO,
        format="%(asctime)s %(levelname)s %(name)s %(message)s")
    if not SECRET:
        log.error("CLOWN_TOY_SECRET unset — refusing to start "
                  "(fail closed)")
        raise SystemExit(2)
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    log.info("casu-dl %s listening 127.0.0.1:%d", VERSION, PORT)
    server.serve_forever()


if __name__ == "__main__":
    main()
