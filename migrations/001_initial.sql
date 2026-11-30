-- Up Migration
-- Core schema (PRD section 14). One database per client, so there is no tenant column (D-003).
-- Money is stored in whole rupees (D-026). Instants are timestamptz (D-032).

CREATE TABLE users (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  phone       text UNIQUE CHECK (phone ~ '^\+[1-9][0-9]{7,14}$'), -- NULL after anonymisation
  name        text,
  role        text NOT NULL DEFAULT 'customer'
              CHECK (role IN ('customer', 'staff', 'manager', 'owner')),
  language    text,
  blocked     boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE areas (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name       text NOT NULL,
  pincodes   text[] NOT NULL DEFAULT '{}',
  aliases    text[] NOT NULL DEFAULT '{}',
  surcharge  integer NOT NULL DEFAULT 0 CHECK (surcharge >= 0),
  active     boolean NOT NULL DEFAULT true
);
CREATE UNIQUE INDEX areas_name_key ON areas (lower(name));

CREATE TABLE products (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  config_key  text NOT NULL UNIQUE,
  litres      integer NOT NULL CHECK (litres > 0),
  label       text,
  price       integer NOT NULL CHECK (price > 0),
  active      boolean NOT NULL DEFAULT true
);

CREATE TABLE addresses (
  id          bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id     bigint NOT NULL REFERENCES users (id),
  label       text,
  text        text NOT NULL,
  area_id     bigint NOT NULL REFERENCES areas (id),
  landmark    text,
  latitude    double precision,
  longitude   double precision,
  is_default  boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX addresses_user_idx ON addresses (user_id);
CREATE UNIQUE INDEX addresses_one_default ON addresses (user_id) WHERE is_default;

CREATE TABLE slots (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  date          date NOT NULL,
  start_time    time NOT NULL,
  end_time      time NOT NULL,
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  capacity      integer NOT NULL CHECK (capacity >= 0),
  booked_count  integer NOT NULL DEFAULT 0,
  status        text NOT NULL DEFAULT 'OPEN'
                CHECK (status IN ('OPEN', 'FULL', 'DISABLED', 'CLOSED')),
  version       integer NOT NULL DEFAULT 0,
  source        text NOT NULL CHECK (source IN ('template', 'manual')),
  UNIQUE (date, start_time, end_time),
  CHECK (end_time > start_time),
  CHECK (ends_at > starts_at),
  CONSTRAINT slots_no_overbooking CHECK (booked_count >= 0 AND booked_count <= capacity)
);

CREATE SEQUENCE booking_code_seq START 1001;

CREATE TABLE bookings (
  id                   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  code                 text UNIQUE,
  user_id              bigint NOT NULL REFERENCES users (id),
  created_by           bigint NOT NULL REFERENCES users (id),
  slot_id              bigint NOT NULL REFERENCES slots (id),
  product_id           bigint NOT NULL REFERENCES products (id),
  area_id              bigint NOT NULL REFERENCES areas (id),
  address_text         text, -- snapshot; NULL after anonymisation
  qty_litres           integer NOT NULL CHECK (qty_litres > 0),
  price                integer NOT NULL CHECK (price >= 0),
  status               text NOT NULL CHECK (status IN (
                         'HELD', 'PENDING', 'CONFIRMED', 'DISPATCHED', 'DELIVERED',
                         'FAILED', 'CANCELLED', 'REJECTED', 'EXPIRED')),
  payment_mode         text CHECK (payment_mode IN ('cash', 'upi_on_delivery')),
  cancel_reason        text,
  reschedule_count     integer NOT NULL DEFAULT 0 CHECK (reschedule_count >= 0),
  idempotency_key      text NOT NULL UNIQUE,
  is_test              boolean NOT NULL DEFAULT false,
  hold_expires_at      timestamptz,
  approval_expires_at  timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  held_at              timestamptz,
  pending_at           timestamptz,
  confirmed_at         timestamptz,
  dispatched_at        timestamptz,
  delivered_at         timestamptz,
  failed_at            timestamptz,
  cancelled_at         timestamptz,
  rejected_at          timestamptz,
  expired_at           timestamptz,
  -- A booking gets its code when the customer confirms (D-021).
  CONSTRAINT bookings_code_when_confirmed
    CHECK (code IS NOT NULL OR status IN ('HELD', 'EXPIRED', 'CANCELLED'))
);
CREATE INDEX bookings_slot_idx ON bookings (slot_id, status);
CREATE INDEX bookings_user_idx ON bookings (user_id, status);
CREATE UNIQUE INDEX bookings_one_hold_per_user ON bookings (user_id) WHERE status = 'HELD';

CREATE TABLE booking_events (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  booking_id     bigint NOT NULL REFERENCES bookings (id),
  from_status    text,
  to_status      text NOT NULL,
  actor_user_id  bigint REFERENCES users (id), -- NULL for system actions
  reason         text,
  metadata       jsonb NOT NULL DEFAULT '{}',
  created_at     timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX booking_events_booking_idx ON booking_events (booking_id);

CREATE TABLE conversations (
  user_id          bigint PRIMARY KEY REFERENCES users (id),
  state            text NOT NULL,
  flow_id          text,
  context          jsonb NOT NULL DEFAULT '{}',
  last_inbound_at  timestamptz,
  expires_at       timestamptz,
  handoff_until    timestamptz,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE inbound_messages (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  wa_message_id  text NOT NULL UNIQUE,
  user_id        bigint REFERENCES users (id),
  type           text NOT NULL,
  payload        jsonb, -- NULL after retention purge
  received_at    timestamptz NOT NULL DEFAULT now(),
  processed_at   timestamptz
);

CREATE TABLE outbound_messages (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id        bigint NOT NULL REFERENCES users (id),
  dedupe_key     text NOT NULL UNIQUE,
  kind           text NOT NULL,
  template_name  text,
  payload        jsonb, -- NULL after retention purge
  status         text NOT NULL DEFAULT 'queued'
                 CHECK (status IN ('queued', 'sent', 'delivered', 'read', 'failed', 'dead')),
  attempts       integer NOT NULL DEFAULT 0,
  last_error     text,
  wa_message_id  text UNIQUE,
  created_at     timestamptz NOT NULL DEFAULT now(),
  updated_at     timestamptz NOT NULL DEFAULT now(),
  sent_at        timestamptz
);
CREATE INDEX outbound_messages_status_idx ON outbound_messages (status, created_at);

CREATE TABLE settings (
  key         text PRIMARY KEY,
  value       jsonb NOT NULL,
  updated_by  bigint REFERENCES users (id),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE holidays (
  date  date PRIMARY KEY,
  note  text
);

CREATE TABLE audit_log (
  id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_user_id  bigint REFERENCES users (id),
  action         text NOT NULL,
  entity         text NOT NULL,
  entity_id      text,
  before         jsonb,
  after          jsonb,
  created_at     timestamptz NOT NULL DEFAULT now()
);

-- Down Migration
DROP TABLE audit_log, holidays, settings, outbound_messages, inbound_messages, conversations,
  booking_events, bookings, slots, addresses, products, areas, users;
DROP SEQUENCE booking_code_seq;
