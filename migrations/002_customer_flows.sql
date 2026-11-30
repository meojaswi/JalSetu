-- Up Migration
ALTER TABLE users ADD COLUMN opted_out_at timestamptz;
ALTER TABLE inbound_messages ADD COLUMN attempts integer NOT NULL DEFAULT 0;
ALTER TABLE inbound_messages ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT now();
ALTER TABLE outbound_messages ADD COLUMN subject_user_id bigint REFERENCES users (id);
ALTER TABLE outbound_messages ADD COLUMN next_attempt_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX inbound_messages_pending_idx ON inbound_messages (id) WHERE processed_at IS NULL;
CREATE INDEX inbound_messages_window_idx ON inbound_messages (user_id, received_at DESC);
CREATE INDEX outbound_messages_due_idx ON outbound_messages (next_attempt_at, id) WHERE status = 'queued';
CREATE INDEX outbound_messages_subject_idx ON outbound_messages (subject_user_id) WHERE subject_user_id IS NOT NULL;

-- Down Migration
DROP INDEX outbound_messages_subject_idx, outbound_messages_due_idx, inbound_messages_pending_idx, inbound_messages_window_idx;
ALTER TABLE outbound_messages DROP COLUMN next_attempt_at, DROP COLUMN subject_user_id;
ALTER TABLE inbound_messages DROP COLUMN next_attempt_at, DROP COLUMN attempts;
ALTER TABLE users DROP COLUMN opted_out_at;
