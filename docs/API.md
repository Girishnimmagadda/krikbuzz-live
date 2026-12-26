# Krikbuzz Live — API & WebSocket Contract Documentation

Base URL (local): `http://localhost:5000`
Base URL (production): `https://krikbuzz-live-backend-mz0d.onrender.com`
WebSocket URL (local): `ws://localhost:5000/ws?matchId=:id&since=:seq&token=<JWT>`
WebSocket URL (production): `wss://krikbuzz-live-backend-mz0d.onrender.com/ws?matchId=:id&since=:seq&token=<JWT>`

Authentication uses Bearer JWT tokens in the `Authorization: Bearer <token>` header (or `?token=<jwt>` on WebSocket upgrades, since browsers cannot send custom headers on the native `WebSocket` constructor).

---

## 1. Health

### `GET /api/health`
Public health check.

**Response `200 OK`**
```json
{ "status": "ok" }
```

---

## 2. Authentication & Roles

### `POST /api/auth/signup`
Public registration. Always assigns `role: "fan"` (ignores any role sent in request body).

**Body**
```json
{ "name": "Rohan Deshmukh", "email": "fan@example.com", "password": "Password123!" }
```
**Responses**
- `201 Created`: `{ "token": "<jwt>", "user": { "id", "name", "email", "role": "fan", "createdAt" } }`
- `400 Bad Request`: validation errors (`details[]`)
- `409 Conflict`: duplicate email (case-insensitive)

### `POST /api/auth/login`
**Body**
```json
{ "email": "fan@example.com", "password": "Password123!" }
```
**Responses**
- `200 OK`: `{ "token": "<jwt>", "user": { "id", "name", "email", "role", "createdAt" } }`
- `401 Unauthorized`: invalid credentials

### `GET /api/auth/me` *(Supporting endpoint)*
Requires Bearer JWT. Returns `200 OK` `{ "user": { "id", "name", "email", "role", "createdAt" } }`.

---

## 3. Matches & Deliveries

### `GET /api/matches`
Public. Returns `{ "matches": [ ... ] }` with live innings snapshots (`runs`, `wickets`, `legalBalls`, `overs`, `runRate`, `requiredRunRate`, `runsNeeded`, `ballsRemaining`, `target`, `extras`, `wides`, `noBalls`, `byes`, `legByes`, `fours`, `sixes`, `striker`, `nonStriker`, `bowler`, `latestSeq`).

### `GET /api/matches/:id` *(Supporting endpoint)*
Public. Returns `{ "match": { ... } }` or `404`.

### `GET /api/matches/:id/balls?since=:seq`
Returns persisted deliveries with `seq > since` in ascending `seq` order.

**Response `200 OK`**
```json
{
  "matchId": "demo",
  "since": 0,
  "latestSeq": 12,
  "count": 12,
  "balls": [
    {
      "id": "...",
      "matchId": "demo",
      "inningsNo": 1,
      "seq": 1,
      "overNo": 1,
      "ballInOver": 1,
      "isLegal": true,
      "eventType": "run",
      "runsOffBat": 4,
      "extraRuns": 0,
      "totalRuns": 4,
      "isWicket": false,
      "wicketType": null,
      "batter": "V. Kohli",
      "bowler": "P. Cummins",
      "description": "...",
      "aiCommentary": null,
      "aiStatus": "unavailable",
      "teamRunsAfter": 4,
      "wicketsAfter": 0,
      "oversAfter": "0.1",
      "createdAt": "..."
    }
  ]
}
```
- `400 Bad Request` if `since` is negative or non-integer.

---

## 4. WebSocket Real-Time Stream

### `WS /ws?matchId=:id&since=:seq&token=<JWT>`
Auth required (`Authorization: Bearer <token>` or `?token=<jwt>`). Rejects invalid/missing tokens with HTTP `401` on upgrade.

**Ordered Replay Handshake (Race-Free & Duplicate-Free)**
1. Authenticate user on HTTP upgrade.
2. Subscribe client to live room with `state = 'replaying'` and an in-memory buffer.
3. Query PostgreSQL for all balls with `seq > since` (`ORDER BY seq ASC`).
4. Send `replay_start`, then replay every missed ball (`type: "ball"`, integer `seq`).
5. Drain buffered live events in ascending `seq` order, dropping any `seq <= lastSentSeq`.
6. Emit `replay_complete` and switch to live broadcasting (`seq > lastSentSeq` enforced).

**Event Types**
- `replay_start`: `{ type, matchId, since, match }`
- `ball`: `{ type: "ball", seq, matchId, ball, match, replayed? }`
- `replay_complete`: `{ type, matchId, since, replayedCount, flushedCount, lastSeq, match }`
- `commentary`: `{ type: "commentary", matchId, ballId, seq, aiCommentary, aiStatus }`
- `chat`: `{ type: "chat", matchId, message }` *(includes `senderType`, `replyToId`, `answerSource`)*
- `predictions_scored`: `{ type: "predictions_scored", matchId, inningsNo, overNo, settledCount }`
- `match_reset`: `{ type: "match_reset", matchId, seq: 0, match }`

---

## 5. Predictions & Leaderboard

