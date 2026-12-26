CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  role text NOT NULL CHECK (role IN ('customer','restaurant','rider','admin')),
  email text UNIQUE, password_hash text, lat float8, lng float8);

CREATE TABLE IF NOT EXISTS riders (
  user_id uuid PRIMARY KEY REFERENCES users,
  capacity int NOT NULL CHECK (capacity > 0),
  load int NOT NULL DEFAULT 0 CHECK (load BETWEEN 0 AND capacity));

CREATE TABLE IF NOT EXISTS orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_id uuid NOT NULL REFERENCES users,
  restaurant_id uuid NOT NULL REFERENCES users,
  rider_id uuid REFERENCES riders,
  status text NOT NULL DEFAULT 'PLACED'
    CHECK (status IN ('PLACED','ACCEPTED','READY','PICKED_UP','DELIVERED','CANCELLED')),
  payment_status text NOT NULL DEFAULT 'PENDING',
  refund_due boolean NOT NULL DEFAULT false,
  items jsonb, total bigint NOT NULL, drop_lat float8, drop_lng float8, prep_time_mins int,
  accepted_at timestamptz, ready_at timestamptz, promised_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now());

CREATE TABLE IF NOT EXISTS offers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id uuid NOT NULL REFERENCES orders,
  rider_id uuid NOT NULL REFERENCES riders,
  status text NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING','ACCEPTED','EXPIRED','CANCELLED')),
  expires_at timestamptz NOT NULL);
CREATE UNIQUE INDEX IF NOT EXISTS one_pending ON offers(order_id) WHERE status = 'PENDING';
CREATE UNIQUE INDEX IF NOT EXISTS one_accepted ON offers(order_id) WHERE status = 'ACCEPTED';

CREATE TABLE IF NOT EXISTS idempotency_keys (
  customer_id uuid NOT NULL, key text NOT NULL, request_hash text NOT NULL, order_id uuid,
  PRIMARY KEY (customer_id, key));

CREATE TABLE IF NOT EXISTS payment_events (
  event_id text PRIMARY KEY, order_id uuid NOT NULL, amount bigint NOT NULL);

CREATE TABLE IF NOT EXISTS order_events (
  id bigserial PRIMARY KEY, order_id uuid NOT NULL, type text NOT NULL,
  actor_id uuid, detail jsonb, at timestamptz NOT NULL DEFAULT now());
