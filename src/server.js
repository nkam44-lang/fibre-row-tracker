'use strict';
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const helmet = require('helmet');
const bcrypt = require('bcryptjs');
const { q, migrate, pool } = require('./db');
const { analyze, cleanPts, fromGeoJSON, lengthM, pointToLine, RANK } = require('./geo');
const { ensureBase, seedSample, ensureDemoUsers, ITYPES, FIBRE_TYPES, DEMO_USERS, CON, mb } = require('./seed');
const { STATES, ensureMinistries, seedNational } = require('./national');

const PROD = process.env.NODE_ENV === 'production';
const PORT = Number(process.env.PORT ?? 3000);
const ON_VERCEL = !!process.env.VERCEL;
// On Vercel the secret can be left unset: the app then makes one and keeps it in the database.
let SECRET = process.env.SESSION_SECRET || (PROD || ON_VERCEL ? null : 'dev-only-secret-change-me');
if (!SECRET && !ON_VERCEL) { console.error('SESSION_SECRET must be set in production.'); process.exit(1); }
const SAMPLE = process.env.SEED_SAMPLE_DATA === 'true';
const SESSION_HOURS = 12;

const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(helmet({
  // OpenStreetMap's tile servers refuse tile requests that carry no Referer (they answer 403).
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      imgSrc: ["'self'", 'data:', 'https://tile.openstreetmap.org', 'https://*.tile.openstreetmap.org'],
      styleSrc: ["'self'", "'unsafe-inline'", 'https://fonts.googleapis.com'],
      fontSrc: ["'self'", 'https://fonts.gstatic.com'],
      scriptSrc: ["'self'"],
      connectSrc: ["'self'"],
      frameAncestors: ["'none'"]
    }
  }
}));
app.use(express.json({ limit: '5mb', type: ['application/json', 'application/geo+json'] }));

/* ---------------- helpers ---------------- */
const asyncH = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
class HttpError extends Error { constructor(status, msg) { super(msg); this.status = status; } }
const bad = msg => new HttpError(400, msg);
const str = (v, max = 200) => (v === undefined || v === null ? '' : String(v)).trim().slice(0, max);
const isoDay = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? String(v) : null;
async function audit(user, action, detail) {
  await q(`INSERT INTO audit_log (user_id, org_id, action, detail) VALUES ($1,$2,$3,$4)`, [user?.id || null, user?.org_id || null, action, detail ? JSON.stringify(detail) : null]).catch(() => {});
}

/* ---------------- sessions ---------------- */
const sign = s => crypto.createHmac('sha256', SECRET).update(s).digest('base64url');
function makeToken(uid) { const exp = Date.now() + SESSION_HOURS * 3600e3; const body = `${uid}.${exp}`; return `${body}.${sign(body)}`; }
function readToken(t) {
  const [uid, exp, sig] = String(t || '').split('.');
  if (!uid || !exp || !sig) return null;
  const want = sign(`${uid}.${exp}`);
  if (want.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(sig))) return null;
  if (Number(exp) < Date.now()) return null;
  return Number(uid);
}
function cookies(req) { const out = {}; for (const p of String(req.headers.cookie || '').split(';')) { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); } return out; }
function setSession(res, uid) {
  res.setHeader('Set-Cookie', `sid=${makeToken(uid)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_HOURS * 3600}${PROD ? '; Secure' : ''}`);
}
const clearSession = res => res.setHeader('Set-Cookie', `sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${PROD ? '; Secure' : ''}`);

async function loadUser(req, _res, next) {
  const uid = readToken(cookies(req).sid);
  if (uid) {
    const r = await q(`SELECT u.id,u.email,u.name,u.role,u.org_id,o.name org_name,o.kind org_kind,o.state org_state FROM users u JOIN orgs o ON o.id=u.org_id WHERE u.id=$1 AND u.active`, [uid]);
    req.user = r.rows[0] || null;
  }
  next();
}
const need = (...roles) => (req, _res, next) => {
  if (!req.user) return next(new HttpError(401, 'Please sign in.'));
  if (roles.length && !roles.includes(req.user.role)) return next(new HttpError(403, 'Your account cannot do that.'));
  next();
};
// Same-origin check for browser writes (the session cookie is SameSite=Lax too).
function sameOrigin(req, _res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const o = req.headers.origin;
  if (o && new URL(o).host !== req.headers.host) return next(new HttpError(403, 'Cross-site request refused.'));
  next();
}

/* ---------------- login rate limit ---------------- */
const tries = new Map();
function limited(key) {
  const now = Date.now(), t = (tries.get(key) || []).filter(x => now - x < 15 * 60e3);
  tries.set(key, t);
  return t.length >= 10;
}
const noteTry = key => tries.get(key).push(Date.now());

