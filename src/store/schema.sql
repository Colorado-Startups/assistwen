-- Mailhub store. Headers and plain-text bodies only: no HTML, no attachment bytes.
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS accounts (
  id           TEXT PRIMARY KEY,
  address      TEXT NOT NULL,
  kind         TEXT NOT NULL,              -- 'imap' | 'graph'
  sync_cursor  TEXT,
  last_sync_at TEXT
);

-- One row per (message, account). Forwarded duplicates collapse logically via message_id.
CREATE TABLE IF NOT EXISTS messages (
  id                    INTEGER PRIMARY KEY,
  account_id            TEXT NOT NULL REFERENCES accounts(id),
  message_id            TEXT NOT NULL,     -- RFC 822 Message-ID
  thread_key            TEXT NOT NULL,
  in_reply_to           TEXT,
  references_list       TEXT,
  from_addr             TEXT NOT NULL,
  from_name             TEXT,
  to_addrs              TEXT NOT NULL,     -- JSON array
  cc_addrs              TEXT,              -- JSON array
  subject               TEXT,
  date                  TEXT NOT NULL,     -- ISO 8601 UTC
  folder                TEXT NOT NULL,
  flags                 TEXT,              -- JSON array
  is_from_owner         INTEGER NOT NULL DEFAULT 0,
  body_text             TEXT,
  attachment_names      TEXT,              -- JSON array of names only; bytes stay on server
  sender_class          TEXT,              -- security|marketing|list|transactional|notification|personal
  origin                TEXT,
  list_unsubscribe      TEXT,
  list_unsubscribe_post TEXT,
  list_id               TEXT,
  auth_results          TEXT,
  UNIQUE (account_id, message_id, folder)
);

CREATE INDEX IF NOT EXISTS idx_messages_message_id ON messages(message_id);
CREATE INDEX IF NOT EXISTS idx_messages_from       ON messages(from_addr);
CREATE INDEX IF NOT EXISTS idx_messages_thread     ON messages(thread_key);
CREATE INDEX IF NOT EXISTS idx_messages_date       ON messages(date);
CREATE INDEX IF NOT EXISTS idx_messages_class      ON messages(sender_class);

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  subject, body_text, from_addr,
  content = 'messages', content_rowid = 'id', tokenize = 'porter unicode61'
);

CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, subject, body_text, from_addr)
  VALUES (new.id, new.subject, new.body_text, new.from_addr);
END;
CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, subject, body_text, from_addr)
  VALUES ('delete', old.id, old.subject, old.body_text, old.from_addr);
END;
CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
  INSERT INTO messages_fts(messages_fts, rowid, subject, body_text, from_addr)
  VALUES ('delete', old.id, old.subject, old.body_text, old.from_addr);
  INSERT INTO messages_fts(rowid, subject, body_text, from_addr)
  VALUES (new.id, new.subject, new.body_text, new.from_addr);
END;

CREATE TABLE IF NOT EXISTS senders (
  addr              TEXT PRIMARY KEY,
  domain            TEXT NOT NULL,
  sender_class      TEXT,
  class_override    TEXT,
  unsubscribe_tier  TEXT,
  unsubscribe_state TEXT DEFAULT 'none',
  never_unsubscribe INTEGER NOT NULL DEFAULT 0,
  msg_count         INTEGER NOT NULL DEFAULT 0,
  owner_replied     INTEGER NOT NULL DEFAULT 0,
  first_seen        TEXT,
  last_seen         TEXT,
  notes             TEXT
);

CREATE TABLE IF NOT EXISTS tags (
  id    INTEGER PRIMARY KEY,
  facet TEXT NOT NULL,                     -- sender_class | topic | origin
  name  TEXT NOT NULL,
  UNIQUE (facet, name)
);
CREATE TABLE IF NOT EXISTS message_tags (
  message_id INTEGER NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
  tag_id     INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
  PRIMARY KEY (message_id, tag_id)
);

-- Coach output. One row per drafted message awaiting owner action in the UI.
CREATE TABLE IF NOT EXISTS drafts (
  message_id    INTEGER PRIMARY KEY REFERENCES messages(id) ON DELETE CASCADE,
  coach         TEXT NOT NULL,             -- 'email_responder' | 'legal_strategist'
  move          TEXT NOT NULL,             -- yes|no|redirect|delay|delegate|boundary
  reasoning     TEXT NOT NULL,
  sender_brief  TEXT,
  body          TEXT NOT NULL,
  move_override TEXT,
  created_at    TEXT NOT NULL,
  sent_at       TEXT
);

-- Append-only mutation audit log. Never records message deletions.
CREATE TABLE IF NOT EXISTS actions (
  id         INTEGER PRIMARY KEY,
  at         TEXT NOT NULL,
  kind       TEXT NOT NULL,                -- sync|move|flag|tag|unsubscribe|send|draft
  target     TEXT NOT NULL,
  detail     TEXT,
  ok         INTEGER NOT NULL DEFAULT 1
);
