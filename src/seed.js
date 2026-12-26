'use strict';
// Sample data: every operator, ministry contact, contractor, phone number and
// route below is invented for demonstration. Load it only when
// SEED_SAMPLE_DATA=true, and only into an empty database.
const bcrypt = require('bcryptjs');
const { q, pool } = require('./db');

const BASE_ORGS = [
  { id: 'tf', kind: 'admin', name: 'Zonal CNII task force', subtitle: 'Coordinator' },
  { id: 'field', kind: 'field', name: 'CNII field team', subtitle: 'Site patrols in the zone' }
];
const SAMPLE_ORGS = [
  { id: 'dc', kind: 'operator', name: 'Deltacell Networks', subtitle: 'Mobile network operator', code_prefix: 'DC', color: '#2563eb', desk: 'Fibre right-of-way desk', phone: '+234 000 111 0101', noc: '+234 000 111 0199', email: 'row@deltacell.example' },
  { id: 'eq', kind: 'operator', name: 'Equinet Mobile', subtitle: 'Mobile network operator', code_prefix: 'EQ', color: '#9333ea', desk: 'Network protection unit', phone: '+234 000 111 0201', noc: '+234 000 111 0299', email: 'fibre.protect@equinet.example' },
  { id: 'ct', kind: 'operator', name: 'Coastline Telecom', subtitle: 'Mobile network operator', code_prefix: 'CT', color: '#0891b2', desk: 'Transmission planning desk', phone: '+234 000 111 0301', noc: '+234 000 111 0399', email: 'row@coastline.example' },
  { id: 'rl', kind: 'operator', name: 'Rivlink Fibre Ltd', subtitle: 'Fibre infrastructure company', code_prefix: 'RL', color: '#65a30d', desk: 'Wayleave and permits desk', phone: '+234 000 111 0401', noc: '+234 000 111 0499', email: 'wayleave@rivlink.example' },
  { id: 'bw', kind: 'operator', name: 'Bightway Fibre Co.', subtitle: 'Fibre infrastructure company', code_prefix: 'BW', color: '#db2777', desk: 'Route records office', phone: '+234 000 111 0501', noc: '+234 000 111 0599', email: 'routes@bightway.example' },
  { id: 'fmw', kind: 'ministry', name: 'Federal Ministry of Works', subtitle: 'Headquarters and zonal offices', code_prefix: 'FMW-HQ' },
  { id: 'rvmw', kind: 'ministry', name: 'Rivers State Ministry of Works', state: 'Rivers', code_prefix: 'RVMW' },
  { id: 'dtmw', kind: 'ministry', name: 'Delta State Ministry of Works', state: 'Delta', code_prefix: 'DTMW' },
  { id: 'bymw', kind: 'ministry', name: 'Bayelsa State Ministry of Works', state: 'Bayelsa', code_prefix: 'BYMW' },
  { id: 'akmw', kind: 'ministry', name: 'Akwa Ibom State Ministry of Works', state: 'Akwa Ibom', code_prefix: 'AKMW' },
  { id: 'crmw', kind: 'ministry', name: 'Cross River State Ministry of Works', state: 'Cross River', code_prefix: 'CRMW' },
  { id: 'edmw', kind: 'ministry', name: 'Edo State Ministry of Works', state: 'Edo', code_prefix: 'EDMW' }
];
const DEMO_USERS = [
  ['deltacell@demo.example', 'Deltacell right-of-way desk', 'operator', 'dc'],
  ['rivlink@demo.example', 'Rivlink wayleave desk', 'operator', 'rl'],
  ['equinet@demo.example', 'Equinet network protection unit', 'operator', 'eq'],
  ['coastline@demo.example', 'Coastline transmission planning desk', 'operator', 'ct'],
  ['bightway@demo.example', 'Bightway route records office', 'operator', 'bw'],
  ['federal.works@demo.example', 'Federal works, zonal office', 'ministry', 'fmw'],
  ['rivers.works@demo.example', 'Rivers works, contracts unit', 'ministry', 'rvmw'],
  ['delta.works@demo.example', 'Delta works, contracts unit', 'ministry', 'dtmw'],
  ['akwaibom.works@demo.example', 'Akwa Ibom works, contracts unit', 'ministry', 'akmw'],
  ['crossriver.works@demo.example', 'Cross River works, contracts unit', 'ministry', 'crmw'],
  ['bayelsa.works@demo.example', 'Bayelsa works, contracts unit', 'ministry', 'bymw'],
  ['lagos.works@demo.example', 'Lagos works, contracts unit', 'ministry', 'lamw'],
  ['kano.works@demo.example', 'Kano works, contracts unit', 'ministry', 'knmw'],
  ['enugu.works@demo.example', 'Enugu works, contracts unit', 'ministry', 'enmw'],
  ['plateau.works@demo.example', 'Plateau works, contracts unit', 'ministry', 'plmw'],
  ['oyo.works@demo.example', 'Oyo works, contracts unit', 'ministry', 'oymw'],
  ['borno.works@demo.example', 'Borno works, contracts unit', 'ministry', 'bomw'],
  ['sokoto.works@demo.example', 'Sokoto works, contracts unit', 'ministry', 'skmw'],
  ['fct.works@demo.example', 'FCT engineering services, contracts unit', 'ministry', 'fcmw'],
  ['field.team@demo.example', 'CNII field team', 'field', 'field'],
  ['coordinator@demo.example', 'Task force coordinator', 'admin', 'tf']
];
const CON = [
  ['Ironbridge Civil Works Ltd', '+234 000 222 0101', 'site@ironbridge.example'],
  ['Greenpath Roads Nigeria Ltd', '+234 000 222 0201', 'projects@greenpath.example'],
  ['Atlantic Pavement Ltd', '+234 000 222 0301', 'engineer@atlanticpave.example'],
  ['Kestrel Infrastructure Ltd', '+234 000 222 0401', 'site.office@kestrel.example'],
  ['Riverbend Engineering Ltd', '+234 000 222 0501', 'works@riverbend.example'],
  ['Sandline Construction Co.', '+234 000 222 0601', 'pm@sandline.example']
];
const CITIES = [
  ['Port Harcourt', 'Rivers', 'Obio/Akpor', 4.815, 7.05, 6, 10], ['Eleme', 'Rivers', 'Eleme', 4.79, 7.12, 3, 6], ['Ahoada', 'Rivers', 'Ahoada East', 5.08, 6.65, 3, 6], ['Bori', 'Rivers', 'Khana', 4.67, 7.37, 2, 2], ['Omoku', 'Rivers', 'Ogba/Egbema/Ndoni', 5.34, 6.66, 2, 4], ['Bonny', 'Rivers', 'Bonny', 4.45, 7.17, 1, 1],
  ['Yenagoa', 'Bayelsa', 'Yenagoa', 4.92, 6.26, 3, 3], ['Kaiama', 'Bayelsa', 'Kolokuma/Opokuma', 5.12, 6.22, 1, 1],
  ['Warri', 'Delta', 'Warri South', 5.52, 5.75, 5, 9], ['Ughelli', 'Delta', 'Ughelli North', 5.49, 6.0, 3, 6], ['Sapele', 'Delta', 'Sapele', 5.89, 5.68, 2, 3], ['Asaba', 'Delta', 'Oshimili South', 6.2, 6.73, 2, 2], ['Kwale', 'Delta', 'Ndokwa West', 5.71, 6.43, 1, 2],
  ['Benin City', 'Edo', 'Oredo', 6.335, 5.627, 4, 4], ['Auchi', 'Edo', 'Etsako West', 7.07, 6.27, 1, 1], ['Ekpoma', 'Edo', 'Esan West', 6.74, 6.14, 1, 1],
  ['Uyo', 'Akwa Ibom', 'Uyo', 5.04, 7.91, 3, 2], ['Eket', 'Akwa Ibom', 'Eket', 4.64, 7.92, 2, 2], ['Oron', 'Akwa Ibom', 'Oron', 4.83, 8.23, 1, 1],
  ['Calabar', 'Cross River', 'Calabar Municipal', 4.96, 8.33, 3, 2], ['Ikom', 'Cross River', 'Ikom', 5.96, 8.71, 1, 1], ['Ogoja', 'Cross River', 'Ogoja', 6.66, 8.8, 1, 1]
];
const SC = { Rivers: 'RV', Bayelsa: 'BY', Delta: 'DT', Edo: 'ED', 'Akwa Ibom': 'AK', 'Cross River': 'CR' };
const ITYPES = [['Cable or fibre theft', 'Vandalism', 14], ['Battery bank theft', 'Vandalism', 16], ['Diesel siphoning', 'Vandalism', 12], ['Generator vandalised', 'Vandalism', 9], ['Fibre cut by road works', 'Outage', 8], ['Grid power failure', 'Outage', 14], ['Site access blocked', 'Outage', 7], ['Flooding at site', 'Outage', 5], ['Equipment fault', 'Outage', 6], ['Fibre cut, cause unknown', 'Outage', 0]];
const FIBRE_TYPES = ['Fibre cut by road works', 'Cable or fibre theft', 'Fibre cut, cause unknown'];

