# DoneSprint 2.0 — Milestone 24 Performance Baseline

**Captured:** 2026-12-27 (prior to any Milestone 24 source-code optimizations)  
**Commit:** `6a25742` (`main`)  
**Environment:** Local Linux VM (Python 3.12, `.venv`, Streamlit `AppTest` + temporary seeded SQLite database).  
**External API calls during benchmark:** 0 (no live Sarvam or Supabase network traffic).

> **Local vs. Cloud Note:** All timings below are real **local** measurements against a local SQLite file (or mocked in-process `httpx` responses for Supabase mode). Live Streamlit Cloud + remote Supabase Postgres network RTT (`https://donesprint-sarvam.streamlit.app/`) was **not** benchmarked directly from this headless environment. However, because every Supabase PostgREST call previously opened a fresh TLS connection without pooling, the query-count amplification measured below directly explains multi-second page navigation delays on Streamlit Cloud.

---

## 1. Benchmark Fixture (Representative Authenticated Account)

Seeded identically for before/after comparisons:
- 4 `task_analyses` rows
- 6 finalized `sprints` across multiple dates & blockers, each with 3 `sprint_steps` and 2 `coach_messages`
- 1 multi-step verified `agent_plans` (`plan_bench_1`, 2 steps) with approvals and execution logs
- 1 `task_contracts` (`ctr_bench_1`) with 2 checklist items
- 3 `semantic_memories` (768-dim vectors)
- 6 `api_usage_logs` rows
- 8 `user_settings` keys (sprint, TTS, translation)
- 1 active workflow task at Stage 5 verified (unlocking all 7 sequential stages)

---

## 2. Cold Module Import (Subprocess)

| Metric | Baseline |
| --- | --- |
| Cold import (`app.state`, `app.navigation`, `app.ui`) | **1,584.23 ms** |
| `pandas` loaded eagerly on import | **Yes (`true`)** |
| `plotly` loaded eagerly on import | **Yes (`true`)** |
| Total modules loaded | **1,404** |

---

## 3. Page Rendering & DB Request Counts (Local SQLite Mode via `AppTest`)

| View / Startup | Cold (ms) | Warm Median (ms) | `init_schema` (warm) | `sqlite_connect` (warm) | `select_rows` (warm) | `wf_load_store` (warm) | `get_agent_plan_detail` (warm) | `resolve_supabase_config` (warm) |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Auth Gate (unauthenticated startup) | 1,119.09 | — | 1 (cold) | 1 (cold) | 0 | 0 | 0 | 1 |
| Overview (Stage 1 · Task Intake) | 382.80 | 177.37 | 19 | 75 | 56 | 12 | 10 | 56 |
| Task Analysis (Stage 2) | 428.79 | 250.12 | 34 | 88 | 54 | 9 | 9 | 55 |
| AI Action Center (Stage 3 · Plan) | 429.89 | 258.90 | 32 | 97 | 65 | 10 | 11 | 67 |
| AI Action Center (Stage 4 · Approval) | 451.69 | 242.37 | 32 | 97 | 65 | 10 | 11 | 67 |
| AI Action Center (Stage 5 · Execution) | 420.52 | 251.76 | 32 | 97 | 65 | 10 | 11 | 67 |
| Focus Sprint (Stage 6) | 294.39 | 118.22 | 18 | 44 | 26 | 5 | 5 | 26 |
| Sprint History (Stage 7) | 622.83 | 298.17 | 40 | 89 | 49 | 6 | 5 | 49 |
| Productivity Insights | 412.79 | 224.39 | 17 | 38 | 21 | 3 | 3 | 21 |
| Settings (default) | 283.68 | 100.90 | 13 | 37 | 24 | 3 | 3 | 24 |
| Settings (Developer Diagnostics on) | 346.18 | 105.87 | 13 | 38 | 25 | 3 | 3 | 26 |

---

## 4. Mocked Supabase PostgREST Mode (10 `get_db()` Cycles × 2 Ops = 20 DB Calls)

| Metric | Baseline |
| --- | ---: |
| Elapsed time for 20 mocked ops | **260.38 ms** |
| Accidental `init_schema()` calls | **10** (runs on every `get_db()` even in Supabase mode!) |
| Accidental `sqlite3.connect()` calls | **10** |
| Unused local SQLite file created | **Yes (`true`)** |
| Unpooled `httpx.request()` calls | **20** (fresh connection / TLS handshake every call) |
| Pooled `httpx.Client` requests | **0** |

---

## 5. Confirmed Root Causes Identified in Baseline

1. **Repeated `Database.init_schema()` on every `get_db()` call** (13–40× per single warm page render, and even when Supabase Postgres is active).
2. **Zero SQLite connection reuse** (37–102 fresh `sqlite3.connect()` / close cycles per render).
3. **Zero HTTP connection pooling for Supabase PostgREST/Storage** (`httpx.request(...)` opens a fresh TCP/TLS handshake per DB query; `load_dotenv()` is also re-invoked inside `resolve_supabase_config()` on every DB call).
4. **Severe duplicate `WorkflowManager` reads & plan reconciliations** (`wf_load_store` 3–12× and `get_agent_plan_detail` 3–12× per single rerun across `apply_pending_navigation`, `render_sidebar`, `enforce_page_access`, and page renderers).
5. **N+1 Sprint History detail fetch** (`render_sprint_history()` calls `get_sprint_detail(id)` inside a loop for every sprint, even collapsed expanders).
6. **Redundant `user_settings` single-key queries** (4 queries for voice settings, 3 for translation settings) and duplicate `sprints` table reads inside `InsightsService.compute_local_metrics()` and `render_sprint_history()`.
7. **Eager heavy imports** (`pandas`, `plotly.express`, `plotly.graph_objects`) imported unconditionally at module top in `app/ui.py`, slowing cold startup even before sign-in.
8. **`init_session_state()` reads `default_sprint_minutes` from DB on every rerun**, even when already cached in `st.session_state` or unauthenticated.
9. **Unconditional `.ics` companion lookup** in `render_artifact_downloads()` even for non-schedule deliverables.
