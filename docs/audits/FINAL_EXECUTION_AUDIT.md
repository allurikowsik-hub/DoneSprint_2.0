# DoneSprint — Final Execution & Privacy Audit (Phase 1)

**Audit Date:** 2026-12-26  
**Audited Commit:** `2a878ec` (`main` on `allurikowsik-hub/DoneSprint-Sarvam`)  
**Scope:** Full read-only inspection of source code, SQLite schema/data, tool registry, orchestration, Sarvam integrations, tests, and deployment configuration. **Zero source code modified in this phase.**

> **Deployment Separation Note:** Local repository & test results are evaluated separately from `https://donesprint-sarvam.streamlit.app/`. Earlier `curl` returned HTTP `303` and timed out on redirect from this VM; no interactive live browser pass was run against the deployed Streamlit Cloud instance during this audit.

---

## 1. Current Project Structure

```text
DoneSprint/
├── app.py                              # Entrypoint & 7-page route dispatch
├── app/
│   ├── navigation.py                   # Sidebar branding, live sprint pill, API status pill
│   ├── state.py                        # st.session_state defaults & safe navigation queue
│   ├── workspace_ui.py                 # 5-question Execution Workspace (Overview) + artifact downloads
│   └── ui.py                           # Task Analysis, Action Center, Sprint, History, Insights, Settings
├── services/
│   ├── models.py                       # Pydantic schemas, TaskOutcomeContract, ExecutionActionRecord
│   ├── sarvam_client.py                # Centralized SDK + Token Factory /v2/* gateway & telemetry
│   ├── speech_service.py               # Saaras v4 STT (<= 30s REST, 5 modes)
│   ├── voice_service.py                # Bulbul v4 Flash TTS (11 langs, SHA-256 disk cache)
│   ├── translation_service.py          # Mayura (11 langs) & Sarvam Translate (23 langs, chunked)
│   ├── document_service.py             # Sarvam Vision Doc AI (async Parse/Extract + action brief)
│   ├── embedding_service.py            # EmbeddingGemma 2 (768-dim, mandatory prefixes, cosine)
│   ├── decision_service.py             # Sarvam Prism Decisions API (advisory only)
│   ├── task_analyzer.py                # Task understanding & blocker analysis (hybrid memory)
│   ├── procrastination_detector.py     # 8-category blocker engine & intervention playbook
│   ├── action_engine.py                # 7 safe deliverable tools + .ics companion export
│   ├── tool_registry.py                # Central allowlist registry & structural verifiers
│   ├── workspace_tools.py              # ChecklistExecutorService, ProjectCompletionAssistant, FileOrganizerService, build_ics_calendar
│   ├── agent_orchestrator.py           # DAG planner, staged previews, contracts, audit logs
│   ├── focus_sprint.py                 # Sprint generator + pure local wall-clock timer
│   ├── accountability_coach.py         # Live-context sprint coach
│   ├── history_service.py              # SQLite CRUD, contracts, agent logs, hybrid retrieval
│   └── insights_service.py             # Deterministic analytics + grounded AI summary
├── database/
│   ├── db.py                           # SQLite WAL singleton + scoped 105B cost estimate
│   └── schema.sql                      # 19 tables (local data/donesprint.db currently holds 17 until reopened)
├── prompts/                            # 8 externalized .txt prompt templates
├── assets/styles/theme.css             # Dark SaaS stylesheet
├── generated/                          # Flat shared output folder (1 local sample .md; gitignored)
├── data/                               # Local SQLite DB (gitignored; uploads/ & tts_cache/ created on demand)
├── docs/                               # architecture.md & development_progress.md (both outdated)
├── tests/                              # 20 pytest modules (99/99 passing locally, mocked)
├── .streamlit/config.toml              # Dark theme, XSRF enabled
├── .devcontainer/devcontainer.json     # Python 3.12 devcontainer
└── .env.example                        # Safe non-secret template
```

---

## 2. Complete Implementation Matrix

