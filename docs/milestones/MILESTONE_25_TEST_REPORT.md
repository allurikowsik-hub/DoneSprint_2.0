# Milestone 25: Test report

| Check | Result |
|---|---|
| `pytest -q` before changes | 167 passed |
| `pytest -q` after changes | 170 passed |
| New: `tests/test_milestone25.py` | Stale-module recovery, no past schedule start, date in draft prompt |
| Chromium, fake microphone | Record → Stop → transcript in input |
| Chromium, interview journey | Intake → analysis → confirm → plan → approve → run → files downloadable |

Browser runs used a local workspace, and Sarvam HTTP replies were scripted. They test the app's wiring, not model quality. The browser harness is not committed.

Not tested: live Sarvam APIs, Supabase auth and RLS, the deployed app, document upload in a browser, focus sprint in a browser, mobile layout. Cross-user isolation is covered only by the SQLite and mocked tests in `tests/test_user_isolation.py`.
