-- Safe additive migration: adds metadata columns for fan chat bot replies and duplicate prevention.
-- Does not alter or delete any existing chat_messages rows.

ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS sender_type VARCHAR(10) NOT NULL DEFAULT 'fan';

ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS reply_to_id UUID REFERENCES chat_messages(id) ON DELETE SET NULL;

ALTER TABLE chat_messages
  ADD COLUMN IF NOT EXISTS answer_source VARCHAR(32);

-- Ensure at most one bot reply per fan message (prevents duplicate bot replies)
CREATE UNIQUE INDEX IF NOT EXISTS uq_chat_bot_reply_to
  ON chat_messages(reply_to_id)
  WHERE reply_to_id IS NOT NULL AND sender_type = 'bot';

CREATE INDEX IF NOT EXISTS idx_chat_sender_type ON chat_messages(match_id, sender_type, created_at DESC);
