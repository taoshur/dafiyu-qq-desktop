
    CREATE TABLE IF NOT EXISTS diary_entries (
      date TEXT PRIMARY KEY,
      title TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL,
      mood TEXT NOT NULL DEFAULT '[]',
      highlights TEXT NOT NULL DEFAULT '[]',
      source_messages INTEGER NOT NULL DEFAULT 0,
      source_events INTEGER NOT NULL DEFAULT 0,
      source_facts INTEGER NOT NULL DEFAULT 0,
      model TEXT NOT NULL DEFAULT '',
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS diary_origins (
      date TEXT PRIMARY KEY, account TEXT NOT NULL, conv TEXT NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_diary_updated ON diary_entries(updated_at DESC);
