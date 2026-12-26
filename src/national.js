'use strict';
// Nationwide coverage: all 36 states and the FCT, a works body for each, and
// invented nationwide sample routes, road awards, sites and incidents.
// Every organisation contact, contractor, route and incident here is invented.
const { pool, q } = require('./db');

// name, two-letter code, capital, lat, lon (capital), map zoom
const STATES = [
  ['Abia', 'AB', 'Umuahia', 5.53, 7.49, 9], ['Adamawa', 'AD', 'Yola', 9.21, 12.48, 8], ['Akwa Ibom', 'AK', 'Uyo', 5.04, 7.91, 9],
  ['Anambra', 'AN', 'Awka', 6.21, 7.07, 9], ['Bauchi', 'BA', 'Bauchi', 10.31, 9.84, 8], ['Bayelsa', 'BY', 'Yenagoa', 4.92, 6.26, 9],
  ['Benue', 'BE', 'Makurdi', 7.73, 8.54, 8], ['Borno', 'BO', 'Maiduguri', 11.83, 13.15, 7], ['Cross River', 'CR', 'Calabar', 4.96, 8.33, 8],
  ['Delta', 'DT', 'Asaba', 6.2, 6.73, 8], ['Ebonyi', 'EB', 'Abakaliki', 6.32, 8.11, 9], ['Edo', 'ED', 'Benin City', 6.335, 5.627, 8],
  ['Ekiti', 'EK', 'Ado-Ekiti', 7.62, 5.22, 9], ['Enugu', 'EN', 'Enugu', 6.44, 7.5, 9], ['FCT', 'FC', 'Abuja', 9.06, 7.49, 9],
  ['Gombe', 'GO', 'Gombe', 10.29, 11.17, 9], ['Imo', 'IM', 'Owerri', 5.48, 7.03, 9], ['Jigawa', 'JG', 'Dutse', 11.76, 9.34, 8],
  ['Kaduna', 'KD', 'Kaduna', 10.52, 7.44, 8], ['Kano', 'KN', 'Kano', 12.0, 8.52, 8], ['Katsina', 'KT', 'Katsina', 12.99, 7.6, 8],
  ['Kebbi', 'KB', 'Birnin Kebbi', 12.45, 4.2, 7], ['Kogi', 'KG', 'Lokoja', 7.8, 6.74, 8], ['Kwara', 'KW', 'Ilorin', 8.5, 4.55, 8],
  ['Lagos', 'LA', 'Ikeja', 6.6, 3.35, 10], ['Nasarawa', 'NS', 'Lafia', 8.49, 8.52, 8], ['Niger', 'NG', 'Minna', 9.61, 6.56, 7],
  ['Ogun', 'OG', 'Abeokuta', 7.15, 3.35, 9], ['Ondo', 'OD', 'Akure', 7.25, 5.2, 8], ['Osun', 'OS', 'Osogbo', 7.77, 4.56, 9],
  ['Oyo', 'OY', 'Ibadan', 7.38, 3.9, 8], ['Plateau', 'PL', 'Jos', 9.9, 8.86, 8], ['Rivers', 'RV', 'Port Harcourt', 4.815, 7.05, 9],
  ['Sokoto', 'SK', 'Sokoto', 13.06, 5.24, 8], ['Taraba', 'TR', 'Jalingo', 8.89, 11.36, 7], ['Yobe', 'YB', 'Damaturu', 11.75, 11.96, 7],
  ['Zamfara', 'ZM', 'Gusau', 12.16, 6.66, 8]
];
const STATE_NAMES = STATES.map(s => s[0]);
const ministryId = code => `${code.toLowerCase()}mw`;
const ministryName = (name) => name === 'FCT' ? 'FCT Administration, Engineering Services' : `${name} State Ministry of Works`;

const off = (pts, a, b) => pts.map(([la, lo]) => [+(la + a).toFixed(6), +(lo + b).toFixed(6)]);
const day = n => { const d = new Date(); d.setUTCDate(d.getUTCDate() - n); return d.toISOString().slice(0, 10); };

