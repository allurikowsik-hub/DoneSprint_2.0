# Milestone 22 — Sequential Workflow Enforcement

## Overview

Milestone 22 replaces free-form page jumping across DoneSprint with a centralized, strictly ordered sequential workflow while preserving all 7 existing pages, 10 registered tools, Sarvam AI integrations, and multi-user Supabase + SQLite privacy isolation.

```text
1. Task Intake (Overview)
       │  submit valid task (text, voice transcript, or confirmed document brief)
       ▼
2. Task Analysis (Task Analysis)
       │  review diagnosis & click "Confirm Task Analysis"
       ▼
3. AI Action Center (Plan)
       │  generate validated dependency-aware AgentPlan matching confirmed analysis
       ▼
4. Approval (AI Action Center · Approval)
       │  explicit Approve / Reject decision for every approval-required step
       ▼
5. Execution & Verification (AI Action Center · Execution)
       │  execute approved steps sequentially, run verifiers, record evidence
       ▼
6. Focus Sprint  ──►  7. History (Review & Resume Incomplete Tasks)
```

---

## 1. Files Created & Modified

- **`services/workflow_manager.py`** (new): Centralized `WorkflowManager`, `WorkflowTaskState`, `WorkflowStore`, `WorkflowStageInfo`, `NavigationDecision`, deterministic input/task/analysis hashing (`compute_task_hash`, `compute_analysis_hash`), DB plan/verification reconciliation (`_reconcile_task`), and upstream-change invalidation.
- **`services/agent_orchestrator.py`**: Added `update_step_arguments(...)` so editing an approved/executed step's inputs revokes prior approval, clears stale output paths/verification, and logs `approval_invalidated`.
- **`app/state.py`**: Integrated `WorkflowManager` into `navigate_to(...)`, `apply_pending_navigation()`, `enforce_page_access(...)`, `hydrate_workflow_on_start()`, and `sync_session_from_workflow_task(...)`; added `wf_*` keys to `reset_user_session_state(...)`.
- **`app/navigation.py`**: Updated sidebar to render all 7 numbered workflow stages with live `✓` (completed), `●` (current), `○` (available), and `🔒` (locked, `disabled=True`) indicators, plus clear plain-English prerequisite hints and gated `Jump to Active Sprint` control.
- **`app.py`**: Calls `hydrate_workflow_on_start()`, renders blocked-navigation alerts cleanly, and routes through validated navigation.
- **`app/workspace_ui.py`**: Updated Stage 1 (`Overview` / Task Intake) with horizontal workflow progress stepper, saved task resume/new-task bar, Stage 1→Stage 2 routing (never auto-building plans before Task Analysis confirmation), Stage 2/5 gating inside Q3–Q4, and locked footer shortcuts.
- **`app/ui.py`**:
  - Voice input (`_render_voice_input_panel`): Removed `"Send to Agent Plan →"`; routes transcripts exclusively to Stage 1/2 (`task_analysis`).
  - Document AI (`_render_document_upload_panel`): Removed bypass jumps to `AI Action Center` and `Focus Sprint`; confirmed extractions enter Stage 1/2 (`task_analysis`).
  - `render_task_analysis()`: Enforces `enforce_page_access("task_analysis")`, adds inline analysis editing (with plan invalidation) + explicit **`Confirm Task Analysis`** gate, gates sprint/action buttons, and routes `Recent Analyses` back to Task Intake.
  - `render_action_center()`: Enforces `enforce_page_access("action_center")`, displays Stage 3 (`Plan`) → Stage 4 (`Approval`) → Stage 5 (`Execute & Verify`) controls, adds per-step JSON argument editing (revoking prior approval on edit), locks execution until all pending approvals are decided, and syncs single-tool executions via `record_single_tool_execution(...)`.
  - `render_focus_sprint()` & `render_sprint_history()`: Enforces `enforce_page_access(...)` directly inside both renderers; marks workflow completed only when user confirms `"Completed"` on sprint reflection; renders review/resume controls for saved tasks in History.
  - `render_productivity_insights()`: Gates the Focus Sprint CTA through `WorkflowManager`.
- **`tests/test_workflow_enforcement.py`** (new): 15 automated tests verifying every lock, bypass prevention, invalidation rule, browser refresh hydration, resume behavior, and tenant isolation.

---

## 2. Workflow State & Persistence Design

