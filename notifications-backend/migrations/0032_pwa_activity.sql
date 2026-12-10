CREATE TABLE IF NOT EXISTS pwa_page_visits (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  visit_id TEXT NOT NULL,
  page TEXT NOT NULL,
  started_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  active_seconds INTEGER NOT NULL DEFAULT 0 CHECK(active_seconds BETWEEN 0 AND 28800),
  PRIMARY KEY (user_id, visit_id)
);
CREATE INDEX IF NOT EXISTS idx_pwa_page_visits_started_at ON pwa_page_visits(started_at);
