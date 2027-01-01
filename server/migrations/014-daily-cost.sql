ALTER TABLE lesson_cost RENAME TO undated_lesson_cost;
CREATE TABLE lesson_cost (
 day INTEGER NOT NULL, lesson TEXT NOT NULL, engine TEXT NOT NULL, operation TEXT NOT NULL,
 requests INTEGER NOT NULL, input REAL NOT NULL, output INTEGER NOT NULL,
 estimated INTEGER NOT NULL, units REAL NOT NULL, PRIMARY KEY(day,lesson,engine,operation)
);
-- Older aggregates have no trustworthy UTC date.
INSERT INTO lesson_cost SELECT -1, * FROM undated_lesson_cost;
DROP TABLE undated_lesson_cost;
ALTER TABLE provider_jobs ADD COLUMN token_hold INTEGER NOT NULL DEFAULT 0;
