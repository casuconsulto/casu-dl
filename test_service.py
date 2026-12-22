"""casu-dl protocol shell tests: hmac verify, invoke envelope,
declared-error wording preserved from the in-process handler."""
import base64
import hashlib
import hmac
import time
import unittest
from unittest import mock

import dl as dl_mod
import service


def sign(secret, method, path, body=b"", ts=None, nonce="n1"):
    ts = str(int(time.time()) if ts is None else ts)
    mac = hmac.new(secret.encode(), digestmod=hashlib.sha256)
    mac.update(f"{ts}.{nonce}.{method}.{path}.".encode())
    mac.update(body)
    return {"x-casu-timestamp": ts, "x-casu-nonce": nonce,
            "x-casu-signature": mac.hexdigest()}


class VerifyTest(unittest.TestCase):
    def setUp(self):
        service._nonces.clear()

    def test_valid(self):
        h = sign("s3cret", "POST", "/toy/invoke", b"{}")
        self.assertTrue(service.verify(
            "s3cret", h, "POST", "/toy/invoke", b"{}"))

    def test_wrong_secret_and_replay_and_expiry(self):
        h = sign("s3cret", "GET", "/toy/healthz")
        self.assertFalse(service.verify(
            "other", h, "GET", "/toy/healthz", b""))
        self.assertTrue(service.verify(
            "s3cret", h, "GET", "/toy/healthz", b""))
        self.assertFalse(service.verify(
            "s3cret", h, "GET", "/toy/healthz", b""))  # replay
        old = sign("s3cret", "GET", "/toy/healthz",
                   ts=int(time.time()) - 1000, nonce="n2")
        self.assertFalse(service.verify(
            "s3cret", old, "GET", "/toy/healthz", b""))
        self.assertFalse(service.verify("", h, "GET",
                                        "/toy/healthz", b""))


class InvokeTest(unittest.TestCase):
    def test_envelope(self):
        with mock.patch.object(
                dl_mod, "download",
                return_value=("cap", [("a.mp4", b"123")])):
            status, out = service.invoke(
                {"verb": "dl", "params": {"url": "https://x",
                                          "format": "auto"}})
        self.assertEqual(status, 200)
        self.assertEqual(out["text"], "cap")
        self.assertEqual(
            base64.b64decode(out["files"][0]["data_b64"]), b"123")

    def test_declared_error_wording(self):
        with mock.patch.object(
                dl_mod, "download",
                side_effect=dl_mod.DlError("login-walled")):
            status, out = service.invoke(
                {"verb": "dl", "params": {"url": "https://x"}})
        self.assertEqual(status, 400)
        self.assertEqual(out["error"], "dl failed — login-walled")

    def test_unknown_verb(self):
        status, _out = service.invoke({"verb": "nope"})
        self.assertEqual(status, 400)


if __name__ == "__main__":
    unittest.main()
