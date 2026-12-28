# DoneSprint 2.0 — Milestone 24 Performance Optimization Report

**Completed:** 2026-12-27  
**Base Commit:** `6a25742` (`main`) — changes remain **local and uncommitted** for review prior to push/deploy.  
**Environment:** Local Linux VM (Python 3.12, `.venv`, Streamlit `AppTest` + seeded SQLite DB + mocked in-process Supabase HTTP transport).  
**External API calls during benchmarks & tests:** **0** (no live Sarvam or Supabase credits spent).

> **Local vs. Cloud Disclaimer:** Every number below is an actual **local** measurement from the reproducible benchmark script (`bench_m24.py`). Live Streamlit Cloud (`https://donesprint-sarvam.streamlit.app/`) + remote Supabase Postgres round-trip latency was **not** measured directly from this headless environment. After pushing and redeploying, warm page navigation on Cloud should benefit dramatically because both (a) redundant DB calls per rerun were cut by **3.0×–7.0×** (plus constant-time batching eliminates N+1 growth with history size) and (b) every Supabase PostgREST/Storage request now reuses a pooled keep-alive `httpx.Client` instead of performing a fresh TCP/TLS handshake per query.

---

## 1. Before / After Comparison (Startup + All Views)

### Cold Module Import (Clean Python Subprocess)

| Metric | Before (`6a25742`) | After (Milestone 24) | Change |
| --- | ---: | ---: | ---: |
| Cold import (`app.state`, `app.navigation`, `app.ui`) | 1,584.23 ms | **974.38 ms** | **−38.5% (1.6× faster)** |
| `pandas` loaded eagerly on import | Yes | **No (`False`)** | Deferred to chart/CSV views |
| `plotly.express` loaded eagerly on import | Yes | **No (`False`)** | Deferred to chart views *(note: Streamlit core itself imports `plotly` theme helper)* |
| Total Python modules imported | 1,404 | **925** | **−479 modules (−34.1%)** |

### Local `AppTest` Timings (Cold First Visit & Warm Median of 3 Reruns)

| View / Startup | Cold Before (ms) | Cold After (ms) | Warm Before (ms) | Warm After (ms) | Warm Speedup |
| --- | ---: | ---: | ---: | ---: | ---: |
| Auth Gate (unauthenticated startup) | 1,119.09 | **417.81** | — | — | **2.7× (−62.7%)** |
| Overview (Stage 1 · Task Intake) | 382.80 | **217.77** | 177.37 | **30.86** | **5.7×** |
| Task Analysis (Stage 2) | 428.79 | **293.58** | 250.12 | **43.72** | **5.7×** |
| AI Action Center (Stage 3 · Plan) | 429.89 | **220.25** | 258.90 | **50.24** | **5.2×** |
| AI Action Center (Stage 4 · Approval) | 451.69 | **224.36** | 242.37 | **54.66** | **4.4×** |
| AI Action Center (Stage 5 · Execution) | 420.52 | **228.23** | 251.76 | **53.76** | **4.7×** |
| Focus Sprint (Stage 6) | 294.39 | **199.50** | 118.22 | **30.20** | **3.9×** |
| Sprint History (Stage 7)* | 622.83 | 1,114.88* | 298.17 | **116.55** | **2.6×** |
| Productivity Insights | 412.79 | **338.10** | 224.39 | **144.77** | **1.6×** |
| Settings (default) | 283.68 | **201.35** | 100.90 | **25.54** | **4.0×** |
| Settings (Developer Diagnostics on) | 346.18 | **221.18** | 105.87 | **29.72** | **3.6×** |

*\*Cold `Sprint History` reflects the one-time lazy import of `pandas` and `plotly.express` moving off app startup onto the first chart page visited in a process. All subsequent visits are `116.55 ms` warm (2.6× faster than baseline).*

---

## 2. Database Requests, Init Counts & Workflow Reconciliation (Warm Rerun)

