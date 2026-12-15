CREATE TABLE IF NOT EXISTS businesses (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  name TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS advances (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  business_id INTEGER NOT NULL REFERENCES businesses (id),
  funded_cents BIGINT NOT NULL CHECK (funded_cents > 0),
  factor_rate NUMERIC NOT NULL CHECK (factor_rate > 1),
  funded_on DATE NOT NULL,
  frequency TEXT NOT NULL CHECK (frequency IN ('daily', 'weekly'))
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  advance_id INTEGER NOT NULL REFERENCES advances (id),
  amount_cents BIGINT NOT NULL CHECK (amount_cents > 0),
  paid_on DATE NOT NULL,
  returned BOOLEAN NOT NULL DEFAULT false
);

CREATE INDEX IF NOT EXISTS payments_advance_id_idx ON payments (advance_id);
