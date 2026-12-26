# Krikbuzz Live — Full-Stack Real-Time Cricket Match Centre

Mobile-first, real-time cricket match centre featuring live ball-by-ball streaming over native WebSockets with guaranteed ordered reconnect replay, 3-bucket over predictions with transactional scoring and a live leaderboard, rate-limited moderated fan chat with an asynchronous cricket assistant, and Google Gemini AI commentary & PostgreSQL-grounded match Q&A with honest FAQ fallback.

## Live Deployment

| Component | URL | Hosting |
| --- | --- | --- |
| **Frontend** | https://krikbuzz-live-eight-gamma.vercel.app/ | Vercel (React + Vite SPA) |
| **Backend API** | https://krikbuzz-live-backend-mz0d.onrender.com | Render (Node.js + Express + `ws`) |
| **Health Check** | https://krikbuzz-live-backend-mz0d.onrender.com/api/health | Returns `{"status":"ok"}` |
| **WebSocket** | `wss://krikbuzz-live-backend-mz0d.onrender.com/ws?matchId=demo&since=:seq&token=<JWT>` | Native `ws` |
| **Database** | Managed PostgreSQL | Supabase PostgreSQL (port `5432`, SSL enabled) |
| **Repository** | https://github.com/Girishnimmagadda/krikbuzz-live | Public (`main`) |

> **Deployment status note:** On the latest read-only check (`2026-12-26`), Vercel was confirmed serving commit `18af065` (`index-39HaC7Ko.js`), Render returned `{"status":"ok"}` with the live `demo` match advancing and migration `004_chat_bot_replies.sql` active. Because `/api/health` intentionally returns only `{"status":"ok"}`, verify the exact active commit SHA in the Render dashboard.

---

## Documentation Index
- **[ARCHITECTURE.md](ARCHITECTURE.md)** — Mermaid system diagram, ER data model, API/WS replay, simulator, AI cooldown/FAQ fallback, Fan Chat assistant flows, tech choices, and trade-offs.
- **[docs/API.md](docs/API.md)** — Complete REST & WebSocket API contract, request/response payloads, status codes, and source labels.

---

## Technologies Used
- **Frontend**: React 18, Vite 6, Tailwind CSS 3, React Router 7, Axios, Native Browser WebSocket API, Lucide React
- **Backend**: Node.js (`>=20.0.0`), Express.js, `ws`, PostgreSQL (`pg` Pool in production; `@electric-sql/pglite` for local dev & tests), JWT (`jsonwebtoken`), `bcrypt`, `zod`, Helmet, CORS
- **AI**: Google Gemini API (server-side only, never exposed to frontend) + deterministic typo-tolerant cricket FAQ fallback
- **Testing**: Jest 29, Supertest 7, `ws` integration & 50-client concurrent load tests
- **Deployment**: Vercel (Frontend), Render (Backend), Supabase PostgreSQL (Database)

---

