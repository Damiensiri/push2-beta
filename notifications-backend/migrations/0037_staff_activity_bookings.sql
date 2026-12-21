CREATE TABLE activity_bookings_next (
  id INTEGER PRIMARY KEY,
  activity TEXT NOT NULL,
  space TEXT NOT NULL REFERENCES spaces(slug),
  date TEXT NOT NULL,
  start TEXT NOT NULL,
  finish TEXT NOT NULL CHECK(start < finish),
  user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
  horse_id INTEGER NOT NULL REFERENCES planning_horses(id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  UNIQUE(activity, space, date, start, horse_id)
);

INSERT INTO activity_bookings_next(id,activity,space,date,start,finish,user_id,horse_id,created_at)
SELECT id,activity,space,date,start,finish,user_id,horse_id,created_at FROM activity_bookings;
DROP TABLE activity_bookings;
ALTER TABLE activity_bookings_next RENAME TO activity_bookings;

CREATE INDEX activity_bookings_space_date ON activity_bookings(space, date, start, finish);
CREATE INDEX activity_bookings_user_date ON activity_bookings(user_id, date, start);
CREATE INDEX activity_bookings_horse_date ON activity_bookings(horse_id, date, start);
