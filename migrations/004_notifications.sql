-- Up Migration
ALTER TABLE outbound_messages ADD COLUMN failure_alerted_at timestamptz;
CREATE INDEX outbound_messages_unalerted_failure_idx ON outbound_messages (id)
  WHERE status IN ('failed','dead') AND failure_alerted_at IS NULL
    AND payload->'delivery'->>'critical'='true';
CREATE INDEX bookings_approval_due_idx ON bookings (approval_expires_at)
  WHERE status = 'PENDING';
CREATE INDEX slots_starts_at_idx ON slots (starts_at);

-- Down Migration
DROP INDEX slots_starts_at_idx, bookings_approval_due_idx, outbound_messages_unalerted_failure_idx;
ALTER TABLE outbound_messages DROP COLUMN failure_alerted_at;
