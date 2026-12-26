# Krikbuzz Live — System Architecture

This document describes the actual implemented architecture of **Krikbuzz Live**, matching the codebase in `backend/`, `frontend/`, and `backend/src/db/migrations/`.

---

## 1. System Architecture Diagram

```mermaid
flowchart LR
  subgraph Client["Frontend (Vercel — React + Vite SPA)"]
    UI["9 Pages (Dashboard, Commentary, Predictions, Leaderboard, Chat, Ask AI, Login, Signup, Admin)"]
    Axios["Axios API Client (Bearer JWT)"]
    WSC["Native WebSocket Client (useMatchSocket)"]
    UI --> Axios
    UI --> WSC
  end

  subgraph Backend["Backend (Render — Node.js + Express + ws)"]
    API["Express REST API (/api/*)"]
    Auth["Auth & RBAC Middleware (JWT + bcrypt)"]
    WS["WebSocket Server (/ws buffered replay)"]
    Sim["Singleton Match Simulator (3s loop)"]
    Engine["Pure Cricket Engine (rules & transitions)"]
    Pred["Prediction & Leaderboard Service"]
    Chat["Chat Service (5/10s limit + moderation)"]
    Bot["Fan Chat Assistant (Aarav · Krikbuzz)"]
    Stats["MatchStats & Ask Service"]
    FAQ["Cricket FAQ Knowledge Base (typo-tolerant)"]
    GeminiSvc["Gemini Service (cache, backoff, 429 cooldown)"]

    API --> Auth
    API --> Pred
    API --> Chat
    API --> Stats
    API --> Sim
    Sim --> Engine
    Sim -- "post-commit event" --> WS
    Sim -- "async commentary hook" --> GeminiSvc
    Chat -- "broadcast fan msg" --> WS
    Chat -- "setImmediate" --> Bot
    Bot --> Stats
    Bot --> FAQ
    Bot --> GeminiSvc
    Bot -- "broadcast bot reply" --> WS
    Stats --> FAQ
    Stats --> GeminiSvc
  end

  subgraph Data["Database (Supabase PostgreSQL / local PGlite)"]
    PG[("PostgreSQL (migrations 001–004)")]
  end

  subgraph External["External AI Provider"]
    Gemini["Google Gemini API (gemini-flash-lite-latest)"]
  end

  Axios -- "HTTPS + Bearer JWT" --> API
  WSC -- "WSS /ws?matchId&since&token" --> WS
  Auth --> PG
  Sim -- "TX + FOR UPDATE + advisory lock" --> PG
  Pred -- "TX over-end scoring" --> PG
  Chat --> PG
  Bot --> PG
  Stats --> PG
  GeminiSvc -- "HTTPS REST (backend-only key)" --> Gemini
```

### Component Relationships
- **Frontend → Backend**: REST requests use Axios (`VITE_API_BASE_URL`) with `Authorization: Bearer <JWT>`. Live delivery, commentary, prediction settlement, and chat broadcasts arrive over native `WebSocket` (`VITE_WS_BASE_URL`).
- **Backend → PostgreSQL**: Production uses `pg.Pool` connected to Supabase PostgreSQL (`USE_PGLITE=false`, SSL enabled, port `5432`). Local dev and Jest tests use embedded `@electric-sql/pglite` (`memory://` in Jest).
- **Backend → Google Gemini**: Only `backend/src/services/gemini.service.js` holds or sends `GEMINI_API_KEY`. The frontend never touches any AI provider key.

---

## 2. Database Data Model

All tables are created and evolved through safe, additive SQL migrations in `backend/src/db/migrations/`:
1. `001_init.sql` — `users`, `matches`, `innings`, `balls`, `predictions`, `chat_messages` + core indexes/constraints.
2. `002_prediction_buckets.sql` — updates `predictions` checks to the exact 3 buckets (`0-5`, `6-10`, `11+`).
3. `003_fan_questions_ai_answers.sql` — adds `fan_questions` and `ai_answers` for persistent, per-user AI Q&A history.
4. `004_chat_bot_replies.sql` — adds `sender_type`, `reply_to_id`, `answer_source`, and a partial `UNIQUE` index preventing duplicate bot replies.