| Feature / Capability | Status | Evidence / Reality |
| --- | --- | --- |
| Task understanding (`sarvam-105b-conversations`) | **IMPLEMENTED AND VERIFIED** | `services/task_analyzer.py`; 3/3 ok in local `api_usage_logs`. |
| Procrastination detection (8 categories) | **IMPLEMENTED AND VERIFIED** | `services/procrastination_detector.py`; unit-tested + integrated. |
| 7 Deliverable Tools (`ACTION_REGISTRY`) | **IMPLEMENTED BUT NOT VERIFIED** *(new 4 mocked only)* | `generate_interview_questions` verified live locally (1 ok). Other 6 (`create_project_readme`, `create_study_plan`, `create_action_guide`, `create_document`, `build_interview_package`, `create_schedule_plan`) verified via mocked pytest only. |
| Multi-step Agent Orchestrator (DAG, retry, dedup, content preview) | **IMPLEMENTED BUT NOT VERIFIED** *(live)* | `services/agent_orchestrator.py`; 0 rows in local `agent_plans`. Unit & E2E mocked tests pass. |
| Task Outcome Contract (`task_contracts` + `task_checklist_items`) | **IMPLEMENTED BUT NOT VERIFIED** *(live)* | Persisted in `schema.sql` (**19 tables**); local DB not yet migrated beyond 17 until next app open. Mocked E2E passes. |
| 5-Question Execution Workspace (`Overview`) | **IMPLEMENTED BUT NOT VERIFIED** *(browser/live)* | `app/workspace_ui.py`; import/compile ok, 0 interactive browser verification on `2a878ec`. |
| `ChecklistExecutorService` | **PARTIALLY IMPLEMENTED** | Wired directly in `app/workspace_ui.py`, **NOT registered in central `ToolRegistry`**. |
| `ProjectCompletionAssistant` | **PARTIALLY IMPLEMENTED** | Real bounded logic + unit tests in `services/workspace_tools.py`, **NOT registered in `ToolRegistry` & ZERO UI entry points**. |
| `FileOrganizerService` | **PARTIALLY IMPLEMENTED** | Real preview-first logic + unit tests in `services/workspace_tools.py`, **NOT registered in `ToolRegistry` & ZERO UI entry points**. |
| General 3-Category Task Router | **NOT IMPLEMENTED** | No router separating *Fully executable* / *Partially executable* / *Requires unavailable capability*. |
| Multi-User Auth & Data Isolation (`user_id` scoping) | **NOT IMPLEMENTED** | **P0 risk:** zero auth, zero `user_id` columns on all 19 tables, shared `generated/` & `data/` directories. |
| Persistent Cloud Database (Postgres / Supabase) | **NOT IMPLEMENTED** | Only local ephemeral SQLite exists; `database/db.py` holds global `_singleton_db`. |
| Cross-plan / cross-rerun duplicate execution guard | **PARTIALLY IMPLEMENTED** | SHA-256 `execution_fingerprint()` prevents duplicates **within one plan only**, not across retries/reruns generating new plans. |
| Phase 5 Uppercase Lifecycle & Action Schema | **PARTIALLY IMPLEMENTED** | Uses lowercase statuses (`planned`, `ready_for_approval`, `approved`, `executing`, `partially_completed`, `verified_completed`, `failed`, `requires_user_action`); missing explicit `ANALYZING`, `VERIFYING`, `task_id`, `input_summary`, `approval_status`. |
| Focus Sprint (15-min timer + reflection + manual mode) | **IMPLEMENTED AND VERIFIED** | Pure local wall-clock math (0 AI calls on ticks); 1 real sprint + 3 steps in local DB. |
| Accountability Coach | **IMPLEMENTED AND VERIFIED** | 2 real messages in local `coach_messages`, 1/1 ok in `api_usage_logs`. |
| Saaras v4 STT (`saaras:v4`) | **IMPLEMENTED AND VERIFIED** *(local API)* | 5/5 ok `speech_to_text` in local `api_usage_logs`; Cloud UI not re-verified in this audit. |
| Bulbul v4 Flash TTS (`bulbul:v4-flash`) | **IMPLEMENTED BUT NOT VERIFIED** *(live DB empty)* | Mocked tests pass; 0 rows in local `voice_interactions`, no `data/tts_cache/`. |
| Mayura & Sarvam Translate | **IMPLEMENTED BUT NOT VERIFIED** *(not all 23 langs)* | Mocked tests pass; 0 rows in local `translation_logs`. Not tested end-to-end across all claimed languages. |
| Sarvam Vision Doc AI (`sarvam-vision-v1`) | **PARTIALLY IMPLEMENTED** | Cloud Parse job previously reached `completed`, then failed on `UnicodeDecodeError` (fixed in `df98b82`). VM proxy blocks `api-subscription-key`-only header. Live Cloud re-test of full Parse → Understand → Plan still required. |
| EmbeddingGemma 2 semantic memory | **IMPLEMENTED BUT NOT VERIFIED** *(live DB empty)* | Mocked tests pass; 0 rows in local `semantic_memories`. |
| Sarvam Prism Decisions (`sarvam-prism`) | **IMPLEMENTED BUT NOT VERIFIED** *(live DB empty)* | Mocked tests pass; `evaluate_task`, `evaluate_plan_quality`, `classify_contract_outcome` wired; 0 rows in local `ai_decision_logs`. |
| Productivity Insights & Telemetry | **IMPLEMENTED BUT NOT VERIFIED** *(>=3 sprints)* | Real SQLite calculations + scoped 105B cost (`cost_scope`); local DB has only 1 sprint so AI summary path is mocked-only. |
| Outdated Docs (`docs/architecture.md`, `docs/development_progress.md`) | **BROKEN** *(stale)* | Still reference 17 tables, 82 tests, and omit `workspace_ui.py` & `workspace_tools.py`. |