| View | `init_schema` (Before → After) | `sqlite_connect` (Before → After) | `select_rows` (Before → After) | `wf_load_store` (Before → After) | `get_agent_plan_detail` (Before → After) |
| --- | :---: | :---: | :---: | :---: | :---: |
| Overview | 19 → **0** | 75 → **1** | 56 → **8** | 12 → **2**\* | 10 → **1** |
| Task Analysis | 34 → **0** | 88 → **1** | 54 → **8** | 9 → **1** | 9 → **1** |
| AI Action Center (Plan) | 32 → **0** | 97 → **1** | 65 → **13** | 10 → **1** | 11 → **1** |
| AI Action Center (Approval) | 32 → **0** | 97 → **1** | 65 → **13** | 10 → **1** | 11 → **1** |
| AI Action Center (Execution) | 32 → **0** | 97 → **1** | 65 → **13** | 10 → **1** | 11 → **1** |
| Focus Sprint | 18 → **0** | 44 → **1** | 26 → **5** | 5 → **1** | 5 → **1** |
| Sprint History | 40 → **0** | 89 → **1** | 49 → **10** | 6 → **2**\* | 5 → **1** |
| Productivity Insights | 17 → **0** | 38 → **1** | 21 → **9** | 3 → **1** | 3 → **1** |
| Settings (default) | 13 → **0** | 37 → **1** | 24 → **8** | 3 → **1** | 3 → **1** |
| Settings (diagnostics) | 13 → **0** | 38 → **1** | 25 → **9** | 3 → **1** | 3 → **1** |

*\*Second `wf_load_store` call (`list_tasks()`) hits the in-request `WorkflowRequestCache` — only **1** actual `get_setting("workflow_store_v1")` DB read executes.*

---

## 3. Supabase PostgREST Pooling & Connection Reuse (Mocked 20-Op Test)

| Metric | Before | After |
| --- | ---: | ---: |
| Elapsed time for 20 DB operations (10 `get_db()` cycles) | 260.38 ms | **72.25 ms (3.6× faster)** |
| Accidental `init_schema()` calls in Supabase mode | 10 | **0** |
| Accidental `sqlite3.connect()` calls in Supabase mode | 10 | **0** |
| Unused SQLite file created on disk | Yes | **No (`False`)** |
| Unpooled `httpx.request()` calls (fresh TLS each call) | 20 | **0** |
| Pooled `httpx.Client` requests | 0 | **20** |
| Distinct pooled HTTP clients | 0 | **1** (zero default auth headers; per-request JWT only) |

---

## 4. Key Optimizations Implemented

1. **DB Init Once & Skip Unused SQLite (`database/db.py`):**
   - Cached `schema.sql` content in memory (`_SCHEMA_SQL_CACHE`).
   - Added thread-safe `_INITIALIZED_SQLITE_PATHS` keyed by `(st_dev, st_ino)` so `init_schema()` runs once per DB file identity (automatically re-runs if file is deleted/replaced).
   - Completely skips SQLite directory creation & schema initialization when Supabase Postgres credentials + active JWT exist (`_should_use_supabase_now()`).
   - Reuses thread-local SQLite connections (`_THREAD_LOCAL.conns`) with `PRAGMA foreign_keys = ON;`, `PRAGMA busy_timeout = 15000;`, proper commit/rollback, and `close_sqlite_connections()`.
   - Added `get_settings_many()` to fetch multiple `user_settings` keys in 1 query.
2. **Pooled HTTP Client & Cached `.env` (`database/supabase_backend.py`, `services/auth_service.py`):**
   - Added `get_shared_http_client()` / `close_shared_http_client()` (`max_connections=20`, `max_keepalive_connections=10`, `keepalive_expiry=30.0`, `timeout=20.0s`, `connect=8.0s`).
   - Strictly zero default `Authorization` or `apikey` headers on the shared client — every request passes per-user JWT headers, preventing cross-user credential leakage.
   - Reused pooled client in both `SupabasePostgRESTBackend` and `SupabaseAuthService`.
   - Loaded `.env` once (`_ensure_dotenv_loaded()`) instead of parsing from disk on every DB query.
3. **Per-Rerun User-Scoped Workflow Cache (`services/workflow_manager.py`, `app.py`, `app/state.py`, `app/navigation.py`, `app/workspace_ui.py`):**
   - Added `workflow_request_scope()` (`ContextVar`) active solely for the duration of one `app.py:main()` rerun, keyed strictly by `(user_id, resolved_db_path)`.
   - Automatically cleared at the end of every rerun, on `reset_user_session_state()`, and immediately on any workflow/plan/approval/log write (`HistoryService` + `WorkflowManager`).
   - Outside `workflow_request_scope()` (e.g., direct service unit tests), `WorkflowManager` reads straight from the DB with zero hidden stale state.
   - Added `WorkflowManager.get_snapshot()` and optional pre-loaded `task=` param on `get_stage_statuses()` / `validate_navigation()`, eliminating redundant reconciliations in `render_sidebar()`, `_render_workflow_stepper()`, `render_execution_workspace()`, and Action Center subtab gates.
