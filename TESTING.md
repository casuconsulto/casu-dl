# testing

tests published here with dated results (standing rule).
run: `python3 -m pytest -q test_*.py` (stdlib + unittest mocks, no network).

## 2026-12-21 — extraction from casu-clown

| file | result |
| --- | --- |
| test_dl.py | 10 passed (moved from casu-clown, import adjusted) |
| test_service.py | 5 passed (new: hmac valid/wrong/replay/expiry/fail-closed, envelope, declared-error wording) |