---

## 3. Central Action Registry Audit (`services/tool_registry.py`)

Every tool currently registered in `ToolRegistry` comes exclusively from `ACTION_REGISTRY` in `services/action_engine.py`:

| Registered Tool Name | Pydantic Schema | What It Actually Executes | Verification Method | Side Effect / Approval |
| --- | --- | --- | --- | --- |
| `generate_interview_questions` | `InterviewQuestionsInput` | Calls Sarvam-105B, writes `.md` Q&A sheet to `generated/` | File exists, non-empty, headings, balanced fences, no placeholders/secrets, `?` count, hints, topic keywords | File save / Required |
| `create_project_readme` | `ProjectReadmeInput` | Calls Sarvam-105B, writes `README.md` to `generated/` | Base checks + setup/usage, overview/features, no unsafe shell regex, project name | File save / Required |
| `create_study_plan` | `StudyPlanInput` | Calls Sarvam-105B, writes day-by-day `.md` to `generated/` | Base checks + day/session schedule, checkpoints, subject keywords | File save / Required |
| `create_action_guide` | `DocumentActionGuideInput` | Calls Sarvam-105B, writes resume/assignment/report `.md` to `generated/` | Base checks + actionable bullets/rewrites, document/goal keywords | File save / Required |
| `create_document` | `DocumentCreatorInput` | Calls Sarvam-105B, writes structured `.md` doc to `generated/` | Base checks + lists/tables, title/objective keywords | File save / Required |
| `build_interview_package` | `InterviewPackageInput` | Calls Sarvam-105B, writes multi-section interview bundle `.md` to `generated/` | Base checks + technical, HR/STAR, schedule, guidance, `?` count, role keywords | File save / Required |
| `create_schedule_plan` | `SchedulePlanInput` | Calls Sarvam-105B for `.md` **+** pure-Python `build_ics_calendar()` for companion `.ics` in `generated/` | Base checks + time blocks **+** RFC-5545 `.ics` check (`VCALENDAR`, `VEVENT`, `DTSTART`) | File save (`.md` + `.ics`) / Required |

---

## 4. Workspace Tool Integration Audit (`services/workspace_tools.py`)

| Class / Function | Connected to `ToolRegistry`? | Connected to `AgentOrchestrator`? | Connected to UI? | Safety Properties |
| --- | --- | --- | --- | --- |
| `build_ics_calendar` / `verify_ics_content` | Indirectly (via `create_schedule_plan`) | Indirectly (via `ActionEngineService.approve_and_save`) | Yes (`render_artifact_downloads`) | Pure local, zero external calendar writes |
| `ChecklistExecutorService` | **NO** | Shares contract helpers only | Yes (`app/workspace_ui.py`) | Enforces `depends_on`; blocks manual override of agent items |
| `ProjectCompletionAssistant` | **NO** | **NO** | **NO** (unit tests only) | Rejects system dirs, `..`, escapes, `.env` writes, silent overwrites |
| `FileOrganizerService` | **NO** | **NO** | **NO** (unit tests only) | Preview-first, skips dotfiles/symlinks, zero delete, collision suffixing |

**Gap:** All 3 workspace services bypass central `ToolRegistry` discovery — meaning the central agent can **never** choose `audit_project_workspace`, `organize_workspace_files`, or `manage_task_checklist` on its own.

---

## 5. Database Privacy & Authentication Audit (**P0 CRITICAL**)

Searched entire `app/`, `services/`, and `database/` for `user_id`, `owner_id`, `st.user`, `login`, `auth`, `session_id`, `tenant` — **ZERO user identity or ownership checks exist**.