4. **N+1 Elimination & Batched Queries (`services/history_service.py`, `services/insights_service.py`, `services/voice_service.py`, `services/translation_service.py`):**
   - Added `HistoryService.list_sprints_with_details()` (**constant 3 queries** instead of `3 + 3N`) and reused unfiltered sprint rows in `get_statistics(rows=...)`.
   - Added `HistoryService.list_agent_plans_with_details()` (**constant 4 queries** instead of `2 + 4N`) for Recent Action Plans.
   - Updated `InsightsService.compute_local_metrics()` to read `sprints` once instead of twice.
   - Updated `get_preferred_voice_settings()` (4 → 1 query) and `get_preferred_translation_settings()` (3 → 1 query).
5. **Startup & UI Optimizations (`app/ui.py`, `app.py`, `app/state.py`, `app/workspace_ui.py`, `services/sarvam_client.py`):**
   - Deferred `pandas` and `plotly.express` imports to chart/CSV renderers in `render_sprint_history()` and `render_productivity_insights()`.
   - Deferred page renderer imports in `app.py:main()` until after authentication.
   - Avoided reading `default_sprint_minutes` on every rerun in `init_session_state()` once set or when unauthenticated.
   - Cached static prompt templates with `@lru_cache(maxsize=32)` in `load_prompt()`.
   - Restricted companion `.ics` storage lookups in `render_artifact_downloads()` strictly to schedule plans, preventing wasted 404 HTTP probes on every Markdown deliverable.

---

## 5. Automated Test Verification

- **New suite:** `tests/test_performance.py` — **15/15 passed** covering schema init-once, warm navigation zero-init, Supabase skipping SQLite + pooled HTTP header isolation, single workflow/plan read per rerun, lazy chart imports, cross-user cache isolation, mutation invalidation, sign-out/account-switch clearing, zero AI calls on ordinary reruns, duplicate execution fingerprint skip, Milestone 22 strict workflow locks, Milestone 23 clean composer, all 10 registered tools + singleton registry, batched queries/no N+1, and concurrent multi-thread SQLite + pooled HTTP safety.
- **Full repository suite:** **`159 passed in 39.01s`** (up from `144 passed in 109.53s` — **2.8× faster test run**, zero regressions).
- **Syntax check:** `python -m py_compile` passed on all 14 modified modules.

---

## 6. Remaining Known Bottlenecks & Next Recommendations

1. **Streamlit core imports `plotly`:** Streamlit `1.69.0` internally imports `plotly` via `streamlit.elements.lib.streamlit_plotly_theme`, accounting for a chunk of the remaining `~974 ms` cold Python import (beyond app control).
2. **Chart-page render cost:** `Sprint History` (`116.55 ms` warm) and `Productivity Insights` (`144.77 ms` warm) spend most of their time inside Plotly figure serialization and pandas DataFrame construction rather than DB queries.
3. **Cloud verification needed after deploy:** Measure real Streamlit Cloud (`https://donesprint-sarvam.streamlit.app/`) TTFB/page transitions against live Supabase Postgres after pushing, especially cold wake-up after sleep and large Sprint History / Action Center plan lists.
4. **Live `AppTest` `resolve_supabase_config` calls:** Lightweight env-var checks still run once per `Database._get_supabase_backend()` call (~microseconds now that `.env` loading is cached once), with zero disk I/O.
5. **Minor Streamlit deprecation warning:** Existing `use_container_width=True` calls emit deprecation notices on Streamlit `1.69.0` (safe, cosmetic — can be migrated to `width="stretch"` in a future cleanup).

---

## 7. Deployment Steps (When Ready to Push)

1. Review local diff: `git status && git diff --stat`.
2. Commit & push to `origin/main` (only after explicit approval).
3. Wait for Streamlit Cloud (`donesprint-sarvam.streamlit.app`) to rebuild automatically.
4. Verify in a regular browser: auth gate load, navigation across all 7 stages, Settings Diagnostics, deliverable download, and one live Focus Sprint.
