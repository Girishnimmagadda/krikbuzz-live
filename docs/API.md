# Krikbuzz Live — API & WebSocket Contract Documentation

Base URL (local): `http://localhost:5000`  
WebSocket URL (local): `ws://localhost:5000/ws?matchId=:id&since=:seq&token=<JWT>`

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
{ "name": "Virat Fan", "email": "fan@example.com", "password": "Password123!" }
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
Requires Bearer JWT. Returns `200 OK` `{ "user": { ... } }`.

---

## 3. Matches & Deliveries

### `GET /api/matches`
Public. Returns `{ "matches": [ ... ] }` with live innings snapshots (`runs`, `wickets`, `legalBalls`, `overs`, `runRate`, `requiredRunRate`, `target`, `extras`, `wides`, `noBalls`, `byes`, `legByes`, `fours`, `sixes`, `striker`, `nonStriker`, `bowler`, `latestSeq`).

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
  "balls": [ { "id", "seq": 1, "inningsNo", "overNo", "ballInOver", "isLegal", "eventType", "runsOffBat", "extraRuns", "totalRuns", "isWicket", "wicketType", "batter", "bowler", "description", "aiCommentary", "aiStatus", "teamRunsAfter", "wicketsAfter", "oversAfter", "createdAt" } ]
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
- `chat`: `{ type: "chat", matchId, message }`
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
    { "rank": 1, "userId": "...", "name": "...", "totalPoints": 13, "exactHits": 1, "adjacentHits": 1, "scoredCount": 2, "pendingCount": 0, "totalPredictions": 2 }
  ]
}
```

---

## 6. Fan Chat

### `POST /api/matches/:id/chat` *(Auth required)*
**Body**: `{ "message": "What a shot!" }` (1–500 chars)

- Rate limit: **5 messages per user per 10 seconds** → HTTP `429`
- Moderation: local safety filter + Gemini AI moderation → abusive content blocked with **HTTP `422`** (never broadcast, never returned in history)
- Approved messages saved (`201`) and broadcast via WebSocket `type: "chat"`.

### `GET /api/matches/:id/chat` *(Supporting endpoint)*
Public. Returns recent approved messages (`?limit=100`).

---

## 7. Ask the Match AI

### `POST /api/matches/:id/ask` *(Auth required)*
**Body**: `{ "question": "What is the current score and extras?" }`

- Queries verified PostgreSQL statistics first.
- Refuses unsupported out-of-scope questions (`refused: true`, `source: "grounded_refusal"`) without calling Gemini.
- Uses Gemini with strict grounding instructions (`source: "gemini_grounded"`).
- Falls back gracefully to deterministic verified DB answers (`source: "db_grounded_fallback"`) if `GEMINI_API_KEY` is unset or Gemini fails.

---

## 8. Admin Simulator Controls

### `POST /api/matches/:id/simulate` *(Admin only — `403` for `fan`)*
**Body**
- `{ "action": "step" }` — bowls one random delivery
- `{ "action": "step", "event": { "eventType": "wide", "extraRuns": 1 } }` — injects custom delivery (`run`, `wicket`, `wide`, `no_ball`, `bye`, `leg_bye`)
- `{ "action": "start", "intervalMs": 3000 }` — starts singleton simulator loop
- `{ "action": "stop" }` — stops simulator loop
- `{ "action": "reset" }` — resets match to `0/0 (0.0 ov)`, `seq = 1`