```mermaid
erDiagram
  users ||--o{ predictions : submits
  users ||--o{ chat_messages : sends
  users ||--o{ fan_questions : asks
  users ||--o{ ai_answers : owns
  matches ||--|{ innings : contains
  matches ||--o{ balls : records
  matches ||--o{ predictions : tracks
  matches ||--o{ chat_messages : hosts
  matches ||--o{ fan_questions : scopes
  innings ||--o{ balls : groups
  fan_questions ||--o| ai_answers : answered_by
  fan_questions ||--o{ fan_questions : follow_up_of
  chat_messages ||--o| chat_messages : bot_reply_to

  users {
    uuid id PK
    varchar name
    varchar email UK
    text password_hash
    varchar role "fan | admin"
  }
  matches {
    varchar id PK "e.g. demo"
    varchar status "upcoming | live | innings_break | completed"
    int current_innings_no "1 | 2"
    int next_seq ">= 1"
    int overs_per_innings
    boolean is_demo
    boolean simulator_running
  }
  innings {
    uuid id PK
    varchar match_id FK
    int innings_no "1 | 2"
    varchar batting_team
    int runs
    int wickets
    int legal_balls
    int extras
    int target
  }
  balls {
    uuid id PK
    varchar match_id FK
    int innings_no FK
    int seq "UNIQUE per match"
    int over_no
    int ball_in_over "1..6"
    boolean is_legal
    varchar event_type "run | wicket | wide | no_ball | bye | leg_bye"
    int total_runs
    text ai_commentary
    varchar ai_status "pending | generated | unavailable"
  }
  predictions {
    uuid id PK
    uuid user_id FK
    varchar match_id FK
    int innings_no
    int over_no
    varchar bucket_label "0-5 | 6-10 | 11+"
    int points_awarded "0 | 3 | 10"
    varchar status "pending | scored"
  }
  chat_messages {
    uuid id PK
    varchar match_id FK
    uuid user_id FK
    text message "1..500 chars"
    varchar moderation_status "approved | blocked"
    varchar sender_type "fan | bot"
    uuid reply_to_id FK "UNIQUE where bot"
    varchar answer_source
  }
  fan_questions {
    uuid id PK
    varchar match_id FK
    uuid user_id FK
    uuid parent_question_id FK
    text question_text
    varchar question_type "live_match | prediction | general | unsupported"
    int snapshot_seq
  }
  ai_answers {
    uuid id PK
    uuid question_id FK "UNIQUE"
    text answer_text
    varchar status "generated | fallback | unavailable | refused"
    varchar source
    boolean is_prediction
    boolean refused
    jsonb cited_stats
  }
```

### Critical Integrity Constraints
- `uq_balls_match_seq` (`UNIQUE (match_id, seq)`): guarantees monotonic, duplicate-free sequence numbers.
- `uq_innings_match_no` (`UNIQUE (match_id, innings_no)`): prevents duplicate innings records.
- `uq_predictions_user_over` (`UNIQUE (user_id, match_id, innings_no, over_no)`): enforces one prediction per user per innings and over.
- `uq_chat_bot_reply_to` (`UNIQUE (reply_to_id) WHERE reply_to_id IS NOT NULL AND sender_type = 'bot'`): guarantees at most one assistant reply per fan message.
- `fk_balls_innings`: ensures every delivery references a valid `(match_id, innings_no)`.
- `ai_answers.question_id UNIQUE`: one persisted answer record per saved question (even when Gemini fails and status is `unavailable`).

---

## 3. Main API & WebSocket Replay Flow

The WebSocket server (`backend/src/ws/wsServer.js`) implements a 6-step race-free buffered replay protocol so reconnecting clients never miss or duplicate a ball:

```mermaid
sequenceDiagram
  participant Client as Browser (useMatchSocket)
  participant WS as wsServer (/ws)
  participant Sim as Simulator Events
  participant DB as PostgreSQL

  Client->>WS: Upgrade /ws?matchId=demo&since=S&token=JWT
  WS->>DB: 1. Verify JWT & resolve user + match
  WS-->>Client: 2. replay_start (buffer live events in memory)
  WS->>DB: 3. SELECT * FROM balls WHERE seq > S ORDER BY seq ASC
  Sim-->>WS: (Any concurrent ball arrives -> pushed to client buffer)
  WS-->>Client: 4. Send missed balls (ascending seq)
  WS-->>Client: 5. Flush buffered balls (seq > lastSentSeq only) + other events
  WS-->>Client: 6. replay_complete (switch client.state = 'live')
  Sim-->>WS: Future committed balls
  WS-->>Client: Live broadcast (strictly seq > lastSentSeq)
```

On the frontend (`frontend/src/hooks/useMatchSocket.js`):
- Tracks `lastSeqRef` and reconnects with exponential backoff (`1s` to `10s`) preserving `since=lastSeqRef.current`.
- Uses a ref-backed `onChatMessage` callback so rapid bursts of chat messages (or fan message + instant bot reply) are never dropped by React state batching.
- `ChatPage.jsx` automatically re-fetches and ID-merges `GET /api/matches/demo/chat?limit=100` whenever `replayInfo` updates after a reconnect, and polls every 5s strictly for unauthenticated guests.

