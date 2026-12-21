CREATE TABLE IF NOT EXISTS activity_booking_blocks (
  id INTEGER PRIMARY KEY,
  activity TEXT NOT NULL CHECK(activity IN ('longe','liberte')),
  space TEXT NOT NULL REFERENCES spaces(slug),
  date TEXT NOT NULL,
  start TEXT NOT NULL,
  finish TEXT NOT NULL CHECK(start < finish),
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_booking_blocks_space_date ON activity_booking_blocks(space,date,start,finish);

CREATE TABLE IF NOT EXISTS activity_booking_cancellations (
  id INTEGER PRIMARY KEY,
  activity TEXT NOT NULL,
  space TEXT NOT NULL,
  date TEXT NOT NULL,
  start TEXT NOT NULL,
  finish TEXT NOT NULL,
  horse TEXT NOT NULL,
  horse_id INTEGER NOT NULL,
  user_id INTEGER,
  reason TEXT NOT NULL DEFAULT '',
  mail_token TEXT,
  mail_status TEXT NOT NULL DEFAULT 'not_requested',
  cancelled_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_booking_cancellations_date ON activity_booking_cancellations(date,start);