function mb(a) { return () => { a |= 0; a = a + 0x6D2B79F5 | 0; let t = Math.imul(a ^ a >>> 15, 1 | a); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296; }; }
const off = (pts, a, b) => pts.map(([la, lo]) => [+(la + a).toFixed(6), +(lo + b).toFixed(6)]);
const day = n => { const d = new Date(); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };

const F1 = [[4.83, 7.0], [4.86, 6.9], [4.95, 6.8], [5.08, 6.65], [5.1, 6.45], [5.06, 6.33], [5.12, 6.22], [5.24, 6.13], [5.35, 6.05], [5.49, 6.0], [5.52, 5.85], [5.52, 5.75]];
const F4 = [[6.34, 5.63], [6.3, 5.85], [6.27, 6.05], [6.25, 6.2], [6.22, 6.45], [6.2, 6.73]];
const F5 = [[4.96, 8.33], [5.3, 8.4], [5.6, 8.55], [5.96, 8.71], [6.3, 8.75], [6.66, 8.8]];
const ROUTES = [
  ['DC-F01', 'dc', 'East–West trunk, Port Harcourt to Warri', 'Buried duct', 1.2, 2017, F1],
  ['DC-F02', 'dc', 'Coastal ring, Port Harcourt to Eket', 'Buried duct', 1.0, 2020, [[4.8, 7.08], [4.75, 7.2], [4.67, 7.37], [4.63, 7.6], [4.64, 7.92]]],
  ['RL-F01', 'rl', 'Port Harcourt to Aba backbone', 'Buried duct', 1.5, 2019, [[4.8, 7.03], [4.87, 7.06], [4.95, 7.1], [5.05, 7.2], [5.12, 7.32]]],
  ['RL-F02', 'rl', 'Eleme to Onne port spur', 'Buried duct', 1.2, 2021, [[4.82, 7.05], [4.8, 7.12], [4.77, 7.16], [4.72, 7.15], [4.69, 7.17]]],
  ['CT-F01', 'ct', 'Calabar to Uyo and Ikot Ekpene', 'Buried duct', 1.2, 2018, [[4.96, 8.33], [5.08, 8.25], [5.2, 8.0], [5.15, 7.93], [5.04, 7.91], [5.18, 7.71]]],
  ['CT-F02', 'ct', 'Uyo to Eket and Oron', 'Aerial on poles', 0, 2022, [[5.04, 7.91], [4.85, 7.93], [4.65, 7.93], [4.7, 8.1], [4.83, 8.23]]],
  ['EQ-F01', 'eq', 'Benin to Agbor and Asaba', 'Buried duct', 1.2, 2016, F4],
  ['EQ-F02', 'eq', 'Benin to Ekpoma and Auchi', 'Buried duct', 1.0, 2019, [[6.34, 5.63], [6.55, 5.95], [6.74, 6.14], [7.07, 6.27]]],
  ['EQ-F03', 'eq', 'Mbiama to Yenagoa spur', 'Buried duct', 1.0, 2021, [[5.1, 6.45], [5.02, 6.38], [4.97, 6.3], [4.92, 6.26]]],
  ['BW-F01', 'bw', 'Warri to Sapele and Benin', 'Buried duct', 1.2, 2018, [[5.52, 5.75], [5.7, 5.72], [5.89, 5.68], [6.1, 5.66], [6.34, 5.63]]],
  ['BW-F02', 'bw', 'Calabar to Ikom and Ogoja', 'Buried duct', 1.2, 2020, F5]
];
const ROADS = [
  ['FMW-SS-2026-041', 'Mbiama to Kaiama dualisation, East–West Road section II', 'fmw', 'Bayelsa', 'Yenagoa, Kolokuma/Opokuma', 'Mbiama junction', 'Kaiama bridgehead', 0, 34, 21, 'Mobilising', off([[5.1, 6.45], [5.06, 6.33], [5.12, 6.22]], 0.00022, 0)],
  ['RVMW-2026-031', 'Ahoada to Omoku road rehabilitation', 'rvmw', 'Rivers', 'Ahoada East, Ogba/Egbema/Ndoni', 'Ahoada motor park roundabout', 'Omoku market junction', 1, 20, 35, 'Awarded', [[5.06, 6.64], [5.08, 6.655], [5.15, 6.66], [5.25, 6.66], [5.34, 6.66]]],
  ['FMW-SS-2026-038', 'Port Harcourt to Onne port access road', 'fmw', 'Rivers', 'Eleme', 'Refinery junction, Eleme', 'Onne port gate', 4, 41, 10, 'In progress', [[4.79, 7.1], [4.74, 7.17], [4.69, 7.19]]],
  ['AKMW-2026-012', 'Eket to Ibeno coastal road', 'akmw', 'Akwa Ibom', 'Eket, Ibeno', 'Eket township junction', 'Ibeno beach road', 2, 15, 40, 'Awarded', [[4.6497, 7.9301], [4.6, 7.96], [4.56, 8.0]]],
  ['AKMW-2026-009', 'Uyo to Itu bypass', 'akmw', 'Akwa Ibom', 'Uyo, Itu', 'Uyo western ring', 'Itu bridge approach', 3, 28, 14, 'Mobilising', [[5.02, 7.85], [5.12, 7.98]]],
  ['FMW-SS-2026-033', 'Benin to Agbor road reconstruction, section I', 'fmw', 'Edo', 'Oredo, Ikpoba-Okha, Orhionmwon', 'Ring road, Benin City', 'Edo–Delta boundary', 0, 56, 7, 'In progress', off([[6.34, 5.63], [6.3, 5.85], [6.27, 6.05]], 0, 0.00035)],
  ['CRMW-2026-007', 'Ikom to Ogoja road reconstruction', 'crmw', 'Cross River', 'Ikom, Boki, Ogoja', 'Ikom four corners', 'Ogoja township', 4, 46, 30, 'Awarded', off(F5.slice(3), 0, 0.0007)],
  ['DTMW-2026-022', 'Ughelli to Kwale link road', 'dtmw', 'Delta', 'Ughelli North, Ndokwa West', 'Ughelli main market', 'Kwale township', 5, 12, 45, 'Awarded', [[5.47, 5.99], [5.6, 6.2], [5.71, 6.43]]],
  ['BYMW-2026-004', 'Yenagoa to Oporoma road', 'bymw', 'Bayelsa', 'Yenagoa, Southern Ijaw', 'Yenagoa south gate', 'Oporoma jetty', 1, 25, 60, 'Awarded', [[4.9, 6.24], [4.8, 6.15], [4.68, 6.1], [4.55, 6.07]]],
  ['DTMW-2026-019', 'Asaba to Ebu road', 'dtmw', 'Delta', 'Oshimili South, Oshimili North', 'Asaba Summit junction', 'Ebu town hall', 2, 30, 25, 'Mobilising', [[6.205, 6.715], [6.35, 6.6], [6.45, 6.55]]],
  ['CRMW-2026-011', 'Calabar ring road northern extension', 'crmw', 'Cross River', 'Calabar Municipal, Odukpani', 'Calabar ring road terminus', 'Odukpani junction', 3, 9, 50, 'Awarded', [[4.93, 8.28], [5.0, 8.31], [5.05, 8.38]]]
];

