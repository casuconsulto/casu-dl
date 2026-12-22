# casu-dl

what it is: the dl toy service for casu-clown (mu) — download public
web multimedia as a discord attachment, behind the clown toy
platform's generic invoke protocol.

## form

stdlib python http service, loopback only (127.0.0.1:8028), hmac
seam-scheme auth. `service.py` is the protocol shell; `dl.py` is
the downloader (yt-dlp / gallery-dl subprocesses, ssrf guard,
24mb attachment cap), extracted unchanged from casu-clown's
`clown/dl.py` 2026-12-21 (PLATFORM-SPEC.md §8.3).

## function

`POST /toy/invoke` {request_id, verb:"dl", params:{url, format},
ctx} -> reply envelope {text, files:[{name, data_b64}]} or
{error:"dl failed — …"} declared failure. `GET /toy/healthz`,
`GET /toy/manifest`. the clown router owns gate/cooldown/heavy
cap; this service only downloads. public only, no cookies, no
credentials ever.

## rationale

stateless pure function with heavy subprocesses and an ssrf
surface: everything that should not share a process with mu's
gateway, and nothing that needs to.

config: `CLOWN_TOY_SECRET` (required, fail closed; same value as
`MU_TOY_DL_SECRET` in the clown env), `CASU_DL_PORT` (default
8028). deploy: driver service channel, registry entry `casu-dl`.
tests: `python3 -m pytest -q test_*.py` (see TESTING.md).
