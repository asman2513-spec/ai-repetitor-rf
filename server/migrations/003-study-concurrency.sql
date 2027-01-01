ALTER TABLE study_activity RENAME TO study_activity_v2;
CREATE TABLE study_activity (
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES account_sessions(id) ON DELETE CASCADE,
  activity_id TEXT NOT NULL,
  last_at INTEGER NOT NULL,
  stopped INTEGER NOT NULL CHECK (stopped IN (0, 1)),
  PRIMARY KEY (session_id, activity_id)
);
INSERT INTO study_activity SELECT * FROM study_activity_v2;
DROP TABLE study_activity_v2;
CREATE INDEX study_activity_by_student ON study_activity(student_id);

CREATE TABLE study_intervals (
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  start_at INTEGER NOT NULL,
  end_at INTEGER NOT NULL CHECK (end_at > start_at),
  PRIMARY KEY (student_id, start_at)
);
CREATE INDEX study_intervals_by_end ON study_intervals(student_id, end_at);

CREATE TABLE study_lessons (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL REFERENCES account_sessions(id) ON DELETE CASCADE,
  lesson_key TEXT,
  latest_turn INTEGER NOT NULL DEFAULT 1,
  UNIQUE (session_id, lesson_key)
);

CREATE TABLE study_lesson_cursor (
  student_id TEXT PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
  lesson_id INTEGER NOT NULL
);
