'use strict';
// Usage: ADMIN_EMAIL=you@example.org ADMIN_PASSWORD='a long password' npm run create-admin
const { migrate, pool } = require('./db');
const { ensureBase } = require('./seed');
(async () => {
  if (!process.env.ADMIN_EMAIL || !process.env.ADMIN_PASSWORD) { console.error('Set ADMIN_EMAIL and ADMIN_PASSWORD first.'); process.exit(1); }
  await migrate(); await ensureBase(); await pool.end();
})().catch(e => { console.error(e); process.exit(1); });