/* ---------------- conflict engine with cache ---------------- */
// The data version lives in the database, so every server instance (Render, or many on Vercel) sees each change.
let cache = null;
async function bump() { cache = null; await q(`UPDATE settings SET value=(COALESCE(NULLIF(value,''),'0')::bigint + 1)::text WHERE key='data_version'`); }
async function engine() {
  const st = Object.fromEntries((await q(`SELECT key, value FROM settings WHERE key IN ('buffer_m','data_version')`)).rows.map(r => [r.key, r.value]));
  const B = Number(st.buffer_m) || 50, version = st.data_version || '0';
  if (cache && cache.v === version && cache.B === B) return cache;
  const [routes, roads] = await Promise.all([
    q(`SELECT code,org_id,name,cable_type,depth_m,pts,source,updated_at FROM fibre_routes ORDER BY code`),
    q(`SELECT * FROM road_contracts ORDER BY awarded_on DESC NULLS LAST, id DESC`)
  ]);
  const A = new Map();
  for (const r of roads.rows) A.set(r.id, analyze(r, routes.rows, B));
  cache = { v: version, B, routes: routes.rows, roads: roads.rows, A };
  return cache;
}

/* Raise one alert per (road, fibre owner) for High or Medium risk, then notify by webhook. */
async function syncAlerts() {
  const E = await engine();
  const created = [];
  for (const r of E.roads) {
    const a = E.A.get(r.id);
    const ops = [...new Set(a.hits.filter(h => RANK[h.risk] >= 2).map(h => h.op))];
    for (const op of ops) {
      const ins = await q(`INSERT INTO alerts (road_id, org_id) VALUES ($1,$2) ON CONFLICT (road_id, org_id) DO NOTHING RETURNING id`, [r.id, op]);
      if (ins.rowCount) created.push({ id: ins.rows[0].id, road: r, op, analysis: a });
    }
  }
  for (const c of created) sendWebhook(c).catch(() => {});
  return created.length;
}
async function sendWebhook({ id, road, op, analysis }) {
  const o = (await q(`SELECT webhook_url, webhook_secret FROM orgs WHERE id=$1`, [op])).rows[0];
  if (!o?.webhook_url) return;
  const hits = analysis.hits.filter(h => h.op === op);
  const body = JSON.stringify({
    event: 'conflict.created', alert_id: id, risk: hits[0]?.risk, buffer_m: cache?.B,
    road: { contract_no: road.contract_no, name: road.name, state: road.state, works_start: road.start_on, contractor: { name: road.contractor_name, phone: road.contractor_phone, email: road.contractor_email } },
    fibre: hits.map(h => ({ route_id: h.rid, crossings_km: h.xs.map(x => +(x.m / 1000).toFixed(2)), crossing_points: h.xs.map(x => x.ll), inside_buffer_m: h.inB, closest_m: h.minD, ...conflictPoints(h) }))
  });
  const sig = o.webhook_secret ? crypto.createHmac('sha256', o.webhook_secret).update(body).digest('hex') : '';
  let status;
  try {
    const res = await fetch(o.webhook_url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Row-Signature': `sha256=${sig}` }, body, signal: AbortSignal.timeout(8000) });
    status = `HTTP ${res.status}`;
  } catch (e) { status = 'Failed: ' + e.message.slice(0, 80); }
  await q(`UPDATE alerts SET webhook_status=$2 WHERE id=$1`, [id, status]);
}

/* ---------------- visibility rules ---------------- */
function roadVisible(user, road, a) {
  if (user.role === 'admin') return true;
  if (user.role === 'ministry') return road.ministry_id === user.org_id;
  if (user.role === 'operator') return true; // road works nationwide, read-only
  return false;
}
function filterAnalysis(user, a) {
  if (user.role !== 'operator') return a;
  const hits = a.hits.filter(h => h.op === user.org_id);
  return { ...a, hits, risk: hits.length ? hits[0].risk : 'Clear' };
}
const roadOut = (r, a) => ({
  id: r.contract_no, name: r.name, min: r.ministry_id, state: r.state, lgas: r.lgas, from: r.from_addr, to: r.to_addr,
  contractor: r.contractor_name, cphone: r.contractor_phone, cemail: r.contractor_email,
  awarded: r.awarded_on ? toDay(r.awarded_on) : null, start: r.start_on ? toDay(r.start_on) : null, status: r.status, src: r.source, pts: r.pts, analysis: a
});
const routeOut = f => ({ id: f.code, op: f.org_id, name: f.name, type: f.cable_type, depth: f.depth_m, pts: f.pts, src: f.source, updated: toDay(f.updated_at) });
function toDay(d) { const x = new Date(d); return isNaN(x) ? null : `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`; }

/* GPS points of a conflict, for APIs and webhooks: [lat, lon] */
const conflictPoints = h => ({
  crossings: h.xs.map(x => ({ km: +(x.m / 1000).toFixed(2), lat: x.ll[0], lon: x.ll[1] })),
  buffer_stretches: h.st.map((st, i) => ({ from_km: +((h.sk?.[i]?.[0] ?? 0) / 1000).toFixed(2), to_km: +((h.sk?.[i]?.[1] ?? 0) / 1000).toFixed(2), start: { lat: st[0][0], lon: st[0][1] }, end: { lat: st[st.length - 1][0], lon: st[st.length - 1][1] } }))
});

/* ---------------- routes: auth ---------------- */
app.get('/health', asyncH(async (_req, res) => { await q('SELECT 1'); res.json({ ok: true }); }));
app.use(loadUser);
app.use('/api', sameOrigin);

app.get('/api/public', asyncH(async (_req, res) => {
  const c = (await q(`SELECT (SELECT count(*) FROM road_contracts)::int roads, (SELECT count(*) FROM fibre_routes)::int routes,
    (SELECT count(*) FROM orgs WHERE kind='operator')::int operators, (SELECT count(*) FROM incidents)::int incidents`)).rows[0];
  res.json({ demo: SAMPLE ? DEMO_USERS.map(([email, name, role]) => ({ email, name, role })) : [], counts: c });
}));

const PORTALS = { operator: { label: 'Network operators', roles: ['operator'] }, ministry: { label: 'Works ministries', roles: ['ministry'] }, ncc: { label: 'NCC task force', roles: ['admin', 'field'] } };
app.post('/api/auth/login', asyncH(async (req, res) => {
  const email = str(req.body?.email, 200).toLowerCase(), pw = String(req.body?.password || '');
  const key = `${req.ip}|${email}`;
  if (limited(key)) throw new HttpError(429, 'Too many attempts. Try again in 15 minutes.');
  const r = await q(`SELECT id,password_hash,role FROM users WHERE email=$1 AND active`, [email]);
  const ok = r.rows[0] && await bcrypt.compare(pw, r.rows[0].password_hash);
  if (!ok) { noteTry(key); throw new HttpError(401, 'That email and password do not match.'); }
  tries.delete(key);
  // Each group signs in on its own tab; an account works only on its own tab.
  const portal = str(req.body?.portal, 20);
  if (portal && PORTALS[portal] && !PORTALS[portal].roles.includes(r.rows[0].role)) {
    const right = Object.values(PORTALS).find(x => x.roles.includes(r.rows[0].role));
    throw new HttpError(403, `This account signs in on the ${right ? right.label : 'other'} tab.`);
  }
  await q(`UPDATE users SET last_login=now() WHERE id=$1`, [r.rows[0].id]);
  setSession(res, r.rows[0].id);
  res.json({ ok: true });
}));
app.post('/api/auth/logout', (_req, res) => { clearSession(res); res.json({ ok: true }); });

/* Everything the signed-in user may see, in one call. */
app.get('/api/bootstrap', need(), asyncH(async (req, res) => {
  const u = req.user, E = await engine();
  const orgs = (await q(`SELECT id,kind,name,subtitle,state,code_prefix,color,desk,phone,noc,email FROM orgs ORDER BY kind,name`)).rows;
  const roads = u.role === 'field' ? [] : E.roads.filter(r => roadVisible(u, r, E.A.get(r.id))).map(r => roadOut(r, filterAnalysis(u, E.A.get(r.id))));
  const routes = u.role === 'admin' ? E.routes : u.role === 'operator' ? E.routes.filter(f => f.org_id === u.org_id) : [];
  const roadNo = new Map(E.roads.map(r => [r.id, r.contract_no]));
  let alerts = (await q(`SELECT a.*, r.ministry_id FROM alerts a JOIN road_contracts r ON r.id=a.road_id ORDER BY a.created_at DESC`)).rows;
  alerts = alerts.filter(a => u.role === 'admin' || (u.role === 'operator' && a.org_id === u.org_id) || (u.role === 'ministry' && a.ministry_id === u.org_id))
    .map(a => ({ id: a.id, road: roadNo.get(a.road_id), op: a.org_id, created: toDay(a.created_at), status: a.status, survey: a.survey_on ? toDay(a.survey_on) : null, webhook: a.webhook_status }));
  let sites = [], incidents = [];
  const incOut = i => ({ id: i.ref || `INC-${i.id}`, dbid: i.id, site: i.site_code || 'Off-site', site_name: i.site_name, area: i.area, state: i.state, op: i.org_id, lat: i.lat, lon: i.lon, type: i.type, cat: i.category, sev: i.severity, status: i.status, at: i.occurred_at, by: i.reporter_label, notes: i.notes || '', route: i.route_code, related_road: (() => { try { return i.related_road ? JSON.parse(i.related_road) : null; } catch (e) { return null; } })(), mine: i.reported_by === u.id });
  if (u.role === 'field' || u.role === 'admin') {
    sites = (await q(`SELECT id,code,name,area,state,lga,lat,lon,org_id,kind FROM sites ORDER BY state,name`)).rows;
    incidents = (await q(`SELECT i.*, s.code site_code FROM incidents i LEFT JOIN sites s ON s.id=i.site_id WHERE occurred_at > now() - interval '400 days' ORDER BY occurred_at DESC LIMIT 5000`)).rows.map(incOut);
  } else if (u.role === 'operator') {
    incidents = (await q(`SELECT i.*, s.code site_code FROM incidents i LEFT JOIN sites s ON s.id=i.site_id WHERE i.org_id=$1 AND i.type = ANY($2) AND occurred_at > now() - interval '400 days' ORDER BY occurred_at DESC LIMIT 500`, [u.org_id, FIBRE_TYPES])).rows.map(incOut);
  }
  res.json({
    user: { id: u.id, email: u.email, name: u.name, role: u.role, org: u.org_id, org_name: u.org_name, org_state: u.org_state },
    buffer: E.B, states: STATES.map(([name, code, capital, lat, lon, zoom]) => ({ name, code, capital, lat, lon, zoom })), orgs, roads, routes: routes.map(routeOut), alerts, sites, incidents, itypes: ITYPES.map(t => [t[0], t[1]]), fibre_types: FIBRE_TYPES
  });
}));

/* ---------------- roads ---------------- */
function readRoadBody(b, user) {
  const pts = cleanPts(b.pts);
  if (!pts) throw bad('The route needs at least two valid GPS points as [latitude, longitude].');
  const name = str(b.name, 200);
  if (!name) throw bad('Give the road project a name.');
  const ministry = user.role === 'admin' ? str(b.min || b.ministry_id, 40) : user.org_id;
  return {
    name, ministry, pts, state: str(b.state, 60), lgas: str(b.lgas, 200), from: str(b.from, 200), to: str(b.to, 200),
    contractor: str(b.contractor, 200), cphone: str(b.cphone, 60), cemail: str(b.cemail, 120),
    awarded: isoDay(b.awarded), start: isoDay(b.start), status: str(b.status, 40) || 'Awarded', contract_no: str(b.contract_no || b.id, 60)
  };
}
app.post('/api/roads/check', need('ministry', 'admin'), asyncH(async (req, res) => {
  const pts = cleanPts(req.body?.pts);
  if (!pts) throw bad('The route needs at least two valid GPS points.');
  const E = await engine();
  res.json(analyze({ pts }, E.routes, E.B));
}));
async function saveRoad(user, b, source) {
  const r = readRoadBody(b, user);
  const m = (await q(`SELECT id,code_prefix FROM orgs WHERE id=$1 AND kind='ministry'`, [r.ministry])).rows[0];
  if (!m) throw bad('Unknown ministry.');
  let no = r.contract_no;
  if (!no) { const n = (await q(`SELECT count(*)::int n FROM road_contracts WHERE ministry_id=$1`, [m.id])).rows[0].n; no = `${m.code_prefix || m.id.toUpperCase()}-${new Date().getFullYear()}-${String(n + 101)}`; }
  const ex = (await q(`SELECT id, ministry_id FROM road_contracts WHERE contract_no=$1`, [no])).rows[0];
  if (ex && ex.ministry_id !== m.id) throw new HttpError(409, `Contract ${no} belongs to another ministry.`);
  const vals = [no, r.name, m.id, r.state, r.lgas, r.from, r.to, r.contractor, r.cphone, r.cemail, r.awarded, r.start, r.status, JSON.stringify(r.pts), source];
  if (ex) await q(`UPDATE road_contracts SET name=$2,state=$4,lgas=$5,from_addr=$6,to_addr=$7,contractor_name=$8,contractor_phone=$9,contractor_email=$10,awarded_on=$11,start_on=$12,status=$13,pts=$14,source=$15,updated_at=now() WHERE contract_no=$1`, vals);
  else await q(`INSERT INTO road_contracts (contract_no,name,ministry_id,state,lgas,from_addr,to_addr,contractor_name,contractor_phone,contractor_email,awarded_on,start_on,status,pts,source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`, vals);
  await bump();
  const alerts = await syncAlerts();
  const E = await engine(), row = E.roads.find(x => x.contract_no === no);
  await audit(user, ex ? 'road.update' : 'road.create', { contract_no: no, source });
  return { id: no, updated: !!ex, alerts_created: alerts, analysis: E.A.get(row.id) };
}
app.post('/api/roads', need('ministry', 'admin'), asyncH(async (req, res) => res.json(await saveRoad(req.user, req.body || {}, str(req.body?.source, 60) || 'Entered by ministry'))));

/* ---------------- fibre routes ---------------- */
async function saveRoute(user, b, source) {
  const pts = cleanPts(b.pts);
  if (!pts) throw bad('The route needs at least two valid GPS points as [latitude, longitude].');
  const op = user.role === 'admin' ? str(b.op || b.org_id, 40) : user.org_id;
  const o = (await q(`SELECT id,code_prefix FROM orgs WHERE id=$1 AND kind='operator'`, [op])).rows[0];
  if (!o) throw bad('Unknown fibre owner.');
  let code = str(b.code || b.route_id || b.id, 60);
  if (!code) { const n = (await q(`SELECT count(*)::int n FROM fibre_routes WHERE org_id=$1`, [o.id])).rows[0].n; code = `${o.code_prefix || o.id.toUpperCase()}-F${String(n + 1).padStart(2, '0')}`; }
  const ex = (await q(`SELECT org_id FROM fibre_routes WHERE code=$1`, [code])).rows[0];
  if (ex && ex.org_id !== o.id) throw new HttpError(409, `Route ${code} belongs to another operator.`);
  const depth = Number(b.depth ?? b.depth_m);
  const vals = [code, o.id, str(b.name, 200) || code, str(b.type || b.cable || b.cable_type, 60) || 'Buried duct', Number.isFinite(depth) ? depth : null, JSON.stringify(pts), source];
  if (ex) await q(`UPDATE fibre_routes SET name=$3,cable_type=$4,depth_m=$5,pts=$6,source=$7,updated_at=now() WHERE code=$1`, vals);
  else await q(`INSERT INTO fibre_routes (code,org_id,name,cable_type,depth_m,pts,source) VALUES ($1,$2,$3,$4,$5,$6,$7)`, vals);
  await bump();
  const alerts = await syncAlerts();
  const E = await engine();
  const roads_hit = E.roads.filter(r => E.A.get(r.id).hits.some(h => h.rid === code)).length;
  await audit(user, ex ? 'route.update' : 'route.create', { code, source });
  return { id: code, updated: !!ex, roads_hit, alerts_created: alerts, length_m: Math.round(lengthM(pts)) };
}
app.post('/api/routes', need('operator', 'admin'), asyncH(async (req, res) => res.json(await saveRoute(req.user, req.body || {}, str(req.body?.source, 60) || 'Uploaded by operator'))));

/* ---------------- alerts ---------------- */
async function ownAlert(req) {
  const a = (await q(`SELECT * FROM alerts WHERE id=$1`, [Number(req.params.id)])).rows[0];
  if (!a) throw new HttpError(404, 'Alert not found.');
  if (req.user.role === 'operator' && a.org_id !== req.user.org_id) throw new HttpError(403, 'Not your alert.');
  return a;
}
app.post('/api/alerts/:id/ack', need('operator', 'admin'), asyncH(async (req, res) => {
  const a = await ownAlert(req);
  await q(`UPDATE alerts SET status='Acknowledged', updated_at=now(), updated_by=$2 WHERE id=$1 AND status='Awaiting operator'`, [a.id, req.user.id]);
  await audit(req.user, 'alert.ack', { id: a.id }); res.json({ ok: true });
}));
app.post('/api/alerts/:id/survey', need('operator', 'admin'), asyncH(async (req, res) => {
  const a = await ownAlert(req), d = isoDay(req.body?.date);
  if (!d) throw bad('Pick a survey date.');
  await q(`UPDATE alerts SET status='Joint survey booked', survey_on=$2, updated_at=now(), updated_by=$3 WHERE id=$1`, [a.id, d, req.user.id]);
  await audit(req.user, 'alert.survey', { id: a.id, date: d }); res.json({ ok: true });
}));

/* ---------------- incidents ---------------- */
async function saveIncident(user, b) {
  const t = ITYPES.find(x => x[0] === b.type);
  if (!t) throw bad('Choose what happened.');
  const isOp = user.role === 'operator';
  if (isOp && !FIBRE_TYPES.includes(t[0])) throw bad('Operators can report fibre cuts and cable theft only.');
  let site = null;
  if (b.site && !isOp) site = (await q(`SELECT * FROM sites WHERE code=$1`, [str(b.site, 40)])).rows[0];
  let lat = Number(b.lat), lon = Number(b.lon);
  if (site) { lat = site.lat; lon = site.lon; }
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) throw bad(isOp ? 'Pick the cut location on the map.' : 'Pick a site, or a point on the map.');
  let route = null;
  if (isOp && b.route) {
    route = (await q(`SELECT code FROM fibre_routes WHERE code=$1 AND org_id=$2`, [str(b.route, 60), user.org_id])).rows[0]?.code || null;
    if (!route) throw bad('That route is not one of yours.');
  }
  const near = site || (await q(`SELECT * FROM sites ORDER BY (lat-$1)^2+(lon-$2)^2 LIMIT 1`, [lat, lon])).rows[0];
  const when = b.time ? new Date(b.time) : new Date();
  if (isNaN(when) || when > new Date(Date.now() + 3600e3)) throw bad('The time looks wrong.');
  const sev = ['Critical', 'Major', 'Minor'].includes(b.sev) ? b.sev : 'Major';
  const status = ['Open', 'In progress', 'Resolved'].includes(b.status) ? b.status : 'Open';
  // Road works within 1 km of a fibre cut are a likely cause: record the nearest one.
  let related = null;
  if (FIBRE_TYPES.includes(t[0])) {
    const E = await engine();
    let best = null;
    for (const r of E.roads) { const d = pointToLine([lat, lon], r.pts); if (d.d <= 1000 && (!best || d.d < best.d)) best = { ...d, r }; }
    if (best) related = { contract_no: best.r.contract_no, name: best.r.name, contractor: best.r.contractor_name, phone: best.r.contractor_phone, email: best.r.contractor_email, ministry: best.r.ministry_id, distance_m: Math.round(best.d), km: +(best.m / 1000).toFixed(2), status: best.r.status };
  }
  const label = isOp ? `Fibre cut near ${near ? near.area : 'unknown area'}` : site ? site.name : near ? `Near ${near.name}` : 'Off-site';
  const r = await q(`INSERT INTO incidents (site_id,site_name,area,state,org_id,lat,lon,type,category,severity,status,occurred_at,notes,reported_by,reporter_label,route_code,related_road)
    VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17) RETURNING id`,
  [site?.id || null, label, near?.area || null, near?.state || null, isOp ? user.org_id : (site?.org_id || near?.org_id || null), lat, lon, t[0], t[1], sev, status, when, str(b.notes, 1000), user.id, user.name, route, related ? JSON.stringify(related) : null]);
  const ref = `INC-${5000 + r.rows[0].id}`;
  await q(`UPDATE incidents SET ref=$2 WHERE id=$1`, [r.rows[0].id, ref]);
  await audit(user, 'incident.create', { ref });
  return { id: ref, related_road: related };
}
app.post('/api/incidents', need('field', 'admin', 'operator'), asyncH(async (req, res) => res.json(await saveIncident(req.user, req.body || {}))));
app.patch('/api/incidents/:ref', need('field', 'admin', 'operator'), asyncH(async (req, res) => {
  const status = req.body?.status;
  if (!['Open', 'In progress', 'Resolved'].includes(status)) throw bad('Unknown status.');
  const r = req.user.role === 'operator'
    ? await q(`UPDATE incidents SET status=$2 WHERE ref=$1 AND org_id=$3 AND type = ANY($4)`, [str(req.params.ref, 40), status, req.user.org_id, FIBRE_TYPES])
    : await q(`UPDATE incidents SET status=$2 WHERE ref=$1`, [str(req.params.ref, 40), status]);
  if (!r.rowCount) throw new HttpError(404, 'Incident not found.');
  await audit(req.user, 'incident.status', { ref: req.params.ref, status }); res.json({ ok: true });
}));

