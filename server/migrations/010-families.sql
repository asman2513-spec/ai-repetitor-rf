CREATE TABLE legacy_profiles (
  device TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
  payload TEXT, PRIMARY KEY(device,id)
);
CREATE TABLE legacy_imported (source TEXT PRIMARY KEY, imported_at INTEGER NOT NULL);
CREATE TABLE verified_contacts (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, verified_at INTEGER NOT NULL
);
CREATE TABLE contact_codes (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, login TEXT NOT NULL,
  digest TEXT NOT NULL, expires INTEGER NOT NULL, attempts INTEGER NOT NULL
);
CREATE TABLE reset_delivery (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, digest TEXT NOT NULL, requested INTEGER NOT NULL
);
CREATE TABLE parent_access (
  session_id TEXT PRIMARY KEY REFERENCES account_sessions(id) ON DELETE CASCADE,
  confirmed INTEGER NOT NULL, last_used INTEGER NOT NULL
);