const LAGOS_IBADAN = [[6.6, 3.35], [6.84, 3.65], [7.38, 3.9], [7.85, 3.93], [8.13, 4.24], [8.5, 4.55]];
const ABUJA_KANO = [[9.06, 7.49], [10.52, 7.44], [11.08, 7.71], [12.0, 8.52]];
const KANO_MAIDUGURI = [[12.0, 8.52], [11.68, 10.19], [11.71, 11.07], [11.75, 11.96], [11.83, 13.15]];
const ENUGU_ABUJA = [[6.44, 7.5], [6.86, 7.39], [7.19, 8.13], [7.73, 8.54], [8.49, 8.52], [8.85, 7.87], [9.06, 7.49]];
const ROUTES = [
  ['DC-F10', 'dc', 'Lagos to Ibadan and Ilorin backbone', 'Buried duct', 1.2, 2019, LAGOS_IBADAN],
  ['DC-F11', 'dc', 'Ilorin to Bida and Abuja', 'Buried duct', 1.2, 2020, [[8.5, 4.55], [9.13, 4.82], [9.29, 5.05], [9.08, 6.01], [9.06, 7.49]]],
  ['DC-F12', 'dc', 'Kano to Katsina, Gusau and Sokoto', 'Buried duct', 1.0, 2021, [[12.0, 8.52], [12.99, 7.6], [12.16, 6.66], [13.06, 5.24]]],
  ['EQ-F10', 'eq', 'Abuja to Kaduna, Zaria and Kano', 'Buried duct', 1.2, 2018, ABUJA_KANO],
  ['EQ-F11', 'eq', 'Abuja to Lokoja, Okene and Auchi', 'Buried duct', 1.2, 2019, [[9.06, 7.49], [8.47, 6.95], [7.8, 6.74], [7.55, 6.23], [7.07, 6.27]]],
  ['EQ-F12', 'eq', 'Lagos metro ring', 'Buried duct', 1.0, 2022, [[6.45, 3.39], [6.6, 3.35], [6.62, 3.5], [6.47, 3.6], [6.45, 3.39]]],
  ['CT-F10', 'ct', 'Kano to Potiskum, Damaturu and Maiduguri', 'Buried duct', 1.2, 2020, KANO_MAIDUGURI],
  ['CT-F11', 'ct', 'Abuja to Jos, Bauchi, Gombe and Yola', 'Buried duct', 1.2, 2021, [[9.06, 7.49], [8.85, 7.87], [8.91, 8.4], [9.9, 8.86], [10.31, 9.84], [10.29, 11.17], [9.21, 12.48]]],
  ['RL-F10', 'rl', 'Enugu to Awka, Onitsha and Asaba', 'Buried duct', 1.2, 2019, [[6.44, 7.5], [6.21, 7.07], [6.15, 6.79], [6.2, 6.73]]],
  ['RL-F11', 'rl', 'Aba to Umuahia, Okigwe and Enugu', 'Buried duct', 1.2, 2020, [[5.12, 7.32], [5.11, 7.37], [5.53, 7.49], [5.83, 7.35], [6.44, 7.5]]],
  ['BW-F10', 'bw', 'Lagos to Ijebu-Ode, Ore and Benin', 'Buried duct', 1.2, 2018, [[6.6, 3.35], [6.82, 3.92], [6.75, 4.88], [6.335, 5.627]]],
  ['BW-F11', 'bw', 'Enugu to Makurdi, Lafia and Abuja', 'Buried duct', 1.2, 2021, ENUGU_ABUJA]
];
// contract no, name, ministry, state, lgas, from, to, contractor index, awarded days ago, start in days, status, points
const ROADS = [
  ['FMW-HQ-2026-101', 'Lagos to Ibadan expressway service lane, Sagamu section', 'fmw', 'Ogun', 'Sagamu, Obafemi Owode', 'Lagos boundary', 'Sagamu interchange', 0, 18, 30, 'Awarded', off(LAGOS_IBADAN.slice(0, 2), 0.0003, 0)],
  ['FMW-HQ-2026-102', 'Abuja to Kaduna highway reconstruction, section II', 'fmw', 'Kaduna', 'Kachia, Chikun', 'Zuba interchange', 'Kaduna southern bypass', 3, 40, 12, 'In progress', off(ABUJA_KANO.slice(0, 2), 0, 0.0004)],
  ['FMW-HQ-2026-103', 'Kano to Maiduguri road, Potiskum to Damaturu section', 'fmw', 'Yobe', 'Potiskum, Fika, Damaturu', 'Potiskum roundabout', 'Damaturu township', 1, 27, 40, 'Awarded', off(KANO_MAIDUGURI.slice(2, 4), 0.0008, 0)],
  ['LAMW-2026-021', 'Ikorodu to Itoikin link road', 'lamw', 'Lagos', 'Ikorodu, Epe', 'Ikorodu garage', 'Itoikin junction', 2, 14, 35, 'Awarded', [[6.62, 3.46], [6.55, 3.62]]],
  ['KNMW-2026-008', 'Kano eastern bypass extension', 'knmw', 'Kano', 'Nassarawa, Dala, Ungogo', 'Hadejia road junction', 'Katsina road junction', 4, 22, 20, 'Mobilising', [[11.95, 8.595], [12.08, 8.585]]],
  ['ENMW-2026-014', 'Enugu to Nsukka road dualisation', 'enmw', 'Enugu', 'Enugu North, Udenu, Nsukka', 'Enugu ring road', 'Nsukka township', 5, 31, 18, 'Mobilising', off(ENUGU_ABUJA.slice(0, 2), 0, 0.0003)],
  ['PLMW-2026-006', 'Jos western ring road', 'plmw', 'Plateau', 'Jos North, Jos South', 'Bukuru junction', 'Rukuba road', 0, 19, 45, 'Awarded', [[9.85, 8.82], [9.95, 8.92]]],
  ['FCMW-2026-033', 'Airport road expansion, city gate section', 'fcmw', 'FCT', 'AMAC', 'Airport junction', 'City gate', 1, 9, 30, 'Awarded', [[8.98, 7.42], [9.0605, 7.4905], [9.12, 7.55]]],
  ['OYMW-2026-017', 'Ibadan to Oyo road rehabilitation', 'oymw', 'Oyo', 'Akinyele, Afijio, Oyo East', 'Ojoo interchange', 'Oyo township', 2, 33, 21, 'Mobilising', off(LAGOS_IBADAN.slice(2, 4), 0, -0.00035)],
  ['BOMW-2026-005', 'Maiduguri to Bama road', 'bomw', 'Borno', 'Jere, Konduga, Bama', 'Maiduguri eastern gate', 'Bama township', 3, 26, 50, 'Awarded', [[11.84, 13.17], [11.68, 13.43], [11.52, 13.69]]],
  ['SKMW-2026-010', 'Sokoto western bypass', 'skmw', 'Sokoto', 'Wamako, Sokoto North', 'Wamako junction', 'Gusau road', 4, 13, 60, 'Awarded', [[13.0, 5.15], [13.12, 5.32]]]
];
// city, state, LGA, lat, lon, sites, incident weight
const CITIES = [
  ['Lagos', 'Lagos', 'Ikeja', 6.6, 3.35, 5, 8], ['Ikorodu', 'Lagos', 'Ikorodu', 6.62, 3.5, 2, 4], ['Abuja', 'FCT', 'AMAC', 9.06, 7.49, 4, 5],
  ['Kano', 'Kano', 'Nassarawa', 12.0, 8.52, 3, 5], ['Kaduna', 'Kaduna', 'Kaduna North', 10.52, 7.44, 3, 5], ['Ibadan', 'Oyo', 'Ibadan North', 7.38, 3.9, 3, 4],
  ['Onitsha', 'Anambra', 'Onitsha North', 6.15, 6.79, 2, 4], ['Aba', 'Abia', 'Aba South', 5.11, 7.37, 2, 4], ['Enugu', 'Enugu', 'Enugu North', 6.44, 7.5, 2, 3],
  ['Jos', 'Plateau', 'Jos North', 9.9, 8.86, 2, 3], ['Maiduguri', 'Borno', 'Maiduguri', 11.83, 13.15, 2, 3], ['Ilorin', 'Kwara', 'Ilorin West', 8.5, 4.55, 2, 2],
  ['Owerri', 'Imo', 'Owerri Municipal', 5.48, 7.03, 2, 3], ['Makurdi', 'Benue', 'Makurdi', 7.73, 8.54, 2, 2], ['Lokoja', 'Kogi', 'Lokoja', 7.8, 6.74, 1, 2],
  ['Abeokuta', 'Ogun', 'Abeokuta South', 7.15, 3.35, 2, 2], ['Akure', 'Ondo', 'Akure South', 7.25, 5.2, 1, 2], ['Osogbo', 'Osun', 'Osogbo', 7.77, 4.56, 1, 1],
  ['Ado-Ekiti', 'Ekiti', 'Ado Ekiti', 7.62, 5.22, 1, 1], ['Abakaliki', 'Ebonyi', 'Abakaliki', 6.32, 8.11, 1, 1], ['Umuahia', 'Abia', 'Umuahia North', 5.53, 7.49, 1, 1],
  ['Awka', 'Anambra', 'Awka South', 6.21, 7.07, 1, 1], ['Lafia', 'Nasarawa', 'Lafia', 8.49, 8.52, 1, 1], ['Minna', 'Niger', 'Chanchaga', 9.61, 6.56, 1, 2],
  ['Bauchi', 'Bauchi', 'Bauchi', 10.31, 9.84, 1, 2], ['Gombe', 'Gombe', 'Gombe', 10.29, 11.17, 1, 1], ['Yola', 'Adamawa', 'Yola North', 9.21, 12.48, 1, 2],
  ['Jalingo', 'Taraba', 'Jalingo', 8.89, 11.36, 1, 1], ['Damaturu', 'Yobe', 'Damaturu', 11.75, 11.96, 1, 1], ['Dutse', 'Jigawa', 'Dutse', 11.76, 9.34, 1, 1],
  ['Katsina', 'Katsina', 'Katsina', 12.99, 7.6, 1, 2], ['Gusau', 'Zamfara', 'Gusau', 12.16, 6.66, 1, 2], ['Sokoto', 'Sokoto', 'Sokoto North', 13.06, 5.24, 1, 1],
  ['Birnin Kebbi', 'Kebbi', 'Birnin Kebbi', 12.45, 4.2, 1, 1]
];

