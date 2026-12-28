# DoneSprint Development Progress

## Completed Milestones (1 – 17 & Final Audit Remediation)

- **Milestones 1 – 4:** Streamlit dark dashboard foundation, Sarvam-105B client, Task Analyzer, 8-category Procrastination Detector, Action Center (initial 3 tools), 15-minute Focus Sprint timer, Accountability Coach, Sprint History, and Productivity Insights.
- **Milestones 5 – 9:** Central `ToolRegistry`, `AgentOrchestratorService` (multi-step DAG plans, dependency resolution, explicit approval gates, retry/duplicate guards, verification), 19-table SQLite schema, quantitative analytics, API telemetry, and automated `pytest` suite.
- **Milestones 10 – 15 (DoneSprint 2.0 Multimodal):**
  - `saaras:v4` Speech-to-Text (`services/speech_service.py`)
  - `bulbul:v4-flash` Text-to-Speech (`services/voice_service.py`)
  - `mayura:v1` & `sarvam-translate:v1` Multilingual translation (`services/translation_service.py`)
  - `sarvam-vision` Document AI Parse/Extract & confirmation flow (`services/document_service.py`)
  - `embeddinggemma-2` 768-dim semantic memory (`services/embedding_service.py`)
  - `sarvam-prism` Decisions API classification (`services/decision_service.py`)
- **Milestones A – G (Execution Transformation):**
  - Expanded registry to 10 verified tools (`build_interview_package`, `create_schedule_plan`, `create_document`, `create_action_guide`, `execute_checklist`, `audit_project_workspace`, `organize_workspace_files`).
  - Built `TaskOutcomeContract` lifecycle and unified `render_execution_workspace` Q1–Q5 experience.
  - Migrated multi-tenant production backend to Supabase Auth + PostgREST + Storage (`database/supabase_backend.py`) across all 19 tables with Row-Level Security (`database/supabase/migrations/0001..0002`).
- **December 27 Audit Remediation (Fixes 1 – 5):**
  - **P0 Security:** Fixed child-table RLS `WITH CHECK` policies via Supabase migration `0003_fix_child_rls_policies` (`agent_plan_steps`, `agent_approvals`, `agent_execution_logs`, `task_checklist_items`); sandboxed `validate_authorized_workspace` against internal app directories (`data/`, `generated/`, `BASE_DIR`); blocked host workspace tools in multi-tenant Cloud deployments.
  - **P0 Privacy:** Expanded `reset_user_session_state` widget prefix cleanup (`bd_`, `hist_`, `sem_`, `fs_`, `agent_`, `tr_`, `tts_`, `pkg_`, `prism_`, `coach_chip_`) and restored cross-container Supabase Storage fallback for user artifacts while preserving cross-user path denial.
  - **P0 Task Routing:** Implemented 3-category `TaskRouter` (`FULLY_EXECUTABLE`, `PARTIALLY_EXECUTABLE`, `UNAVAILABLE_CAPABILITY`) integrated into `AgentOrchestratorService` and `app/workspace_ui.py` with regex natural-language matching and clarification/refusal handling.
  - **P1 Error Diagnostics:** Surfaced redacted HTTP error codes/messages from `SarvamClientService.post_token_factory_json`.
  - **P1 UI & Docs Alignment:** Replaced hardcoded SQLite labels in Supabase Cloud mode, made step side-effect badges tool-specific, and synchronized documentation.
