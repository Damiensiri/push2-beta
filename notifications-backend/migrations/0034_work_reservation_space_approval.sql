ALTER TABLE work_reservation_weeks ADD COLUMN carriere_published_at TEXT;
ALTER TABLE work_reservation_weeks ADD COLUMN manege_published_at TEXT;
UPDATE work_reservation_weeks
SET carriere_published_at=published_at,manege_published_at=published_at
WHERE published_at IS NOT NULL;
