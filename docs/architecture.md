# DoneSprint Architecture

DoneSprint is an AI-powered task execution and accountability platform built with Python, Streamlit, Pydantic, Sarvam AI, and dual-mode persistence (Supabase Postgres + RLS + private Storage in multi-user deployment, SQLite locally).

## Layers

```text
app.py                         -> Auth gate, sidebar navigation, Streamlit entry point
app/
  auth_ui.py                   -> Supabase email/password sign-in, sign-up, reset gate & local bypass guard
  navigation.py                -> Sidebar page selection & sprint/usage counters
  state.py                     -> User-scoped session state lifecycle & cross-account cleanup
  ui.py                        -> Core execution & coaching pages (Action Center, Sprint, Coach, History, Insights, Settings)
  workspace_ui.py              -> Unified "What have you been postponing?" execution dashboard (Q1-Q5 + artifact downloads)
  multimodal_ui.py             -> Voice intake (Saaras v4), TTS playback (Bulbul v4 Flash), Translation, Document AI widgets

services/
  sarvam_client.py             -> Centralized Sarvam SDK + Token Factory `/v2/*` HTTP gateway & error/latency telemetry
  models.py                    -> Pydantic schemas for TaskAnalysis, Tool inputs, AgentPlan, AgentStep, and TaskOutcomeContract
  task_analyzer.py             -> Blocker diagnosis (8 categories) & measurable outcome definition
  task_router.py               -> Deterministic 3-category routing (FULLY_EXECUTABLE, PARTIALLY_EXECUTABLE, UNAVAILABLE_CAPABILITY)
  procrastination_detector.py  -> Blocker taxonomy & practical interventions
  tool_registry.py             -> Central validated 10-tool registry + independent verifiers + Cloud filesystem sandbox guard
  agent_orchestrator.py        -> Multi-step planner, DAG dependency scheduler, approvals, retries, audit logs, outcome contracts
  action_engine.py             -> Artifact generation, per-user file storage & safe Supabase Storage blob fallback
  workspace_tools.py           -> Authorized workspace audit, safe non-destructive file organizer, checklist executor, ICS calendar export
  focus_sprint.py              -> Deterministic 15-minute sprint timer & checklist state machine
  accountability_coach.py      -> Sprint context-aware AI execution coaching
  history_service.py           -> User-scoped sprint, task, contract, and plan history retrieval
  insights_service.py          -> Quantitative completion/blocker metrics + Sarvam AI narrative interpretation
  speech_service.py            -> Saaras v4 speech-to-text (REST <= 30s)
  voice_service.py             -> Bulbul v4 Flash text-to-speech synthesis & disk cache
  translation_service.py       -> Mayura v1 & Sarvam Translate v1 translation preserving identifiers
  document_service.py          -> Sarvam Vision Document AI job lifecycle (Parse -> Extract -> confirm -> Task)
  embedding_service.py         -> EmbeddingGemma 2 (768-dim) per-user semantic memory & cosine similarity retrieval
  decision_service.py          -> Sarvam Prism Decisions API structured classification & quality checks

database/
  db.py                        -> Unified dual-mode Database layer (SQLite locally + Supabase PostgREST/Storage in Cloud)
  schema.sql                   -> Complete 19-table schema with `user_id` ownership columns and composite indexes
  supabase_backend.py          -> Authenticated PostgREST + Supabase Auth + Storage client
  supabase/migrations/         -> Idempotent RLS migrations (`0001`..`0003`) enforcing `auth.uid()` row isolation

prompts/                       -> Versioned system, task analysis, planner, coach, and insights prompt templates
generated/                     -> Local per-user sandboxed deliverable output root
tests/                         -> Automated pytest suite (0 Sarvam credits; mocked SDK + isolation/security checks)
```

## Registered Execution Tools (10)

1. `generate_interview_questions` — Role-tailored technical/HR questions + verification (`generated/<user>/...md`).
2. `create_project_readme` — Project README generator + section verification.
3. `create_study_plan` — Milestone-driven study plan generator + verification.
4. `create_document` — General downloadable study notes, summaries, or plans + verification.
5. `create_action_guide` — Structured assignment, essay, proposal, or SOP execution guide + verification.
6. `build_interview_package` — Technical/HR prep doc + `.ics` calendar export + verification.
7. `create_schedule_plan` — Time-blocked Markdown schedule + `.ics` calendar export + verification.
8. `execute_checklist` — Persistent, dependency-aware task checklist tracked in DB with completion/blocker evidence.
9. `audit_project_workspace` — Authorized local project audit (disabled in Cloud multi-tenant mode unless `DONESPRINT_ALLOW_LOCAL_DEV=true`).
10. `organize_workspace_files` — Preview-first non-destructive file categorization (disabled in Cloud multi-tenant mode unless `DONESPRINT_ALLOW_LOCAL_DEV=true`).

## Execution flow (Milestone 25)

```mermaid
flowchart LR
  I[Text / Saaras v4 voice / Document AI] --> A[Analysis and blocker: sarvam-105b]
  M[EmbeddingGemma 2 memory] --> A
  A --> P[Plan] --> H{User approval}
  H -->|approved| T[Tool registry] --> V[Structural checks] --> R[Files and history]
  H -->|declined| S[Skipped]
  R --> F[Focus sprint]
```