---

## 4. Match Simulator Flow

```mermaid
flowchart TD
  Boot["Server Boot (server.js)"] --> Lock["Try pg_try_advisory_lock('krikbuzz_sim_demo')"]
  Lock -- "Already held" --> Skip["Standby (no duplicate simulator)"]
  Lock -- "Acquired" --> Timer["setInterval(SIMULATOR_INTERVAL_MS = 3000)"]
  Timer --> Tx["BEGIN Transaction"]
  Tx --> RowLock["SELECT match & innings FOR UPDATE"]
  RowLock --> Check{"Match completed?"}
  Check -- "Yes (is_demo)" --> Cycle["Hold 3 ticks, then resetMatch('demo')"]
  Check -- "No" --> Apply["cricketEngine.applyDelivery()"]
  Apply --> Persist["INSERT ball (next_seq), UPDATE innings & match"]
  Persist --> OverEnd{"6th legal ball?"}
  OverEnd -- "Yes" --> Score["scoreCompletedOver() inside SAME TX (10/3/0 pts)"]
  OverEnd -- "No" --> Commit["COMMIT"]
  Score --> Commit
  Commit --> Emit["Broadcast type='ball' (+ predictions_scored) over WS"]
  Emit --> AsyncAI["Async post-commit Gemini commentary (non-blocking)"]
```

Cricket rules accuracy (`backend/src/services/cricketEngine.js`):
- Wides and no-balls add extra runs (plus bat runs on no-balls) and **do not** increment `legal_balls`.
- Byes, leg byes, runs, and wickets count as legal deliveries and advance the over (`6` legal balls per over).
- Strike rotates on odd running runs and at over completion; innings 1 transitions automatically to innings 2 with `target = inn1.runs + 1`.

---

## 5. AI Question-Answering Flow (Cooldown & FAQ Fallback)

```mermaid
flowchart TD
  Q["POST /api/matches/:id/ask (JWT required)"] --> Load["Load verified PG stats + user's last 6 turns"]
  Load --> Classify["classifyQuestion()"]
  Classify --> SaveQ["INSERT INTO fan_questions FIRST (always preserved)"]
  SaveQ --> Type{"Question Type?"}

  Type -- "unsupported (weather/toss/tickets)" --> Refuse["Return grounded_refusal (0 Gemini calls)"]
  Type -- "live_match / prediction / general" --> Cooldown{"In HTTP 429 cooldown?"}

  Cooldown -- "Yes" --> FB["Serve answerFallback() immediately (0 Gemini calls)"]
  Cooldown -- "No" --> CallG["Call Gemini (HIGH priority, TTL cache, in-flight dedupe)"]

  CallG -- "HTTP 200 valid JSON" --> Gen["Source: gemini_grounded / gemini_prediction / gemini_general"]
  CallG -- "HTTP 429" --> SetCD["Activate commentaryCooldownUntil (30s)"] --> FB
  CallG -- "401 / 503 / timeout" --> FB

  FB --> MatchFAQ{"General & FAQ match?"}
  MatchFAQ -- "Yes" --> FaqOut["Source: cricket_faq_fallback (honest badge)"]
  MatchFAQ -- "No, live/prediction" --> DbOut["Source: db_grounded_fallback / db_grounded_prediction_fallback"]
  MatchFAQ -- "No, open-ended general" --> Unavail["Status: unavailable (honest message, saved)"]

  Refuse --> SaveA["INSERT INTO ai_answers"]
  Gen --> SaveA
  FaqOut --> SaveA
  DbOut --> SaveA
  Unavail --> SaveA
```

Key protections in `gemini.service.js`:
- **Smart commentary throttling**: `AI_COMMENTARY_MODE=smart` (only key moments or every 6th ball, minimum 15s interval, `retries: 0`).
- **Priority preemption**: Background commentary yields while any high-priority user `Ask` request is active.
- **Caching & deduplication**: Reusable general answers cached for 1h, seq-scoped match answers cached for 60s, moderation cached for 10m; concurrent identical prompts share one network request.
- **Secret redaction**: API keys are stripped from error messages before logging or returning.

---

## 6. Fan Chat Assistant Flow

