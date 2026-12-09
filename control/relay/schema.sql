CREATE TABLE IF NOT EXISTS relay_registration (
  installation_id TEXT PRIMARY KEY NOT NULL, public_key TEXT NOT NULL, instance_id TEXT NOT NULL,
  user_hash TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, token_box TEXT,
  revision INTEGER NOT NULL CHECK(revision>0), active INTEGER NOT NULL CHECK(active IN (0,1)),
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS relay_registration_scope ON relay_registration(instance_id,user_hash,active);
CREATE TABLE IF NOT EXISTS relay_request (
  instance_id TEXT NOT NULL, request_id TEXT NOT NULL, expires_at INTEGER NOT NULL,
  PRIMARY KEY(instance_id,request_id)
);
CREATE INDEX IF NOT EXISTS relay_request_expiry ON relay_request(expires_at);
CREATE TABLE IF NOT EXISTS relay_delivery (
  instance_id TEXT NOT NULL, delivery_id TEXT NOT NULL, installation_id TEXT NOT NULL,
  user_hash TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0, lease_until INTEGER NOT NULL DEFAULT 0,
  expires_at INTEGER NOT NULL,
  PRIMARY KEY(instance_id,delivery_id)
);
CREATE INDEX IF NOT EXISTS relay_delivery_due ON relay_delivery(state,lease_until,expires_at);

CREATE TABLE IF NOT EXISTS relay_token_claim (token_hash TEXT PRIMARY KEY NOT NULL, installation_id TEXT NOT NULL);