## Project Structure
```text
krikbuzz-live/
├── backend/
│   ├── src/
│   │   ├── config/env.js                  # Env validation, CORS, JWT/ADMIN_PASSWORD guards
│   │   ├── db/
│   │   │   ├── index.js                   # pg.Pool (Supabase/prod) + PGlite (local/test)
│   │   │   ├── migrate.js                 # Versioned SQL migration runner
│   │   │   ├── seed.js                    # Secure admin seed & demo match bootstrap
│   │   │   └── migrations/
│   │   │       ├── 001_init.sql                   # Core tables & constraints
│   │   │       ├── 002_prediction_buckets.sql     # Enforces 3 buckets: 0-5, 6-10, 11+
│   │   │       ├── 003_fan_questions_ai_answers.sql # fan_questions & ai_answers tables
│   │   │       └── 004_chat_bot_replies.sql       # Bot metadata & duplicate-prevention index
│   │   ├── middleware/                    # auth.js, validate.js, errorHandler.js
│   │   ├── services/
│   │   │   ├── auth.service.js            # bcrypt + JWT; public signup forced to 'fan'
│   │   │   ├── match.service.js           # Scoreboard serialization & run rates
│   │   │   ├── cricketEngine.js           # Pure cricket rules (runs/wickets/extras/overs/innings)
│   │   │   ├── simulator.service.js       # Singleton loop + advisory lock + FOR UPDATE seq
│   │   │   ├── prediction.service.js      # 0-5 / 6-10 / 11+, over lock, 10/3/0 scoring
│   │   │   ├── moderation.service.js      # Local safety filter + greeting fast-path + Gemini AI
│   │   │   ├── chat.service.js            # 5 msgs / 10s rate limit + WS broadcast + async bot trigger
│   │   │   ├── chatBot.service.js         # Non-blocking Fan Chat assistant (deduped via DB UNIQUE)
│   │   │   ├── cricketKnowledge.service.js # Typo-tolerant cricket FAQ KB & greeting engine
│   │   │   ├── gemini.service.js          # Throttled commentary, caching, backoff & 429 cooldown
│   │   │   └── matchStats.service.js      # Verified PG stats, follow-ups, refusal & FAQ fallback
│   │   ├── ws/wsServer.js                 # 6-step race-free buffered replay + broadcast
│   │   ├── controllers/ & routes/
│   │   └── app.js & server.js
│   ├── tests/                             # 12 Jest suites, 56 tests
│   └── .env.example
├── frontend/
│   ├── src/
│   │   ├── api/client.js                  # Axios + Bearer JWT interceptor
│   │   ├── context/AuthContext.jsx
│   │   ├── hooks/useMatchSocket.js        # Reconnect replay, dedupe & burst-safe chat callback
│   │   ├── components/                    # Layout, ScoreboardCard, BallPill, LiveBadge, etc.
│   │   └── pages/                         # Login, Signup, Dashboard, Commentary, Predictions,
│   │                                      # Leaderboard, Chat, Ask AI, Admin
│   ├── vercel.json
│   └── .env.example
├── docs/API.md                            # Full API & WebSocket contract
├── ARCHITECTURE.md                        # System architecture, ER model & trade-offs
├── render.yaml                            # Render backend blueprint
├── vercel.json                            # Root Vercel SPA rewrite config
└── .env.example                           # Root reference template
```

---

## Feature Status

| Feature | Status | Backing / Source | Notes & Limitations |
| --- | --- | --- | --- |
| Auth & RBAC (`signup`, `login`, `me`) | **Verified** | PostgreSQL + `bcrypt` + JWT | Public signup strictly forces `role = 'fan'`. Admin is seeded only via env config. |
| Live Match Dashboard & Scoreboard | **Verified (Local + Live)** | PostgreSQL + Simulator + WS | Continuous `demo` match (1 ball every 3s). Tracks runs, wickets, wides, no-balls, byes, leg byes, legal balls, overs, CRR, RRR, and innings 1→2 transitions. |
| WebSocket Ordered Replay (`WS /ws`) | **Verified (Local + Load)** | Native `ws` + PostgreSQL | 6-step buffered replay guarantees zero missed/duplicated balls. Tested with 50 concurrent clients (`p95` `18ms`). |
| Predictions & Live Leaderboard | **Verified (Local)** | PostgreSQL transactions | 3 buckets (`0-5`, `6-10`, `11+`), locked on first ball (incl. wide/no-ball), duplicate prevention, auto `10/3/0` scoring at over end. |
| Fan Chat, Rate Limit & Moderation | **Verified (Local + Live History)** | PostgreSQL + WS + Filter | `5 msgs / 10s` (`429`), local safety filter (`422`), burst-safe WS callback, auto-resync on reconnect, 5s guest polling. |
| Fan Chat Assistant (`Aarav · Krikbuzz`) | **Verified (Local + Live History)** | Live DB / Cricket FAQ / Gemini | Replies asynchronously to greetings, live match queries, cricket rules, and banter; skips harmless cheers (`"India will win today!"`). Deduped via partial `UNIQUE` index. |
| Ask the Match — Live Match Stats | **Database-Backed** | PostgreSQL (`db_grounded_fallback` / `gemini_grounded`) | Live scores, CRR, wickets, top scorer, last 5 balls, last over, and follow-ups come strictly from PostgreSQL. |
| Ask the Match — Predictions | **Database-Backed** | PostgreSQL (`db_grounded_prediction_fallback` / `gemini_prediction`) | Explicitly labeled as predictions/estimates, never facts. |
| Ask the Match — Unsupported Facts | **Verified (Local)** | Deterministic refusal (`grounded_refusal`) | Weather, toss winner, ticket prices, crowd size, and personal facts are refused without calling Gemini. |
| Ask the Match — Common Cricket FAQ | **FAQ Fallback** | `cricketKnowledge.service.js` (`cricket_faq_fallback`) | Answers rules, LBW, hat-trick, no-ball, powerplay, Test vs ODI, captain format prompt, famous players, and typos with zero quota cost during HTTP `429` cooldown. |
| Open-Ended AI & Nuanced Moderation | **Gemini Quota-Dependent** | Google Gemini API (`gemini-flash-lite-latest`) | Requires an active `GEMINI_API_KEY` with remaining quota. Free-tier keys cap at 500 requests/day (`HTTP 429`); when exhausted, open-ended non-FAQ questions honestly return `unavailable` (`Gemini Unavailable · Saved`) while scoreboard, live stats, FAQ, and local moderation continue uninterrupted. |
| Admin Console (`/admin`) | **Verified (Local)** | Server RBAC (`role = 'admin'`) | Simulator controls (`start`, `stop`, `step`, `reset`, custom ball injection) and **All Fan Questions** (`?scope=all`). Fans receive `403`. |
| Q&A Persistence & Privacy | **Database-Backed** | `fan_questions` & `ai_answers` | Per-user private conversation history with `parent_question_id` follow-ups preserved across restarts and even when Gemini fails. |