### `POST /api/matches/:id/predictions` *(Auth required)*
Submits a run prediction for an upcoming over. **Three buckets**: `"0-5"`, `"6-10"`, `"11+"`.

**Body**
```json
{ "inningsNo": 1, "overNo": 2, "bucket": "6-10" }
```
*(Accepts either `bucket` or `bucketLabel`.)*

**Scoring** (auto-settled transactionally on 6th legal ball of the over):
- Exact bucket: **10 points**
- Adjacent bucket (`|diff| === 1`): **3 points**
- Otherwise: **0 points**

**Errors**
- `400`: invalid bucket or over number
- `409`: over has already started (even after wide/no-ball) or duplicate prediction exists

### `GET /api/matches/:id/predictions` *(Supporting endpoint, Auth required)*
Returns current user's pending and scored predictions.

### `GET /api/matches/:id/leaderboard`
Public. Ranked leaderboard aggregated from PostgreSQL:
```json
{
  "matchId": "demo",
  "leaderboard": [
    {
      "rank": 1,
      "userId": "...",
      "name": "...",
      "totalPoints": 13,
      "exactHits": 1,
      "adjacentHits": 1,
      "scoredCount": 2,
      "pendingCount": 0,
      "totalPredictions": 2
    }
  ]
}
```

---

## 6. Fan Chat & Assistant

### `POST /api/matches/:id/chat` *(Auth required)*
**Body**: `{ "message": "What a shot!" }` (1–500 chars)

- Rate limit: **5 messages per user per 10 seconds** → HTTP `429`
- Moderation: local safety filter + greeting fast-path + Gemini AI moderation (skipped during HTTP `429` cooldown) → abusive content blocked with **HTTP `422`** (never broadcast, never returned in history)
- Approved messages saved (`201`) and broadcast immediately via WebSocket `type: "chat"`.
- Asynchronously triggers the optional Fan Chat Assistant (`chatBot.service.js`) for greetings, live match questions, cricket FAQ/rules, and light banter (skips harmless cheers like `"India will win today!"`). Duplicate bot replies are prevented via partial `UNIQUE` index on `reply_to_id`.

**Response `201 Created`**
```json
{
  "message": {
    "id": "...",
    "matchId": "demo",
    "userId": "...",
    "userName": "Rohan Deshmukh",
    "userRole": "fan",
    "senderType": "fan",
    "replyToId": null,
    "answerSource": null,
    "message": "What is the current score?",
    "moderationStatus": "approved",
    "createdAt": "2026-12-26T08:00:00.000Z"
  }
}
```

**Chat Metadata Fields (also included in `GET /chat` and WS `type: "chat"`)**
| Field | Values | Meaning |
| --- | --- | --- |
| `senderType` | `"fan"` \| `"bot"` | Distinguishes human fan messages from assistant replies (`userRole` is `"bot"` when `senderType === "bot"`). |
| `replyToId` | UUID \| `null` | For bot replies, references the exact fan `chat_messages.id` being answered (`UNIQUE` partial index prevents duplicates). |
| `answerSource` | `null` \| `"greeting"` \| `"db_grounded"` \| `"cricket_faq_fallback"` \| `"gemini_general"` \| `"gemini_unavailable"` | Honest provenance label for bot replies (`null` for fan messages). |

### `GET /api/matches/:id/chat?limit=100` *(Supporting endpoint)*
Public. Returns recent approved messages (`limit` clamped `1..200`, ascending chronological order).

**Response `200 OK`**
```json
{
  "matchId": "demo",
  "count": 2,
  "messages": [
    {
      "id": "...",
      "matchId": "demo",
      "userId": "...",
      "userName": "Rohan Deshmukh",
      "userRole": "fan",
      "senderType": "fan",
      "replyToId": null,
      "answerSource": null,
      "message": "What is the current score?",
      "moderationStatus": "approved",
      "createdAt": "..."
    },
    {
      "id": "...",
      "matchId": "demo",
      "userId": "...",
      "userName": "Aarav · Krikbuzz",
      "userRole": "bot",
      "senderType": "bot",
      "replyToId": "...",
      "answerSource": "db_grounded",
      "message": "Live score: India 44/0 (3.5 ov, CRR 11.48).",
      "moderationStatus": "approved",
      "createdAt": "..."
    }
  ]
}
```

---

## 7. Ask the Match AI & Conversation History

### `POST /api/matches/:id/ask` *(Auth required)*
**Body**
```json
{
  "question": "What is the current run rate?",
  "parentQuestionId": null
}
```
- `question`: 3–500 characters.
- `parentQuestionId` *(optional)*: UUID of a prior question owned by the **same user and match** (returns `404` otherwise).

**Behavior**
1. Persists the question in `fan_questions` **before** calling Gemini (so user questions are never lost on provider failure).
2. Refuses clearly unsupported out-of-scope facts (weather, toss winner, ticket prices, crowd size, personal info) without calling Gemini.
3. Short-circuits immediately while Gemini is in HTTP `429` cooldown, serving verified PostgreSQL stats, Cricket FAQ fallback, or an honest `unavailable` response with **zero repeated doomed Gemini calls**.
4. Otherwise calls Gemini (high priority, cached, in-flight deduplicated) with verified PostgreSQL stats JSON for `live_match` / `prediction` questions.
5. Saves the answer in `ai_answers` and returns `200 OK`.

