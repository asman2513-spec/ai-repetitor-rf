CREATE TABLE users (
  id TEXT PRIMARY KEY,
  login TEXT NOT NULL UNIQUE,
  password_salt TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE TABLE students (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  profile_id TEXT NOT NULL,
  grade TEXT NOT NULL,
  local_id TEXT,
  UNIQUE (user_id, local_id),
  UNIQUE (user_id, id)
);
CREATE TABLE account_sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  student_id TEXT,
  access_hash TEXT NOT NULL,
  refresh_hash TEXT NOT NULL,
  access_until INTEGER NOT NULL,
  refresh_until INTEGER NOT NULL,
  FOREIGN KEY (user_id, student_id) REFERENCES students(user_id, id) ON DELETE CASCADE
);
CREATE INDEX account_sessions_expiry ON account_sessions(refresh_until);
CREATE TABLE subscriptions (
  id INTEGER PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  status TEXT NOT NULL CHECK (status IN ('pending', 'paid', 'cancelled')),
  starts_at INTEGER NOT NULL,
  ends_at INTEGER NOT NULL CHECK (ends_at > starts_at),
  paid_at INTEGER,
  CHECK (status <> 'paid' OR paid_at IS NOT NULL)
);
CREATE INDEX subscriptions_by_user ON subscriptions(user_id, status);
CREATE TABLE promo_codes (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL UNIQUE,
  created_at INTEGER NOT NULL,
  redeem_until INTEGER NOT NULL,
  max_activations INTEGER NOT NULL CHECK (max_activations > 0),
  duration_days INTEGER CHECK (duration_days > 0)
);
CREATE TABLE promo_activations (
  promo_id TEXT NOT NULL REFERENCES promo_codes(id),
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  activated_at INTEGER NOT NULL,
  access_until INTEGER,
  PRIMARY KEY (promo_id, user_id)
);
CREATE INDEX promo_activations_by_user ON promo_activations(user_id);
CREATE TABLE security_events (
  hour INTEGER NOT NULL,
  kind TEXT NOT NULL,
  subject TEXT NOT NULL,
  last_at INTEGER NOT NULL,
  count INTEGER NOT NULL,
  PRIMARY KEY (hour, kind, subject)
);
