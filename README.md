# DoneSprint — AI Execution Partner

Stop planning. Start finishing. DoneSprint is a full-stack multimodal AI execution partner powered by **Sarvam AI**, built with **React**, **Vite**, **Express**, **TypeScript**, and **Firebase**.

## Key Features

- **7-Stage Sequential Execution Workflow:** Task Intake → Task Analysis → AI Action Center → Approval → Execution & Verification → Proof-Verified Focus Sprint → History & Insights.
- **Single-Key Sarvam AI Integration:** Configure **only** `SARVAM_API_KEY` on the server—all Sarvam products automatically use built-in default models:
  - Reasoning & coaching: `sarvam-105b-conversations`
  - Proof vision (screenshots & images): `gemma4`
  - Document AI (PDF parsing): `sarvam-vision-v1`
  - Speech-to-text: `saaras:v4`
  - Text-to-speech: `bulbul:v4-flash`
  - Translation: `mayura:v1`
  - Embeddings: `embeddinggemma-2`
  - Advisory decisions (Prism): `sarvam-prism`
- **Recovery Center & Adaptive Sprints:** Detects stalling, offers low-friction restart plans, and runs focused timed sprints with evidence checks.
- **Firebase Auth & Quota Mirror:** Verified email authentication with strict owner-isolated Firestore rules and server-side daily quota enforcement.

## Project Structure

```text
.
├── server.ts                    # Express API & Vite dev/static server entry point
├── server/                      # Backend modules (auth, Sarvam client, verification, recovery)
│   ├── auth.ts
│   ├── completion.ts
│   ├── generators.ts
│   ├── memory.ts
│   ├── persistence.ts
│   ├── quota.ts
│   ├── rate_limit.ts
│   ├── recovery.ts
│   ├── sarvam.ts
│   ├── store.ts
│   ├── types-helper.ts
│   ├── url_inspector.ts
│   └── verifiers.ts
├── src/                         # React + Vite frontend
│   ├── App.tsx
│   ├── main.tsx
│   ├── api.ts
│   ├── firebase.ts
│   ├── components/              # Workflow views, modals, voice & screen panels
│   ├── context/                 # AuthContext provider
│   ├── hooks/                   # Custom React hooks (voice dictation)
│   ├── shared/                  # Shared TypeScript models & presenters
│   └── styles/                  # Global theme styles
├── prompts/                     # Server-side AI system & task prompts
├── public/                      # Static public assets (favicon)
├── tests/                       # Automated tests (proctor, proof, recovery, rules)
│   ├── firestore.rules.test.ts
│   ├── focus_sprint_proctor.test.ts
│   ├── proof_of_completion.test.ts
│   └── recovery_agent.test.ts
├── docs/                        # Project documentation
│   ├── architecture.md
│   ├── development_progress.md
│   ├── security_spec.md
│   ├── DEMO_SCRIPT.md
│   ├── screenshots/
│   ├── audits/                  # Historical execution audits
│   └── milestones/              # Milestone implementation & polish reports
├── firebase-applet-config.json  # Firebase client configuration
├── firebase-blueprint.json      # Firestore schema blueprint
├── firestore.rules              # Firestore security rules
├── .env.example                 # Environment template (SARVAM_API_KEY only)
├── eslint.config.mjs            # ESLint configuration (includes Firestore rules linting)
├── index.html                   # HTML entry point
├── package.json                 # Dependencies & scripts
├── render.yaml                  # Render Blueprint deployment config
├── tsconfig.json                # Frontend TypeScript config
├── tsconfig.server.json         # Backend TypeScript config
└── vite.config.ts               # Vite build & dev config
```

## Quick Start

1. **Install dependencies:**
   ```bash
   npm install
   ```

2. **Configure environment variables:**
   ```bash
   cp .env.example .env
   ```
   Set your single server-side key in `.env`:
   ```env
   SARVAM_API_KEY=your_actual_sarvam_api_key
   ```
   No other API keys or per-model environment variables are required.

3. **Run the development server:**
   ```bash
   npm run dev
   ```
   Open `http://localhost:3000`.

## Build & Deployment

```bash
npm run lint     # Type-check frontend and backend
npm run build    # Build frontend (dist/) and server (dist-server/)
npm start        # Run production Express server on PORT (default 3000)
```

Deploy to any Node.js host (such as Render, Railway, or Fly.io) with `SARVAM_API_KEY` set as a server environment variable. *(Note: This is a Node.js/TypeScript app and cannot be deployed directly to Python-only hosts like Streamlit Community Cloud.)*

## Security

- `SARVAM_API_KEY` is read strictly on the server and never sent to the browser.
- Firestore access control rules live in `firestore.rules` and are documented in [`docs/security_spec.md`](docs/security_spec.md).
