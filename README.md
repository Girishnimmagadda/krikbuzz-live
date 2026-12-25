# Krikbuzz Live — Full-Stack Real-Time Cricket Match Centre

Mobile-first, real-time cricket match centre featuring live ball-by-ball streaming over native WebSockets with guaranteed ordered reconnect replay, 3-bucket over predictions with transactional scoring and live leaderboard, rate-limited AI-moderated fan chat, and Google Gemini AI commentary & PostgreSQL-grounded match Q&A.

## Tech Stack
- **Frontend**: React 18, Vite, Tailwind CSS, React Router, Axios, Native WebSocket API, Lucide React
- **Backend**: Node.js (22+), Express.js, `ws`, PostgreSQL (`pg` / embedded PGlite for local dev & tests), JWT, `bcrypt`, `zod`, Helmet, CORS
- **AI**: Google Gemini API (server-side only — never exposed to frontend)
- **Testing**: Jest, Supertest, `ws` integration & 50-client load tests
- **Deployment**: Vercel (Frontend), Render (Backend), Supabase PostgreSQL (Database)

## Architecture & Project Structure
```text
krikbuzz-live/
├── backend/
│   ├── src/
│   │   ├── config/env.js             # Environment validation & secrets guard
│   │   ├── db/
│   │   │   ├── index.js              # pg.Pool (prod/Supabase) + PGlite (local/test)
│   │   │   ├── migrate.js            # Versioned SQL migration runner
│   │   │   ├── seed.js               # Secure admin seed & demo match bootstrap
│   │   │   └── migrations/           # 001_init.sql, 002_prediction_buckets.sql
│   │   ├── middleware/               # auth.js, validate.js, errorHandler.js
│   │   ├── services/
│   │   │   ├── auth.service.js       # bcrypt + JWT; public signup forced to 'fan'
│   │   │   ├── match.service.js      # Scoreboard serialization & run rates
│   │   │   ├── cricketEngine.js      # Pure cricket rules (runs/wickets/extras/overs/innings)
│   │   │   ├── simulator.service.js  # Singleton loop + advisory lock + FOR UPDATE seq
│   │   │   ├── prediction.service.js # 0-5 / 6-10 / 11+, over lock, 10/3/0 scoring
│   │   │   ├── moderation.service.js # Local safety filter + Gemini AI moderation
│   │   │   ├── chat.service.js       # 5 msgs / 10s rate limit + WS broadcast
│   │   │   ├── gemini.service.js     # Async post-commit commentary & grounded Gemini calls
│   │   │   └── matchStats.service.js # Verified PG stats + unsupported refusal + fallback
│   │   ├── ws/wsServer.js            # 6-step race-free buffered replay + broadcast
│   │   ├── controllers/ & routes/
│   │   ├── app.js & server.js
│   └── tests/                        # 7 Jest suites (unit, integration, WS, 50-client load)
├── frontend/
│   ├── src/
│   │   ├── api/client.js             # Axios + Bearer JWT interceptor
│   │   ├── context/AuthContext.jsx
│   │   ├── hooks/useMatchSocket.js   # Reconnect replay + client dedupe
│   │   ├── components/               # Layout, ScoreboardCard, BallPill, LiveBadge, etc.
│   │   └── pages/                    # Login, Signup, Dashboard, Commentary, Predictions,
│   │                                 # Leaderboard, Chat, Ask AI, Admin
│   └── vercel.json
├── docs/API.md                       # Complete API & WebSocket contract
├── render.yaml                       # Render backend blueprint
├── vercel.json                       # Vercel root SPA rewrite config
└── .env.example
```

## Quick Start (Local Development)

### 1. Backend
```bash
cd backend
cp .env.example .env
npm install
npm run migrate
npm run seed
npm start
```
The backend starts on `http://localhost:5000`, exposes `WS /ws`, and automatically starts the always-live `demo` match simulator (1 delivery every 3 seconds).

> **Local PostgreSQL note**: When `USE_PGLITE=true` and `DATABASE_URL` is blank, the backend runs real embedded PostgreSQL (`@electric-sql/pglite`) persisting data in `backend/data/pglite`. For an external PostgreSQL server (local or Supabase), set `USE_PGLITE=false`, `DATABASE_URL`, and `DATABASE_SSL=true` (for Supabase).

> **Default local seed credentials** (configured in `backend/.env` — change immediately for production):
> - Email: value of `ADMIN_EMAIL` in `backend/.env`
> - Password: value of `ADMIN_PASSWORD` in `backend/.env` (required — no hardcoded default exists)

### 2. Frontend
```bash
cd frontend
cp .env.example .env
npm install
npm run dev
```
Open `http://localhost:5173`.

## Running Automated Tests
```bash
cd backend
npm test
```
Runs all 7 Jest suites covering health, auth/RBAC, DB constraints, cricket scoring math, over/innings transitions, WebSocket replay & overlap race safety, 50 concurrent WebSocket clients + latency measurement, 3-bucket prediction locking/scoring, live leaderboard, chat rate limit (5/10s), HTTP 422 moderation, Gemini async commentary, grounded Q&A, refusal, and Gemini outage fallback.

