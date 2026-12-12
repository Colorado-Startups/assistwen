-- Assistwen store. Headers and plain-text bodies only: no HTML, no attachment bytes.
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
  id           TEXT PRIMARY KEY,
  address      TEXT NOT NULL,
  kind         TEXT NOT NULL,              -- 'imap' | 'graph' | 'google' | 'icloud'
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

-- Calendar events (normalized free/busy + metadata; no remote write without approval).
CREATE TABLE IF NOT EXISTS calendar_events (
  id             INTEGER PRIMARY KEY,
  account_id     TEXT NOT NULL REFERENCES accounts(id),
  provider       TEXT NOT NULL,            -- 'google' | 'microsoft' | 'icloud'
  event_uid      TEXT NOT NULL,
  title          TEXT NOT NULL,
  start_at       TEXT NOT NULL,            -- ISO 8601 UTC
  end_at         TEXT NOT NULL,            -- ISO 8601 UTC
  tz             TEXT NOT NULL DEFAULT 'UTC',
  busy_status    TEXT NOT NULL DEFAULT 'busy',
  attendees_json TEXT NOT NULL DEFAULT '[]',
  updated_at     TEXT NOT NULL,
  UNIQUE (account_id, event_uid)
);
CREATE INDEX IF NOT EXISTS idx_calendar_window ON calendar_events(start_at, end_at);

-- Inline 3-chip calendar proposals linked to an inbox thread.
CREATE TABLE IF NOT EXISTS calendar_proposals (
  id           TEXT PRIMARY KEY,
  message_id   INTEGER REFERENCES messages(id) ON DELETE CASCADE,
  title        TEXT NOT NULL,
  slots_json   TEXT NOT NULL,              -- JSON array of 3 proposed slots
  chosen_slot  TEXT,
  status       TEXT NOT NULL DEFAULT 'proposed', -- proposed|approved|cancelled
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL
);

-- Drive scroll manifests (metadata only; file bytes remain on remote drive).
CREATE TABLE IF NOT EXISTS scroll_manifests (
  id              INTEGER PRIMARY KEY,
  account_id      TEXT NOT NULL REFERENCES accounts(id),
  provider        TEXT NOT NULL,           -- 'google' | 'onedrive' | 'icloud' | 'local'
  file_id         TEXT NOT NULL,
  name            TEXT NOT NULL,
  mime_type       TEXT NOT NULL,
  size_bytes      INTEGER NOT NULL DEFAULT 0,
  modified_at     TEXT NOT NULL,
  web_url         TEXT,
  shared_external INTEGER NOT NULL DEFAULT 0,
  UNIQUE (account_id, file_id)
);
CREATE INDEX IF NOT EXISTS idx_scrolls_modified ON scroll_manifests(modified_at DESC);

-- Mirror Spire v2 player progression (single profile row per workspace store).
CREATE TABLE IF NOT EXISTS game_profile (
  id              INTEGER PRIMARY KEY CHECK (id = 1),
  clarity_xp      INTEGER NOT NULL DEFAULT 0,
  rank_key        TEXT NOT NULL DEFAULT 'dawnlight',
  streak_days     INTEGER NOT NULL DEFAULT 0,
  accuracy_shield INTEGER NOT NULL DEFAULT 1,
  charms_json     TEXT NOT NULL DEFAULT '[]',
  culls_count     INTEGER NOT NULL DEFAULT 0,
  updated_at      TEXT NOT NULL
);

-- Mirror Spire event ledger for streak, combo, and cull telemetry.
CREATE TABLE IF NOT EXISTS game_events (
  seq           INTEGER PRIMARY KEY AUTOINCREMENT,
  at            TEXT NOT NULL,
  kind          TEXT NOT NULL,             -- triage|reply|calendar|scroll|cull|recall|boss
  combo_mult    REAL NOT NULL DEFAULT 1.0,
  clarity_delta INTEGER NOT NULL DEFAULT 0,
  target_ref    TEXT,
  detail        TEXT
);
CREATE INDEX IF NOT EXISTS idx_game_events_at ON game_events(at DESC);

-- Digest-pinned Wax Seal approval queue with 10-second pre-release Recall window.
CREATE TABLE IF NOT EXISTS approval_queue (
  id            TEXT PRIMARY KEY,
  kind          TEXT NOT NULL,             -- reply|calendar|unsubscribe|scroll
  title         TEXT NOT NULL,
  payload_text  TEXT NOT NULL,             -- Plain text only; never HTML
  digest_sha256 TEXT NOT NULL,
  state         TEXT NOT NULL DEFAULT 'pending', -- pending|sealed|recalled|released|cancelled
  recall_until  TEXT,
  created_at    TEXT NOT NULL,
  decided_at    TEXT
);
CREATE INDEX IF NOT EXISTS idx_approval_state ON approval_queue(state);

-- Append-only mutation audit log. Never purges indexed correspondence rows.
CREATE TABLE IF NOT EXISTS actions (
  id         INTEGER PRIMARY KEY,
  at         TEXT NOT NULL,
  kind       TEXT NOT NULL,                -- sync|move|flag|tag|unsubscribe|send|draft|calendar|scroll
  target     TEXT NOT NULL,
  detail     TEXT,
  ok         INTEGER NOT NULL DEFAULT 1
);

-- VIP relationship context synced from Contacts / CardDAV / People APIs.
CREATE TABLE IF NOT EXISTS contacts (
  email              TEXT PRIMARY KEY,
  name               TEXT,
  org_domain         TEXT NOT NULL,
  vip_tier           INTEGER NOT NULL DEFAULT 0,
  response_sla_hours INTEGER NOT NULL DEFAULT 24,
  thread_count       INTEGER NOT NULL DEFAULT 0,
  last_contact_at    TEXT,
  provider           TEXT NOT NULL DEFAULT 'google',
  notes              TEXT
);
CREATE INDEX IF NOT EXISTS idx_contacts_vip ON contacts(vip_tier DESC, thread_count DESC);

-- Owner persona, voice style, active Workflow Jokers, and Rest Days (single profile row).
CREATE TABLE IF NOT EXISTS persona_profile (
  id                     INTEGER PRIMARY KEY CHECK (id = 1),
  initiatives_md         TEXT NOT NULL DEFAULT '',
  style_md               TEXT NOT NULL DEFAULT '',
  standing_replies_json  TEXT NOT NULL DEFAULT '{}',
  style_attunement_pct   INTEGER NOT NULL DEFAULT 80,
  active_jokers_json     TEXT NOT NULL DEFAULT '["dawn_shield"]',
  rest_days_json         TEXT NOT NULL DEFAULT '[]',
  updated_at             TEXT NOT NULL
);

INSERT INTO meta (key, value) VALUES ('schema_version', '3')
ON CONFLICT (key) DO UPDATE SET value = excluded.value;