async function ensureMinistries(client) {
  const c = client || pool;
  for (const [name, code] of STATES) {
    await c.query(`INSERT INTO orgs (id,kind,name,state,code_prefix) VALUES ($1,'ministry',$2,$3,$4) ON CONFLICT (id) DO NOTHING`, [ministryId(code), ministryName(name), name, `${code}MW`]);
  }
  await c.query(`UPDATE orgs SET subtitle='Headquarters and zonal offices', code_prefix='FMW-HQ' WHERE id='fmw' AND code_prefix='FMW-SS'`);
  await c.query(`UPDATE orgs SET name='Zonal CNII task force' WHERE id='tf'`);
}

/** Adds the nationwide sample once, on top of the first (South-South) sample. */
async function seedNational(CON, ITYPES, mb) {
  const v = (await q(`SELECT value FROM settings WHERE key='sample_version'`)).rows[0]?.value;
  if (Number(v) >= 2) return false;
  const ops = (await q(`SELECT id FROM orgs WHERE kind='operator' AND id = ANY($1)`, [['dc', 'eq', 'ct', 'rl', 'bw']])).rows.map(r => r.id);
  if (ops.length < 5) return false; // only extends the invented sample
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await ensureMinistries(client);
    for (const [code, org, name, type, depth, year, pts] of ROUTES) {
      await client.query(`INSERT INTO fibre_routes (code,org_id,name,cable_type,depth_m,install_year,pts,source) VALUES ($1,$2,$3,$4,$5,$6,$7,'Sample data') ON CONFLICT (code) DO NOTHING`, [code, org, name, type, depth, year, JSON.stringify(pts)]);
    }
    for (const [no, name, min, state, lgas, from, to, ci, ago, startIn, status, pts] of ROADS) {
      const [cn, cp, ce] = CON[ci];
      await client.query(`INSERT INTO road_contracts (contract_no,name,ministry_id,state,lgas,from_addr,to_addr,contractor_name,contractor_phone,contractor_email,awarded_on,start_on,status,pts,source)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'Sample data') ON CONFLICT (contract_no) DO NOTHING`, [no, name, min, state, lgas, from, to, cn, cp, ce, day(ago), day(-startIn), status, JSON.stringify(pts)]);
    }
    const codeOf = Object.fromEntries(STATES.map(s => [s[0], s[1]]));
    const rnd = mb(20261226), pick = a => a[Math.floor(rnd() * a.length)];
    const wpick = (a, w) => { let s = a.reduce((x, y) => x + w(y), 0) * rnd(); for (const y of a) { s -= w(y); if (s <= 0) return y; } return a[a.length - 1]; };
    const sites = [];
    let n = 0;
    for (const c of CITIES) for (let k = 1; k <= c[5]; k++) {
      n++;
      const s = { code: `${codeOf[c[1]]}-N${String(n).padStart(2, '0')}${k}`, name: `${c[0]} ${String(k).padStart(2, '0')}`, area: c[0], state: c[1], lga: c[2], lat: +(c[3] + (rnd() - .5) * .09).toFixed(5), lon: +(c[4] + (rnd() - .5) * .09).toFixed(5), org: pick(['dc', 'eq', 'ct', 'dc', 'eq', 'rl', 'bw']), kind: pick(['Macro BTS', 'Macro BTS', 'Fibre node', 'Hub site']) };
      const r = await client.query(`INSERT INTO sites (code,name,area,state,lga,lat,lon,org_id,kind) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (code) DO UPDATE SET code=EXCLUDED.code RETURNING id`, [s.code, s.name, s.area, s.state, s.lga, s.lat, s.lon, s.org, s.kind]);
      s.id = r.rows[0].id; sites.push(s);
    }
    for (let i = 0; i < 230; i++) {
      const c = wpick(CITIES, x => x[6]), s = pick(sites.filter(x => x.area === c[0])), t = wpick(ITYPES, x => x[2]);
      const age = Math.pow(rnd(), 1.25) * 120, at = new Date(Date.now() - age * 864e5);
      const status = age > 14 ? (rnd() < .88 ? 'Resolved' : 'In progress') : (rnd() < .35 ? 'Resolved' : rnd() < .5 ? 'In progress' : 'Open');
      const sev = t[1] === 'Vandalism' ? (rnd() < .4 ? 'Critical' : 'Major') : (rnd() < .3 ? 'Major' : 'Minor');
      await client.query(`INSERT INTO incidents (ref,site_id,site_name,area,state,org_id,lat,lon,type,category,severity,status,occurred_at,reporter_label,notes)
        VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,'') ON CONFLICT (ref) DO NOTHING`, [`INC-${6100 + i}`, s.id, s.name, s.area, s.state, s.org, s.lat, s.lon, t[0], t[1], sev, status, at, `${s.state} field team`]);
    }
    await client.query(`INSERT INTO settings (key,value) VALUES ('sample_version','2') ON CONFLICT (key) DO UPDATE SET value='2'`);
    await client.query('COMMIT');
    console.log('Nationwide sample data loaded.');
    return true;
  } catch (e) { await client.query('ROLLBACK'); throw e; }
  finally { client.release(); }
}

module.exports = { STATES, STATE_NAMES, ensureMinistries, seedNational };
