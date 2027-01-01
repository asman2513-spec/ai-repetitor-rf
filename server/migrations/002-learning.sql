CREATE TABLE study_days (
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  active_ms INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  incorrect INTEGER NOT NULL DEFAULT 0,
  homework_correct INTEGER NOT NULL DEFAULT 0,
  homework_incorrect INTEGER NOT NULL DEFAULT 0,
  homework_checks INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (student_id, day)
);
CREATE TABLE study_activity (
  student_id TEXT PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
  session_id TEXT NOT NULL REFERENCES account_sessions(id) ON DELETE CASCADE,
  activity_id TEXT NOT NULL,
  last_at INTEGER NOT NULL,
  stopped INTEGER NOT NULL CHECK (stopped IN (0, 1))
);
CREATE TABLE study_modules (
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  module_id TEXT NOT NULL,
  title TEXT NOT NULL,
  topic_ids TEXT,
  topic_count INTEGER NOT NULL CHECK (topic_count > 0),
  PRIMARY KEY (student_id, module_id)
);
CREATE TABLE study_topics (
  student_id TEXT NOT NULL,
  module_id TEXT NOT NULL,
  topic_id TEXT NOT NULL,
  title TEXT NOT NULL,
  done INTEGER NOT NULL CHECK (done IN (0, 1)),
  PRIMARY KEY (student_id, module_id, topic_id),
  FOREIGN KEY (student_id, module_id) REFERENCES study_modules(student_id, module_id) ON DELETE CASCADE
);
CREATE TABLE study_places (
  student_id TEXT PRIMARY KEY REFERENCES students(id) ON DELETE CASCADE,
  module_id TEXT NOT NULL,
  topic_id TEXT NOT NULL,
  title TEXT NOT NULL,
  level TEXT NOT NULL,
  step INTEGER NOT NULL,
  phase TEXT NOT NULL,
  note TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE homework_checks (
  id INTEGER PRIMARY KEY,
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  checked_at INTEGER NOT NULL,
  task TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('correct', 'incorrect', 'ungraded')),
  done INTEGER NOT NULL CHECK (done IN (0, 1))
);
CREATE INDEX homework_checks_by_student ON homework_checks(student_id, id DESC);
