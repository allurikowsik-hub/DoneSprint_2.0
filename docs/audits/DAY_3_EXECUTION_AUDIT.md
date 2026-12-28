# DoneSprint — December 27 Execution Audit

**Audit Date:** 2026-12-27  
**Repository:** `https://github.com/allurikowsik-hub/DoneSprint-Sarvam` (`main` @ `df7f656`)  
**Scope:** Strictly read-only inspection of current local source files, `database/schema.sql`, Supabase Postgres RLS & Storage configuration, central `ToolRegistry` & `AgentOrchestratorService`, all Sarvam AI integrations, Streamlit UI state & routing, automated tests, and deployment setup. **Zero source files, schemas, dependencies, or UI files were modified during this audit.**

**Required Status Legend:**
- `VERIFIED WORKING`
- `IMPLEMENTED BUT NOT VERIFIED`
- `PARTIALLY WORKING`
- `NOT CONNECTED`
- `BROKEN`
- `SECURITY RISK`

---

## Executive Summary

DoneSprint 2.0 has evolved significantly since `docs/FINAL_EXECUTION_AUDIT.md`: multi-user authentication via Supabase Auth, forced Postgres RLS across all 19 tables, private per-user Supabase Storage (`donesprint-artifacts`), per-user local directories, legacy SQLite quarantine (`__legacy_unassigned__`), and registration of all 10 tools (`7` deliverable + `3` workspace tools) inside `ToolRegistry` are now implemented, and **`110/110` mocked pytest checks pass**. Live Supabase telemetry (`api_usage_logs`) also confirms real Cloud execution for `sarvam-105b-conversations`, `saaras:v4`, and `bulbul:v4-flash`.

However, deep code and policy inspection surfaced **real security, routing, and live-verification gaps** that must be fixed before final hackathon submission:
1. **Supabase RLS policy bug on 4 child tables** (`p.plan_id = p.plan_id` and `p.contract_id = p.contract_id` self-join tautologies in `INSERT`/`UPDATE` `WITH CHECK` clauses).
2. **Unrestricted host filesystem path access in `audit_project_workspace` and `organize_workspace_files`** (`allowed_root=None` lets any authenticated user on Streamlit Cloud inspect the server repo or reorganize/move files inside `/mount/src/donesprint-sarvam`, `data/`, or `generated/`).
3. **Incomplete Streamlit widget state cleanup on account switch** (`app/state.py` omits `bd_`, `hist_`, `sem_`, `fs_`, `agent_`, `tr_`, `tts_`, `pkg_`, `prism_` prefixes).
4. **No 3-category general task router** (`FULLY_EXECUTABLE`, `PARTIALLY_EXECUTABLE`, `UNAVAILABLE_CAPABILITY` / missing-input gate) before `create_plan()`.
5. **Five Sarvam capabilities lack post-deploy live verification in Supabase** (`mayura:v1`, `sarvam-translate:v1`, `sarvam-vision-v1`, `embeddinggemma-2`, `sarvam-prism`), plus stale documentation counts (`docs/architecture.md` and `docs/development_progress.md` still reference 17 tables and 82 tests).

---

## 1. Database & Multi-User Privacy Audit

### 1.1 Isolation Checklist Verification