/* ---------------- admin ---------------- */
app.put('/api/settings', need('admin'), asyncH(async (req, res) => {
  const v = Math.round(Number(req.body?.buffer_m));
  if (!(v >= 5 && v <= 500)) throw bad('Buffer must be between 5 and 500 m.');
  await q(`UPDATE settings SET value=$1 WHERE key='buffer_m'`, [String(v)]);
  cache = null; const n = await syncAlerts();
  await audit(req.user, 'settings.buffer', { v }); res.json({ ok: true, alerts_created: n });
}));
app.get('/api/admin', need('admin'), asyncH(async (_req, res) => {
  const users = (await q(`SELECT u.id,u.email,u.name,u.role,u.org_id,u.active,u.last_login FROM users u ORDER BY u.org_id,u.email`)).rows;
  const keys = (await q(`SELECT id,org_id,label,prefix,created_at,last_used,revoked FROM api_keys ORDER BY created_at DESC`)).rows;
  const hooks = (await q(`SELECT id, webhook_url FROM orgs WHERE webhook_url IS NOT NULL`)).rows;
  res.json({ users, keys, hooks });
}));
app.post('/api/admin/orgs', need('admin'), asyncH(async (req, res) => {
  const b = req.body || {}, id = str(b.id, 20).toLowerCase();
  if (!/^[a-z][a-z0-9-]{1,19}$/.test(id)) throw bad('Short id: letters, digits and hyphens, starting with a letter.');
  if (!['operator', 'ministry', 'field'].includes(b.kind)) throw bad('Choose operator, ministry or field.');
  if (!str(b.name)) throw bad('Give the organisation a name.');
  const r = await q(`INSERT INTO orgs (id,kind,name,subtitle,state,code_prefix,color,desk,phone,noc,email) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
    [id, b.kind, str(b.name), str(b.subtitle) || null, str(b.state, 60) || null, str(b.code_prefix, 20).toUpperCase() || id.toUpperCase(), /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : '#475569', str(b.desk) || null, str(b.phone, 60) || null, str(b.noc, 60) || null, str(b.email, 120) || null]);
  if (!r.rowCount) throw new HttpError(409, 'That id is taken.');
  await audit(req.user, 'org.create', { id }); res.json({ ok: true });
}));
app.post('/api/admin/users', need('admin'), asyncH(async (req, res) => {
  const b = req.body || {}, email = str(b.email, 200).toLowerCase(), pw = String(b.password || '');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw bad('Enter a valid email.');
  if (pw.length < 10) throw bad('The password must be at least 10 characters.');
  const o = (await q(`SELECT kind FROM orgs WHERE id=$1`, [str(b.org, 40)])).rows[0];
  if (!o) throw bad('Unknown organisation.');
  const r = await q(`INSERT INTO users (email,name,role,org_id,password_hash) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (email) DO NOTHING`, [email, str(b.name) || email, o.kind, str(b.org, 40), await bcrypt.hash(pw, 12)]);
  if (!r.rowCount) throw new HttpError(409, 'That email already has an account.');
  await audit(req.user, 'user.create', { email }); res.json({ ok: true });
}));
app.post('/api/admin/users/:id/active', need('admin'), asyncH(async (req, res) => {
  if (Number(req.params.id) === req.user.id) throw bad('You cannot switch off your own account.');
  await q(`UPDATE users SET active=$2 WHERE id=$1`, [Number(req.params.id), !!req.body?.active]);
  await audit(req.user, 'user.active', { id: req.params.id, active: !!req.body?.active }); res.json({ ok: true });
}));
app.post('/api/admin/keys', need('admin'), asyncH(async (req, res) => {
  const org = str(req.body?.org, 40);
  const o = (await q(`SELECT kind FROM orgs WHERE id=$1`, [org])).rows[0];
  if (!o || !['operator', 'ministry'].includes(o.kind)) throw bad('API keys are for operators and ministries.');
  const key = `rowk_${crypto.randomBytes(24).toString('base64url')}`;
  await q(`INSERT INTO api_keys (org_id,label,prefix,key_hash) VALUES ($1,$2,$3,$4)`, [org, str(req.body?.label, 80) || 'API key', key.slice(0, 10), crypto.createHash('sha256').update(key).digest('hex')]);
  await audit(req.user, 'key.create', { org }); res.json({ key });
}));
app.post('/api/admin/keys/:id/revoke', need('admin'), asyncH(async (req, res) => {
  await q(`UPDATE api_keys SET revoked=true WHERE id=$1`, [Number(req.params.id)]);
  await audit(req.user, 'key.revoke', { id: req.params.id }); res.json({ ok: true });
}));
app.post('/api/admin/orgs/:id/webhook', need('admin'), asyncH(async (req, res) => {
  const url = str(req.body?.url, 300);
  if (url && !/^https:\/\//.test(url)) throw bad('Webhook URLs must start with https://');
  const secret = url ? crypto.randomBytes(24).toString('hex') : null;
  await q(`UPDATE orgs SET webhook_url=$2, webhook_secret=$3 WHERE id=$1 AND kind='operator'`, [str(req.params.id, 40), url || null, secret]);
  await audit(req.user, 'org.webhook', { id: req.params.id }); res.json({ ok: true, secret });
}));

/* ---------------- machine API for operator and ministry systems ---------------- */
async function apiKey(req, _res, next) {
  const m = /^Bearer\s+(\S+)$/.exec(req.headers.authorization || '');
  if (!m) return next(new HttpError(401, 'Send Authorization: Bearer <api key>.'));
  const h = crypto.createHash('sha256').update(m[1]).digest('hex');
  const r = (await q(`SELECT k.id, k.org_id, o.kind, o.name FROM api_keys k JOIN orgs o ON o.id=k.org_id WHERE k.key_hash=$1 AND NOT k.revoked`, [h])).rows[0];
  if (!r) return next(new HttpError(401, 'Unknown or revoked API key.'));
  await q(`UPDATE api_keys SET last_used=now() WHERE id=$1`, [r.id]);
  req.user = { id: null, role: r.kind, org_id: r.org_id, name: `${r.name} (API)` };
  next();
}
app.post('/api/v1/fibre-routes', asyncH(apiKey), asyncH(async (req, res) => {
  if (req.user.role !== 'operator') throw new HttpError(403, 'Only operator keys can send fibre routes.');
  const b = req.body || {}, feats = b.type === 'FeatureCollection' ? b.features : b.type === 'Feature' ? [b] : null;
  if (!Array.isArray(feats) || !feats.length) throw bad('Send a GeoJSON Feature or FeatureCollection of LineStrings.');
  if (feats.length > 500) throw bad('Send at most 500 features per request.');
  const results = [];
  for (const f of feats) {
    const p = f.properties || {}, lines = fromGeoJSON(f.geometry);
    if (!lines.length) { results.push({ route_id: p.route_id || null, error: 'No usable LineString' }); continue; }
    const pts = lines.length === 1 ? lines[0] : lines.flat();
    try { results.push(await saveRoute(req.user, { code: p.route_id, name: p.name, type: p.cable, depth: p.depth_m, pts }, 'Operator API')); }
    catch (e) { results.push({ route_id: p.route_id || null, error: e.message }); }
  }
  res.status(201).json({ results });
}));
app.post('/api/v1/road-contracts', asyncH(apiKey), asyncH(async (req, res) => {
  if (req.user.role !== 'ministry') throw new HttpError(403, 'Only ministry keys can send road contracts.');
  const list = Array.isArray(req.body) ? req.body : [req.body || {}];
  if (list.length > 200) throw bad('Send at most 200 contracts per request.');
  const E0 = await engine(), results = [];
  const names = new Map((await q(`SELECT id,name FROM orgs`)).rows.map(o => [o.id, o.name]));
  for (const c of list) {
    const lines = c.route ? fromGeoJSON(c.route) : [];
    const pts = lines.length ? lines.flat() : c.pts;
    try {
      const out = await saveRoad(req.user, { contract_no: c.contract_no, name: c.name, state: c.state, lgas: c.lgas, from: c.from, to: c.to, contractor: c.contractor?.name, cphone: c.contractor?.phone, cemail: c.contractor?.email, awarded: c.awarded_on, start: c.works_start, status: c.status, pts }, 'Ministry API');
      results.push({ contract_no: out.id, risk: out.analysis.risk, buffer_m: E0.B, conflicts: [...new Set(out.analysis.hits.map(h => h.op))].map(op => ({ operator: names.get(op) || op, routes: out.analysis.hits.filter(h => h.op === op).map(h => ({ route_id: h.rid, risk: h.risk, crossings_km: h.xs.map(x => +(x.m / 1000).toFixed(2)), inside_buffer_m: h.inB, closest_m: h.minD, ...conflictPoints(h) })) })) });
    } catch (e) { results.push({ contract_no: c.contract_no || null, error: e.message }); }
  }
  res.status(201).json({ results });
}));
app.post('/api/v1/fibre-cuts', asyncH(apiKey), asyncH(async (req, res) => {
  if (req.user.role !== 'operator') throw new HttpError(403, 'Only operator keys can report fibre cuts.');
  const list = Array.isArray(req.body) ? req.body : [req.body || {}];
  if (list.length > 100) throw bad('Send at most 100 reports per request.');
  const results = [];
  for (const c of list) {
    try { results.push(await saveIncident(req.user, { type: c.type || 'Fibre cut, cause unknown', lat: c.lat, lon: c.lon, route: c.route_id, sev: c.severity, status: c.status, time: c.occurred_at, notes: c.notes })); }
    catch (e) { results.push({ error: e.message }); }
  }
  res.status(201).json({ results });
}));
app.get('/api/v1/conflicts', asyncH(apiKey), asyncH(async (req, res) => {
  if (req.user.role !== 'operator') throw new HttpError(403, 'Only operator keys can read conflicts.');
  const E = await engine();
  const out = E.roads.map(r => ({ r, a: filterAnalysis(req.user, E.A.get(r.id)) })).filter(x => x.a.hits.length).map(({ r, a }) => ({
    contract_no: r.contract_no, name: r.name, risk: a.risk, works_start: r.start_on ? toDay(r.start_on) : null,
    contractor: { name: r.contractor_name, phone: r.contractor_phone, email: r.contractor_email },
    fibre: a.hits.map(h => ({ route_id: h.rid, risk: h.risk, crossings_km: h.xs.map(x => +(x.m / 1000).toFixed(2)), inside_buffer_m: h.inB, closest_m: h.minD, ...conflictPoints(h) }))
  }));
  res.json({ buffer_m: E.B, conflicts: out });
}));

/* ---------------- static front end ---------------- */
app.use('/vendor/leaflet', express.static(path.join(path.dirname(require.resolve('leaflet/package.json')), 'dist'), { maxAge: '7d' }));
const VER = (process.env.RENDER_GIT_COMMIT || process.env.VERCEL_GIT_COMMIT_SHA || process.env.VERCEL_DEPLOYMENT_ID || String(Date.now())).replace(/^dpl_/, '').slice(0, 8);
const INDEX = require('fs').readFileSync(path.join(__dirname, '..', 'public', 'index.html'), 'utf8').replace(/(\/(?:style\.css|app\.js))/g, `$1?v=${VER}`);
app.get(['/', '/index.html'], (_req, res) => { res.set('Cache-Control', 'no-cache'); res.type('html').send(INDEX); });
app.use(express.static(path.join(__dirname, '..', 'public'), { maxAge: PROD ? '7d' : 0, index: false }));

app.use((err, req, res, _next) => {
  const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Something went wrong on the server.' : err.message });
});

/* Set up the database once per server instance. A lock keeps two instances from doing it at the same time. */
async function init() {
  const c = await pool.connect();
  try {
    await c.query('SELECT pg_advisory_lock(7734001)');
    await migrate();
    await ensureBase();
    await ensureMinistries();
    if (SAMPLE) {
      const a = await seedSample(), b = await seedNational(CON, ITYPES, mb);
      await ensureDemoUsers();
      if (a || b) { await bump(); await syncAlerts(); }
    }
    if (!SECRET) {
      await q(`INSERT INTO settings (key, value) VALUES ('session_secret', $1) ON CONFLICT DO NOTHING`, [crypto.randomBytes(32).toString('base64url')]);
      SECRET = (await q(`SELECT value FROM settings WHERE key='session_secret'`)).rows[0].value;
    }
  } finally {
    await c.query('SELECT pg_advisory_unlock(7734001)').catch(() => {});
    c.release();
  }
}
let ready = null;
const whenReady = () => (ready = ready || init().catch(e => { ready = null; throw e; }));

async function start() {
  await whenReady();
  return app.listen(PORT, () => console.log(`Fibre right-of-way tracker listening on ${PORT}`));
}
if (require.main === module) start().catch(e => { console.error(e); process.exit(1); });

/* Vercel runs the app as a function: set up on the first request, and explain a missing database plainly. */
const SETUP_PAGE = `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Setup needed</title>
<body style="font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:60px auto;padding:0 20px;color:#16302f">
<h1 style="font-size:24px">The tracker needs its database</h1>
<p>This deployment has no PostgreSQL database connected yet. In the Vercel project, open <b>Storage</b>, create or connect a Postgres database (for example Neon), and connect it to this project. Vercel then adds <code>DATABASE_URL</code> for you.</p>
<p>To load the sample data and demo accounts, also add <code>SEED_SAMPLE_DATA</code> set to <code>true</code> and <code>DEMO_PASSWORD</code> under <b>Settings &gt; Environment Variables</b>, then redeploy.</p></body></html>`;
async function vercelHandler(req, res) {
  if (!pool) {
    res.statusCode = 503;
    if (String(req.url).startsWith('/api/')) { res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ error: 'The database is not connected yet.' })); }
    res.setHeader('Content-Type', 'text/html; charset=utf-8'); return res.end(SETUP_PAGE);
  }
  try { await whenReady(); }
  catch (e) { console.error('Setup failed', e); res.statusCode = 503; res.setHeader('Content-Type', 'application/json'); return res.end(JSON.stringify({ error: 'The server could not reach its database. Try again in a minute.' })); }
  return app(req, res);
}
module.exports = { app, start, pool, vercelHandler };
