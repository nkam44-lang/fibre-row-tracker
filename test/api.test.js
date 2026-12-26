'use strict';
// End-to-end API test. Needs a throwaway PostgreSQL database in DATABASE_URL.
// Example: DATABASE_URL=postgres://postgres@localhost:5432/rowtest npm test
const test = require('node:test');
const assert = require('node:assert');

const PW = 'test-password-123';
process.env.SEED_SAMPLE_DATA = 'true';
process.env.DEMO_PASSWORD = PW;
process.env.ADMIN_EMAIL = 'admin@test.example';
process.env.ADMIN_PASSWORD = PW;
process.env.PORT = '0';

const { start, pool } = require('../src/server');
let server, base;

async function client(email) {
  let cookie = '';
  const call = async (method, path, body, headers = {}) => {
    const r = await fetch(base + path, { method, headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(cookie ? { Cookie: cookie } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    return { status: r.status, body: await r.json().catch(() => null) };
  };
  if (email) { const r = await call('POST', '/api/auth/login', { email, password: PW }); assert.equal(r.status, 200, `login ${email}`); }
  return call;
}

test.before(async () => {
  await pool.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  server = await start();
  await new Promise(r => server.listening ? r() : server.on('listening', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => { server.close(); await pool.end(); });

test('health and auth', async () => {
  const anon = await client();
  assert.equal((await anon('GET', '/health')).status, 200);
  assert.equal((await anon('GET', '/api/bootstrap')).status, 401);
  assert.equal((await anon('POST', '/api/auth/login', { email: 'deltacell@demo.example', password: 'wrong-password' })).status, 401);
  const r = await anon('POST', '/api/roads', { name: 'x' }, { Origin: 'https://evil.example' });
  assert.equal(r.status, 403);
});

test('each group signs in on its own tab', async () => {
  const anon = await client();
  const wrong = await anon('POST', '/api/auth/login', { email: 'rivers.works@demo.example', password: PW, portal: 'operator' });
  assert.equal(wrong.status, 403); assert.match(wrong.body.error || wrong.body.message || '', /Works ministries/);
  assert.equal((await anon('GET', '/api/bootstrap')).status, 401);
  assert.equal((await anon('POST', '/api/auth/login', { email: 'rivers.works@demo.example', password: PW, portal: 'ministry' })).status, 200);
  const op = await client();
  assert.equal((await op('POST', '/api/auth/login', { email: 'deltacell@demo.example', password: PW, portal: 'ministry' })).status, 403);
  assert.equal((await op('POST', '/api/auth/login', { email: 'deltacell@demo.example', password: PW, portal: 'operator' })).status, 200);
  const ncc = await client();
  assert.equal((await ncc('POST', '/api/auth/login', { email: 'field.team@demo.example', password: PW, portal: 'ncc' })).status, 200);
  assert.equal((await ncc('POST', '/api/auth/login', { email: 'wrong@demo.example', password: PW, portal: 'ncc' })).status, 401);
});

test('ministry sees only its roads and no fibre geometry', async () => {
  const fmw = await client('federal.works@demo.example');
  const b = (await fmw('GET', '/api/bootstrap')).body;
  assert.ok(b.roads.length > 0);
  assert.ok(b.roads.every(r => r.min === 'fmw'));
  assert.equal(b.routes.length, 0);
  const kaiama = b.roads.find(r => r.id === 'FMW-SS-2026-041');
  assert.equal(kaiama.analysis.risk, 'High');
  assert.ok(kaiama.analysis.hits.some(h => h.op === 'dc' && h.inB > 20000));
});

test('operator sees only its own fibre and conflicts', async () => {
  const dc = await client('deltacell@demo.example');
  const b = (await dc('GET', '/api/bootstrap')).body;
  assert.ok(b.routes.every(f => f.op === 'dc'));
  assert.ok(b.roads.every(r => r.analysis.hits.every(h => h.op === 'dc')));
  assert.ok(b.alerts.length >= 3 && b.alerts.every(a => a.op === 'dc'));
  const al = b.alerts.find(a => a.status === 'Awaiting operator');
  assert.equal((await dc('POST', `/api/alerts/${al.id}/ack`)).status, 200);
  const other = await client('rivlink@demo.example');
  assert.equal((await other('POST', `/api/alerts/${al.id}/ack`)).status, 403);
});

test('a new road that crosses fibre raises an alert for the owner', async () => {
  const rv = await client('rivers.works@demo.example');
  const pts = [[4.86, 7.0], [4.84, 7.06]]; // crosses Rivlink's Port Harcourt to Aba backbone
  const chk = (await rv('POST', '/api/roads/check', { pts })).body;
  assert.equal(chk.risk, 'High');
  const out = await rv('POST', '/api/roads', { name: 'Test link road', state: 'Rivers', contractor: 'Test Co', pts });
  assert.equal(out.status, 200);
  assert.ok(out.body.alerts_created >= 1);
  const rl = await client('rivlink@demo.example');
  const b = (await rl('GET', '/api/bootstrap')).body;
  assert.ok(b.alerts.some(a => a.road === out.body.id));
  // A ministry cannot overwrite another ministry's contract
  const dt = await client('delta.works@demo.example');
  assert.equal((await dt('POST', '/api/roads', { contract_no: out.body.id, name: 'Hijack', pts })).status, 409);
});

test('machine API with keys', async () => {
  const adm = await client('admin@test.example');
  const k = (await adm('POST', '/api/admin/keys', { org: 'ct', label: 'GIS' })).body.key;
  const mk = (await adm('POST', '/api/admin/keys', { org: 'akmw', label: 'Register' })).body.key;
  const call = await client();
  const fc = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { route_id: 'CT-F03', name: 'Oron to Mbo extension', cable: 'Buried duct', depth_m: 1 }, geometry: { type: 'LineString', coordinates: [[8.23, 4.83], [8.27, 4.76], [8.32, 4.66]] } }] };
  const r1 = await call('POST', '/api/v1/fibre-routes', fc, { Authorization: `Bearer ${k}` });
  assert.equal(r1.status, 201); assert.equal(r1.body.results[0].id, 'CT-F03');
  const r2 = await call('POST', '/api/v1/road-contracts', { contract_no: 'AKMW-2026-015', name: 'Oron to Mbo shoreline road', state: 'Akwa Ibom', route: { type: 'LineString', coordinates: [[8.2301, 4.8302], [8.2701, 4.7602], [8.3201, 4.6602]] } }, { Authorization: `Bearer ${mk}` });
  assert.equal(r2.status, 201); assert.equal(r2.body.results[0].risk, 'High');
  assert.equal(r2.body.results[0].conflicts[0].operator, 'Coastline Telecom');
  const r3 = await call('GET', '/api/v1/conflicts', null, { Authorization: `Bearer ${k}` });
  assert.ok(r3.body.conflicts.some(c => c.contract_no === 'AKMW-2026-015'));
  const gc = r3.body.conflicts.find(c => c.contract_no === 'AKMW-2026-015');
  const gr = (gc.routes || gc.fibre)[0];
  assert.ok(gr.crossings.length || gr.buffer_stretches.length);
  const gp = gr.crossings[0] || gr.buffer_stretches[0].start;
  assert.ok(gp.lat > 4 && gp.lat < 5.5 && gp.lon > 8 && gp.lon < 9);
  assert.equal((await call('POST', '/api/v1/road-contracts', {}, { Authorization: `Bearer ${k}` })).status, 403);
  assert.equal((await call('GET', '/api/v1/conflicts', null, { Authorization: 'Bearer nope' })).status, 401);
});

test('field team logs and resolves incidents', async () => {
  const f = await client('field.team@demo.example');
  const b = (await f('GET', '/api/bootstrap')).body;
  assert.equal(b.roads.length, 0); assert.equal(b.routes.length, 0);
  assert.ok(b.incidents.length >= 170);
  const site = b.sites[0];
  const r = await f('POST', '/api/incidents', { site: site.code, type: 'Battery bank theft', sev: 'Critical', status: 'Open', notes: 'Test' });
  assert.equal(r.status, 200);
  assert.equal((await f('PATCH', `/api/incidents/${r.body.id}`, { status: 'Resolved' })).status, 200);
  const off = await f('POST', '/api/incidents', { lat: 4.8, lon: 7.0, type: 'Cable or fibre theft' });
  assert.equal(off.status, 200);
  const dc = await client('deltacell@demo.example');
  assert.equal((await dc('POST', '/api/incidents', { site: site.code, type: 'Battery bank theft' })).status, 400); // operators: fibre cuts only
});

test('admin changes the buffer and conflicts recompute', async () => {
  const adm = await client('admin@test.example');
  const before = (await adm('GET', '/api/bootstrap')).body.roads.find(r => r.id === 'CRMW-2026-007').analysis.risk;
  assert.equal(before, 'Watch');
  assert.equal((await adm('PUT', '/api/settings', { buffer_m: 100 })).status, 200);
  const after = (await adm('GET', '/api/bootstrap')).body.roads.find(r => r.id === 'CRMW-2026-007').analysis.risk;
  assert.equal(after, 'High');
  const fmw = await client('federal.works@demo.example');
  assert.equal((await fmw('PUT', '/api/settings', { buffer_m: 50 })).status, 403);
  await adm('PUT', '/api/settings', { buffer_m: 50 });
});

test('operators see road works nationwide and report fibre cuts', async () => {
  const ct = await client('coastline@demo.example');
  const b = (await ct('GET', '/api/bootstrap')).body;
  assert.ok(b.roads.length >= 20, 'all roads nationwide');
  assert.ok(b.roads.every(r => r.analysis.hits.every(h => h.op === 'ct')));
  assert.ok(b.routes.every(f => f.op === 'ct'));
  assert.equal(b.sites.length, 0);
  // A cut 20 m off the Uyo to Itu bypass, on Coastline's Calabar to Uyo route
  const r = await ct('POST', '/api/incidents', { lat: 5.0742, lon: 7.9182, route: 'CT-F01', type: 'Fibre cut by road works', notes: 'Test cut' });
  assert.equal(r.status, 200);
  assert.equal(r.body.related_road?.contract_no, 'AKMW-2026-009');
  assert.equal((await ct('POST', '/api/incidents', { lat: 5, lon: 7.9, type: 'Battery bank theft' })).status, 400);
  assert.equal((await ct('POST', '/api/incidents', { lat: 5, lon: 7.9, route: 'DC-F01', type: 'Fibre cut, cause unknown' })).status, 400);
  const mine = (await ct('GET', '/api/bootstrap')).body.incidents;
  assert.ok(mine.some(i => i.id === r.body.id && i.related_road));
  assert.ok(mine.every(i => i.op === 'ct'));
  assert.equal((await ct('PATCH', `/api/incidents/${r.body.id}`, { status: 'Resolved' })).status, 200);
  const dc = await client('deltacell@demo.example');
  assert.equal((await dc('PATCH', `/api/incidents/${r.body.id}`, { status: 'Open' })).status, 404);
  const admin = await client('admin@test.example');
  assert.ok((await admin('GET', '/api/bootstrap')).body.incidents.some(i => i.id === r.body.id));
});
