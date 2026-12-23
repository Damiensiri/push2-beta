ALTER TABLE activity_booking_blocks ADD COLUMN planning_task_id INTEGER REFERENCES planning_tasks(id) ON DELETE CASCADE;
CREATE UNIQUE INDEX IF NOT EXISTS activity_booking_blocks_task ON activity_booking_blocks(planning_task_id);
