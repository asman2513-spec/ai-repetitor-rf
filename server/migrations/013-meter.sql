CREATE TABLE lesson_meter (
 family TEXT REFERENCES users(id) ON DELETE CASCADE,
 period TEXT, started INTEGER, used INTEGER, session TEXT, lesson TEXT,
 until INTEGER, day INTEGER, daily INTEGER, lessons INTEGER, elapsed INTEGER, PRIMARY KEY(family,period)
);
CREATE TABLE lesson_cost (
 lesson TEXT, engine TEXT, operation TEXT, requests INTEGER, input REAL, output INTEGER,
 estimated INTEGER, units REAL, PRIMARY KEY(lesson,engine,operation)
);
ALTER TABLE subscriptions ADD COLUMN renewal_method TEXT;
ALTER TABLE subscriptions ADD COLUMN auto_renew INTEGER NOT NULL DEFAULT 0;
CREATE TABLE voice_fallback (session TEXT PRIMARY KEY REFERENCES account_sessions(id) ON DELETE CASCADE);