| Resource / Table | User-Owned? | `user_id` Column? | Cross-User Exposure Risk on Public Cloud |
| --- | --- | --- | --- |
| `task_analyses` | Yes | **NO** | Any visitor sees all recent analyses |
| `sprints`, `sprint_steps`, `coach_messages` | Yes | **NO** | Any visitor reads/deletes everyone's sprints & chat |
| `generated_actions` | Yes | **NO** | `list_saved_actions()` & `delete_saved_action(id)` accept any ID |
| `agent_plans`, `agent_plan_steps`, `agent_approvals`, `agent_execution_logs` | Yes | **NO** | Any visitor loads, approves, executes, or deletes anyone's plan |
| `task_contracts`, `task_checklist_items` | Yes | **NO** | Any visitor loads/mutates anyone's outcome contract |
| `user_settings` | Yes | **NO** (`key` PK) | Visitor B overwrites Visitor A's language/model/voice globally |
| `voice_interactions`, `translation_logs` | Yes | **NO** | Stores raw transcripts & translated text globally |
| `document_uploads`, `document_extractions` | Yes | **NO** | Any visitor sees uploaded doc filenames & extracted text |
| `semantic_memories` | Yes | **NO** | User B's task prompts retrieve User A's past tasks/reflections! |
| `ai_decision_logs`, `api_usage_logs` | Yes (per-user/audit) | **NO** | Shared global telemetry & decision summaries |
| `generated/`, `data/uploads/`, `data/tts_cache/` | Yes | **Flat shared dirs** | No per-user directory namespace; files accessible by filename |

**Additional Database & Deployment Risks:**
1. **Streamlit Cloud Ephemeral Storage:** Local SQLite (`data/donesprint.db`) and `generated/`/`data/` are wiped on container sleep/reboot/redeploy.
2. **Process-wide singletons:** `_singleton_db` (`database/db.py`) and `_default_registry` (`services/tool_registry.py`) are shared across all concurrent users.
3. **No authentication gate:** Public URL `https://donesprint-sarvam.streamlit.app/` opens directly into shared private workflows.
4. **No secret leak found in repo:** `.env`, `data/`, `*.db`, `generated/*` remain gitignored; zero hardcoded API keys in source.

---

## 6. General Task-Routing Audit

- **Current behavior:** `TaskAnalyzerService` picks a single `suggested_action_tool` from the 7 deliverable tools or `"none"`. `AgentOrchestratorService.create_plan()` forces the LLM to emit 1–4 steps from `ToolRegistry` with **no explicit routing verdict**.
- **Missing 3-category router:** Cannot formally classify a request as:
  1. `FULLY_EXECUTABLE` (registered tools complete the whole outcome)
  2. `PARTIALLY_EXECUTABLE` (agent completes safe steps + explicitly lists remaining user actions)
  3. `UNAVAILABLE_CAPABILITY` (no safe registered tool — explains limitation honestly & offers a concrete next step without hallucinating a forced tool).

---

## 7. Verification & Execution Lifecycle Audit

- **Strong existing safeguards:** Structural Markdown/code-fence/placeholder/secret/keyword checks; RFC-5545 `.ics` check; content-level `stage_step_preview` / `approve_staged_output`; hard rule forbidding `verified_completed` without passing checks AND completed user steps; advisory-only Prism classification; rejection propagation to dependent steps.
- **Gaps to close in Phase 5:**
  1. Standardize / map statuses to include `ANALYZING`, `WAITING_FOR_APPROVAL`, `USER_ACTION_REQUIRED`, `VERIFYING`, `VERIFIED_COMPLETED`.
  2. Add `task_id`, `input_summary`, and explicit `approval_status` fields to `ExecutionActionRecord`.
  3. Extend duplicate-execution protection beyond single-plan memory (persisted idempotency key in SQLite).
  4. Distinguish *user-confirmed completion* from *independently verified tool completion* explicitly in UI badges & checklist reports.

---

## 8. Dashboard & Disconnected Controls Audit

- **Zero dead/fake buttons** across `app/workspace_ui.py` and `app/ui.py` — every visible button maps to a real Python/service call.
- **Disconnected backend modules (no UI entry point):** `ProjectCompletionAssistant`, `FileOrganizerService`.
- **Minor UX disconnects:**
  - `app/workspace_ui.py` lacks inline `Translate` and `Prism Triage` buttons (available on `Task Analysis` & `AI Action Center`).
  - `st.session_state` keys are not scoped/cleared on account switch (will be fixed alongside Phase 2 auth).