| Check | Status | Actual Code & Database Evidence |
| --- | --- | --- |
| Every new record receives authenticated `user_id` | **VERIFIED WORKING** | `Database._require_user_id()` (`database/db.py:122-126`) enforces non-empty `user_id != '__legacy_unassigned__'`. Both SQLite (`insert_row`, `insert_rows`, `upsert_row` in `database/db.py:275-349`) and `SupabasePostgRESTBackend` (`database/supabase_backend.py:193-233`) forcibly inject `"user_id": uid`. |
| Every read, update, and delete is scoped to current user | **PARTIALLY WORKING** | All services (`history_service.py`, `task_analyzer.py`, `embedding_service.py`, `document_service.py`, `action_engine.py`, `voice_service.py`, `speech_service.py`, `translation_service.py`, `decision_service.py`, `insights_service.py`) route through `Database` scoped CRUD (`user_id = ?` in SQLite; `user_id=eq.{uid}` + Postgres RLS in Supabase). **Gap:** `Database.execute`/`fetch_one`/`fetch_all` remain public helper methods (`db.py:254-271`), though currently unused outside schema/test helpers. |
| Related records cannot be accessed or inserted by guessing IDs | **SECURITY RISK** | **Verified on reads/deletes, BROKEN `WITH CHECK` on child inserts in Supabase.** Postgres `pg_policies` inspection reveals that `agent_plan_steps_insert_own`/`update_own`, `agent_approvals_insert_own`/`update_own`, `agent_execution_logs_insert_own`/`update_own`, and `task_checklist_items_insert_own`/`update_own` contain self-equality tautologies (`WHERE p.plan_id = p.plan_id` and `WHERE p.contract_id = p.contract_id` instead of joining to the child row's `plan_id`/`contract_id`). Meanwhile `agent_plans.plan_id` (8 chars) and `task_contracts.contract_id` (`ctr_` + 8 hex) and `UNIQUE(plan_id, step_id)` / `UNIQUE(contract_id, item_id)` do not include `user_id`. By contrast, `coach_messages`, `sprint_steps`, and `document_extractions` policies join properly (`p.id = child.fk_id`), and `SELECT`/`UPDATE`/`DELETE` policies check `(SELECT auth.uid()) = user_id`. |
| Files, uploads, generated artifacts, and semantic memories are isolated | **PARTIALLY WORKING** | User outputs write to `generated/<safe_user_dir_segment(uid)>/` and Supabase Storage `<uid>/generated/...`; uploads write to `data/uploads/<uid>/` and `<uid>/uploads/...`; TTS cache writes to `data/tts_cache/<uid>/`; Storage bucket `donesprint-artifacts` enforces `(storage.foldername(name))[1] = auth.uid()::text`. **Two gaps:** (1) `ActionEngineService.read_user_artifact_bytes` (`services/action_engine.py:430-438`) returns `None` immediately if `saved_path` falls outside current `user_dir` rather than falling back to `self.db.download_user_blob(f"generated/{filename}")` when `filename` is supplied; (2) `audit_project_workspace` and `organize_workspace_files` allow unrestricted host paths when `allowed_root=None` (see Section 5). |
| Anonymous users cannot access another user's information | **VERIFIED WORKING** | `app.py:37-40` gates all pages behind `ensure_authenticated_session()` -> `render_auth_gate()`. `Database._require_user_id()` fails closed with `PermissionError`. Live Supabase `anon` query to `/rest/v1/task_analyses` returned HTTP `401`. |
| Switching users cannot leak previous session state | **PARTIALLY WORKING** | `set_authenticated_session` (`app/state.py:107-116`) detects user change and calls `reset_user_session_state()`, wiping `USER_SCOPED_STATE_KEYS` and prefixes `("ag_", "ov_", "ac_", "sp_", "sb_", "ta_", "his_", "ins_", "set_", "voice_", "doc_")`. **Bug:** `app/state.py:64-76` has typo `"his_"` instead of `"hist_"` (`ui.py:2481-2495`) and omits widget prefixes `bd_`, `sem_`, `fs_`, `agent_`, `tr_`, `tts_`, `pkg_`, `prism_` — leaving draft inputs such as `fs_ai_task`, `bd_task`, `agent_goal_input`, and `sem_search_query` in `st.session_state` across account switches in the same browser session. |
| Legacy `__legacy_unassigned__` records stay quarantined | **VERIFIED WORKING** | `Database._migrate_legacy_sqlite_tables` (`database/db.py:173-250`) backfills `'__legacy_unassigned__'`, rebuilds `user_settings` (`PRIMARY KEY(user_id, key)`) and `semantic_memories` (`UNIQUE(user_id, source_type, source_id)`), and `_require_user_id()` explicitly rejects `uid == LEGACY_UNASSIGNED_USER`. Verified by `test_legacy_sqlite_migration_quarantines_existing_rows`. |

### 1.2 UI & Persistence Notes
- `app/ui.py` still hardcodes SQLite phrasing in page headers/cards even when `db.is_supabase_mode` is active (e.g., `render_sprint_history` at `app/ui.py:2412`, `render_productivity_insights` at `app/ui.py:2611`, and `Settings -> Local Storage` card at `app/ui.py:3188-3192` showing `db.db_path`).
- Supabase Storage fallback for missing companion `.ics` files (`HTTP 400 Object not found`) was fixed in commit `df7f656` (`database/supabase_backend.py:298-327`, `app/workspace_ui.py:73-105`) and tested in `test_supabase_storage_missing_object_returns_none`.

---

## 2. Tool Execution Audit (All 10 Registered Tools)

Source inspected: `services/tool_registry.py`, `services/action_engine.py`, `services/workspace_tools.py`, `services/agent_orchestrator.py`, `app/workspace_ui.py`, and `app/ui.py`.

| # | Tool Name | Registered in `ToolRegistry`? | Planner Can Select? | Reachable from UI? | Approval Before Side Effects? | Produces Real Output? | Verifier Checks Actual Result? | Status |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | `generate_interview_questions` | Yes (`ACTION_REGISTRY` adapter) | Yes | Yes (`Overview` Agent Plan, `Action Center` tabs, `Task Analysis`) | Yes (`preview_then_approve`, staged preview supported) | Yes — Markdown file in `generated/<uid>/` + Supabase `generated_actions` & Storage | Yes — `verify_interview_questions`: file exists, non-empty, headings, balanced fences, no placeholders/secrets, `?` count, hints, topic alignment | **VERIFIED WORKING** |
| 2 | `create_project_readme` | Yes (`ACTION_REGISTRY` adapter) | Yes | Yes | Yes (`preview_then_approve`) | Yes — Markdown `README.md` deliverable + DB + Storage | Yes — `verify_project_readme`: base checks + setup/usage, overview/features, no unsafe shell commands, project name | **IMPLEMENTED BUT NOT VERIFIED** *(live; mocked tests pass)* |
| 3 | `create_study_plan` | Yes (`ACTION_REGISTRY` adapter) | Yes | Yes | Yes (`preview_then_approve`) | Yes — Day-by-day Markdown plan + DB + Storage | Yes — `verify_study_plan`: base checks + day/session schedule, active-recall checkpoints, subject keywords | **IMPLEMENTED BUT NOT VERIFIED** *(live; mocked tests pass)* |
| 4 | `create_action_guide` | Yes (`ACTION_REGISTRY` adapter) | Yes | Yes | Yes (`preview_then_approve`) | Yes — Markdown rewrite/outline guide + DB + Storage | Yes — `verify_document_action_guide`: base checks + actionable items/rewrites, title/goal keywords | **IMPLEMENTED BUT NOT VERIFIED** *(live; mocked tests pass)* |
| 5 | `create_document` | Yes (`ACTION_REGISTRY` adapter) | Yes | Yes | Yes (`preview_then_approve`) | Yes — Markdown notes/plan/checklist + DB + Storage | Yes — `verify_document_creator`: base checks + lists/tables, title alignment | **IMPLEMENTED BUT NOT VERIFIED** *(live; mocked tests pass)* |
| 6 | `build_interview_package` | Yes (`ACTION_REGISTRY` adapter) | Yes | Yes | Yes (`preview_then_approve`) | Yes — Multi-section tech + HR + schedule + drill `.md` + DB + Storage (3/3 live Cloud calls ok) | Yes — `verify_interview_package`: min 240 chars, technical, HR/STAR, schedule, guidance, `?` count, role keywords | **VERIFIED WORKING** |
| 7 | `create_schedule_plan` | Yes (`ACTION_REGISTRY` adapter) | Yes | Yes | Yes (`preview_then_approve`) | Yes — Markdown schedule **+** RFC-5545 `.ics` file (`build_ics_calendar`) uploaded to DB & Storage | Yes — `verify_schedule_plan`: time blocks + `.ics` (`BEGIN:VCALENDAR`, `END:VCALENDAR`, `BEGIN:VEVENT`, `DTSTART:`) | **IMPLEMENTED BUT NOT VERIFIED** *(live; mocked & E2E tests pass)* |
| 8 | `audit_project_workspace` | Yes (`tool_kind="workspace"`) | Yes | Yes (`Action Center` form + Agent Plan) | Yes (`always_require_approval`; preview is non-destructive metadata only) | Yes — Bounded read-only workspace scan (`ProjectCompletionAssistant.inspect_project`) + saves Markdown audit report. **Note:** `preview_file_write`/`apply_file_write` for editing repo files directly is **NOT** registered/exposed. | Yes — `verify_project_audit`: file exists + workspace path/count + README completeness + deliverables breakdown | **SECURITY RISK** *(functional locally & tested, but unbounded host path access on Cloud)* |
| 9 | `organize_workspace_files` | Yes (`tool_kind="workspace"`) | Yes | Yes (`Action Center` form + Agent Plan) | Yes (`preview_then_approve`; `FileOrganizerService.apply_organization` refuses unapproved moves) | Yes — Moves top-level non-secret files into category dirs (`Code`, `Documents`, etc.), skips dotfiles/symlinks, zero overwrite, saves execution report | Yes — `verify_file_organization`: verifies move evidence, zero `FAIL` lines, and `Path(dest).is_file()` at final locations | **SECURITY RISK** *(functional locally & tested, but unbounded host path access on Cloud)* |
| 10 | `execute_checklist` | Yes (`tool_kind="workspace"`) | Yes | Yes (`Action Center` form + inline `Overview` UI) | Yes (`preview_then_approve`; requires explicit `user_confirmed=True` for `completed`) | Yes — Persists `TaskOutcomeContract` / `task_checklist_items` + saves Markdown checklist report distinguishing user-confirmed vs independently verified | Yes — `verify_checklist_execution`: verifies progress % and explicit distinction between independently verified and user-confirmed | **PARTIALLY WORKING** *(if planner invokes it inside an `AgentPlan`, it lacks active `contract_id` context and creates a separate contract row)* |

**Failure & Partial Completion Honesty (`AgentOrchestratorService`):**
- **VERIFIED WORKING** in `services/agent_orchestrator.py:185-201,350-369,553-688,1173-1238`.
- Unverified steps cannot become `verified_completed` (`step_to_execution_record` maps `"completed"` without checks to `"partially_completed"` and missing verification to `"unverifiable"`).
- Failed or rejected steps propagate `"skipped"` to dependent downstream steps.
- `compute_contract_status()` never marks a contract `"verified_completed"` while user checklist items remain incomplete (`"requires_user_action"`).
- Bounded transient retry (`max_retries=1`) skips auth/config/schema errors (`_is_retryable_error`) and deterministic verification failures.
- **UI minor bug:** `app/ui.py:1328` hardcodes `"Side effect: file save (approval required)"` for all agent plan steps even when a workspace step moves files or updates a checklist.

---

## 3. General Task Routing Trace

Traced across `TaskAnalyzerService` (`services/task_analyzer.py`), `recommend_action_for_task` (`services/action_engine.py:178-201`), `DecisionService.evaluate_task` (`services/decision_service.py`), `AgentOrchestratorService.create_plan` (`services/agent_orchestrator.py`), `prompts/agent_planner.txt`, and `app/workspace_ui.py:263-313`.

| User Prompt | Current Routing Behavior | Real Execution Path? | Verdict & Gaps |
| --- | --- | --- | --- |
| 1. `"I have an interview tomorrow. Prepare me."` | `TaskAnalyzerService` & `recommend_action_for_task` select `build_interview_package`. `create_plan()` builds `build_interview_package` (+ often `create_schedule_plan`). `TaskOutcomeContract` attaches artifacts + user drill checklist. | **Yes** (`.md` + `.ics` + 15-min sprint) | **VERIFIED WORKING** (live 105B + Cloud flow verified). |
| 2. `"Organize my project files."` | `recommend_action_for_task` **fails to match** (`"organize my project files"` lacks exact substrings `"organize files"` / `"organize workspace"`). Even if LLM chooses `organize_workspace_files`, `FileOrganizerInput` requires `workspace_dir` while `agent_planner.txt` forbids guessing a path — causing `ToolRegistryError` validation failure during `create_plan()`, or forcing an unrelated deliverable doc, or falling back to `plan=None`. On Cloud, users cannot expose local laptop folders to the server. | **Blocked when no path provided; unavailable for user's local machine on Cloud** | **PARTIALLY WORKING** — Needs a formal task router (`NEEDS_WORKSPACE_PATH` / `UNAVAILABLE_CAPABILITY` on Cloud) instead of schema error or silent no-plan fallback. |
| 3. `"I need to finish my project README."` | `recommend_action_for_task` -> `create_project_readme`. Generates a standalone `README.md` in `generated/<uid>/`. Does **not** inspect the user's repo or patch an existing `README.md` because `ProjectCompletionAssistant.preview_file_write`/`apply_file_write` is **NOT CONNECTED** to `ToolRegistry`. | **Partial** (creates standalone draft, cannot inspect/patch target repo file directly) | **PARTIALLY WORKING** — Only generates standalone draft; `apply_file_write` remains disconnected. |
| 4. `"Help me complete my assignment."` | `recommend_action_for_task` -> `create_action_guide`. If user uploaded PDF/PNG via Sarvam Vision first and confirmed, `doc_ctx` grounds the plan; otherwise it generates a generic outline/guide even when assignment prompt, rubric, and course details are missing (`missing_information` is displayed passively in Q1 without gating or collecting clarification before planning). | **Yes (generic guide)**; relies on user remembering to upload assignment doc | **PARTIALLY WORKING** — Missing pre-plan clarification / missing-resource gate for underspecified requests. |
| 5. `"I am stuck and don't know where to start."` | `recommend_action_for_task` -> `"none"`. If `TaskAnalyzerService` returns `suggested_action_tool="none"`, `workspace_ui.py:291` skips `create_plan()` (`plan=None`, shows info message + Focus Sprint button). **Bug if clicked:** clicking `"Generate Multi-Step Agent Plan"` (`ov_gen_plan_now`) forces `AgentPlanLLMOutput` (`steps: min_length=1`) to pick a tool even though no concrete task topic was given. | **Focus Sprint only**; agent plan forced if requested manually | **PARTIALLY WORKING** — No `TaskRouter` verdict distinguishing *needs clarification / start 2-min scoping sprint* vs *executable tool plan*. |

**Core Routing Finding:** There is **no general 3-category `TaskRouter`** (`FULLY_EXECUTABLE`, `PARTIALLY_EXECUTABLE`, `UNAVAILABLE_CAPABILITY` / clarification-required). Furthermore, `app/workspace_ui.py:291` does not apply `recommend_action_for_task()` fallback when `analysis.suggested_action_tool == "none"`, and `AgentPlanLLMOutput` (`agent_orchestrator.py:103`) enforces `min_length=1`, making it impossible for the planner itself to decline execution honestly when no registered tool applies.

---

## 4. Sarvam AI Integrations Audit

Inspected `services/sarvam_client.py`, `sarvamai 0.1.52` SDK internals, `speech_service.py`, `voice_service.py`, `translation_service.py`, `document_service.py`, `embedding_service.py`, `decision_service.py`, `.env.example`, `README.md`, and `docs/`.

| Integration | Code Model ID | Endpoint / SDK Method | Auth Header | Verification Reality (Live DB + Tests) | Error / Retry / Credit Findings |
| --- | --- | --- | --- | --- | --- |
| **Sarvam 105B** | `sarvam-105b-conversations` (supports `sarvam-105b`) | `client.chat.completions_v2` / `completions` | `api-subscription-key` + `Authorization: Bearer` | **VERIFIED WORKING** (Local DB: 7 ok; Supabase live: 9 ok across `task_analysis`, `agent_plan`, `action_build_interview_package`, `sprint_plan`) | Strict Pydantic JSON validation (`extract_json_object` + `finish_reason=="length"` check); bounded retry in orchestrator (`max_retries=1`); credit-conscious token caps + INR cost estimate scoped cleanly to 105B. |
| **Saaras v4 (STT)** | `saaras:v4` | `client.speech_to_text.transcribe` (REST `<= 30s`) | Shared SDK client | **VERIFIED WORKING** (Local DB: 5/5 ok; Supabase live: 2/2 ok in `api_usage_logs` & `voice_interactions`) | Validates MIME/ext/15 MB/30s WAV cap; SHA-256 audio dedup prevents duplicate STT calls in UI (`voice_audio_hash`). |
| **Bulbul v4 Flash (TTS)** | `bulbul:v4-flash` | `client.text_to_speech.convert` (`POST text-to-speech`, `<= 2,500` chars) | Shared SDK client | **VERIFIED WORKING** *(primary English/synthesis)* — Supabase live: `1/1` ok in `api_usage_logs` & `voice_interactions` (`tests/test_voice_service.py`: 15 mocked checks pass). Multi-language live voices (all 11 languages) not yet live-checked on Cloud. | Markdown stripping, strict prosody/rate/codec validation, per-user disk cache (`data/tts_cache/<uid>/`) avoids duplicate API charges. |
| **Mayura & Sarvam Translate** | `mayura:v1` & `sarvam-translate:v1` | `client.text.translate` (`POST /translate`) & `identify_language` | Shared SDK client | **IMPLEMENTED BUT NOT VERIFIED** — Mocked tests pass (`7` tests in `test_translation_service.py`); **0 live calls** in both local SQLite and live Supabase (`translation_logs` = 0). | Correctly routes 11 Mayura langs vs 22+1 `sarvam-translate:v1` langs, resolves `auto` via `identify_language` for `sarvam-translate:v1`, chunks at 1,000/2,000 chars, preserves tool names & JSON args. |
| **Sarvam Vision (Doc AI)** | `sarvam-vision-v1` (auto-normalizes legacy `"sarvam-vision"`) | `client.doc_ai.parse` / `extract` / `get_status` / `get_results` / `get_download_url` | **`api-subscription-key` only** (`get_doc_ai_sdk_client`) — omits Bearer per `/doc-ai/v1/*` spec | **IMPLEMENTED BUT NOT VERIFIED** *(post-`df98b82`)* — Earlier Cloud SQLite hit `completed` then `UnicodeDecodeError` (fixed in `df98b82` using `get_download_url()` ZIP + `pages[].blocks[]` fallback). Live Supabase `document_uploads` = 0, `document_extractions` = 0; VM proxy rejects no-Bearer auth so live E2E **Parse -> Understand -> Confirm -> Plan** still needs Cloud verification. | Async poll capped (`90s` service / `45s` UI), handles `partially_completed`/`failed`/`rejected`/`timed_out`, enforces `confirmed_by_user=0` before handoff. **Note:** `document_service.py` defaults to `sarvam-vision-v1` (matches `.env.example` and `README.md`). |
| **EmbeddingGemma 2** | `embeddinggemma-2` | `POST /v2/embeddings` via `post_token_factory_json` (768-dim) | `Authorization: Bearer` | **IMPLEMENTED BUT NOT VERIFIED** — Mocked tests pass (`4` tests); **0 rows** in local & live Supabase `semantic_memories`. | Correctly enforces `"title: none | text: "` and `"task: search result | query: "` prefixes, omits `dimensions`, SHA-256 dedups, falls back silently on failure. **Gap:** `post_token_factory_json()` (`sarvam_client.py:274-277`) discards HTTP response error bodies (`Token Factory HTTP 400`), hurting live error diagnosis. |
| **Sarvam Prism (Decisions)** | `sarvam-prism` | `client.decisions.create` (`POST v2/systemone` in `sarvamai 0.1.52`) | Shared SDK client | **IMPLEMENTED BUT NOT VERIFIED** — Mocked tests pass (`5` tests); **0 rows** in local & live Supabase `ai_decision_logs`. | Properly enforces `requires_user_approval=True` & `can_auto_execute=False`, logs all outcomes in `ai_decision_logs`. |

### Model ID & Documentation Consistency Check
- `.env.example`, `README.md`, and service defaults match (`sarvam-105b-conversations`, `saaras:v4`, `bulbul:v4-flash`, `mayura:v1`, `sarvam-translate:v1`, `sarvam-vision-v1`, `embeddinggemma-2`, `sarvam-prism`).
- **Inconsistent / Outdated Documentation Found:**
  - `docs/architecture.md` (**BROKEN / stale**): claims **17 SQLite tables** (actual: **19**), **82 pytest tests** (actual: **110**), omits Supabase backend (`database/supabase_backend.py`), `services/auth_service.py`, `services/workspace_tools.py`, `app/auth_ui.py`, and `app/workspace_ui.py`.
  - `docs/development_progress.md` (**BROKEN / stale**): stops at Milestone 16 (17 tables, 82 tests), omits Milestones B–H and Phases 1–3.
  - `app/ui.py` (**PARTIALLY WORKING / misleading copy**): `render_sprint_history`, `render_productivity_insights`, and `render_settings` still label persistence as `"SQLite"` even when connected to Supabase Postgres.

---

## 5. Testing, Deployment & Security Configuration Audit

### 5.1 Automated Test Results
- **Command run:** `.venv/bin/pytest -v`
- **Result:** **`110 passed in 23.74s`**, **0 failed**, **0 skipped**, **0 live Sarvam credits consumed** (all 21 test modules under `tests/` executed cleanly).
- Note: All Sarvam AI and Supabase Storage HTTP calls in `pytest` are mocked/isolated against temporary SQLite DBs; Supabase Postgres RLS was verified independently via read-only `pg_tables`/`pg_policies`/`pg_constraint` inspection (`19/19` public tables have `rowsecurity = true`).

### 5.2 Deployment, Storage, Secrets & Exposure Risks
1. **Unbounded Host Filesystem Access (`SECURITY RISK — HIGH`):**
   - `validate_authorized_workspace` (`services/workspace_tools.py:70-90`) checks `FORBIDDEN_SYSTEM_ROOTS` (`/`, `/etc`, `/usr`, `/var`, etc.), NOT the DoneSprint repo root (`BASE_DIR = /mount/src/donesprint-sarvam`), `/home/adminuser`, `data/`, or `generated/`.
   - In `app/ui.py:1651-1674` and `services/tool_registry.py:663,706`, `allowed_root` is `None` (or user/LLM-controlled). A signed-in user on public Streamlit Cloud can run `audit_project_workspace` on the server directory or run `organize_workspace_files` to move files inside `data/` or `generated/<other_user_id>/`.
2. **Supabase RLS `WITH CHECK` Self-Join Bug (`SECURITY RISK — HIGH`):**
   - On `agent_plan_steps`, `agent_approvals`, `agent_execution_logs`, and `task_checklist_items`, `INSERT`/`UPDATE` policies check `WHERE p.plan_id = p.plan_id` / `WHERE p.contract_id = p.contract_id` instead of joining the child row (`agent_plan_steps.plan_id`, `task_checklist_items.contract_id`). Combined with 8-char IDs and `UNIQUE(plan_id, step_id)` / `UNIQUE(contract_id, item_id)` without `user_id`, cross-plan FK/conflict checks are weaker than intended.
3. **Widget State Persistence Across Account Switch (`SECURITY RISK — MEDIUM`):**
   - `app/state.py:64-76` misses `bd_`, `hist_` (typo `"his_"`), `sem_`, `fs_`, `agent_`, `tr_`, `tts_`, `pkg_`, `prism_` prefixes, retaining prior user text/widget inputs after sign-out or user switch in the same browser session.
4. **Cloud Ephemeral Local Disk (`PARTIALLY WORKING`):**
   - `data/donesprint.db`, `generated/`, `data/uploads/`, and `data/tts_cache/` wipe on Streamlit Cloud sleep/redeploy. While core deliverables and user uploads are backed up to Supabase Postgres & `donesprint-artifacts` Storage, **TTS audio cache (`data/tts_cache/`)** is local disk only and **`ActionEngineService.read_user_artifact_bytes` (`services/action_engine.py:430-438`) fails to fall back to Supabase Storage if `saved_path` is outside current `user_dir`** (e.g., cross-host or migrated path). Also `organize_workspace_files` and `audit_project_workspace` operate on server-local paths, not the user's laptop.
5. **Secrets & Repository Hygiene (`VERIFIED WORKING`):**
   - `.gitignore` excludes `.env`, `*.key`, `data/`, `*.db`, and `generated/*` (`!generated/.gitkeep`).
   - `.streamlit/config.toml` enables `enableXsrfProtection = true`.
   - `resolve_supabase_config()` strictly ignores `SUPABASE_SERVICE_ROLE_KEY`. Zero API keys or tokens appear in tracked source files or local `generated/python-backend-developer-interview-prep.md`.

---

## 6. Prioritized Top 5 Fixes (Before Final Hackathon Submission)

1. **P0 Security — Fix Supabase RLS Child Policies & Scope Host Filesystem Access:**
   - Apply a forward Supabase migration fixing `INSERT`/`UPDATE` `WITH CHECK` policies on `agent_plan_steps`, `agent_approvals`, `agent_execution_logs`, and `task_checklist_items` (`p.plan_id = <child>.plan_id`, `p.contract_id = <child>.contract_id`).
   - Lock `validate_authorized_workspace` so `BASE_DIR` (except explicit local-dev sandbox or user-scoped workspace root) and other users' `generated/`/`data/` folders are strictly denied, and disable/sandbox host path workspace mutation on public multi-user Cloud mode unless inside an authorized per-user directory.
2. **P0 Privacy — Fix Incomplete Session-State Wipe & Storage Path Fallback:**
   - Add `bd_`, `hist_` (fixing `"his_"`), `sem_`, `fs_`, `agent_`, `tr_`, `tts_`, `pkg_`, `prism_` to `_DYNAMIC_WIDGET_PREFIXES` in `app/state.py` and verify with a test.
   - Fix `ActionEngineService.read_user_artifact_bytes()` (`services/action_engine.py:430-438`) so a mismatched/stale `saved_path` falls back to `self.db.download_user_blob(f"generated/{filename}")` ONLY after validating `filename` belongs to the signed-in user's DB record (never leaking another user's local file, while keeping Cloud reboot downloads resilient).
