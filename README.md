# casu-dl

a small download service behind a Discord bot command: give it a
public web media url (a video, reel, image post, …) and it downloads
the media and hands the files back, sized to fit a Discord
attachment.

it exists as its own process because downloading is heavy and
untrusted-input-shaped: yt-dlp/gallery-dl subprocesses and an SSRF
guard should not share a process with the bot's gateway. the bot
(casu-clown, nicknamed mu) owns permissions, cooldowns, and rate
caps; this service only downloads. public urls only — no cookies, no
credentials, ever.

## how it works

javascript/bun http service, loopback only (`127.0.0.1:8028`),
rewritten from python 2026-12-28 (oz ruling: javascript runtime
everywhere possible). protocol shell `src/service.js`, discord
fitting `src/dl.js`, download core vendored from delegate-fetch-js
(`src/vendor/`, source of truth there; `bun scripts/sync-vendor.mjs`
refreshes). instagram post endpoints are handled by its own
platform adapter — anonymous session, logged-out page payload,
every carousel child, no upstream tool. other platforms use
yt-dlp/gallery-dl binaries from PATH when present. system
ffmpeg/ffprobe for size fitting. the python implementation
(`service.py`/`dl.py`) remains in tree and on the box as rollback.
every request must carry an HMAC signature (timestamp + nonce +
method + path + body, ±300s window, replay cache); an unset secret
means the service refuses to start.

| route | what |
|---|---|
| `POST /toy/invoke` | `{request_id, verb: "dl", params: {url, format}, ctx}` → reply envelope `{text, files: [{name, data_b64}]}` |
| `GET /toy/healthz` | `{toy, version, ok}` |
| `GET /toy/manifest` | `manifest.json`, the command declaration the bot reads |

`format` is one of `auto` (default), `video`, `audio` (mp3), `image`,
or `text` (the post rendered as markdown). downloads are capped:
24 MiB per attachment (oversized video/image is recompressed or
shrunk to fit), 10 files max, and absurdly large sources are refused
before download. private/internal hosts are refused by the SSRF
guard. a declared failure returns `{error: "dl failed — …"}` with
status 400; anything unexpected is a bare 500.

## structure

- `src/service.js` — the protocol shell: auth, routing, reply envelope
- `src/dl.js` — discord fitting (24 MiB cap, ffmpeg compress/shrink)
- `src/vendor/` — download core vendored from delegate-fetch-js
  (yt-dlp/gallery-dl subprocess routes, instagram adapter, SSRF guard)
- `manifest.json` — the bot-facing command declaration (name, params,
  cooldowns, gate)
- `service.py`, `dl.py` — python implementation, kept as rollback
- `tests/service.test.js` — bun tests; `test_dl.py`, `test_service.py`
  — python rollback tests (see `TESTING.md`)

## run it

prerequisites: bun, system `ffmpeg` + `ffprobe` on PATH, and
yt-dlp/gallery-dl binaries for the non-instagram platform routes
(on ec2 these are the venv entrypoints; point `FETCH_YTDLP` /
`FETCH_GALLERY_DL` at them, or put them on PATH — missing tool =
that route walls with a plain error, instagram/direct still work).

```sh
CLOWN_TOY_SECRET=<shared-secret> bun src/service.js
```

config is environment variables:

- `CLOWN_TOY_SECRET` — required, fail-closed. the bot holds the same
  value as `MU_TOY_DL_SECRET` in its own env; the secret is per-service
  and never shared with other services.
- `CASU_DL_PORT` — listen port (default 8028)
- `FETCH_YTDLP`, `FETCH_GALLERY_DL` — tool binary paths (default: PATH)

python rollback: `pip install -r requirements.txt` into the venv,
then `venv/bin/python service.py` with the same env (yt-dlp/gallery-dl
invoked as `sys.executable -m yt_dlp` / `-m gallery_dl` there).

## tests

```sh
bun test
python3 -m unittest discover -p 'test_*.py'   # rollback suite
```

no network. dated results live in `TESTING.md`.

## notes

this service was extracted from the bot's codebase so the download
path could run isolated; the bot-side router, gate, and cooldowns
live in the casu-clown repo, which also documents the invoke protocol
this service speaks. in oz's deployment it runs on the same server as
the bot, loopback only, with no public route.

## glossary

| term | meaning |
|---|---|
| oz | the maintainer |
