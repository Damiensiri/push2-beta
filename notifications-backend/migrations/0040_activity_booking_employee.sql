ALTER TABLE activity_bookings ADD COLUMN employee_id INTEGER REFERENCES staff_employees(id) ON DELETE SET NULL;
