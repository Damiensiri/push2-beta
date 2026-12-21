CREATE TABLE IF NOT EXISTS activity_booking_settings (
  activity TEXT NOT NULL,
  space TEXT NOT NULL REFERENCES spaces(slug),
  settings_json TEXT NOT NULL CHECK(json_valid(settings_json)),
  revision INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY(activity, space)
);

CREATE TABLE IF NOT EXISTS activity_bookings (
  id INTEGER PRIMARY KEY,
  activity TEXT NOT NULL,
  space TEXT NOT NULL REFERENCES spaces(slug),
  date TEXT NOT NULL,
  start TEXT NOT NULL,
  finish TEXT NOT NULL CHECK(start < finish),
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  horse_id INTEGER NOT NULL REFERENCES planning_horses(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  UNIQUE(activity, space, date, start, horse_id)
);

CREATE INDEX IF NOT EXISTS activity_bookings_space_date ON activity_bookings(space, date, start, finish);
CREATE INDEX IF NOT EXISTS activity_bookings_user_date ON activity_bookings(user_id, date, start);
CREATE INDEX IF NOT EXISTS activity_bookings_horse_date ON activity_bookings(horse_id, date, start);