---

## 9. Sarvam API Integration Verification Checklist

| Integration | Code Model ID | Auth Mechanism | Endpoint / SDK Call | Live Status | Telemetry |
| --- | --- | --- | --- | --- | --- |
| Sarvam 105B | `sarvam-105b-conversations` | Both `api-subscription-key` & `Authorization: Bearer` | `chat.completions_v2` / `completions` | **Verified locally** (`task_analysis`, `sprint_plan`, `coach`, `action`) | Logged in `api_usage_logs` (INR cost scoped strictly to 105B) |
| Saaras v4 STT | `saaras:v4` | Shared SDK client | Speech-to-Text REST (<= 30s) | **Verified locally** (5/5 ok) | Logged in `api_usage_logs` + `voice_interactions` |
| Bulbul v4 Flash TTS | `bulbul:v4-flash` | Shared SDK client | Text-to-Speech REST (<= 2,500 chars) | **Mocked only** in current local DB | Logged in `api_usage_logs` + `voice_interactions` |
| Mayura Translate | `mayura:v1` | Shared SDK client | Translate REST (<= 1,000 chars) | **Mocked only** in current local DB | Logged in `api_usage_logs` + `translation_logs` |
| Sarvam Translate | `sarvam-translate:v1` | Shared SDK client | Translate REST (<= 2,000 chars) | **Mocked only** in current local DB | Logged in `api_usage_logs` + `translation_logs` |
| Sarvam Vision Doc AI | `sarvam-vision-v1` *(normalizes `sarvam-vision`)* | **`api-subscription-key` only** (`get_doc_ai_sdk_client`) | Async Parse/Extract + ZIP `get_download_url` + JSON `get_results` fallback | **Cloud re-verify needed** after `df98b82` (VM proxy rejects no-Bearer) | Logged in `api_usage_logs` + `document_uploads`/`extractions` |
| EmbeddingGemma 2 | `embeddinggemma-2` | Bearer only (`post_token_factory_json`) | `POST /v2/embeddings` (768-dim) | **Mocked only** in current local DB | Logged in `api_usage_logs` + `semantic_memories` |
| Sarvam Prism | `sarvam-prism` | Bearer only (`post_token_factory_json`) | `POST /v2/systemone` | **Mocked only** in current local DB | Logged in `api_usage_logs` + `ai_decision_logs` |

**Note:** `post_token_factory_json()` (`services/sarvam_client.py:274`) discards HTTP error body details on `>= 400` responses; surfacing safe redacted body error codes (`code`/`message`) in Phase 7 will sharpen debugging.

---

## 10. Deployed Feature Verification Checklist (Manual Cloud Pass)

- [ ] Landing `Overview` renders 5-question workspace with zero console/Streamlit errors.
- [x] Auth / user isolation blocks cross-user reads (**Phase 2 shipped:** Supabase Auth + 19-table forced Postgres RLS + private Storage `donesprint-artifacts` + scoped SQLite/file isolation; 7 isolation tests + `anon` HTTP `401` verified; end-to-end signed-in browser test pending live Streamlit Secrets).
- [ ] Fresh user can run `"I have an interview tomorrow, but I haven't started preparing."` end-to-end (`.md` + `.ics` download).
- [ ] Voice input (`Saaras v4`) records, transcribes, edits, and feeds Execution Workspace.
- [ ] Bulbul `🔊 Listen` plays & downloads audio cleanly.
- [ ] Translation (`Mayura` / `Sarvam Translate`) preserves tool names, JSON args, and numbers.
- [ ] Document AI (`sarvam-vision-v1`) completes Parse → Understand → Build Agent Plan on a real PDF + PNG/JPEG.
- [ ] Semantic memory (`embeddinggemma-2`) retrieves a prior related task after completing one.
- [ ] Prism (`sarvam-prism`) logs advisory triage, plan quality, and outcome checks without bypassing approvals.

---

## 11. Top 5 Most Important Improvements