---

## Safe Judge Demo Instructions

No real passwords are committed to this repository. Judges can test the live application safely as follows:

1. **Public read-only view (no login needed):**
   - Open https://krikbuzz-live-eight-gamma.vercel.app/ to watch the live `IND vs AUS` scoreboard (`REST Live Sync`), `/commentary`, `/leaderboard`, and `/chat`.
2. **Fan account walkthrough (recommended for judges):**
   - Go to `/signup` and create a test fan account (e.g., `name`, any unique test email, 8+ char password). Public signup strictly assigns `role: "fan"`.
   - **`/` & `/commentary`**: Confirm `Live WS` connects over `wss://` and deliveries stream every ~3 seconds with increasing `seq`.
   - **`/predictions` & `/leaderboard`**: Select an unlocked upcoming over, pick `0-5`, `6-10`, or `11+`, verify duplicate/started-over rejection (`409`), and watch automatic `10/3/0` scoring when the over completes.
   - **`/chat`**: Send `"Hello everyone!"`, `"What is the current score?"`, `"Who is batting now?"`, and `"India will win today!"` (confirm cheer is not spammed). Try sending abusive text (e.g., `"You idiot moron"`) to see HTTP `422` moderation, or 6 messages within 10 seconds to see HTTP `429` rate limiting.
   - **`/ask`**: Ask live match questions (`"What is the current run rate?"`), cricket FAQ questions (`"What is LBW?"`, `"Who is the Indian team captain?"`), subjective questions (`"Who is the best player in cricket?"`), prediction questions (`"How many sixes might be hit in the next over?"`), and unsupported questions (`"What is the weather in Bengaluru?"`). Refresh the page to confirm PostgreSQL persistence.
3. **Admin account testing (local or privately configured):**
   - Admin accounts cannot be created via public signup.
   - For local testing, set `ADMIN_EMAIL` and a strong `ADMIN_PASSWORD` (12+ chars) in `backend/.env` before running `npm run seed` or `npm start`.
   - For hosted judging, admin credentials are configured solely via Render's private environment variables (`ADMIN_EMAIL` / `ADMIN_PASSWORD`).

---

## AI Usage Log

### Development Usage
- AI coding assistance was used during iterative development to scaffold boilerplate modules, design SQL migrations and constraints, write Jest/Supertest/WebSocket test suites, perform code and security audits, and draft technical documentation.
- All generated code, SQL constraints, scoring math, security guards, and documentation were reviewed and verified against automated tests (`12/12` suites, `56/56` tests) and production builds (`vite build`).

