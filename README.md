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

stdlib-only Python http service, loopback only (`127.0.0.1:8028`).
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

- `service.py` — the protocol shell: auth, routing, reply envelope
- `dl.py` — the downloader (yt-dlp for video/audio, gallery-dl for
  images/carousels, og-tag scrape for text), SSRF guard, size fitting
- `manifest.json` — the bot-facing command declaration (name, params,
  cooldowns, gate)
- `test_dl.py`, `test_service.py` — tests (see `TESTING.md`)

## run it

prerequisites: Python 3, plus yt-dlp and gallery-dl. fitting an
oversized file under the attachment cap also shells out to `ffmpeg`
(video) and uses Pillow (images), neither of which is in
`requirements.txt` — install them too if you want that path to work:

```sh
pip install -r requirements.txt
CLOWN_TOY_SECRET=<shared-secret> python3 service.py
```

config is two environment variables:

- `CLOWN_TOY_SECRET` — required, fail-closed. the bot holds the same
  value as `MU_TOY_DL_SECRET` in its own env; the secret is per-service
  and never shared with other services.
- `CASU_DL_PORT` — listen port (default 8028)

## tests

```sh
python3 -m pytest -q test_*.py
```

stdlib + unittest mocks, no network. dated results live in
`TESTING.md`.

## notes

this service was extracted from the bot's codebase so the download
path could run isolated; the bot-side router, gate, and cooldowns
live in the casu-clown repo, which also documents the invoke protocol
this service speaks. in oz's deployment it runs on the same server as
the bot, loopback only, with no public route.
