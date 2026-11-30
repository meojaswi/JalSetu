-- Up Migration
ALTER TABLE users ADD COLUMN customer_test_mode boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN test_owner_id bigint UNIQUE REFERENCES users (id);
CREATE TABLE admin_sessions (
  user_id bigint PRIMARY KEY REFERENCES users (id) ON DELETE CASCADE,
  context jsonb NOT NULL,
  expires_at timestamptz NOT NULL
);
CREATE TABLE closed_delivery_days (date date PRIMARY KEY);

-- Down Migration
DROP TABLE closed_delivery_days, admin_sessions;
ALTER TABLE users DROP COLUMN test_owner_id, DROP COLUMN customer_test_mode;
