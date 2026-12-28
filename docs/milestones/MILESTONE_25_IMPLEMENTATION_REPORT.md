# Milestone 25: Implementation report

## Fixed
1. **ImportError on redeploy.** `app.py` now drops cached project modules and re-imports once if an import fails. Reproduced by removing `workflow_request_scope` from the loaded module. That this is what happened on the live app is an inference.
2. **Dates.** Analysis, planning and drafting prompts now state the local date and time (`APP_TIMEZONE`, default `Asia/Kolkata`). Schedules no longer start in the past.
3. **Deliverables.** Downloads are shown on each step card, and the calendar is available in Saved Deliverables.
4. **Honest status.** A finished plan reads "Files ready · your part comes next".

## Microphone
The source pipeline worked in Chromium with a fake microphone: 16 kHz mono WAV, `saaras:v4`, `codemix`, transcript placed in the editable box, not auto-submitted. No microphone code was changed.

## Open risks
- **RLS migrations are missing from the repository.** `docs/architecture.md` refers to `supabase/migrations/`, which was never committed. Cross-user protection on Supabase cannot be verified from source. Check the live project:
  ```sql
  select relname, relrowsecurity, relforcerowsecurity from pg_class
  where relnamespace = 'public'::regnamespace and relkind = 'r';
  select tablename, policyname, qual, with_check from pg_policies
  where schemaname in ('public', 'storage');
  ```
- A late-evening one-day schedule can run past midnight.
- The `.ics` times are computed by code and may differ from times the model writes in the Markdown.
- Other screens (history, plan list) still use the label "Successfully completed".
