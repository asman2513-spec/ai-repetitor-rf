CREATE TABLE homework_attempts (
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  attempt_id TEXT NOT NULL,
  digest TEXT NOT NULL,
  started_at INTEGER NOT NULL,
  result TEXT,
  PRIMARY KEY (student_id, attempt_id)
);