**Response `200 OK`**
```json
{
  "questionId": "...",
  "answerId": "...",
  "parentQuestionId": null,
  "matchId": "demo",
  "question": "What is LBW?",
  "questionType": "general",
  "answer": "LBW (Leg Before Wicket) means a batter is out if a legal ball hits their leg or body before the bat and would have gone on to hit the stumps...",
  "status": "fallback",
  "source": "cricket_faq_fallback",
  "isPrediction": false,
  "refused": false,
  "citedStats": ["LBW Rule"],
  "modelUsed": null,
  "errorMessage": "Served from Cricket FAQ while Gemini is in HTTP 429 cooldown.",
  "snapshotSeq": 25
}
```

**`status` and `source` Values**
| `source` | `status` | UI Badge (`AskAIPage`) | Meaning |
| --- | --- | --- | --- |
| `gemini_grounded` | `generated` | `Gemini AI · Live DB` | Generated by Gemini using verified PostgreSQL match stats. |
| `gemini_general` | `generated` | `Gemini AI` | Generated by Gemini for general cricket/knowledge questions. |
| `gemini_prediction` | `generated` | `Gemini Prediction` | Prediction generated by Gemini (`isPrediction: true`). |
| `cricket_faq_fallback` | `fallback` | `Cricket FAQ Fallback` | Verified answer from `cricketKnowledge.service.js` when Gemini is unavailable / in HTTP `429` cooldown. |
| `db_grounded_fallback` | `fallback` | `Live DB` | Deterministic answer computed strictly from PostgreSQL match tables. |
| `db_grounded_prediction_fallback` | `fallback` | `Prediction (DB Fallback)` | Estimate derived from verified scoring rate (`isPrediction: true`). |
| `grounded_refusal` | `refused` | `Unsupported · Refused` | Fact absent from database (e.g., weather, toss winner) — never invented. |
| `gemini_unavailable` | `unavailable` | `Gemini Unavailable · Saved` | Open-ended non-FAQ question while Gemini is unconfigured, invalid key (`401`), timed out, or quota-exhausted (`429`). |

### `GET /api/matches/:id/ask/history?limit=50` *(Supporting endpoint, Auth required)*
Loads persisted conversation history from `fan_questions` joined with `ai_answers`.

- **Default (`scope=self`)**: Returns **only** the authenticated user's private questions for `:id` (`limit` clamped `1..200`, ascending chronological order).
- **Admin view (`?scope=all` or `?all=true`)**: **Admin-only** (`403 Forbidden` for `fan` users!). Returns all users' questions for `:id` (`limit` clamped `1..300`) with additional `userId`, `userName`, `userEmail`, and `userRole` fields per item.

**Response `200 OK` (default `scope=self`)**
```json
{
  "matchId": "demo",
  "scope": "self",
  "count": 1,
  "history": [
    {
      "questionId": "...",
      "answerId": "...",
      "parentQuestionId": null,
      "matchId": "demo",
      "question": "What is LBW?",
      "questionType": "general",
      "snapshotSeq": 25,
      "answer": "LBW (Leg Before Wicket) means...",
      "status": "fallback",
      "source": "cricket_faq_fallback",
      "isPrediction": false,
      "refused": false,
      "citedStats": ["LBW Rule"],
      "modelUsed": null,
      "errorMessage": "...",
      "createdAt": "..."
    }
  ]
}
```

**Response `200 OK` (admin `?scope=all`)**
```json
{
  "matchId": "demo",
  "scope": "all",
  "count": 1,
  "history": [
    {
      "questionId": "...",
      "answerId": "...",
      "parentQuestionId": null,
      "matchId": "demo",
      "userId": "...",
      "userName": "Rohan Deshmukh",
      "userEmail": "fan@example.com",
      "userRole": "fan",
      "question": "What is LBW?",
      "questionType": "general",
      "snapshotSeq": 25,
      "answer": "LBW (Leg Before Wicket) means...",
      "status": "fallback",
      "source": "cricket_faq_fallback",
      "isPrediction": false,
      "refused": false,
      "citedStats": ["LBW Rule"],
      "modelUsed": null,
      "errorMessage": "...",
      "createdAt": "..."
    }
  ]
}
```

---

## 8. Admin Simulator Controls

### `POST /api/matches/:id/simulate` *(Admin only — `403` for `fan`)*
**Body**
- `{ "action": "step" }` — bowls one random delivery (`201`)
- `{ "action": "step", "event": { "eventType": "wide", "extraRuns": 1 } }` — injects custom delivery (`run`, `wicket`, `wide`, `no_ball`, `bye`, `leg_bye`) (`201`)
- `{ "action": "start", "intervalMs": 3000 }` — starts singleton simulator loop (`200`)
- `{ "action": "stop" }` — stops simulator loop (`200`)
- `{ "action": "reset" }` — resets match to `0/0 (0.0 ov)`, `seq = 1` (`200`)