### Runtime AI Usage (Google Gemini API)
1. **Asynchronous Ball Commentary (`gemini.service.js`)**: Runs strictly post-commit after a ball is saved to PostgreSQL and broadcast over WebSocket. Uses `AI_COMMENTARY_MODE=smart` (key moments or every `AI_COMMENTARY_EVERY_N_BALLS=6`, throttled by `AI_COMMENTARY_MIN_INTERVAL_MS=15000`, `retries: 0`) so the 3-second simulator never stalls or burns quota. Uses ball data only.
2. **Ask the Match Q&A (`matchStats.service.js`)**:
   - **Live match & prediction questions**: Verified PostgreSQL aggregates (innings, overs, batters, bowlers, recent balls, extras) are queried first and passed to Gemini as strict grounding JSON.
   - **Unsupported facts**: Weather, toss winner, ticket prices, crowd size, and personal info are refused deterministically without invoking Gemini.
   - **Cricket FAQ Fallback (`cricketKnowledge.service.js`)**: Typo-tolerant knowledge base covering cricket rules, formats, terminology, famous players, and Team India format-specific captaincy prompt. Marked honestly as `source: "cricket_faq_fallback"` (badge: `Cricket FAQ Fallback`) — never disguised as a Gemini answer.
   - **Cooldown & Error Handling**: HTTP `429` activates a cooldown (`AI_COOLDOWN_ON_429_MS=30000`) that short-circuits subsequent `askMatch` requests (serving verified live DB / FAQ / honest `unavailable` responses with zero repeated doomed Gemini calls), skips Gemini chat moderation while keeping the local safety filter active, and pauses background commentary. Invalid keys (`401`), timeouts, and quota errors never expose `GEMINI_API_KEY` or crash the scoreboard.
3. **Fan Chat Moderation (`moderation.service.js`)**: Deterministic local safety filter runs first (always blocks severe abuse/slurs/threats with HTTP `422`), skips Gemini for harmless greetings, and skips Gemini during HTTP `429` cooldown.
4. **Fan Chat Assistant (`chatBot.service.js`)**: Replies asynchronously (`setImmediate`) to greetings, live match stat questions (PostgreSQL), common cricket questions/typos (FAQ KB), and unmatched cricket topics (Gemini when available). Skips harmless cheer statements and deduplicates strictly via a partial `UNIQUE` database index on `reply_to_id`.

---

## Local Setup Instructions

### Prerequisites
- Node.js `>=20.0.0` and `npm`
- Optional: PostgreSQL / Supabase URI (local dev runs embedded PGlite automatically when `USE_PGLITE=true`)

### 1. Environment Configuration (`.env.example`)
Copy the template files and fill in local values — **never commit `.env` files**:
- Root reference: [.env.example](.env.example)
- Backend template: [backend/.env.example](backend/.env.example)
- Frontend template: [frontend/.env.example](frontend/.env.example)

Key backend variables (`backend/.env`):
- `USE_PGLITE=true` (local embedded PostgreSQL) or `false` with `DATABASE_URL` + `DATABASE_SSL=true`
- `JWT_SECRET` (random 32+ chars required in production)
- `ADMIN_EMAIL` and `ADMIN_PASSWORD` (required for admin seeding; no hardcoded fallback exists)
- `GEMINI_API_KEY` (optional backend-only key; scoreboard & fallbacks work without it)
- `GEMINI_MODEL=gemini-flash-lite-latest`
- `CHAT_BOT_ENABLED=true`, `CHAT_BOT_NAME=Aarav · Krikbuzz`

### 2. Backend
```bash
cd backend
cp .env.example .env
npm install
npm run migrate
npm run seed
npm start
```
Starts on `http://localhost:5000`, exposes `WS /ws`, runs migrations `001`–`004` idempotently on boot, and starts the live `demo` match simulator (1 delivery every 3 seconds).

> **Windows + OneDrive tip:** If local PGlite WAL files experience sync locking inside OneDrive, set `PGLITE_DATA_DIR` in your local environment to a folder outside OneDrive (e.g., `%TEMP%\krikbuzz-pglite-dev`). Production uses Supabase PostgreSQL (`USE_PGLITE=false`).

