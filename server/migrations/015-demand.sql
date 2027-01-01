CREATE TABLE subscription_requests (
 id INTEGER PRIMARY KEY, family TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 created INTEGER NOT NULL, plan TEXT NOT NULL, grade TEXT NOT NULL, subjects TEXT NOT NULL,
 frequency TEXT NOT NULL, email TEXT NOT NULL, contact TEXT NOT NULL, comment TEXT NOT NULL,
 consent INTEGER NOT NULL CHECK(consent=1), bonus_minutes INTEGER NOT NULL, trial_started INTEGER
);
CREATE INDEX request_family ON subscription_requests(family);
CREATE UNIQUE INDEX one_bonus ON subscription_requests(family) WHERE bonus_minutes>0;

CREATE TABLE demand_events (
 at INTEGER NOT NULL, event TEXT NOT NULL, amount REAL NOT NULL DEFAULT 1, plan TEXT
);
CREATE TRIGGER demand_registration AFTER INSERT ON users BEGIN
 INSERT INTO demand_events(at,event) VALUES(NEW.created_at,'registrations');
END;
CREATE TRIGGER demand_confirmation AFTER INSERT ON verified_contacts
WHEN instr((SELECT login FROM users WHERE id=NEW.user_id),'@')>0 BEGIN
 INSERT INTO demand_events(at,event) VALUES(NEW.verified_at,'confirmed_emails');
END;
CREATE TRIGGER demand_submission AFTER INSERT ON subscription_requests BEGIN
 INSERT INTO demand_events(at,event,plan) VALUES(NEW.created,'submitted_requests',NEW.plan);
END;
