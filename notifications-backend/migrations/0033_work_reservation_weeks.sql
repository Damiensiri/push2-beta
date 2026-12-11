CREATE TABLE IF NOT EXISTS work_reservation_weeks (
  week_start TEXT PRIMARY KEY NOT NULL,
  draft_json TEXT NOT NULL DEFAULT '[]',
  published_json TEXT,
  published_at TEXT,
  revision INTEGER NOT NULL DEFAULT 1
);
