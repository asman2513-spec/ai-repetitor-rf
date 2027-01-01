CREATE TABLE lesson_turns (
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  turn_id TEXT NOT NULL, digest TEXT NOT NULL, started INTEGER NOT NULL,
  generation INTEGER NOT NULL, status TEXT NOT NULL, response TEXT,
  PRIMARY KEY(student_id, turn_id)
);
CREATE TABLE lesson_progress (
  student_id TEXT NOT NULL REFERENCES students(id) ON DELETE CASCADE,
  module_id TEXT NOT NULL, topic_id TEXT NOT NULL, level TEXT NOT NULL,
  revision TEXT NOT NULL, version INTEGER NOT NULL, step INTEGER NOT NULL, completed INTEGER NOT NULL,
  exercise TEXT, history TEXT NOT NULL, verified INTEGER NOT NULL,
  PRIMARY KEY(student_id, module_id, topic_id, level, revision)
);
ALTER TABLE study_places ADD COLUMN revision TEXT;
ALTER TABLE study_places ADD COLUMN verified INTEGER NOT NULL DEFAULT 0;
ALTER TABLE homework_attempts ADD COLUMN status TEXT NOT NULL DEFAULT 'pending';
UPDATE homework_attempts SET status = CASE WHEN result IS NULL THEN 'unknown' ELSE 'succeeded' END;
CREATE INDEX lesson_turn_expiry ON lesson_turns(started);
CREATE INDEX homework_expiry ON homework_attempts(started_at);
CREATE INDEX checks_expiry ON homework_checks(checked_at);
CREATE INDEX study_modules_page ON study_modules(student_id,title);
CREATE INDEX study_topics_page ON study_topics(student_id,done,title);
