CREATE INDEX intervals_expiry ON study_intervals(end_at);
CREATE INDEX activity_expiry ON study_activity(last_at);
CREATE INDEX pending_expiry ON homework_attempts(started_at) WHERE status='pending';
CREATE INDEX contact_expiry ON contact_codes(expires);
CREATE INDEX reset_expiry ON password_resets(expires_at);
CREATE INDEX delivery_expiry ON reset_delivery(requested);