3. **P0 Routing — Add 3-Category General `TaskRouter` & Clarification Gate:**
   - Implement `services/task_router.py` classifying tasks into `FULLY_EXECUTABLE`, `PARTIALLY_EXECUTABLE`, and `UNAVAILABLE_CAPABILITY` (or `NEEDS_CLARIFICATION`), fix `"Organize my project files."` keyword matching and workspace-path prompt flow, wire `recommend_action_for_task()` consistency into `workspace_ui.py`, and allow the planner to decline forced deliverable generation when input is ambiguous or unsupported remotely.
4. **P1 Sarvam Live Verification & Token Factory Diagnostics:**
   - Surface safe error details in `SarvamClientService.post_token_factory_json()` (`sarvam_client.py:274`) so `/v2/embeddings` failures report readable diagnostics.
   - Run one targeted live verification pass on Streamlit Cloud covering the 5 unverified live flows (`sarvam-vision-v1` PDF Parse -> Understand -> Confirm -> Plan after `df98b82`, `mayura:v1`/`sarvam-translate:v1` across key languages, `embeddinggemma-2` index + search, `sarvam-prism` triage + plan score + outcome check).
5. **P1 Submission Polish — Sync Documentation & Supabase-Aware UI Labels:**
   - Update `docs/architecture.md` and `docs/development_progress.md` to reflect 19 tables, 110 tests, Supabase Auth + RLS + Storage, and Phases 1–3.
   - Update UI badges/labels (`app/ui.py` lines 1328, 2412, 2611, 3188–3192) so Postgres/Supabase Cloud mode does not misreport storage as local SQLite, and workspace steps display accurate side-effect descriptions.

---

*Audit completed cleanly. Waiting for approval before implementing any fixes.*
