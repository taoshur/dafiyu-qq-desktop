CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE persons (
  qq TEXT PRIMARY KEY,
  nickname TEXT,
  first_seen_at INTEGER,
  last_seen_at INTEGER,
  msg_count INTEGER NOT NULL DEFAULT 0,
  note_count INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE aliases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  qq TEXT NOT NULL,
  name TEXT NOT NULL,
  conv_key TEXT,
  weight REAL NOT NULL DEFAULT 1,
  created_at INTEGER,
  UNIQUE(qq, name, conv_key)
);
CREATE TABLE facts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  subject_qq TEXT,
  subject_name TEXT,
  attr TEXT NOT NULL,
  value TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'multi' CHECK(kind IN ('single','multi','temporal')),
  confidence REAL NOT NULL DEFAULT 0.7,
  scope TEXT NOT NULL DEFAULT 'global',
  visibility TEXT NOT NULL DEFAULT 'global' CHECK(visibility IN ('private','group','global')),
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','superseded','retracted')),
  valid_from INTEGER,
  valid_to INTEGER,
  supersedes_id INTEGER,
  superseded_by INTEGER,
  source_type TEXT,
  source_key TEXT UNIQUE,
  source_conv TEXT,
  source_msg_id INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
, importance REAL NOT NULL DEFAULT 0.5, activation REAL NOT NULL DEFAULT 1, activation_updated_at INTEGER, last_recalled_at INTEGER, reinforcement_count INTEGER NOT NULL DEFAULT 0, lifecycle_state TEXT NOT NULL DEFAULT 'active');
CREATE INDEX idx_facts_subject ON facts(subject_qq, status);
CREATE INDEX idx_facts_attr ON facts(attr, status);
CREATE INDEX idx_facts_scope ON facts(scope, visibility, status);
CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  happened_at INTEGER,
  time_precision TEXT NOT NULL DEFAULT 'unknown',
  summary TEXT NOT NULL,
  detail TEXT,
  participants TEXT,
  scope TEXT NOT NULL DEFAULT 'global',
  visibility TEXT NOT NULL DEFAULT 'global' CHECK(visibility IN ('private','group','global')),
  confidence REAL NOT NULL DEFAULT 0.7,
  source_type TEXT,
  source_key TEXT UNIQUE,
  source_conv TEXT,
  source_msg_id INTEGER,
  created_at INTEGER NOT NULL
, importance REAL NOT NULL DEFAULT 0.5, activation REAL NOT NULL DEFAULT 1, activation_updated_at INTEGER, retracted_at INTEGER, last_recalled_at INTEGER, reinforcement_count INTEGER NOT NULL DEFAULT 0, lifecycle_state TEXT NOT NULL DEFAULT 'active');
CREATE INDEX idx_events_time ON events(happened_at);
CREATE INDEX idx_events_scope ON events(scope, visibility);
CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  conv_key TEXT NOT NULL,
  seq INTEGER,
  sender_qq TEXT,
  sender_name TEXT,
  text TEXT,
  media_note TEXT,
  sent_at INTEGER,
  is_self INTEGER NOT NULL DEFAULT 0,
  is_owner INTEGER NOT NULL DEFAULT 0,
  extracted INTEGER NOT NULL DEFAULT 0, msg_key TEXT, batch_key TEXT,
  UNIQUE(conv_key, seq)
);
CREATE INDEX idx_messages_pending ON messages(conv_key, extracted, seq);
CREATE TABLE memory_tokens (
  token TEXT NOT NULL,
  ref_type TEXT NOT NULL CHECK(ref_type IN ('fact','event')),
  ref_id INTEGER NOT NULL,
  PRIMARY KEY(token, ref_type, ref_id)
);
CREATE INDEX idx_tokens_ref ON memory_tokens(ref_type, ref_id);
CREATE TABLE extraction_batches (
  batch_key TEXT PRIMARY KEY,
  conv_key TEXT,
  from_seq INTEGER,
  to_seq INTEGER,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','running','done','failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
, trace_id TEXT);
CREATE INDEX idx_facts_lifecycle ON facts(status, lifecycle_state, activation);
CREATE INDEX idx_events_lifecycle ON events(lifecycle_state, activation);
CREATE TABLE memory_lifecycle_sweeps (id INTEGER PRIMARY KEY CHECK(id=1), last_at INTEGER);
CREATE TABLE extract_cursors (
  conv_key TEXT PRIMARY KEY,
  last_msg_key TEXT,
  last_seq INTEGER,
  updated_at INTEGER
);
CREATE TABLE memory_candidates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK(kind IN ('fact','event')),
  subject_qq TEXT,
  subject_name TEXT,
  attr TEXT,
  value TEXT,
  summary TEXT,
  detail TEXT,
  participants TEXT,
  confidence REAL,
  scope TEXT,
  visibility TEXT CHECK(visibility IN ('private','group','global')),
  kind_of_fact TEXT CHECK(kind_of_fact IN ('single','multi','temporal','')),
  happened_at INTEGER,
  time_precision TEXT NOT NULL DEFAULT 'unknown',
  dedupe_key TEXT UNIQUE,
  batch_key TEXT,
  conv_key TEXT,
  source_type TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','applied','rejected')),
  reason TEXT,
  quality TEXT,
  category TEXT,
  evidence_count INTEGER,
  self_stated INTEGER,
  expires_at INTEGER,
  applied_at INTEGER,
  applied_ref_type TEXT,
  applied_ref_id INTEGER,
  created_at INTEGER NOT NULL
, trace_id TEXT);
CREATE INDEX idx_cand_status ON memory_candidates(status, created_at);
CREATE TABLE extract_dead_letters (
  batch_key TEXT PRIMARY KEY,
  conv_key TEXT,
  message_ids TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT,
  created_at INTEGER NOT NULL
);
CREATE TABLE extract_stats (
  day TEXT PRIMARY KEY,
  batches INTEGER NOT NULL DEFAULT 0,
  messages INTEGER NOT NULL DEFAULT 0,
  facts INTEGER NOT NULL DEFAULT 0,
  events INTEGER NOT NULL DEFAULT 0,
  invalid INTEGER NOT NULL DEFAULT 0,
  errors INTEGER NOT NULL DEFAULT 0,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER
);
CREATE UNIQUE INDEX idx_messages_msgkey ON messages(conv_key, msg_key);
CREATE INDEX idx_messages_pending2 ON messages(extracted, id);
