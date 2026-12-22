# casu-dl — index

what it is: dl toy service for casu-clown (mu), generic invoke protocol, loopback 127.0.0.1:8028.

agents: read README.md + casu-clown PLATFORM-SPEC.md §4.2/§8.3 first.

top level: service.py (protocol shell), dl.py (downloader, extracted from casu-clown clown/dl.py), manifest.json (toy manifest, mirror of casu-clown toys.d/dl.json), test_dl.py + test_service.py, TESTING.md, requirements.txt (yt-dlp, gallery-dl, Pillow, httpx; plus system ffmpeg/ffprobe on PATH — see README install).

deploy/doctor: casu front gate; driver service channel only, registry entry casu-dl; no public surface, no caddy route.