- **Zero-migration per-user persistence:** Workflow state (`WorkflowStore` + per-task `WorkflowTaskState`) is serialized under `user_settings.key = 'workflow_store_v1'`, which is scoped by `user_id` in both local SQLite (`PRIMARY KEY (user_id, key)`) and Supabase Postgres (`ENABLE + FORCE ROW LEVEL SECURITY` with `(SELECT auth.uid()) = user_id`).
- **Stale-state prevention (`_reconcile_task`):** On read/refresh/resume, `WorkflowManager` cross-checks `task_submitted`, `analysis_confirmed`, `plan_analysis_version == analysis_version`, step approval input hashes (`execution_fingerprint`), real `agent_plans` existence in `HistoryService`, and verified step evidence (`verification.verified is True`). Missing or tampered DB state immediately revokes stale completion flags.
- **No false reopening / new-task leakage:** Submitting a task when the active task is `workflow_completed=True` always allocates a fresh `task_id` cleanly at Stage 1/2 while keeping the completed task archived in history.

---

## 3. Navigation Enforcement Approach

1. **Sidebar UI locking:** Locked stages in `app/navigation.py` render with `disabled=True` and plain-English `help` explanations.
2. **Centralized router (`navigate_to` & `apply_pending_navigation`):** Rejects locked target pages or stages, records a plain-English user notice (`workflow_block_notice`), and redirects cleanly to the next required stage.
3. **Direct renderer guard (`enforce_page_access`):** Invoked at the entry of `render_task_analysis()`, `render_action_center()`, `render_focus_sprint()`, and `render_sprint_history()` so direct Python calls cannot render locked views.
4. **Input & Plan invalidation:**
   - Editing task text (`submit_task` with new `task_hash`) clears analysis confirmation, plan, approvals, and execution state.
   - Editing analysis (`edit_analysis`) increments `analysis_version`, unconfirms analysis, and invalidates any dependent plan.
   - Editing action arguments (`invalidate_step_approval_on_edit` / `update_step_arguments`) resets that step to `proposed` (`approval_invalidated`) and locks execution until re-approved.

---

## 4. Test Cases & Actual Results

All 15 scenarios in `tests/test_workflow_enforcement.py` and the full repository suite ran against `.venv/bin/pytest`:

- `tests/test_workflow_enforcement.py` (**15 passed, 0 failed**, mocked SDK / 0 Sarvam credits):
  1. New user cannot open Task Analysis without submitting a task — **PASSED**
  2. User cannot open AI Action Center without confirming Task Analysis — **PASSED**
  3. User cannot execute an action without a required approval — **PASSED**
  4. Direct navigation to a locked page is rejected — **PASSED**
  5. Sidebar navigation respects workflow state (`AppTest` button disable + unlock transitions) — **PASSED**
  6. Voice input cannot bypass Task Analysis — **PASSED**
  7. Document upload cannot bypass Task Analysis — **PASSED**
  8. User can return to completed earlier stages — **PASSED**
  9. Editing a task invalidates its analysis and plan — **PASSED**
  10. Editing analysis invalidates its dependent plan — **PASSED**
  11. Changing approved action inputs requires new approval — **PASSED**
  12. Refreshing the browser preserves valid progress — **PASSED**
  13. An incomplete task can be resumed — **PASSED**
  14. User A cannot access User B's workflow state — **PASSED**
  15. A completed task is not falsely reopened or marked complete due to stale state — **PASSED**

---

## 5. Known Limitations & Manual Testing Instructions

- **Analytics & Settings availability:** `Productivity Insights` and `Settings` remain accessible utility views at all times so users can manage credentials, voice/language settings, and sign-out without blocking on workflow stages; `Productivity Insights` shortcuts to Focus Sprint respect workflow prerequisites.
- **Single-tool runner:** Inside AI Action Center (`Draft / Run Tool` tab), single-tool execution requires Stage 2 (`Confirm Task Analysis`) first, then explicit preview + confirmation checkbox + verification before unlocking Stage 6 (`Focus Sprint`).

### Manual Testing Steps
1. Run `.venv/bin/streamlit run app.py` and sign in.
2. Verify sidebar Stages 2–7 start disabled (`🔒`) while `1. Task Intake` is active.
3. Submit a task (via text, voice, or uploaded document) → verify landing on `2. Task Analysis` while Stages 3–7 remain locked.
4. Click `Confirm Task Analysis` → verify `3. AI Action Center` unlocks.
5. Create a plan → verify `4. Approval` unlocks while `5. Execute & Verify` remains disabled until all approval-required steps are decided.
6. Edit an approved step's JSON inputs → verify approval resets to `Proposed` and `Execute & Verify` locks again until re-approved.
7. Approve and execute → verify real file output & verification checks unlock `6. Focus Sprint` and `7. History`.
8. Refresh browser (`F5`), switch back to `1. Task Intake` / `2. Task Analysis`, resume an incomplete task, and edit task text to verify clean invalidation.
