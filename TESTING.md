# testing

tests published here with dated results (standing rule).
run: `python3 -m pytest -q test_*.py` (stdlib + unittest mocks, no network).

## 2026-12-21 — extraction from casu-clown

| file | result |
| --- | --- |
| test_dl.py | 10 passed (moved from casu-clown, import adjusted) |
| test_service.py | 5 passed (new: hmac valid/wrong/replay/expiry/fail-closed, envelope, declared-error wording) |

## 2026-12-31 — javascript/bun port flip

| file | result |
| --- | --- |
| tests/service.test.js | 8 passed (hmac good/replay/stale/future/long-nonce/tampered, envelope + declared-error wording, handler healthz/manifest/404/malformed/401/500, ssrf private/credential/ftp refused pre-network, fitFile small/uncompressible/ffmpeg-shrink) |
| differential py-vs-js http | 16/16 same status+body (version normalized): healthz, manifest, 404s, unsigned, wrong secret, stale, replay, malformed, unknown/no verb, bad format, private/credential/empty/ftp url |
| test_dl.py + test_service.py | 15 passed (python rollback suite, unittest) |