1. **Multi-User Authentication & Strict Data/File Isolation (Phase 2 — P0):** Add stable `user_id` ownership across every table, query, semantic memory vector, setting, file directory (`generated/<user_id>/`, `data/uploads/<user_id>/`), and session state — plus evaluate Supabase/PostgreSQL for non-ephemeral multi-user Cloud persistence.
2. **Connect Workspace Tools to Central `ToolRegistry` (Phase 3 — P0):** Register `project_audit`, `organize_workspace_files`, and `execute_checklist` with Pydantic schemas, approval policies, execution adapters, and verifiers so the central agent can discover and execute them uniformly (plus expose safe workspace controls in UI).
3. **3-Category General Task Router & Partial Execution (Phase 4 — P0):** Explicitly classify every incoming task as `FULLY_EXECUTABLE`, `PARTIALLY_EXECUTABLE`, or `UNAVAILABLE_CAPABILITY` before planning — executing safe work, clearly listing user-owned steps, and refusing fabricated executions.
4. **Standardized Lifecycle, Audit Fields & Cross-Rerun Idempotency (Phase 5 — P1):** Adopt full Phase 5 statuses (`ANALYZING` → `VERIFYING` → `VERIFIED_COMPLETED`), add `task_id` / `input_summary` / `approval_status` on execution records, clearly distinguish user-confirmed vs. independently verified completion, and persist idempotency keys in SQLite.
5. **Live Cloud Validation of All 8 Sarvam Models + Flagship Demo Recording (Phases 7–9 — P1/P2):** Fix `post_token_factory_json` error diagnostics, run real live Cloud checks (especially Doc AI PDF/image, Bulbul, Translate across verified languages, Embeddings, Prism), refresh `docs/architecture.md` & `docs/development_progress.md`, capture real screenshots, and record the 3-minute demo.

---

## 12. Exact Phased Implementation Plan (Awaiting Approval)

| Phase | Scope | Key Files |
| --- | --- | --- |
| **Phase 2 (P0) — COMPLETED** | Option B shipped: Supabase Auth + Postgres (`ENABLE/FORCE ROW LEVEL SECURITY` on all 19 tables) + private Storage `donesprint-artifacts`, legacy SQLite quarantine (`__legacy_unassigned__`), scoped services (`history`, `action_engine`, `document`, `voice`, `embedding`, etc.), per-user dirs (`generated/<user>/`), session-switch wipe (`app/state.py`), fail-closed `app/auth_ui.py` gate, and `tests/test_user_isolation.py` (`106 passed`). | `services/auth_service.py`, `database/supabase_backend.py`, `database/schema.sql`, `database/db.py`, `app/auth_ui.py`, `app/state.py`, `app/navigation.py`, `app/workspace_ui.py`, `app.py`, `tests/conftest.py`, `tests/test_user_isolation.py` |
| **Phase 3 (P0) — COMPLETED** | Unified `ToolExecutionOutput` + `preview_tool`/`execute_tool` contract; registered `audit_project_workspace`, `organize_workspace_files`, and `execute_checklist` in `ToolRegistry` (10 tools total); routed `AgentOrchestratorService` execution/staging, Action Center UI, Task Analysis, Prism routing, and Doc AI brief through `ToolRegistry`. | `services/tool_registry.py`, `services/workspace_tools.py`, `services/agent_orchestrator.py`, `services/action_engine.py`, `services/models.py`, `services/decision_service.py`, `services/document_service.py`, `prompts/agent_planner.txt`, `prompts/task_analysis.txt`, `app/ui.py`, `tests/test_tool_registry.py`, `tests/test_phase3_connected_tools.py` |
| **Phase 4 (P0)** | 3-category `TaskRouter` (`FULLY_EXECUTABLE`, `PARTIALLY_EXECUTABLE`, `UNAVAILABLE_CAPABILITY`) integrated into `create_plan()` and Execution Workspace. | `services/task_router.py` (new), `services/agent_orchestrator.py`, `app/workspace_ui.py`, `tests/test_task_router.py` (new) |
| **Phase 5 (P1)** | Phase 5 lifecycle statuses (`ANALYZING`, `VERIFYING`, etc.), `task_id`/`input_summary`/`approval_status`, cross-rerun SQLite idempotency, user-confirmed vs. verified distinction. | `services/models.py`, `services/agent_orchestrator.py`, `database/schema.sql`, `tests/test_execution_contract.py` |
| **Phase 6 (P1)** | Execution Workspace polish ("What have you been postponing?"), inline workspace-tool UI, clearer Diagnosis/Plan/Live/Completion panels. | `app/workspace_ui.py`, `app/ui.py` |
| **Phase 7–9 (P1/P2)** | `post_token_factory_json` error details, live Sarvam verification checklist, flagship fresh-user interview demo, sync `docs/architecture.md` & `docs/development_progress.md`, Cloud deploy & submission prep. | `services/sarvam_client.py`, `docs/`, `README.md` |