### 3. Frontend
```bash
cd frontend
cp .env.example .env
npm install
npm run dev
```
Open `http://localhost:5173`. Ensure `frontend/.env` uses `VITE_API_BASE_URL` and `VITE_WS_BASE_URL` (no secrets!).

---

## Automated Testing & Production Build

### Backend Tests (Latest Verified Run)
```bash
cd backend
npm test
```
*(On Windows PowerShell where script execution policy blocks `npm.ps1`, use `npm.cmd test`.)*

- **Latest verified result:** **12/12 test suites passed, 56/56 tests passed** (`39.4s`)
- **50-client WebSocket load test** (`phase5_load_contract.test.js`): `300` deliveries measured, `minMs: 9`, `p50Ms: 13`, `p95Ms: 18`, `maxMs: 19`, zero missed or duplicated balls.
- Suites cover: health, auth/RBAC, DB migrations & restart persistence, matches, cricket scoring math & simulator, WebSocket ordered replay & race safety, predictions locking/scoring & leaderboard, chat rate limit (`5/10s`) & moderation (`422`), Gemini commentary/grounding/refusal/rate-limit cooldown, FAQ fallback under HTTP `429`, 14-question competition audit, and 10-client simultaneous Fan Chat with assistant deduplication.

### Frontend Production Build
```bash
cd frontend
npm run build
```
*(PowerShell: `npm.cmd run build`)* — latest verified run exited `0` (`dist/assets/index-BovSH5Lm.js`, `334.41 kB`, gzip `103.19 kB`).

---

## Production Deployment Guide (Supabase + Render + Vercel)

1. **Supabase PostgreSQL**: Create a project, copy the **Session Pooler** or **Direct Connection** URI on **port `5432`** (not Transaction Pooler `6543`, so `pg_try_advisory_lock` works cleanly), and keep `DATABASE_SSL=true`.
2. **Render Backend** ([render.yaml](render.yaml)):
   - Root Directory: `backend` · Build Command: `npm install` · Start Command: `npm start` · Health Check: `/api/health` · Instances: `1` (single always-on process for the simulator + WS rooms).
   - Required env vars: `NODE_ENV=production`, `USE_PGLITE=false`, `DATABASE_URL`, `DATABASE_SSL=true`, `JWT_SECRET` (32+ random chars), `JWT_EXPIRES_IN=7d`, `CORS_ORIGIN=https://<your-vercel-app>.vercel.app`, `ADMIN_NAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` (12+ unique chars), `DEMO_MATCH_OVERS=5`, `SIMULATOR_INTERVAL_MS=3000`, `GEMINI_API_KEY` (backend only), `GEMINI_MODEL=gemini-flash-lite-latest`, `CHAT_BOT_ENABLED=true`, `CHAT_BOT_NAME=Aarav · Krikbuzz`.
   - On boot, migrations `001_init.sql`, `002_prediction_buckets.sql`, `003_fan_questions_ai_answers.sql`, and `004_chat_bot_replies.sql` run automatically and idempotently.
3. **Vercel Frontend** ([vercel.json](vercel.json) / [frontend/vercel.json](frontend/vercel.json)):
   - Set **only non-secret** env vars: `VITE_API_BASE_URL=https://<your-render-backend>.onrender.com` and `VITE_WS_BASE_URL=wss://<your-render-backend>.onrender.com`.
4. **Post-deploy verification**: Confirm `GET /api/health` returns `{"status":"ok"}`, verify Render dashboard shows the latest commit as Live, and smoke test `/signup`, `/`, `/predictions`, `/chat`, and `/ask`.

---

## Security Notes
- Public signup strictly forces `role = 'fan'`; admin accounts are created only via protected seed env vars.
- `GEMINI_API_KEY`, `JWT_SECRET`, `ADMIN_PASSWORD`, and `DATABASE_URL` stay strictly on the backend and are never bundled into `frontend/dist`.
- Production startup refuses weak/missing `JWT_SECRET` and weak/default `ADMIN_PASSWORD`.
- All SQL queries are parameterized; schema enforces `UNIQUE`, `CHECK`, and `FOREIGN KEY` constraints.
- Secret scan across the full Git history (3 commits) and built frontend JS bundle found **0 real secrets** (only documented placeholders and synthetic unit-test literals).
