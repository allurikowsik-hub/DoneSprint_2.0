# Milestone 25: Five-category audit

Baseline: commit `a490299`, 167 tests passing. No numeric "current score" is given, because only judges score the project. Targets are goals, not predictions.
No Sarvam key, Supabase project or live deployment was available, so no live API behaviour was verified.

| Dimension (target) | Evidence in source | Observed working | Broken or incomplete at baseline | Missing proof | Next high-impact step |
|---|---|---|---|---|---|
| Functionality (8/10) | `app/`, `services/`, 167 tests | Real-browser mic capture and interview journey to saved `.md`/`.ics`, with Sarvam replies scripted | Stale-module ImportError; calendar dated without knowing today or the time | Live Sarvam calls, deployed app | Run the demo script on the live app |
| Sarvam depth (8/10) | Eight integrations (table below) | Request shape checked for Saaras only | Planner had no date context; several outputs are display-only | A live call for every model | Record one live pass per model |
| Usefulness (8/10) | Tool registry, checklist, sprint | Files generated and checked | Files hidden in a collapsed panel; no calendar in Saved list | Test with a real user | Put the first practice action beside the downloads |
| Originality (8/10) | Approval gate, verifiers, honest status | Nothing saved before approval | Green "Successfully completed" although practice remained | Verifiers check structure and keywords, not quality | Show unfinished user steps on the results screen |
| Polish (8/10) | `theme.css`, `presenters.py` | Desktop layout in Chromium | Same as above | Mobile layout not tested | Test at 380 px width |

## Sarvam integrations

"Live" means the code makes a real API call. None was verified against Sarvam in this milestone.

| Model | Feature | Output | Feeds next stage? |
|---|---|---|---|
| sarvam-105b-conversations | Analysis, plan, drafting, coach | Validated JSON / text | Yes: analysis → plan → files |
| saaras:v4 | Voice intake | Transcript | Yes, after the user edits and submits |
| bulbul:v4-flash | Listen buttons | Audio | No (end output) |
| mayura:v1 / sarvam-translate:v1 | Translate draft and prose | Text | Draft translation can; prose is display-only |
| sarvam-vision-v1 (Document AI) | Upload | Extraction and action brief | Yes, via "Use document details" |
| embeddinggemma-2 | Past-task context | Similar memories | Yes, into analysis and plan prompts; has a local fallback |
| sarvam-prism | Triage and plan check | Advisory scores | No (advisory only) |

## Final scorecard (evidence after changes)

| Dimension | Evidence strength | What still limits it |
|---|---|---|
| Functionality | Tests plus two scripted browser flows | No live API or deployment check |
| Sarvam depth | Integrated in code; date context added | Live behaviour unproven |
| Usefulness | Files now visible and dated correctly | No user testing |
| Originality | Approval and verification shown end to end | Checks are structural |
| Polish | Honest header, visible downloads | Mobile untested |