## Frontend Production Build
```bash
cd frontend
npm run build
```

## Simple Production Deployment Guide (Supabase + Render + Vercel)

Follow these 4 steps in order. Never commit `.env` files or paste API keys into frontend env vars.

### Step 1: Create Database on Supabase PostgreSQL
1. Go to Supabase → create a new project.
2. Open **Project Settings → Database → Connection string → URI**.
3. Copy the **Session Pooler** or **Direct Connection** URI (`port 5432`, NOT Transaction Pooler `6543`, so `pg_try_advisory_lock` works cleanly).
4. Keep SSL enabled (`DATABASE_SSL=true`). Auto-detection also turns SSL on for `supabase.co`/`supabase.com` hosts.

### Step 2: Deploy Backend on Render (Persistent WebSocket + Continuous Simulator)
1. Push this repo to GitHub.
2. In Render, click **New → Blueprint** and select the repo (reads [render.yaml](render.yaml)), or create a **Web Service**:
   - **Root Directory**: `backend`
   - **Build Command**: `npm install`
   - **Start Command**: `npm start`
   - **Health Check Path**: `/api/health`
   - **Instances**: `1` (recommended so the continuous `demo` simulator + WebSocket room stay in one always-on process; `plan: starter` prevents idle spin-down).
3. Add these **Backend Environment Variables** in Render:
   - `NODE_ENV=production`
   - `USE_PGLITE=false`
   - `DATABASE_URL=<your-supabase-port-5432-uri>`
   - `DATABASE_SSL=true`
   - `JWT_SECRET=<random-32+-char-secret>` (generate with `node -e "console.log(require('crypto').randomBytes(32).toString('base64url'))"`)
   - `JWT_EXPIRES_IN=7d`
   - `CORS_ORIGIN=https://<your-frontend>.vercel.app` (no wildcard `*`)
   - `ADMIN_NAME=Krikbuzz Admin`
   - `ADMIN_EMAIL=<your-admin-email>`
   - `ADMIN_PASSWORD=<strong-12+-char-unique-password>` (must NOT match example defaults)
   - `DEMO_MATCH_OVERS=5`
   - `SIMULATOR_INTERVAL_MS=3000`
   - `GEMINI_API_KEY=<your-google-gemini-api-key>` (**backend only**)
   - `GEMINI_MODEL=gemini-flash-lite-latest`
4. On boot, the backend automatically applies migrations `001_init.sql`, `002_prediction_buckets.sql`, and `003_fan_questions_ai_answers.sql`, seeds the admin user and `demo` match idempotently, and starts the continuous simulator.
5. Verify: `https://<your-render-backend>.onrender.com/api/health` returns `{"status":"ok"}`.

### Step 3: Deploy Frontend on Vercel
1. Go to Vercel → **Add New Project** → import this repo.
   - Uses root [vercel.json](vercel.json) (or set Root Directory to `frontend`, which uses `frontend/vercel.json`).
2. Add these **Frontend Environment Variables** in Vercel (**NO secrets!**):
   - `VITE_API_BASE_URL=https://<your-render-backend>.onrender.com`
   - `VITE_WS_BASE_URL=wss://<your-render-backend>.onrender.com`
3. Deploy. Copy your live `https://<your-frontend>.vercel.app` URL and ensure it matches `CORS_ORIGIN` on Render.

### Step 4: Post-Deployment Smoke Test Checklist
- [ ] `GET https://<backend>/api/health` → `{"status":"ok"}`
- [ ] Sign up a new fan account on Vercel → role is `fan`
- [ ] Open `/` and `/commentary` → confirm `WS Live` connects over `wss://` and deliveries stream every 3s
- [ ] Refresh `/predictions`, `/leaderboard`, `/chat`, `/ask`, and `/admin` → confirm zero 404s (SPA rewrite active)
- [ ] Test prediction lock, leaderboard update, fan chat moderation (`422`) & rate limit (`429`)
- [ ] Ask a general question, live-match question, and prediction question → verify persistence across backend restart
- [ ] Log in as admin → confirm `/admin` shows simulator controls and **All Fan Questions** (`?scope=all`) while a fan receives `403`

## API Contract Reference
See [docs/API.md](docs/API.md) for full request/response schemas and WebSocket handshake details.

## Security Notes
- Public signup strictly forces `role = 'fan'`; admin accounts are created only via protected seed config.
- `GEMINI_API_KEY` and `JWT_SECRET` live strictly on the backend and are never bundled into `frontend/dist`.
- Production startup refuses weak/missing `JWT_SECRET`.
- All SQL queries are parameterized; schema enforces `UNIQUE`, `CHECK`, and `FOREIGN KEY` constraints.
- If Gemini is unavailable or unconfigured, the scoreboard, simulator, WebSockets, predictions, and chat continue working uninterrupted.
