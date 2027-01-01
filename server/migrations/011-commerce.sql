ALTER TABLE subscriptions ADD COLUMN plan_id TEXT NOT NULL DEFAULT 'standard';
ALTER TABLE subscriptions ADD COLUMN order_id TEXT;
CREATE UNIQUE INDEX subscription_order ON subscriptions(order_id);
CREATE TABLE family_time (
  family TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  day INTEGER NOT NULL, used INTEGER NOT NULL, pause_until INTEGER NOT NULL,
  session TEXT NOT NULL, lesson TEXT NOT NULL, until INTEGER NOT NULL
);
CREATE TABLE payment_orders (
  id TEXT PRIMARY KEY, family TEXT NOT NULL REFERENCES users(id), operation TEXT NOT NULL,
  plan TEXT NOT NULL, price_version TEXT NOT NULL, months INTEGER NOT NULL, discount INTEGER NOT NULL,
  amount INTEGER NOT NULL CHECK(amount > 0), shop TEXT NOT NULL, test INTEGER NOT NULL,
  created INTEGER NOT NULL, provider TEXT UNIQUE, state TEXT NOT NULL DEFAULT 'new',
  refund TEXT, UNIQUE(family, operation)
);
CREATE INDEX orders_by_family ON payment_orders(family, created);
CREATE TABLE operator_events (
  operation TEXT PRIMARY KEY, actor TEXT NOT NULL, action TEXT NOT NULL,
  resource TEXT NOT NULL, created INTEGER NOT NULL
);
