
CREATE TABLE IF NOT EXISTS traits (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trait_key TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'personality',
  description TEXT,
  strength REAL NOT NULL DEFAULT 0.5,
  initial_strength REAL NOT NULL DEFAULT 0.5,
  confidence REAL NOT NULL DEFAULT 0.5,
  evidence_count INTEGER NOT NULL DEFAULT 0,
  distinct_days INTEGER NOT NULL DEFAULT 0,
  evidence_cursor INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  first_evidence_at INTEGER,
  last_evidence_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS experiences (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  topic TEXT,
  detail TEXT,
  source TEXT,
  source_key TEXT UNIQUE,
  conv_key TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_exp_topic ON experiences(topic, at);

CREATE TABLE IF NOT EXISTS trait_evidence (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trait_key TEXT NOT NULL,
  experience_id INTEGER,
  kind TEXT NOT NULL,
  day TEXT NOT NULL,
  weight REAL NOT NULL DEFAULT 1,
  evidence_key TEXT UNIQUE,
  conv_key TEXT,
  note TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ev_trait ON trait_evidence(trait_key, day);

CREATE TABLE IF NOT EXISTS growth_candidates (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trait_key TEXT NOT NULL,
  kind TEXT NOT NULL,
  before_strength REAL,
  proposed_strength REAL,
  delta REAL,
  evidence_count INTEGER,
  distinct_days INTEGER,
  span_days REAL,
  basis_cursor INTEGER,
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  applied_at INTEGER,
  created_at INTEGER NOT NULL,
  reviewed_at INTEGER,
  reconcile_state TEXT NOT NULL DEFAULT 'current',
  stale_reason TEXT
);

-- Counts are cumulative totals relative to the candidate cursor, not per-apply deltas.
CREATE TABLE IF NOT EXISTS growth_reconcile (
  candidate_id INTEGER PRIMARY KEY,
  trait_key TEXT NOT NULL,
  state TEXT NOT NULL,
  snapshot_evidence_count INTEGER,
  current_evidence_count INTEGER,
  consumed_total INTEGER NOT NULL DEFAULT 0,
  unconsumed_total INTEGER NOT NULL DEFAULT 0,
  ambiguous_total INTEGER NOT NULL DEFAULT 0,
  note TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS trait_versions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  trait_key TEXT NOT NULL,
  before_strength REAL,
  after_strength REAL,
  reason TEXT,
  evidence_ids TEXT,
  source TEXT,
  at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS growth_journal (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  kind TEXT NOT NULL,
  summary TEXT NOT NULL,
  detail TEXT,
  trait_key TEXT,
  before_state TEXT,
  after_state TEXT,
  evidence_ids TEXT,
  confidence REAL,
  verified INTEGER NOT NULL DEFAULT 0,
  source TEXT,
  conv_key TEXT
);

CREATE TABLE IF NOT EXISTS relationship_topics (
  qq TEXT NOT NULL,
  conv_key TEXT NOT NULL,
  topic TEXT NOT NULL,
  mentions INTEGER NOT NULL DEFAULT 0,
  first_at INTEGER,
  last_at INTEGER,
  PRIMARY KEY (qq, conv_key, topic)
);

CREATE TABLE IF NOT EXISTS relationships (
  qq TEXT NOT NULL,
  conv_key TEXT NOT NULL,
  familiarity REAL NOT NULL DEFAULT 0.1,
  shared_topics TEXT,
  style_note TEXT,
  interactions INTEGER NOT NULL DEFAULT 0,
  last_interaction INTEGER,
  updated_at INTEGER,
  PRIMARY KEY(qq, conv_key)
);

CREATE TABLE IF NOT EXISTS affect (
  conv_key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  intensity REAL NOT NULL DEFAULT 0.3,
  updated_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS interest_signals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at INTEGER NOT NULL,
  topic TEXT NOT NULL,
  kind TEXT NOT NULL CHECK(kind IN ('mention','explore','participate','dislike','instruction','self')),
  source TEXT,
  conv_key TEXT,
  qq TEXT,
  weight REAL NOT NULL DEFAULT 0,
  signal_key TEXT UNIQUE,
  note TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sig_topic ON interest_signals(topic, kind, at);

ALTER TABLE trait_evidence ADD COLUMN source TEXT;