```mermaid
flowchart TD
  Msg["POST /api/matches/:id/chat (JWT required)"] --> RL["Sliding Window Rate Limit (5 msgs / 10s -> 429)"]
  RL --> Local["Deterministic Local Safety Filter"]
  Local -- "Blocked" --> Block422["Store 'blocked', return HTTP 422"]
  Local -- "Allowed" --> Greet{"Greeting?"}
  Greet -- "Yes" --> SaveFan["Skip Gemini moderation -> Save 'approved'"]
  Greet -- "No" --> Cool{"429 cooldown?"}
  Cool -- "Yes" --> SaveFan
  Cool -- "No" --> ModG["Gemini AI Moderation (cached 10m)"]
  ModG -- "Blocked" --> Block422
  ModG -- "Allowed / unavailable" --> SaveFan

  SaveFan --> BcastFan["Broadcast fan message over WS IMMEDIATELY"]
  BcastFan --> AsyncBot["setImmediate -> chatBot.maybeReplyToFanMessage()"]
  AsyncBot --> Intent{"Greeting / cricket question / banter?"}
  Intent -- "No (e.g. 'India will win today!')" --> Stop["Skip (no cheer spam)"]
  Intent -- "Yes" --> Resolve["1. Live DB stats -> 2. Typo-tolerant FAQ -> 3. Gemini"]
  Resolve --> Dedupe["INSERT with UNIQUE(reply_to_id WHERE bot) ON CONFLICT DO NOTHING"]
  Dedupe --> BcastBot["Broadcast bot reply (senderType='bot', answerSource=...)"]
```

The bot posts under an internal non-login user row (`bot@krikbuzz.internal`, random bcrypt hash, display name `Aarav · Krikbuzz` configurable via `CHAT_BOT_NAME`).

---

## 7. Technology Choices & Reasons

| Choice | Why Selected |
| --- | --- |
| **Native `ws` (instead of Socket.IO)** | Lightweight, matches the exact `WS /ws?matchId=:id&since=:seq` contract, and allows full control over the buffered replay handshake without extra protocol overhead. |
| **PostgreSQL (`pg` + Supabase) with `PGlite` in dev/test** | Real PostgreSQL SQL, `FOR UPDATE` row locks, transactions, advisory locks, partial `UNIQUE` indexes, and `CHECK` constraints locally and in Jest without requiring a separate Docker database. |
| **React 18 + Vite + Tailwind CSS** | Fast SPA builds (`~8–11s`), mobile-first dark-navy/green dashboard styling, and simple static deployment on Vercel. |
| **Google Gemini API (`gemini-flash-lite-latest`)** | Fast low-latency JSON-mode responses for commentary, grounded Q&A, and nuanced chat moderation, kept strictly server-side. |
| **Zod + Express + Helmet** | Strict request body validation, clean error formatting (`400` with field details), and secure HTTP headers. |
| **Deterministic Cricket FAQ KB** | Protects live judging against provider-side `HTTP 429` daily quotas and handles common cricket rules/typos instantaneously with honest `cricket_faq_fallback` labeling. |

---

## 8. Important Trade-Offs & Limitations

1. **Single Render instance recommended**: WebSocket rooms, rate-limit windows (`chat.service.js`), and Gemini cache/cooldown state (`gemini.service.js`) live in process memory. A PostgreSQL advisory lock prevents duplicate simulators across instances, but horizontal scaling across multiple backend nodes would require Redis for shared pub/sub rooms, distributed rate limits, and shared AI cooldown state.
2. **Supabase Session Pooler / Direct URI (`port 5432`) required**: Transaction Pooler (`port 6543`) does not persist session-level `pg_try_advisory_lock`.
3. **In-memory Gemini cooldown resets on restart**: After a process restart, the first call against an exhausted key receives one `429` before re-entering cooldown.
4. **Google Gemini free-tier quota**: The free tier caps daily requests (`HTTP 429`, 500 RPD on `gemini-3.5-flash-lite`). Open-ended non-FAQ questions honestly return `unavailable` when quota is exhausted; switching to a paid/fresh key restores full open-ended AI responses without code changes.
5. **Render free/starter sleep vs always-live demo**: On free tiers that spin down after inactivity, the continuous 3s simulator pauses while asleep. Use an always-on instance (`plan: starter` in `render.yaml`) for uninterrupted judging.
6. **Public `GET /api/health` intentionally minimal**: Returns strictly `{"status":"ok"}` per contract, so active deployment SHA must be checked in the Render dashboard.
7. **Single-wide fallback wording**: Deterministic extras fallback prints `"1 wides"` (plural) to maintain compatibility with an existing Jest assertion in `backend/tests/ai_gemini.test.js`.
