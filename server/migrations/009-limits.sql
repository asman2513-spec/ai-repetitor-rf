CREATE TABLE request_windows(bucket TEXT NOT NULL, stamp INTEGER NOT NULL);
CREATE INDEX request_bucket ON request_windows(bucket,stamp);
CREATE INDEX request_expiry ON request_windows(stamp);
CREATE TABLE provider_jobs(id TEXT PRIMARY KEY, day INTEGER NOT NULL, family TEXT NOT NULL,
  profile TEXT NOT NULL, kind TEXT NOT NULL, expires INTEGER NOT NULL, units INTEGER NOT NULL,
  state TEXT NOT NULL, input INTEGER, output INTEGER, calls INTEGER NOT NULL DEFAULT 0);
CREATE INDEX provider_family ON provider_jobs(day,family);
CREATE INDEX provider_profile ON provider_jobs(day,profile);
CREATE INDEX provider_pending ON provider_jobs(state,expires);