async function insertOrg(o) {
  await q(`INSERT INTO orgs (id,kind,name,subtitle,state,code_prefix,color,desk,phone,noc,email)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
  [o.id, o.kind, o.name, o.subtitle || null, o.state || null, o.code_prefix || null, o.color || null, o.desk || null, o.phone || null, o.noc || null, o.email || null]);
}

async function ensureBase() {
  for (const o of BASE_ORGS) await insertOrg(o);
  const email = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
  const pw = process.env.ADMIN_PASSWORD || '';
  if (email && pw) {
    if (pw.length < 10) console.warn('ADMIN_PASSWORD is shorter than 10 characters; admin not created.');
    else {
      const hash = await bcrypt.hash(pw, 12);
      const r = await q(`INSERT INTO users (email,name,role,org_id,password_hash) VALUES ($1,'Administrator','admin','tf',$2) ON CONFLICT (email) DO NOTHING RETURNING id`, [email, hash]);
      if (r.rowCount) console.log(`Admin account created for ${email}`);
    }
  }
  const admins = await q(`SELECT count(*)::int n FROM users WHERE role='admin' AND active`);
  if (!admins.rows[0].n) console.warn('No admin account yet. Set ADMIN_EMAIL and ADMIN_PASSWORD, or run: npm run create-admin');
}

async function seedSample() {
  const has = await q(`SELECT count(*)::int n FROM road_contracts`);
  if (has.rows[0].n) return false;
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    for (const o of SAMPLE_ORGS) {
      await client.query(`INSERT INTO orgs (id,kind,name,subtitle,state,code_prefix,color,desk,phone,noc,email)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT (id) DO NOTHING`,
      [o.id, o.kind, o.name, o.subtitle || null, o.state || null, o.code_prefix || null, o.color || null, o.desk || null, o.phone || null, o.noc || null, o.email || null]);
    }
    const demoPw = process.env.DEMO_PASSWORD || '';
    if (demoPw.length >= 10) {
      const hash = await bcrypt.hash(demoPw, 12);
      for (const [email, name, role, org] of DEMO_USERS) {
        await client.query(`INSERT INTO users (email,name,role,org_id,password_hash) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (email) DO NOTHING`, [email, name, role, org, hash]);
      }
    }
    for (const [code, org, name, type, depth, year, pts] of ROUTES) {
      await client.query(`INSERT INTO fibre_routes (code,org_id,name,cable_type,depth_m,install_year,pts,source) VALUES ($1,$2,$3,$4,$5,$6,$7,'Sample data')`, [code, org, name, type, depth, year, JSON.stringify(pts)]);
    }
    for (const [no, name, min, state, lgas, from, to, ci, ago, startIn, status, pts] of ROADS) {
      const [cn, cp, ce] = CON[ci];
      await client.query(`INSERT INTO road_contracts (contract_no,name,ministry_id,state,lgas,from_addr,to_addr,contractor_name,contractor_phone,contractor_email,awarded_on,start_on,status,pts,source)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'Sample data')`, [no, name, min, state, lgas, from, to, cn, cp, ce, day(ago), day(-startIn), status, JSON.stringify(pts)]);
    }
    const rnd = mb(20261224), pick = a => a[Math.floor(rnd() * a.length)];
    const wpick = (a, w) => { let s = a.reduce((x, y) => x + w(y), 0) * rnd(); for (const y of a) { s -= w(y); if (s <= 0) return y; } return a[a.length - 1]; };
    const sites = [];
    for (const c of CITIES) for (let k = 1; k <= c[5]; k++) {
      const s = { code: `${SC[c[1]]}-${String(sites.length + 1).padStart(2, '0')}${k}`, name: `${c[0]} ${String(k).padStart(2, '0')}`, area: c[0], state: c[1], lga: c[2], lat: +(c[3] + (rnd() - .5) * .09).toFixed(5), lon: +(c[4] + (rnd() - .5) * .09).toFixed(5), org: pick(['dc', 'eq', 'ct', 'dc', 'eq', 'rl', 'bw']), kind: pick(['Macro BTS', 'Macro BTS', 'Fibre node', 'Hub site']) };
      const r = await client.query(`INSERT INTO sites (code,name,area,state,lga,lat,lon,org_id,kind) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`, [s.code, s.name, s.area, s.state, s.lga, s.lat, s.lon, s.org, s.kind]);
      s.id = r.rows[0].id; sites.push(s);
    }
    for (let i = 0; i < 170; i++) {
      const c = wpick(CITIES, x => x[6]), s = pick(sites.filter(x => x.area === c[0])), t = wpick(ITYPES, x => x[2]);
      const age = Math.pow(rnd(), 1.25) * 120, at = new Date(Date.now() - age * 864e5);
      const status = age > 14 ? (rnd() < .88 ? 'Resolved' : 'In progress') : (rnd() < .35 ? 'Resolved' : rnd() < .5 ? 'In progress' : 'Open');
      const sev = t[1] === 'Vandalism' ? (rnd() < .4 ? 'Critical' : 'Major') : (rnd() < .3 ? 'Major' : 'Minor');
      await client.query(`INSERT INTO incidents (ref,site_id,site_name,area,state,org_id,lat,lon,type,category,severity,status,occurred_at,reporter_label,notes)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'')`, [`INC-${4100 + i}`, s.id, s.name, s.area, s.state, s.org, s.lat, s.lon, t[0], t[1], sev, status, at, `${s.state} field team`]);
    }
    await client.query('COMMIT');
    console.log('Sample data loaded.');
    return true;
  } catch (e) { await client.query('ROLLBACK'); throw e; }
  finally { client.release(); }
}

/** Adds any demo account that is missing, for databases seeded before it existed. */
async function ensureDemoUsers() {
  const pw = process.env.DEMO_PASSWORD || '';
  if (pw.length < 10) return;
  const orgs = new Set((await q(`SELECT id FROM orgs`)).rows.map(r => r.id));
  let hash = null;
  for (const [email, name, role, org] of DEMO_USERS) {
    if (!orgs.has(org)) continue;
    const ex = await q(`SELECT 1 FROM users WHERE email=$1`, [email]);
    if (ex.rowCount) continue;
    hash = hash || await bcrypt.hash(pw, 12);
    await q(`INSERT INTO users (email,name,role,org_id,password_hash) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (email) DO NOTHING`, [email, name, role, org, hash]);
    console.log(`Demo account added: ${email}`);
  }
}

module.exports = { ensureBase, seedSample, ensureDemoUsers, ITYPES, FIBRE_TYPES, DEMO_USERS, CON, mb };
