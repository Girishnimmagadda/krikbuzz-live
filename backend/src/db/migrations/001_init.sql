CREATE TABLE IF NOT EXISTS users (
  id             UUID PRIMARY KEY,
  name           VARCHAR(100) NOT NULL CHECK (char_length(trim(name)) >= 2),
  email          VARCHAR(255) NOT NULL UNIQUE,
  password_hash  TEXT NOT NULL,
  role           VARCHAR(10) NOT NULL DEFAULT 'fan' CHECK (role IN ('fan', 'admin')),
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS matches (
  id                 VARCHAR(64) PRIMARY KEY,
  title              VARCHAR(160) NOT NULL,
  team_a             VARCHAR(80) NOT NULL,
  team_b             VARCHAR(80) NOT NULL,
  team_a_short       VARCHAR(10) NOT NULL,
  team_b_short       VARCHAR(10) NOT NULL,
  venue              VARCHAR(160) NOT NULL DEFAULT 'Krikbuzz Arena',
  format             VARCHAR(20) NOT NULL DEFAULT 'T20',
  overs_per_innings  INTEGER NOT NULL DEFAULT 5 CHECK (overs_per_innings > 0 AND overs_per_innings <= 50),
  status             VARCHAR(20) NOT NULL DEFAULT 'live' CHECK (status IN ('upcoming', 'live', 'innings_break', 'completed')),
  current_innings_no INTEGER NOT NULL DEFAULT 1 CHECK (current_innings_no IN (1, 2)),
  next_seq           INTEGER NOT NULL DEFAULT 1 CHECK (next_seq >= 1),
  is_demo            BOOLEAN NOT NULL DEFAULT FALSE,
  simulator_running  BOOLEAN NOT NULL DEFAULT FALSE,
  winner             VARCHAR(80),
  result_summary     TEXT,
  started_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS innings (
  id             UUID PRIMARY KEY,
  match_id       VARCHAR(64) NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  innings_no     INTEGER NOT NULL CHECK (innings_no IN (1, 2)),
  batting_team   VARCHAR(80) NOT NULL,
  bowling_team   VARCHAR(80) NOT NULL,
  runs           INTEGER NOT NULL DEFAULT 0 CHECK (runs >= 0),
  wickets        INTEGER NOT NULL DEFAULT 0 CHECK (wickets >= 0 AND wickets <= 10),
  legal_balls    INTEGER NOT NULL DEFAULT 0 CHECK (legal_balls >= 0),
  extras         INTEGER NOT NULL DEFAULT 0 CHECK (extras >= 0),
  wides          INTEGER NOT NULL DEFAULT 0 CHECK (wides >= 0),
  no_balls       INTEGER NOT NULL DEFAULT 0 CHECK (no_balls >= 0),
  byes           INTEGER NOT NULL DEFAULT 0 CHECK (byes >= 0),
  leg_byes       INTEGER NOT NULL DEFAULT 0 CHECK (leg_byes >= 0),
  fours          INTEGER NOT NULL DEFAULT 0 CHECK (fours >= 0),
  sixes          INTEGER NOT NULL DEFAULT 0 CHECK (sixes >= 0),
  target         INTEGER CHECK (target IS NULL OR target > 0),
  status         VARCHAR(20) NOT NULL DEFAULT 'in_progress' CHECK (status IN ('not_started', 'in_progress', 'completed')),
  striker        VARCHAR(80) NOT NULL,
  non_striker    VARCHAR(80) NOT NULL,
  bowler         VARCHAR(80) NOT NULL,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_innings_match_no UNIQUE (match_id, innings_no)
);

CREATE TABLE IF NOT EXISTS balls (
  id              UUID PRIMARY KEY,
  match_id        VARCHAR(64) NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  innings_no      INTEGER NOT NULL CHECK (innings_no IN (1, 2)),
  seq             INTEGER NOT NULL CHECK (seq >= 1),
  over_no         INTEGER NOT NULL CHECK (over_no >= 1),
  ball_in_over    INTEGER NOT NULL CHECK (ball_in_over >= 1 AND ball_in_over <= 6),
  is_legal        BOOLEAN NOT NULL,
  event_type      VARCHAR(20) NOT NULL CHECK (event_type IN ('run', 'wicket', 'wide', 'no_ball', 'bye', 'leg_bye')),
  runs_off_bat    INTEGER NOT NULL DEFAULT 0 CHECK (runs_off_bat >= 0 AND runs_off_bat <= 6),
  extra_runs      INTEGER NOT NULL DEFAULT 0 CHECK (extra_runs >= 0),
  total_runs      INTEGER NOT NULL CHECK (total_runs >= 0),
  is_wicket       BOOLEAN NOT NULL DEFAULT FALSE,
  wicket_type     VARCHAR(40),
  batter          VARCHAR(80) NOT NULL,
  bowler          VARCHAR(80) NOT NULL,
  description     TEXT NOT NULL,
  ai_commentary   TEXT,
  ai_status       VARCHAR(20) NOT NULL DEFAULT 'pending' CHECK (ai_status IN ('pending', 'generated', 'unavailable')),
  team_runs_after INTEGER NOT NULL CHECK (team_runs_after >= 0),
  wickets_after   INTEGER NOT NULL CHECK (wickets_after >= 0 AND wickets_after <= 10),
  overs_after     VARCHAR(10) NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT uq_balls_match_seq UNIQUE (match_id, seq),
  CONSTRAINT fk_balls_innings FOREIGN KEY (match_id, innings_no) REFERENCES innings(match_id, innings_no) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS predictions (
  id               UUID PRIMARY KEY,
  user_id          UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  match_id         VARCHAR(64) NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  innings_no       INTEGER NOT NULL CHECK (innings_no IN (1, 2)),
  over_no          INTEGER NOT NULL CHECK (over_no >= 1),
  bucket_label     VARCHAR(16) NOT NULL CHECK (bucket_label IN ('0-4', '5-8', '9-12', '13-16', '17+')),
  bucket_index     INTEGER NOT NULL CHECK (bucket_index >= 0 AND bucket_index <= 4),
  actual_runs      INTEGER,
  actual_bucket    INTEGER CHECK (actual_bucket IS NULL OR (actual_bucket >= 0 AND actual_bucket <= 4)),
  points_awarded   INTEGER CHECK (points_awarded IS NULL OR points_awarded IN (0, 3, 10)),
  status           VARCHAR(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'scored')),
  created_at       TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  scored_at        TIMESTAMPTZ,
  CONSTRAINT uq_predictions_user_over UNIQUE (user_id, match_id, innings_no, over_no)
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id                UUID PRIMARY KEY,
  match_id          VARCHAR(64) NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id           UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  message           TEXT NOT NULL CHECK (char_length(trim(message)) >= 1 AND char_length(message) <= 500),
  moderation_status VARCHAR(20) NOT NULL DEFAULT 'approved' CHECK (moderation_status IN ('approved', 'blocked')),
  moderation_reason TEXT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls(match_id, seq);
CREATE INDEX IF NOT EXISTS idx_balls_match_innings_over ON balls(match_id, innings_no, over_no);
CREATE INDEX IF NOT EXISTS idx_predictions_match_innings_over ON predictions(match_id, innings_no, over_no);
CREATE INDEX IF NOT EXISTS idx_predictions_match_user ON predictions(match_id, user_id);
CREATE INDEX IF NOT EXISTS idx_chat_match_created ON chat_messages(match_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_chat_user_created ON chat_messages(user_id, created_at DESC);
