-- Safe additive migration: creates fan_questions and ai_answers without altering or deleting existing data.

CREATE TABLE IF NOT EXISTS fan_questions (
  id                 UUID PRIMARY KEY,
  match_id           VARCHAR(64) NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id            UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  parent_question_id UUID REFERENCES fan_questions(id) ON DELETE SET NULL,
  question_text      TEXT NOT NULL CHECK (char_length(trim(question_text)) >= 1 AND char_length(question_text) <= 500),
  question_type      VARCHAR(24) NOT NULL DEFAULT 'live_match' CHECK (question_type IN ('live_match', 'prediction', 'general', 'unsupported')),
  snapshot_seq       INTEGER NOT NULL DEFAULT 0 CHECK (snapshot_seq >= 0),
  created_at         TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS ai_answers (
  id             UUID PRIMARY KEY,
  question_id    UUID NOT NULL UNIQUE REFERENCES fan_questions(id) ON DELETE CASCADE,
  match_id       VARCHAR(64) NOT NULL REFERENCES matches(id) ON DELETE CASCADE,
  user_id        UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  answer_text    TEXT,
  status         VARCHAR(20) NOT NULL DEFAULT 'generated' CHECK (status IN ('generated', 'fallback', 'unavailable', 'refused')),
  source         VARCHAR(32) NOT NULL DEFAULT 'db_grounded_fallback',
  is_prediction  BOOLEAN NOT NULL DEFAULT FALSE,
  refused        BOOLEAN NOT NULL DEFAULT FALSE,
  cited_stats    JSONB NOT NULL DEFAULT '[]'::jsonb,
  model_used     VARCHAR(64),
  error_message  TEXT,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fan_questions_user_match_created ON fan_questions(user_id, match_id, created_at ASC);
CREATE INDEX IF NOT EXISTS idx_fan_questions_parent ON fan_questions(parent_question_id);
CREATE INDEX IF NOT EXISTS idx_ai_answers_user_match ON ai_answers(user_id, match_id, created_at ASC);
