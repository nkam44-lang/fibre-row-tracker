'use strict';
const { Pool } = require('pg');

// Render sets DATABASE_URL; Vercel's Postgres integrations set DATABASE_URL or POSTGRES_URL.
const url = process.env.DATABASE_URL || process.env.POSTGRES_URL || '';
const ON_VERCEL = !!process.env.VERCEL;
if (!url && !ON_VERCEL) {
  console.error('DATABASE_URL is not set. Point it at a PostgreSQL database.');
  process.exit(1);
}
// Render's internal connection string needs no TLS; hosted ones (Render external, Neon and others) do.
const needsTls = /render\.com|neon\.tech|sslmode=require/.test(url) || process.env.PGSSL === 'true';
const pool = url
  ? new Pool({ connectionString: url.replace(/[?&]sslmode=require/, ''), ssl: needsTls ? { rejectUnauthorized: false } : undefined, max: ON_VERCEL ? 3 : 10, idleTimeoutMillis: ON_VERCEL ? 10000 : 30000 })
  : null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS orgs (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('operator','ministry','field','admin')),
  name TEXT NOT NULL,
  subtitle TEXT,
  state TEXT,
  code_prefix TEXT,
  color TEXT,
  desk TEXT, phone TEXT, noc TEXT, email TEXT,
  webhook_url TEXT, webhook_secret TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('operator','ministry','field','admin')),
  org_id TEXT NOT NULL REFERENCES orgs(id),
  password_hash TEXT NOT NULL,
  active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_login TIMESTAMPTZ
);
CREATE TABLE IF NOT EXISTS api_keys (
  id SERIAL PRIMARY KEY,
  org_id TEXT NOT NULL REFERENCES orgs(id) ON DELETE CASCADE,
  label TEXT,
  prefix TEXT NOT NULL,
  key_hash TEXT UNIQUE NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used TIMESTAMPTZ,
  revoked BOOLEAN NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS fibre_routes (
  id SERIAL PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  name TEXT NOT NULL,
  cable_type TEXT,
  depth_m REAL,
  install_year INT,
  pts JSONB NOT NULL,
  source TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS road_contracts (
  id SERIAL PRIMARY KEY,
  contract_no TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  ministry_id TEXT NOT NULL REFERENCES orgs(id),
  state TEXT, lgas TEXT, from_addr TEXT, to_addr TEXT,
  contractor_name TEXT, contractor_phone TEXT, contractor_email TEXT,
  awarded_on DATE, start_on DATE, status TEXT,
  pts JSONB NOT NULL,
  source TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS alerts (
  id SERIAL PRIMARY KEY,
  road_id INT NOT NULL REFERENCES road_contracts(id) ON DELETE CASCADE,
  org_id TEXT NOT NULL REFERENCES orgs(id),
  status TEXT NOT NULL DEFAULT 'Awaiting operator',
  survey_on DATE,
  webhook_status TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_by INT REFERENCES users(id),
  UNIQUE (road_id, org_id)
);
CREATE TABLE IF NOT EXISTS sites (
  id SERIAL PRIMARY KEY,
  code TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  area TEXT, state TEXT, lga TEXT,
  lat DOUBLE PRECISION NOT NULL, lon DOUBLE PRECISION NOT NULL,
  org_id TEXT REFERENCES orgs(id),
  kind TEXT
);
CREATE TABLE IF NOT EXISTS incidents (
  id SERIAL PRIMARY KEY,
  ref TEXT UNIQUE,
  site_id INT REFERENCES sites(id),
  site_name TEXT, area TEXT, state TEXT,
  org_id TEXT REFERENCES orgs(id),
  lat DOUBLE PRECISION NOT NULL, lon DOUBLE PRECISION NOT NULL,
  type TEXT NOT NULL, category TEXT NOT NULL, severity TEXT, status TEXT NOT NULL,
  occurred_at TIMESTAMPTZ NOT NULL,
  notes TEXT,
  reported_by INT REFERENCES users(id),
  reporter_label TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS incidents_time ON incidents (occurred_at DESC);
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS audit_log (
  id SERIAL PRIMARY KEY,
  at TIMESTAMPTZ NOT NULL DEFAULT now(),
  user_id INT, org_id TEXT, action TEXT NOT NULL, detail JSONB
);
ALTER TABLE incidents ADD COLUMN IF NOT EXISTS route_code TEXT;
ALTER TABLE incidents ADD COLUMN IF NOT EXISTS related_road TEXT;
INSERT INTO settings (key, value) VALUES ('buffer_m', '50') ON CONFLICT DO NOTHING;
INSERT INTO settings (key, value) VALUES ('data_version', '0') ON CONFLICT DO NOTHING;
`;

async function migrate() { await pool.query(SCHEMA); }
const q = (text, params) => pool.query(text, params);

module.exports = { pool, q, migrate };
