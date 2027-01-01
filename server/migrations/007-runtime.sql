CREATE TABLE IF NOT EXISTS devices (
    id TEXT PRIMARY KEY,
    used_ms INTEGER NOT NULL,
    window_start INTEGER NOT NULL,
    last_seen INTEGER NOT NULL
  );
CREATE TABLE IF NOT EXISTS provider_daily (
    day INTEGER NOT NULL, bucket TEXT NOT NULL, used INTEGER NOT NULL,
    PRIMARY KEY (day, bucket)
  );
CREATE TABLE IF NOT EXISTS parent_credentials (
    device TEXT PRIMARY KEY, salt TEXT NOT NULL, hash TEXT NOT NULL
  );
CREATE TABLE IF NOT EXISTS parent_pin_failures (
    device TEXT PRIMARY KEY, failed INTEGER NOT NULL, locked_until INTEGER NOT NULL
  );
CREATE TABLE server_identity (version INTEGER PRIMARY KEY, fingerprint TEXT NOT NULL);
