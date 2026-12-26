'use strict';
{
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pad = n => String(n).padStart(2, '0');
const dstr = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const dtstr = d => `${dstr(d)} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
const daysAgo = n => { const d = new Date(); d.setDate(d.getDate() - n); return d; };
const parseD = s => { const [y, m, d] = String(s).slice(0, 10).split('-').map(Number); const t = String(s).slice(11, 16).split(':').map(Number); return new Date(y, (m || 1) - 1, d || 1, t[0] || 0, t[1] || 0); };
const nice = s => s ? parseD(s).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : 'not set';
const km = m => (m / 1000).toFixed(1);
const ll6 = p => `${(+p[0]).toFixed(6)}, ${(+p[1]).toFixed(6)}`;
/* GPS points of one conflict: crossings, then each stretch inside the buffer */
function gpsRows(h) {
  const rows = h.xs.map((x, i) => ({ what: `Crossing ${h.xs.length > 1 ? i + 1 : ''}`.trim(), km: km(x.m), gps: ll6(x.ll) }));
  h.st.forEach((st, i) => { if (!st.length) return; const k = h.sk?.[i] || [h.first || 0, h.first || 0];
    rows.push({ what: `Buffer stretch ${h.st.length > 1 ? i + 1 : ''} starts`.replace('  ', ' '), km: km(k[0]), gps: ll6(st[0]) });
    rows.push({ what: `Buffer stretch ${h.st.length > 1 ? i + 1 : ''} ends`.replace('  ', ' '), km: km(k[1]), gps: ll6(st[st.length - 1]) }); });
  return rows;
}
function gpsTable(h) {
  const rows = gpsRows(h);
  if (!rows.length) return '';
  return `<table class="gps"><thead><tr><th>Point</th><th>Km</th><th>GPS (lat, lon)</th></tr></thead><tbody>${rows.map(r => `<tr><td>${esc(r.what)}</td><td>${esc(r.km)}</td><td><code>${esc(r.gps)}</code></td></tr>`).join('')}</tbody></table>`;
}
const RK = { High: 3, Medium: 2, Watch: 1, Clear: 0 };
const RC = { High: '#c2261d', Medium: '#d97706', Watch: '#64748b', Clear: '#0b5d63' };
const RTXT = { High: 'High risk', Medium: 'Medium risk', Watch: 'Watch zone', Clear: 'No fibre in the way' };
let STATES_N = [], STATES = [];
const NG = [[4.2, 2.7], [13.9, 14.7]];
const ROLE = { operator: 'Operator or fibre company', ministry: 'Ministry of works', field: 'Field team', admin: 'Task force' };
const TABS = {
  overview: { t: 'Overview', r: ['admin'] },
  roadworks: { t: 'Road works nationwide', r: ['operator'] },
  fibre: { t: 'Fibre routes', r: ['operator'] },
  cut: { t: 'Report fibre cut', r: ['operator'] },
  conflicts: { t: 'Road and fibre conflicts', r: ['admin', 'ministry'] },
  newroad: { t: 'New road contract', r: ['admin', 'ministry'] },
  alerts: { t: 'Alerts', r: ['admin'] },
  fibreAll: { t: 'Fibre routes', r: ['admin'] },
  incidents: { t: 'Incident hotspots', r: ['admin', 'field'] },
  report: { t: 'Log incident', r: ['admin', 'field'] },
  data: { t: 'Data and API', r: ['admin', 'ministry'] },
  people: { t: 'People and keys', r: ['admin'] }
};
const DEF = { admin: 'overview', ministry: 'conflicts', operator: 'roadworks', field: 'incidents' };

/* ---------- state from the server ---------- */
let U = null, OPS = {}, MIN = {}, ORGS = [], ITYPES = [], FIBRE_TYPES = [], C = {}, ADM = null;
let S = { buffer: 50, roads: [], routes: [], alerts: [], sites: [], incidents: [] };
let tab = null, sel = null, busy = false, newKey = null;
const F = { days: '90', cat: 'all', st: 'all', status: 'all', dots: '1', rst: 'all', wst: 'all', wstat: 'live', wmine: '0' };
const D = { mode: null, pts: [], loc: null, field: null };

async function api(method, url, body) {
  const r = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  let j = null; try { j = await r.json(); } catch (e) { j = null; }
  if (!r.ok) { const e = new Error(j?.error || `Request failed (${r.status})`); e.status = r.status; throw e; }
  return j;
}
async function load() {
  try {
    const b = await api('GET', '/api/bootstrap');
    U = b.user; ORGS = b.orgs; ITYPES = b.itypes; FIBRE_TYPES = b.fibre_types || []; STATES = b.states || []; STATES_N = STATES.map(x => x.name);
    fillStatePicker();
    OPS = {}; MIN = {};
    for (const o of b.orgs) { if (o.kind === 'operator') OPS[o.id] = { ...o, color: o.color || '#475569' }; if (o.kind === 'ministry') MIN[o.id] = o; }
    S = { buffer: b.buffer, roads: b.roads, routes: b.routes, alerts: b.alerts, sites: b.sites,
      incidents: b.incidents.map(i => ({ ...i, time: dtstr(new Date(i.at)) })) };
    C = {}; for (const r of S.roads) C[r.id] = r.analysis;
    if (U.role === 'admin') ADM = await api('GET', '/api/admin').catch(() => null);
    return true;
  } catch (e) { if (e.status === 401) { U = null; return false; } throw e; }
}
const opName = id => OPS[id]?.name || id;
const opColor = id => OPS[id]?.color || '#475569';
const minName = id => MIN[id]?.name || id;

/* ---------- map ---------- */
const map = L.map('map', { minZoom: 5, maxZoom: 18, zoomSnap: 1 }).fitBounds(NG);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', { maxZoom: 19, referrerPolicy: 'strict-origin-when-cross-origin', attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors' }).addTo(map);
const lay = L.layerGroup().addTo(map), tmp = L.layerGroup().addTo(map);
const Picker = L.Control.extend({ options: { position: 'topright' }, onAdd() {
  const d = L.DomUtil.create('div', 'picker'); d.innerHTML = '<label for="zoomstate" class="sr">Go to a state</label><select id="zoomstate"><option value="">All of Nigeria</option></select>';
  L.DomEvent.disableClickPropagation(d); L.DomEvent.disableScrollPropagation(d); return d; } });
new Picker().addTo(map);
function fillStatePicker() { const el = $('#zoomstate'); if (!el || !el.options || el.options.length > 1) return; el.insertAdjacentHTML('beforeend', STATES.map(x => `<option value="${esc(x.name)}">${esc(x.name === 'FCT' ? 'FCT, Abuja' : x.name)}</option>`).join('')); }
function zoomState(name) { const x = STATES.find(y => y.name === name); if (x) map.setView([x.lat, x.lon], x.zoom); else map.fitBounds(NG); }
const fit = pts => { if (pts.length) map.fitBounds(L.latLngBounds(pts).pad(.25), { maxZoom: 14 }); };

function opCard(o, brief) { const x = OPS[o] || { name: o }; return `<b><span class="sw" style="background:${esc(opColor(o))}"></span>${esc(x.name)}</b><br>${esc(x.desk || 'Contact desk')}: ${esc(x.phone || 'not given')}${brief ? '' : `<br>24h NOC: ${esc(x.noc || 'not given')}<br>${esc(x.email || '')}`}`; }
function drawRoad(r, c, opts = {}) {
  const pl = L.polyline(r.pts, { color: RC[c.risk], weight: opts.focus ? 6 : 4, opacity: opts.dim ? .45 : .95, dashArray: r.draft ? '8 6' : null }).addTo(lay);
  pl.bindTooltip(`${esc(r.name)}<br>${RTXT[c.risk]}`, { sticky: true });
  if (!r.draft) pl.on('click', () => go('conflicts', r.id));
}
function drawHits(r, c, layer) {
  for (const h of c.hits) {
    for (const s of h.st) if (s.length > 1) L.polyline(s, { color: RC[h.risk], weight: 14, opacity: .3, interactive: false }).addTo(layer || lay);
    for (const x of h.xs) L.marker(x.ll, { icon: L.divIcon({ className: 'xm', html: '<span></span>', iconSize: null }) }).bindPopup(`<b>Fibre crossing at km ${km(x.m)}</b><br>GPS ${esc(ll6(x.ll))}<br>${esc(r.name)}<br><br>Fibre owner:<br>${opCard(h.op)}<br><span class="muted">${esc(h.rname)}, ${esc(h.type)}${h.depth ? `, about ${esc(h.depth)} m deep` : ''}</span>`).addTo(layer || lay);
  }
}
function drawRoute(f, opts = {}) {
  L.polyline(f.pts, { color: opColor(f.op), weight: opts.focus ? 5 : 3, opacity: .95, dashArray: /Aerial/.test(f.type || '') ? '2 6' : null }).bindTooltip(`${esc(opName(f.op))}<br>${esc(f.name)}`, { sticky: true }).addTo(lay);
}
function legend(items) { $('#legend').innerHTML = items.join('<br>'); $('#legend').hidden = !items.length; }
const LG = {
  road: Object.keys(RC).map(k => `<i style="background:${RC[k]}"></i>Road: ${RTXT[k].toLowerCase()}`).join('<br>'),
  ops: o => o.map(k => `<i style="background:${esc(opColor(k))}"></i>${esc(opName(k))} fibre`).join('<br>'),
  band: '<i style="background:#c2261d;opacity:.4;height:9px"></i>Road stretch inside the fibre buffer',
  x: '<i style="background:#c2261d;width:10px;height:10px;transform:rotate(45deg)"></i>Road crosses fibre',
  hot: '<i class="dot" style="background:#c2261d"></i>Incident hotspot, number shows incidents'
};
const roadById = id => S.roads.find(r => r.id === id);

/* ---------- views ---------- */
const ICON = {
  road: '<svg viewBox="0 0 48 48" aria-hidden="true"><rect width="48" height="48" rx="12" fill="#0b5d63" fill-opacity=".12"/><path d="M14 38l6-28M34 38l-6-28" stroke="#0b5d63" stroke-width="3" stroke-linecap="round"/><path d="M24 14v4M24 23v4M24 32v4" stroke="#f59e0b" stroke-width="3" stroke-linecap="round"/><path d="M8 26c10-2 22 2 32-2" stroke="#c2261d" stroke-width="3" fill="none" stroke-linecap="round"/></svg>',
  bell: '<svg viewBox="0 0 48 48" aria-hidden="true"><rect width="48" height="48" rx="12" fill="#0b5d63" fill-opacity=".12"/><path d="M24 11c-6 0-10 4-10 10v6l-3 5h26l-3-5v-6c0-6-4-10-10-10z" fill="none" stroke="#0b5d63" stroke-width="3" stroke-linejoin="round"/><path d="M20 36a4 4 0 008 0" stroke="#0b5d63" stroke-width="3" fill="none"/><circle cx="34" cy="13" r="5" fill="#c2261d"/></svg>',
  pin: '<svg viewBox="0 0 48 48" aria-hidden="true"><rect width="48" height="48" rx="12" fill="#0b5d63" fill-opacity=".12"/><circle cx="24" cy="24" r="13" fill="#c2261d" fill-opacity=".18"/><circle cx="24" cy="24" r="7" fill="#c2261d" fill-opacity=".45"/><circle cx="24" cy="24" r="3" fill="#c2261d"/><path d="M10 38l8-6M38 10l-8 6" stroke="#0b5d63" stroke-width="3" stroke-linecap="round"/></svg>'
};
const PORTAL = {
  operator: { tab: 'Network operators', title: 'Operator sign-in', button: 'Sign in as an operator', roles: ['operator'], note: 'For mobile network operators and fibre companies. Your account is issued by the NCC task force.' },
  ministry: { tab: 'Works ministries', title: 'Ministry of works sign-in', button: 'Sign in as a ministry', roles: ['ministry'], note: 'For the Federal Ministry of Works, state ministries of works and the FCT Administration.' },
  ncc: { tab: 'NCC task force', title: 'NCC task force sign-in', button: 'Sign in as NCC staff', roles: ['admin', 'field'], note: 'For the CNII task force coordinators and field teams.' }
};
let portal = 'operator';
async function vLanding() {
  let pub = { demo: [], counts: null };
  try { pub = await api('GET', '/api/public'); } catch (e) { /* keep defaults */ }
  const c = pub.counts;
  return `<section class="hero"><div class="hero-in">
    <div>
      <p class="kicker">For ministries of works, network operators and NCC CNII field teams</p>
      <h2>Protect fibre before the first excavator arrives</h2>
      <p class="lead">Check every awarded road against every fibre route on record, alert the cable owner with the right contact, and track vandalism and outages at telecom sites across all 36 states and the FCT.</p>
      <ul class="ticks"><li>Clash check on every road award, measured along the route</li><li>Fibre owner, contact desk and 24-hour NOC for each conflict</li><li>Hotspot map of site vandalism and outages</li></ul>
    </div>
    <form class="signin" id="login">
      <div class="ptabs" role="tablist" aria-label="Who is signing in">${Object.entries(PORTAL).map(([k, p]) => `<button type="button" role="tab" class="ptab${k === portal ? ' on' : ''}" aria-selected="${k === portal}" data-act="portal" data-id="${k}">${esc(p.tab)}</button>`).join('')}</div>
      ${Object.entries(PORTAL).map(([k, p]) => `<div class="ppane" data-portal="${k}"${k === portal ? '' : ' hidden'}>
        <h3>${esc(p.title)}</h3><p class="fine" style="margin:0 0 6px">${esc(p.note)}</p>
        ${pub.demo.some(d => p.roles.includes(d.role)) ? `<details><summary>Demo accounts for this tab</summary><p class="fine">Each one uses the demo password set on the server.</p><div class="demolist">${pub.demo.filter(d => p.roles.includes(d.role)).map(d => `<p class="demo"><code>${esc(d.email)}</code> · ${esc(d.name)}</p>`).join('')}</div></details>` : ''}
      </div>`).join('')}
      <label for="li-email">Email</label><input id="li-email" type="email" autocomplete="username" required>
      <label for="li-pw">Password</label><input id="li-pw" type="password" autocomplete="current-password" required>
      <div class="row"><button class="b p" type="submit" id="li-go">${esc(PORTAL[portal].button)}</button></div><div id="li-res"></div>
    </form>
  </div></section>
  ${c ? `<section class="stats"><div class="stats-in">
    <div><b>${c.roads}</b><span>Road contracts checked</span></div>
    <div><b>${c.routes}</b><span>Fibre routes on record</span></div>
    <div><b>${c.operators}</b><span>Operators and fibre companies</span></div>
    <div><b>${c.incidents}</b><span>Site incidents logged</span></div>
  </div></section>` : ''}
  <section class="sec"><h2>One record of where the fibre runs</h2>
    <p class="sub">Road works are the most common cause of fibre cuts. The tracker puts every operator's routes and every ministry's awards in one place, so the clash is found on paper and not by a digger.</p>
    <div class="feat">
      <div class="fc">${ICON.road}<h3>Road and fibre clash check</h3><p>Each awarded route is compared with every fibre route, using a buffer either side of the cable. Crossings and parallel stretches are marked by kilometre.</p></div>
      <div class="fc">${ICON.bell}<h3>Alerts to the right owner</h3><p>The fibre owner gets an alert with the contractor's details, in the app and by signed webhook, and books a joint site survey before work starts.</p></div>
      <div class="fc">${ICON.pin}<h3>Site incident hotspots</h3><p>Field teams log battery theft, cable theft, diesel siphoning and outages at sites, and see where incidents cluster by area and type.</p></div>
    </div></section>
  <section class="sec" style="padding-top:0"><h2>How it works</h2>
    <p class="sub">From contract award to safe excavation, in four steps.</p>
    <ol class="steps">
      <li><b>Ministry enters the award</b><span>Route GPS points, addresses and contractor, typed in, uploaded or sent by API.</span></li>
      <li><b>The tracker checks the route</b><span>Every fibre route is tested for crossings and for stretches inside the buffer.</span></li>
      <li><b>The fibre owner is alerted</b><span>The operator acknowledges and books a joint survey with the contractor.</span></li>
      <li><b>Work goes ahead safely</b><span>Marked points are protected or the cable is moved before digging starts.</span></li>
    </ol></section>
  <section class="rolesband"><div class="sec"><h2 style="color:#fff">Built for each role</h2>
    <p class="sub">Each account sees only what its work needs. Fibre routes are critical national information infrastructure, so ministries see only the stretches that meet their roads.</p>
    <div class="roles">
      <div class="role"><b>Ministries of works</b><span>Check road awards before work starts and see who owns the fibre in the way.</span></div>
      <div class="role"><b>Operators and fibre companies</b><span>Log fibre routes, report fibre cuts, and follow road works nationwide.</span></div>
      <div class="role"><b>CNII field teams</b><span>Log site incidents from the field and follow hotspots on the map.</span></div>
      <div class="role"><b>Task force coordinator</b><span>Sees every layer, sets the buffer, and manages people, keys and webhooks.</span></div>
    </div></div></section>
  <footer class="foot"><div class="sec"><span>Telecoms Network Fibre-Optics Cable ROW Tracker · Nigeria, 36 states and the FCT</span><span>${pub.demo.length ? 'This server holds invented sample data. ' : ''}Map data © OpenStreetMap contributors</span></div></footer>`;
}
function roadSummary(c) {
  if (!c.hits.length) return 'No fibre within the buffer or the watch zone.';
  const by = {}; for (const h of c.hits) { const o = by[h.op] || (by[h.op] = { x: 0, b: 0, min: Infinity }); o.x += h.xs.length; o.b += h.inB; o.min = Math.min(o.min, h.minD); }
  return Object.entries(by).map(([op, o]) => `${opName(op)}: ${o.x ? `crosses ${o.x}×, ` : ''}${o.b ? `${km(o.b)} km inside ${S.buffer} m` : `closest ${Math.round(o.min)} m`}`).join(' · ');
}
function roadItem(r) { const c = C[r.id]; return `<button class="item" data-act="road" data-id="${esc(r.id)}"><b><span class="rk ${c.risk}">${c.risk}</span>${esc(r.name)}</b><span>${esc(minName(r.min))} · ${esc(r.contractor || 'Contractor not given')} · ${km(c.len)} km</span><br><span>${esc(roadSummary(c))}</span></button>`; }
const inDays = (i, d) => Date.now() - parseD(i.time) < d * 864e5;

function vOverview() {
  const rs = S.roads, hi = rs.filter(r => C[r.id].risk === 'High').length, med = rs.filter(r => C[r.id].risk === 'Medium').length;
  const pend = S.alerts.filter(a => a.status === 'Awaiting operator').length;
  const inc = S.incidents.filter(i => inDays(i, 30)), open = S.incidents.filter(i => i.status !== 'Resolved').length;
  const q90 = S.incidents.filter(i => inDays(i, 90));
  for (const f of S.routes) drawRoute(f);
  for (const r of rs) { drawRoad(r, C[r.id]); drawHits(r, C[r.id]); }
  drawHot(q90, false);
  legend([LG.road, LG.band, LG.x, LG.hot]);
  const act = rs.filter(r => RK[C[r.id].risk] >= 2).sort((a, b) => RK[C[b.id].risk] - RK[C[a.id].risk]);
  return `<h2>${hi} awarded roads put live fibre at high risk</h2>
  <p class="muted">Nationwide picture, checked with a ${S.buffer} m buffer either side of every fibre route.</p>
  <div class="kpis"><div class="kpi alert"><b>${hi}</b><span>High-risk roads</span></div><div class="kpi"><b>${med}</b><span>Medium-risk roads</span></div><div class="kpi"><b>${pend}</b><span>Alerts not yet acknowledged</span></div><div class="kpi"><b>${inc.length}</b><span>Site incidents, last 30 days</span></div><div class="kpi"><b>${open}</b><span>Incidents still open</span></div></div>
  <h3>Roads that need a joint survey first</h3>${act.map(roadItem).join('') || '<p>None right now.</p>'}
  <h3>Incident hotspots, last 90 days</h3>${bars(countBy(q90, 'area').slice(0, 6), '#c2261d')}
  <div class="row"><button class="b" data-act="tab" data-id="incidents">Open the hotspot map</button></div>`;
}

function vConflicts() {
  if (sel) { const r = roadById(sel); if (r) return vRoad(r); sel = null; }
  const states = [...new Set(S.roads.map(r => r.state).filter(Boolean))].sort();
  if (F.rst !== 'all' && !states.includes(F.rst)) F.rst = 'all';
  const rs = S.roads.filter(r => F.rst === 'all' || r.state === F.rst).sort((a, b) => RK[C[b.id].risk] - RK[C[a.id].risk]);
  for (const f of S.routes) drawRoute(f);
  for (const r of rs) { drawRoad(r, C[r.id]); drawHits(r, C[r.id]); }
  fit(rs.flatMap(r => r.pts));
  legend([LG.road, LG.band, LG.x].concat(U.role === 'operator' ? [LG.ops([U.org])] : U.role === 'ministry' ? ['<span class="muted">Fibre is shown only where it meets your roads</span>'] : []));
  const hi = rs.filter(r => C[r.id].risk === 'High').length;
  const head = U.role === 'operator' ? `${rs.length} awarded roads come near your fibre` : U.role === 'ministry' ? `${hi} of your ${rs.length} road contracts cross fibre` : `${rs.length} road contracts checked`;
  return `<h2>${head}</h2>
  ${U.role === 'admin' ? `<label for="buf">Conflict buffer: <span id="bufv">${S.buffer} m</span> either side of the fibre</label><input type="range" id="buf" min="10" max="200" step="10" value="${S.buffer}">` : `<p class="muted">Checked with a ${S.buffer} m buffer either side of the fibre, set by the task force.</p>`}
  ${states.length > 1 ? `<label for="f-rst">State</label><select id="f-rst"><option value="all">All states (${S.roads.length} roads)</option>${states.map(x => `<option value="${esc(x)}"${x === F.rst ? ' selected' : ''}>${esc(x)} (${S.roads.filter(r => r.state === x).length})</option>`).join('')}</select>` : ''}
  <p class="fine">High: the road crosses the fibre, or runs inside the buffer for 500 m or more. Medium: inside the buffer for a shorter stretch. Watch: within twice the buffer.</p>
  ${rs.some(r => C[r.id].hits.some(h => h.xs.length || h.inB)) ? '<div class="row"><button class="b s" data-act="gpscsv">Download conflict GPS points (CSV)</button></div>' : ''}
  ${rs.length ? rs.map(roadItem).join('') : '<p>No awarded road comes near your fibre right now.</p>'}
  ${U.role === 'ministry' ? '<div class="row"><button class="b p" data-act="tab" data-id="newroad">Check a new road contract</button></div>' : ''}`;
}
function noticeText(r, c) {
  return [`CONFLICT NOTICE`, `Road: ${r.name} (${r.id})`, `Awarding ministry: ${minName(r.min)}`, `Contractor: ${r.contractor || 'not given'}, ${r.cphone || ''}, ${r.cemail || ''}`, `Route: ${r.from || '?'} to ${r.to || '?'}, ${km(c.len)} km`, `Buffer used: ${S.buffer} m either side of the fibre`, `Overall risk: ${RTXT[c.risk]}`, ``, `Fibre affected:`,
    ...(c.hits.length ? c.hits.map(h => { const o = OPS[h.op] || {}; return `- ${opName(h.op)}, ${h.rname} (${h.type}${h.depth ? `, about ${h.depth} m deep` : ''}): ${h.xs.length ? `crosses at km ${h.xs.map(x => km(x.m)).join(', ')}; ` : ''}${h.inB ? `inside the buffer for ${km(h.inB)} km from km ${km(h.first)}; ` : ''}closest ${Math.round(h.minD)} m. Contact: ${o.desk || ''} ${o.phone || ''}, 24h NOC ${o.noc || ''}, ${o.email || ''}` + gpsRows(h).map(g => `\n    ${g.what}, km ${g.km}: ${g.gps}`).join(''); }) : ['- None found']),
    ``, `Action: no excavation at the marked points until the contractor and the fibre owner complete a joint site survey and agree a protection or relocation plan.`].join('\n');
}
function alertLine(a) { if (!a) return ''; return `<span class="st ${a.status === 'Awaiting operator' ? 'pend' : 'ok'}">Alert sent ${nice(a.created)} · ${esc(a.status)}${a.survey ? ` for ${nice(a.survey)}` : ''}</span>`; }
function vRoad(r) {
  const c = C[r.id];
  drawRoad(r, c, { focus: true }); drawHits(r, c);
  for (const f of S.routes) drawRoute(f);
  fit(r.pts);
  legend([LG.road, LG.band, LG.x]);
  const ops = [...new Set(c.hits.map(h => h.op))];
  return `<div class="row"><button class="b s" data-act="back">← ${tab === 'roadworks' ? 'All road works' : 'All roads'}</button></div>
  <h2>${esc(r.name)}</h2>
  <p><span class="rk ${c.risk}">${c.risk}</span>${esc(RTXT[c.risk])}</p>
  <dl><dt>Contract</dt><dd>${esc(r.id)} · ${esc(r.status)}</dd><dt>Ministry</dt><dd>${esc(minName(r.min))}</dd><dt>Contractor</dt><dd>${esc(r.contractor)}<br>${esc(r.cphone)}<br>${esc(r.cemail)}</dd><dt>Route</dt><dd>${esc(r.from)} to ${esc(r.to)}<br>${esc(r.state)} · ${esc(r.lgas)}</dd><dt>Length</dt><dd>${km(c.len)} km, ${r.pts.length} GPS points</dd><dt>Awarded</dt><dd>${nice(r.awarded)} · works start ${nice(r.start)}</dd><dt>Source</dt><dd>${esc(r.src)}</dd></dl>
  <h3>${c.hits.length ? 'Fibre in the way' : 'No fibre found'}</h3>
  ${ops.map(op => {
    const mine = c.hits.filter(h => h.op === op), top = mine[0], a = S.alerts.find(x => x.road === r.id && x.op === op);
    return `<div class="card ${top.risk}"><p style="margin:0 0 6px"><span class="rk ${top.risk}">${top.risk}</span>${opCard(op, true)}</p>
    ${mine.map(h => `<p style="margin:6px 0">${esc(h.rname)} <span class="muted">(${esc(h.type)}${h.depth ? `, about ${esc(h.depth)} m deep` : ''})</span><br>${h.xs.length ? `Crosses the road at km ${h.xs.map(x => km(x.m)).join(', ')}. ` : ''}${h.inB ? `Inside the ${S.buffer} m buffer for ${km(h.inB)} km, starting at km ${km(h.first)}. ` : ''}Closest approach ${Math.round(h.minD)} m.</p>${gpsTable(h)}`).join('')}
    <p class="fine" style="margin:4px 0">24h NOC: ${esc(OPS[op]?.noc || 'not given')} · ${esc(OPS[op]?.email || '')}</p>
    <div class="row">${alertLine(a)}${a && U.role === 'operator' && a.status === 'Awaiting operator' ? `<button class="b s p" data-act="ack" data-id="${a.id}">Acknowledge</button>` : ''}</div></div>`;
  }).join('')}
  <div class="row"><button class="b" data-act="copy" data-id="${esc(r.id)}">Copy conflict notice</button><button class="b" data-act="zoom" data-id="${esc(r.id)}">Zoom to road</button></div>
  <details><summary class="fine">Show notice text</summary><pre>${esc(noticeText(r, c))}</pre></details>`;
}

function vNewRoad() {
  const isAdm = U.role === 'admin', m = isAdm ? null : MIN[U.org];
  for (const r of S.roads) drawRoad(r, C[r.id], { dim: true });
  drawDraft();
  legend([LG.road, LG.band, LG.x]);
  const stOpts = (m && m.state ? [m.state] : STATES_N).map(s => `<option>${esc(s)}</option>`).join('');
  return `<h2>Check a road before work starts</h2>
  <p class="muted">Enter the contract and its route. Draw the route on the map, or paste GPS points, one “latitude, longitude” per line.</p>
  <form>
  ${isAdm ? `<label for="nr-min">Awarding ministry</label><select id="nr-min">${Object.values(MIN).map(v => `<option value="${esc(v.id)}">${esc(v.name)}</option>`).join('')}</select>` : ''}
  <label for="nr-no">Contract number (optional)</label><input id="nr-no" placeholder="Leave blank to number it automatically">
  <label for="nr-name">Road project name</label><input id="nr-name">
  <div class="g2"><div><label for="nr-state">State</label><select id="nr-state">${stOpts}</select></div><div><label for="nr-lgas">LGAs</label><input id="nr-lgas"></div></div>
  <div class="g2"><div><label for="nr-from">Starts at (address)</label><input id="nr-from"></div><div><label for="nr-to">Ends at (address)</label><input id="nr-to"></div></div>
  <label for="nr-con">Contractor</label><input id="nr-con">
  <div class="g2"><div><label for="nr-cph">Contractor phone</label><input id="nr-cph" inputmode="tel"></div><div><label for="nr-cem">Contractor email</label><input id="nr-cem" type="email"></div></div>
  <div class="g2"><div><label for="nr-awd">Award date</label><input id="nr-awd" type="date" value="${dstr(new Date())}"></div><div><label for="nr-start">Works start</label><input id="nr-start" type="date"></div></div>
  <label for="nr-pts">Route GPS points</label><textarea id="nr-pts" placeholder="4.8102, 7.0215&#10;4.8260, 7.0410"></textarea>
  <div class="row"><button class="b" data-act="draw" data-id="nr-pts">Draw on map</button><button class="b" data-act="finish">Finish drawing</button><button class="b" data-act="clear" data-id="nr-pts">Clear</button></div>
  <div class="row"><button class="b p" data-act="check">Check for fibre</button><button class="b" data-act="saveRoad">Save contract and alert operators</button></div>
  </form><div id="nr-res"></div>`;
}

function vAlerts() {
  const al = S.alerts.slice().sort((a, b) => (a.status === 'Awaiting operator' ? 0 : 1) - (b.status === 'Awaiting operator' ? 0 : 1) || String(b.created).localeCompare(String(a.created)));
  for (const f of S.routes) drawRoute(f);
  for (const a of al) { const r = roadById(a.road); if (r) { drawRoad(r, C[r.id]); drawHits(r, C[r.id]); } }
  legend([LG.road, LG.band, LG.x].concat(U.role === 'operator' ? [LG.ops([U.org])] : []));
  const pend = al.filter(a => a.status === 'Awaiting operator').length;
  return `<h2>${pend ? `${pend} road ${pend === 1 ? 'alert needs' : 'alerts need'} a reply` : 'All road alerts acknowledged'}</h2>
  <p class="muted">${U.role === 'operator' ? 'Raised when a ministry awards a road that crosses or runs close to your fibre.' : 'Every alert raised across the zone.'}</p>
  ${al.map(a => {
    const r = roadById(a.road); if (!r) return '';
    const h = C[r.id].hits.filter(x => x.op === a.op), rk = h.length ? h[0].risk : 'Clear';
    return `<div class="card ${rk}"><b><span class="rk ${rk}">${rk}</span>${esc(r.name)}</b><br><span class="fine">${U.role === 'admin' ? `${esc(opName(a.op))} · ` : ''}${esc(minName(r.min))} · works start ${nice(r.start)}</span>
    <p style="margin:6px 0">${h.map(x => `${esc(x.rname)}: ${x.xs.length ? `crossed at km ${x.xs.map(y => km(y.m)).join(', ')}` : `${km(x.inB)} km inside the buffer`}${gpsTable(x)}`).join('<br>')}</p>
    <p class="fine" style="margin:4px 0">Contractor: ${esc(r.contractor)}, ${esc(r.cphone)}, ${esc(r.cemail)}</p>
    <div class="row">${alertLine(a)}${a.webhook ? `<span class="fine">Webhook: ${esc(a.webhook)}</span>` : ''}</div>
    <div class="row">${a.status === 'Awaiting operator' ? `<button class="b s p" data-act="ack" data-id="${a.id}">Acknowledge</button>` : ''}${a.status !== 'Joint survey booked' ? `<input type="date" aria-label="Joint survey date" style="width:auto;min-height:36px" value="${dstr(daysAgo(-7))}"><button class="b s" data-act="survey" data-id="${a.id}">Book joint survey</button>` : ''}<button class="b s" data-act="road" data-id="${esc(r.id)}">Details</button></div></div>`;
  }).join('') || '<p>No alerts.</p>'}`;
}

function vFibre() {
  const fs = S.routes, isAdm = U.role === 'admin';
  for (const f of fs) drawRoute(f, { focus: f.id === sel });
  drawDraft();
  if (sel) { const f = fs.find(x => x.id === sel); if (f) fit(f.pts); } else fit(fs.flatMap(f => f.pts));
  legend([LG.ops([...new Set(fs.map(f => f.op))]), '<span class="muted">Dotted line: aerial fibre on poles</span>']);
  return `<h2>${isAdm ? `${fs.length} fibre routes on record` : `Your ${fs.length} fibre routes`}</h2>
  <p class="muted">${isAdm ? 'Kept up to date by each operator, by hand or through the API.' : 'Only your organisation and the task force can see these routes in full. Ministries see only the stretches that meet their roads.'}</p>
  <table class="stack"><thead><tr><th>Route</th><th>Cable</th><th>Updated</th></tr></thead><tbody>
  ${fs.map(f => `<tr><td><button class="item" style="border:0;padding:0" data-act="route" data-id="${esc(f.id)}"><b><span class="sw" style="background:${esc(opColor(f.op))}"></span>${esc(f.name)}</b><span>${esc(f.id)}${isAdm ? ` · ${esc(opName(f.op))}` : ''}</span></button></td><td>${esc(f.type)}${f.depth ? `, ${esc(f.depth)} m` : ''}</td><td>${nice(f.updated)}<br><span class="fine">${esc(f.src)}</span></td></tr>`).join('')}
  </tbody></table>
  <h3>Add or update a route</h3>
  <p class="fine">Use an existing route code to replace that route's line.</p>
  <form>
  ${isAdm ? `<label for="fr-op">Owner</label><select id="fr-op">${Object.values(OPS).map(v => `<option value="${esc(v.id)}">${esc(v.name)}</option>`).join('')}</select>` : ''}
  <label for="fr-code">Route code (optional)</label><input id="fr-code" placeholder="e.g. DC-F03">
  <label for="fr-name">Route name</label><input id="fr-name">
  <div class="g2"><div><label for="fr-type">Cable</label><select id="fr-type"><option>Buried duct</option><option>Aerial on poles</option><option>Direct buried</option></select></div><div><label for="fr-depth">Depth (m)</label><input id="fr-depth" type="number" step="0.1" min="0" value="1.2"></div></div>
  <label for="fr-file">Load from GeoJSON or CSV (optional)</label><input id="fr-file" type="file" accept=".geojson,.json,.csv,.txt">
  <label for="fr-pts">Route GPS points</label><textarea id="fr-pts" placeholder="latitude, longitude per line"></textarea>
  <div class="row"><button class="b" data-act="draw" data-id="fr-pts">Draw on map</button><button class="b" data-act="finish">Finish drawing</button><button class="b" data-act="clear" data-id="fr-pts">Clear</button></div>
  <div class="row"><button class="b p" data-act="saveRoute">Save route and recheck roads</button></div></form><div id="fr-res"></div>`;
}

const WS = { 'In progress': '#c2261d', Mobilising: '#d97706', Awarded: '#2563eb' };
const wsOrder = { 'In progress': 0, Mobilising: 1, Awarded: 2 };
function vRoadworks() {
  if (sel) { const r = roadById(sel); if (r) return vRoad(r); sel = null; }
  const states = [...new Set(S.roads.map(r => r.state).filter(Boolean))].sort();
  const live = r => r.status === 'In progress' || r.status === 'Mobilising';
  const rs = S.roads.filter(r => (F.wst === 'all' || r.state === F.wst) && (F.wstat === 'all' || (F.wstat === 'live' ? live(r) : r.status === F.wstat)) && (F.wmine !== '1' || C[r.id].hits.length))
    .sort((a, b) => (wsOrder[a.status] ?? 3) - (wsOrder[b.status] ?? 3) || String(a.start).localeCompare(String(b.start)));
  for (const f of S.routes) drawRoute(f);
  for (const r of rs) {
    const pl = L.polyline(r.pts, { color: WS[r.status] || '#64748b', weight: C[r.id].hits.length ? 6 : 4, opacity: .9, dashArray: r.status === 'Awarded' ? '8 6' : null }).addTo(lay);
    pl.bindTooltip(`${esc(r.name)}<br>${esc(r.status)} · ${esc(r.state)}${C[r.id].hits.length ? '<br>Near your fibre' : ''}`, { sticky: true }); pl.on('click', () => go('roadworks', r.id));
    drawHits(r, C[r.id]);
  }
  if (F.wst !== 'all') fit(rs.flatMap(r => r.pts));
  legend([`<i style="background:${WS['In progress']}"></i>Works in progress`, `<i style="background:${WS.Mobilising}"></i>Contractor mobilising`, `<i style="background:${WS.Awarded}"></i>Awarded, not started (dashed)`, LG.ops([U.org]), LG.x]);
  const near = S.roads.filter(r => C[r.id].hits.length), nearLive = near.filter(live);
  const cnt = st => S.roads.filter(r => r.status === st).length;
  const sel_ = (id, opts, v) => `<select id="${id}">${opts.map(([k, t]) => `<option value="${esc(k)}"${k === v ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
  return `<h2>${nearLive.length ? `${nearLive.length} live road ${nearLive.length === 1 ? 'project runs' : 'projects run'} near your fibre` : 'No live road works near your fibre'}</h2>
  <p class="muted">Every road contract awarded by the federal and state works bodies, nationwide. Read-only.</p>
  <div class="kpis"><div class="kpi alert"><b>${cnt('In progress')}</b><span>In progress</span></div><div class="kpi"><b>${cnt('Mobilising')}</b><span>Mobilising</span></div><div class="kpi"><b>${cnt('Awarded')}</b><span>Awarded, not started</span></div><div class="kpi"><b>${near.length}</b><span>Near your fibre</span></div></div>
  <div class="g2"><div><label for="f-wst">State</label>${sel_('f-wst', [['all', 'All states and the FCT']].concat(states.map(x => [x, x])), F.wst)}</div>
  <div><label for="f-wstat">Stage</label>${sel_('f-wstat', [['live', 'In progress or mobilising'], ['In progress', 'In progress'], ['Mobilising', 'Mobilising'], ['Awarded', 'Awarded, not started'], ['all', 'All stages']], F.wstat)}</div></div>
  <label style="display:flex;gap:8px;align-items:center;font-weight:500"><input type="checkbox" id="f-wmine" style="width:20px;min-height:20px" ${F.wmine === '1' ? 'checked' : ''}>Only roads near our fibre</label>
  ${rs.map(r => { const c = C[r.id]; return `<button class="item" data-act="road" data-id="${esc(r.id)}"><b><span class="rk" style="background:${WS[r.status] || '#64748b'}">${esc(r.status)}</span>${esc(r.name)}</b><span>${esc(r.state)} · ${esc(minName(r.min))} · works start ${nice(r.start)}</span><br><span>${esc(r.contractor || 'Contractor not given')}${c.hits.length ? ` · <b style="display:inline;color:${RC[c.risk]}">${esc(RTXT[c.risk])} to your fibre</b>` : ''}</span></button>`; }).join('') || '<p>No road works match.</p>'}`;
}
function vCut() {
  for (const f of S.routes) drawRoute(f);
  for (const r of S.roads) if (r.status !== 'Awarded') L.polyline(r.pts, { color: WS[r.status] || '#64748b', weight: 3, opacity: .55 }).bindTooltip(`${esc(r.name)}<br>${esc(r.status)}`, { sticky: true }).addTo(lay);
  for (const i of S.incidents) L.circleMarker([i.lat, i.lon], { radius: 6, color: '#fff', weight: 2, fillColor: i.status === 'Resolved' ? '#64748b' : '#c2261d', fillOpacity: 1 }).bindPopup(`<b>${esc(i.type)}</b><br>${esc(i.site_name)}<br>${esc(i.time)} · ${esc(i.status)}${i.route ? `<br>Route ${esc(i.route)}` : ''}${i.related_road ? `<br>Near road works: ${esc(i.related_road.name)}` : ''}`).addTo(lay);
  showLoc();
  legend([LG.ops([U.org]), `<i style="background:${WS['In progress']}"></i>Live road works`, '<i class="dot" style="background:#c2261d"></i>Open fibre cut', '<i class="dot" style="background:#64748b"></i>Resolved fibre cut']);
  const n = new Date(), nowL = `${dstr(n)}T${pad(n.getHours())}:${pad(n.getMinutes())}`;
  const open = S.incidents.filter(i => i.status !== 'Resolved');
  return `<h2>Report a fibre cut</h2>
  <p class="muted">Tap the map where the cable is cut. The task force sees the report at once, and the tracker checks for road works within 1 km.</p>
  <form>
  <div class="row"><button class="b" data-act="pick">Pick the cut location on the map</button><span class="fine" id="in-loc"></span></div>
  <label for="ct-route">Affected route (optional)</label><select id="ct-route"><option value="">Not sure</option>${S.routes.map(f => `<option value="${esc(f.id)}">${esc(f.id)} · ${esc(f.name)}</option>`).join('')}</select>
  <div class="g2"><div><label for="ct-type">What happened</label><select id="ct-type">${FIBRE_TYPES.map(t => `<option>${esc(t)}</option>`).join('')}</select></div><div><label for="ct-sev">Severity</label><select id="ct-sev"><option>Critical</option><option selected>Major</option><option>Minor</option></select></div></div>
  <div class="g2"><div><label for="ct-time">When it was cut</label><input id="ct-time" type="datetime-local" value="${nowL}"></div><div><label for="ct-status">Status</label><select id="ct-status"><option>Open</option><option>In progress</option><option>Resolved</option></select></div></div>
  <label for="ct-notes">Notes</label><textarea id="ct-notes" style="font-family:inherit;font-size:16px" placeholder="Links down, customers affected, what the patrol saw"></textarea>
  <div class="row"><button class="b p" data-act="saveCut">Send fibre cut alert</button></div></form><div id="ct-res"></div>
  <h3>Your fibre cut reports</h3>
  ${S.incidents.length ? `<p class="fine">${open.length} open of ${S.incidents.length}.</p>` : ''}
  <table class="stack"><thead><tr><th>When</th><th>Where</th><th>Status</th></tr></thead><tbody>
  ${S.incidents.slice(0, 30).map(i => `<tr><td>${esc(i.time)}<br><span class="fine">${esc(i.id)}</span></td><td>${esc(i.type)}<br><span class="fine">${esc(i.site_name)}${i.related_road ? ` · near ${esc(i.related_road.name)}` : ''}</span></td><td>${esc(i.status)}${i.status !== 'Resolved' ? `<br><button class="b s" data-act="resolve" data-id="${esc(i.id)}">Mark repaired</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="3">No reports yet.</td></tr>'}
  </tbody></table>`;
}
function countBy(list, k) { const m = {}; for (const i of list) m[i[k]] = (m[i[k]] || 0) + 1; return Object.entries(m).sort((a, b) => b[1] - a[1]); }
function bars(rows, col) { const mx = rows.length ? rows[0][1] : 0; return rows.map(([l, v]) => `<div class="bar"><span>${esc(l)}</span><span class="bt"><i style="width:${mx ? Math.max(3, v / mx * 100) : 0}%;background:${col}"></i></span><b>${v}</b></div>`).join(''); }
const hotCol = n => n >= 15 ? '#7f1d1d' : n >= 9 ? '#c2261d' : n >= 5 ? '#ea580c' : n >= 2 ? '#f59e0b' : '#eab308';
function drawHot(list, dots) {
  const g = new Map();
  for (const i of list) { const k = Math.floor(i.lat / .08) + ',' + Math.floor(i.lon / .08); const c = g.get(k) || { n: 0, la: 0, lo: 0, t: {}, a: {}, o: 0 }; c.n++; c.la += i.lat; c.lo += i.lon; c.t[i.type] = (c.t[i.type] || 0) + 1; c.a[i.area] = 1; if (i.status !== 'Resolved') c.o++; g.set(k, c); }
  for (const c of g.values()) {
    const ll = [c.la / c.n, c.lo / c.n], col = hotCol(c.n);
    const top = Object.entries(c.t).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([t, n]) => `${esc(t)}: ${n}`).join('<br>');
    L.circle(ll, { radius: 1600 + 2100 * Math.sqrt(c.n), color: col, fillColor: col, fillOpacity: .38, weight: 1.5 }).bindPopup(`<b>${c.n} incidents near ${esc(Object.keys(c.a).join(', '))}</b><br>${c.o} still open<br><br>${top}`).addTo(lay);
    L.marker(ll, { interactive: false, icon: L.divIcon({ className: 'lbl hc', html: `<span>${c.n}</span>`, iconSize: null }) }).addTo(lay);
  }
  if (dots) for (const i of list) L.circleMarker([i.lat, i.lon], { radius: 3.5, color: i.cat === 'Vandalism' ? '#7f1d1d' : '#334155', weight: 1, fillOpacity: .85 }).bindPopup(`<b>${esc(i.type)}</b><br>${esc(i.site_name)} (${esc(i.site)}), ${esc(opName(i.op))}<br>${esc(i.time)} · ${esc(i.sev)} · ${esc(i.status)}<br>Logged by ${esc(i.by)}${i.related_road ? `<br>Near road works: ${esc(i.related_road.name)}, ${esc(i.related_road.contractor)}` : ''}${i.notes ? `<br>“${esc(i.notes)}”` : ''}`).addTo(lay);
}
function filtInc() { const d = +F.days; return S.incidents.filter(i => (!d || inDays(i, d)) && (F.cat === 'all' || i.cat === F.cat) && (F.st === 'all' || i.state === F.st) && (F.status === 'all' || (F.status === 'open' ? i.status !== 'Resolved' : i.status === 'Resolved'))); }
function vIncidents() {
  const list = filtInc(), van = list.filter(i => i.cat === 'Vandalism').length, open = list.filter(i => i.status !== 'Resolved');
  drawHot(list, F.dots === '1');
  legend([LG.hot, '<i class="dot" style="background:#7f1d1d"></i>Vandalism', '<i class="dot" style="background:#334155"></i>Outage']);
  const areas = countBy(list, 'area'), top = areas[0];
  const sel_ = (id, opts, v) => `<select id="${id}">${opts.map(([k, t]) => `<option value="${k}"${k === v ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>`;
  return `<h2>${top ? `${esc(top[0])} has the most site incidents` : 'No incidents match'}</h2>
  <div class="g2"><div><label for="f-days">Period</label>${sel_('f-days', [['30', 'Last 30 days'], ['90', 'Last 90 days'], ['0', 'All time']], F.days)}</div><div><label for="f-cat">Kind</label>${sel_('f-cat', [['all', 'Vandalism and outages'], ['Vandalism', 'Vandalism only'], ['Outage', 'Outages only']], F.cat)}</div><div><label for="f-st">State</label>${sel_('f-st', [['all', 'All states and the FCT']].concat(STATES_N.map(s => [s, s])), F.st)}</div><div><label for="f-status">Status</label>${sel_('f-status', [['all', 'Any status'], ['open', 'Open or in progress'], ['done', 'Resolved']], F.status)}</div></div>
  <label style="display:flex;gap:8px;align-items:center;font-weight:500"><input type="checkbox" id="f-dots" style="width:20px;min-height:20px" ${F.dots === '1' ? 'checked' : ''}>Show each incident on the map</label>
  <div class="kpis"><div class="kpi"><b>${list.length}</b><span>Incidents</span></div><div class="kpi alert"><b>${list.length ? Math.round(van / list.length * 100) : 0}%</b><span>Vandalism</span></div><div class="kpi"><b>${open.length}</b><span>Still open</span></div></div>
  <h3>Where</h3>${bars(areas.slice(0, 8), '#c2261d')}
  <h3>What</h3>${bars(countBy(list, 'type').slice(0, 9), '#334155')}
  <h3>Open incidents</h3>
  <table class="stack"><thead><tr><th>When</th><th>Site</th><th>What</th><th>Status</th></tr></thead><tbody>
  ${open.slice(0, 40).map(i => `<tr><td>${esc(i.time)}</td><td>${esc(i.site_name)}<br><span class="fine">${esc(i.site)} · ${esc(opName(i.op))}</span></td><td>${esc(i.type)}<br><span class="fine">${esc(i.sev)}</span></td><td>${esc(i.status)}<br><button class="b s" data-act="resolve" data-id="${esc(i.id)}">Mark resolved</button></td></tr>`).join('') || '<tr><td colspan="4">None open.</td></tr>'}
  </tbody></table>
  <div class="row"><button class="b p" data-act="tab" data-id="report">Log a new incident</button></div>`;
}
function vReport() {
  for (const s of S.sites) L.circleMarker([s.lat, s.lon], { radius: 4.5, color: '#fff', weight: 1, fillColor: opColor(s.org_id), fillOpacity: 1 }).bindTooltip(`${esc(s.name)} (${esc(s.code)})<br>${esc(opName(s.org_id))} · ${esc(s.kind)}`).on('click', () => { const el = $('#in-site'); if (el) { el.value = s.code; D.loc = [s.lat, s.lon]; showLoc(); } }).addTo(lay);
  showLoc();
  legend(['<span class="muted">Sites are coloured by owner. Tap a site to select it.</span>']);
  const groups = STATES_N.map(st => `<optgroup label="${esc(st)}">${S.sites.filter(s => s.state === st).map(s => `<option value="${esc(s.code)}">${esc(s.name)} · ${esc(s.code)} · ${esc(opName(s.org_id))}</option>`).join('')}</optgroup>`).join('');
  const mine = S.incidents.filter(i => i.mine).slice(0, 5);
  const n = new Date(), nowL = `${dstr(n)}T${pad(n.getHours())}:${pad(n.getMinutes())}`;
  return `<h2>Log a site incident</h2>
  <p class="muted">Pick the site from the list or tap it on the map. For a cut or theft away from a site, pick a point on the map instead.</p>
  <form>
  <label for="in-site">Site</label><select id="in-site"><option value="">Other location (pick on the map)</option>${groups}</select>
  <div class="row"><button class="b s" data-act="pick">Pick a point on the map</button><span class="fine" id="in-loc"></span></div>
  <div class="g2"><div><label for="in-type">What happened</label><select id="in-type">${ITYPES.map(t => `<option>${esc(t[0])}</option>`).join('')}</select></div><div><label for="in-sev">Severity</label><select id="in-sev"><option>Critical</option><option selected>Major</option><option>Minor</option></select></div></div>
  <div class="g2"><div><label for="in-time">When</label><input id="in-time" type="datetime-local" value="${nowL}"></div><div><label for="in-status">Status</label><select id="in-status"><option>Open</option><option>In progress</option><option>Resolved</option></select></div></div>
  <label for="in-notes">Notes</label><textarea id="in-notes" style="font-family:inherit;font-size:16px" placeholder="What the team saw, police report number, items taken"></textarea>
  <div class="row"><button class="b p" data-act="saveInc">Log incident</button></div></form><div id="in-res"></div>
  ${mine.length ? `<h3>Your recent reports</h3>${mine.map(i => `<p style="margin:4px 0">${esc(i.id)} · ${esc(i.type)} at ${esc(i.site_name)} · ${esc(i.time)}</p>`).join('')}` : ''}`;
}
function showLoc() { tmp.clearLayers(); const el = $('#in-loc'); if (D.loc) { L.circleMarker(D.loc, { radius: 10, color: '#c2261d', weight: 3, fill: false }).addTo(tmp); if (el) el.textContent = `Location: ${D.loc[0].toFixed(5)}, ${D.loc[1].toFixed(5)}`; } else if (el) el.textContent = D.mode === 'pick' ? 'Tap the map to set the location' : ''; }

function vData() {
  for (const f of S.routes) drawRoute(f); for (const r of S.roads) drawRoad(r, C[r.id]);
  legend([LG.road]);
  const base = location.origin, kind = U.role === 'operator' ? 'route' : U.role === 'ministry' ? 'road' : null;
  const api1 = `POST ${base}/api/v1/fibre-routes
Authorization: Bearer <operator API key>
Content-Type: application/geo+json

{"type":"FeatureCollection","features":[{"type":"Feature",
 "properties":{"route_id":"DC-F01","name":"East–West trunk",
   "cable":"Buried duct","depth_m":1.2},
 "geometry":{"type":"LineString",
   "coordinates":[[7.00,4.83],[6.90,4.86],[6.80,4.95]]}}]}`;
  const api2 = `POST ${base}/api/v1/road-contracts
Authorization: Bearer <ministry API key>
Content-Type: application/json

{"contract_no":"FMW-SS-2026-041","name":"Mbiama to Kaiama dualisation",
 "state":"Bayelsa","from":"Mbiama junction","to":"Kaiama bridgehead",
 "awarded_on":"2026-11-20","works_start":"2027-01-15",
 "contractor":{"name":"…","phone":"…","email":"…"},
 "route":{"type":"LineString","coordinates":[[6.45,5.10],[6.33,5.06]]}}

201 Created → {"results":[{"contract_no":"…","risk":"High","conflicts":[…]}]}`;
  const api3 = `GET ${base}/api/v1/conflicts
Authorization: Bearer <operator API key>

Webhook sent to the operator for each new conflict:
POST <operator webhook URL>
X-Row-Signature: sha256=<HMAC of the body with the webhook secret>
{"event":"conflict.created","risk":"High","road":{…},"fibre":[…]}`;
  return `<h2>How data gets in</h2>
  <p class="muted">Operators push fibre routes from their GIS as they lay cable. Ministries' contract registers send each award with its route. Every update reruns the conflict check and raises alerts. API keys and webhooks are issued by the task force administrator.</p>
  <table><thead><tr><th>Data</th><th>Records you can see</th></tr></thead><tbody>
  <tr><td>Fibre routes</td><td>${S.routes.length}${U.role === 'ministry' ? ' (shown only where they meet your roads)' : ''}</td></tr>
  <tr><td>Road contracts</td><td>${S.roads.length}</td></tr><tr><td>Alerts</td><td>${S.alerts.length}</td></tr></tbody></table>
  ${kind || U.role === 'admin' ? `<h3>Import a file</h3>
  <p class="muted">GeoJSON with LineString features, or a CSV of “latitude, longitude” rows. Each line becomes one ${kind === 'road' ? 'road contract' : kind === 'route' ? 'fibre route' : 'record'}.</p>
  ${U.role === 'admin' ? `<label for="imp-kind">Load as</label><select id="imp-kind"><option value="route">Fibre routes</option><option value="road">Road contracts</option></select><label for="imp-org">For</label><select id="imp-org">${ORGS.filter(o => o.kind === 'operator' || o.kind === 'ministry').map(o => `<option value="${esc(o.id)}">${esc(o.name)}</option>`).join('')}</select>` : ''}
  <label for="imp-file">File</label><input id="imp-file" type="file" accept=".geojson,.json,.csv,.txt"><div id="imp-res"></div>` : ''}
  <h3>Connection spec</h3>
  ${[api1, api2, api3].map((a, i) => `<div class="row" style="justify-content:space-between;margin-bottom:0"><b class="fine">${['Operator pushes fibre routes', 'Ministry sends a road award', 'Operator reads conflicts, and gets webhooks'][i]}</b><button class="b s" data-act="copyapi" data-id="${i}">Copy</button></div><pre class="api">${esc(a)}</pre>`).join('')}`;
}

function vPeople() {
  legend([]);
  const A = ADM || { users: [], keys: [], hooks: [] };
  const orgSel = (id, f) => `<select id="${id}">${ORGS.filter(f || (() => true)).map(o => `<option value="${esc(o.id)}">${esc(o.name)} (${esc(o.kind)})</option>`).join('')}</select>`;
  const on = n => ORGS.find(o => o.id === n)?.name || n;
  return `<h2>${A.users.length} people have accounts</h2>
  <table class="stack"><thead><tr><th>Person</th><th>Organisation</th><th>Last sign-in</th><th></th></tr></thead><tbody>
  ${A.users.map(u => `<tr><td>${esc(u.name)}<br><span class="fine">${esc(u.email)}</span></td><td>${esc(on(u.org_id))}</td><td>${u.last_login ? esc(dtstr(new Date(u.last_login))) : 'never'}</td><td>${u.id === U.id ? '' : `<button class="b s" data-act="uactive" data-id="${u.id}" data-on="${u.active ? '0' : '1'}">${u.active ? 'Switch off' : 'Switch on'}</button>`}</td></tr>`).join('')}
  </tbody></table>
  <h3>Add a person</h3>
  <form><label for="pu-name">Name</label><input id="pu-name"><label for="pu-email">Email</label><input id="pu-email" type="email" autocomplete="off">
  <label for="pu-org">Organisation (sets their role)</label>${orgSel('pu-org')}
  <label for="pu-pw">First password, at least 10 characters</label><input id="pu-pw" type="password" autocomplete="new-password">
  <div class="row"><button class="b p" data-act="addUser">Add person</button></div><div id="pu-res"></div></form>
  <h3>API keys</h3>
  ${newKey ? `<p class="keybox">${esc(newKey)}</p><p class="fine">Copy this key now and pass it to the organisation's IT team. It is shown only once.</p><div class="row"><button class="b s" data-act="copykey">Copy key</button></div>` : ''}
  <table class="stack"><thead><tr><th>Organisation</th><th>Key</th><th>Last used</th><th></th></tr></thead><tbody>
  ${A.keys.map(k => `<tr><td>${esc(on(k.org_id))}<br><span class="fine">${esc(k.label)}</span></td><td><code>${esc(k.prefix)}…</code>${k.revoked ? ' <span class="fine">revoked</span>' : ''}</td><td>${k.last_used ? esc(dtstr(new Date(k.last_used))) : 'never'}</td><td>${k.revoked ? '' : `<button class="b s" data-act="revoke" data-id="${k.id}">Revoke</button>`}</td></tr>`).join('') || '<tr><td colspan="4">No keys yet.</td></tr>'}
  </tbody></table>
  <form><div class="g2"><div><label for="pk-org">New key for</label>${orgSel('pk-org', o => o.kind === 'operator' || o.kind === 'ministry')}</div><div><label for="pk-label">Label</label><input id="pk-label" placeholder="e.g. GIS server"></div></div>
  <div class="row"><button class="b" data-act="addKey">Create key</button></div></form>
  <h3>Operator webhooks</h3>
  <p class="muted">Each new conflict is posted to the operator's HTTPS address, signed with a secret.</p>
  <form><div class="g2"><div><label for="wh-org">Operator</label>${orgSel('wh-org', o => o.kind === 'operator')}</div><div><label for="wh-url">Webhook URL</label><input id="wh-url" placeholder="https://…"></div></div>
  <div class="row"><button class="b" data-act="hook">Save webhook</button></div><div id="wh-res"></div></form>
  ${A.hooks.length ? `<p class="fine">Set for: ${A.hooks.map(h => esc(on(h.id))).join(', ')}</p>` : ''}
  <h3>Add an organisation</h3>
  <form><div class="g2"><div><label for="po-id">Short id</label><input id="po-id" placeholder="e.g. abc"></div><div><label for="po-kind">Kind</label><select id="po-kind"><option value="operator">Operator or fibre company</option><option value="ministry">Ministry of works</option><option value="field">Field team</option></select></div></div>
  <label for="po-name">Name</label><input id="po-name">
  <div class="g2"><div><label for="po-state">State (ministries)</label><input id="po-state"></div><div><label for="po-prefix">Code prefix</label><input id="po-prefix" placeholder="e.g. ABC"></div></div>
  <div class="g2"><div><label for="po-desk">Contact desk</label><input id="po-desk"></div><div><label for="po-phone">Desk phone</label><input id="po-phone"></div></div>
  <div class="g2"><div><label for="po-noc">24h NOC phone</label><input id="po-noc"></div><div><label for="po-email">Contact email</label><input id="po-email" type="email"></div></div>
  <label for="po-color">Map colour</label><input id="po-color" type="color" value="#475569" style="max-width:120px">
  <div class="row"><button class="b" data-act="addOrg">Add organisation</button></div><div id="po-res"></div></form>`;
}

/* ---------- drafting ---------- */
function parsePts(txt) { const out = []; for (const line of String(txt).split(/\r?\n/)) { const n = line.match(/-?\d+(?:\.\d+)?/g); if (!n || n.length < 2) continue; const a = +n[0], b = +n[1]; if (Math.abs(a) <= 90 && Math.abs(b) <= 180) out.push([a, b]); } return out; }
function drawDraft() { tmp.clearLayers(); if (!D.pts.length) return; L.polyline(D.pts, { color: '#0b5d63', weight: 4, dashArray: '8 6' }).addTo(tmp); for (const p of D.pts) L.circleMarker(p, { radius: 4, color: '#0b5d63', fillColor: '#fff', fillOpacity: 1, weight: 2 }).addTo(tmp); }
const val = id => ($('#' + id)?.value || '').trim();
function readRoad() {
  const pts = parsePts(val('nr-pts'));
  if (pts.length < 2) return { err: 'Add at least two GPS points, as “latitude, longitude”.' };
  return { road: { contract_no: val('nr-no'), name: val('nr-name'), min: U.role === 'admin' ? val('nr-min') : U.org, state: val('nr-state'), lgas: val('nr-lgas'), from: val('nr-from'), to: val('nr-to'), contractor: val('nr-con'), cphone: val('nr-cph'), cemail: val('nr-cem'), awarded: val('nr-awd'), start: val('nr-start'), status: 'Awarded', pts } };
}
function showCheck(road, c) {
  lay.clearLayers(); for (const r of S.roads) drawRoad(r, C[r.id], { dim: true });
  drawRoad({ ...road, draft: true }, c, { focus: true }); drawHits(road, c); fit(road.pts);
  const ops = [...new Set(c.hits.map(h => h.op))];
  $('#nr-res').innerHTML = `<div class="card ${c.risk}"><b><span class="rk ${c.risk}">${c.risk}</span>${esc(RTXT[c.risk])}</b><p style="margin:6px 0">${km(c.len)} km checked against every fibre route on record, with a ${S.buffer} m buffer.</p>
  ${ops.map(op => { const hs = c.hits.filter(h => h.op === op); return `<p style="margin:8px 0">${opCard(op)}<br>${hs.map(h => `${esc(h.rname)}: ${h.xs.length ? `crosses at km ${h.xs.map(x => km(x.m)).join(', ')}` : h.inB ? `${km(h.inB)} km inside the buffer` : `closest ${Math.round(h.minD)} m (watch zone)`}${gpsTable(h)}`).join('<br>')}</p>`; }).join('')}</div>`;
}

/* ---------- import ---------- */
async function readLines(file) {
  const txt = await file.text(), fname = file.name.replace(/\.[^.]+$/, ''), lines = [];
  let j = null; try { j = JSON.parse(txt); } catch (e) { j = null; }
  if (j) {
    const feats = j.type === 'FeatureCollection' ? j.features : j.type === 'Feature' ? [j] : [{ properties: {}, geometry: j }];
    for (const ft of feats || []) {
      const g = ft?.geometry; if (!g) continue;
      const ls = g.type === 'LineString' ? [g.coordinates] : g.type === 'MultiLineString' ? g.coordinates : [];
      for (const l of ls) { const pts = (l || []).filter(c => Array.isArray(c) && c.length >= 2).map(c => [+c[1], +c[0]]); if (pts.length >= 2) lines.push({ name: String(ft.properties?.name || ft.properties?.route_id || fname).slice(0, 120), code: ft.properties?.route_id || ft.properties?.contract_no || '', pts }); }
    }
  } else { const pts = parsePts(txt); if (pts.length >= 2) lines.push({ name: fname.slice(0, 120), code: '', pts }); }
  return lines;
}
async function importFile(input, target) {
  const f = input.files?.[0]; if (!f) return;
  const lines = await readLines(f);
  if (target === 'form') {
    const r = $('#fr-res');
    if (!lines.length) { r.innerHTML = '<p class="err">No line found in that file.</p>'; return; }
    $('#fr-pts').value = lines[0].pts.map(p => p.join(', ')).join('\n'); if (!$('#fr-name').value) $('#fr-name').value = lines[0].name; if (!$('#fr-code').value && lines[0].code) $('#fr-code').value = lines[0].code;
    D.pts = lines[0].pts; drawDraft(); fit(D.pts);
    r.innerHTML = `<p class="ok-msg">Loaded ${lines[0].pts.length} points from the file${lines.length > 1 ? ` (first of ${lines.length} lines)` : ''}. Check the name, then save.</p>`; return;
  }
  const res = $('#imp-res');
  if (!lines.length) { res.innerHTML = '<p class="err">No line found in that file.</p>'; return; }
  const kind = U.role === 'admin' ? val('imp-kind') : U.role === 'operator' ? 'route' : 'road';
  const org = U.role === 'admin' ? val('imp-org') : U.org;
  let ok = 0, alerts = 0; const errs = [];
  for (const l of lines) {
    try {
      const out = kind === 'route' ? await api('POST', '/api/routes', { op: org, code: l.code, name: l.name, pts: l.pts, source: 'File import' })
        : await api('POST', '/api/roads', { min: org, contract_no: l.code, name: l.name, pts: l.pts, source: 'File import', status: 'Awarded' });
      ok++; alerts += out.alerts_created || 0;
    } catch (e) { errs.push(`${l.name}: ${e.message}`); }
  }
  await load(); render();
  toast(`Imported ${ok} of ${lines.length}. ${alerts ? `${alerts} new conflict alert${alerts > 1 ? 's' : ''} raised.` : 'No new conflicts.'}`);
  if (errs.length) $('#imp-res').innerHTML = `<p class="err">${errs.map(esc).join('<br>')}</p>`;
}

/* ---------- render ---------- */
function renderTop() {
  $('#who').innerHTML = U ? `<span>${esc(ROLE[U.role])}: <b>${esc(U.org_name)}</b> · ${esc(U.name)}</span><button class="hb" data-act="logout">Sign out</button>` : '<button class="hb" data-act="tosignin">Sign in</button>';
  const pend = U ? S.alerts.filter(a => a.status === 'Awaiting operator').length : 0;
  $('#tabs').innerHTML = U ? Object.entries(TABS).filter(([, v]) => v.r.includes(U.role)).map(([k, v]) => `<button data-act="tab" data-id="${k}"${k === tab ? ' aria-current="page"' : ''}>${v.t}${k === 'alerts' && pend ? `<span class="n">${pend}</span>` : ''}</button>`).join('') : '';
  document.documentElement.style.setProperty('--hh', $('#hdr').offsetHeight + 'px');
}
const VIEWS = { overview: vOverview, conflicts: vConflicts, newroad: vNewRoad, alerts: vAlerts, fibre: vFibre, fibreAll: vFibre, roadworks: vRoadworks, cut: vCut, incidents: vIncidents, report: vReport, data: vData, people: vPeople };
let workShown = false;
async function render() {
  renderTop(); lay.clearLayers();
  if (!U) {
    $('#work').hidden = true; $('#landing').hidden = false; workShown = false;
    $('#landing').innerHTML = await vLanding();
    if (location.hash) history.replaceState(null, '', location.pathname);
    return;
  }
  $('#landing').hidden = true; $('#landing').innerHTML = ''; $('#work').hidden = false;
  if (!workShown) { workShown = true; map.invalidateSize(); map.fitBounds(NG); }
  $('#panel').innerHTML = await VIEWS[tab]();
  if (location.hash.slice(1) !== (tab || '')) history.replaceState(null, '', tab ? '#' + tab : location.pathname);
  setTimeout(() => map.invalidateSize(), 0);
}
async function go(t, s) { tab = t; sel = s ?? null; D.mode = null; D.pts = []; D.loc = null; tmp.clearLayers(); $('#map').classList.remove('drawing'); await render(); $('#panel').scrollTop = 0; }
let tT; function toast(m) { const t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(tT); tT = setTimeout(() => t.classList.remove('on'), 4200); }
/* Every conflict point in view as a CSV file: road, fibre, point, km, lat, lon */
function gpsCsv() {
  const q = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
  const rows = [['Road contract', 'Road', 'State', 'Fibre owner', 'Fibre route', 'Risk', 'Point', 'Km along road', 'Latitude', 'Longitude']];
  for (const r of S.roads.filter(r => F.rst === 'all' || r.state === F.rst)) for (const h of C[r.id].hits) {
    if (!h.xs.length && !h.inB) continue;
    for (const g of gpsRows(h)) { const [la, lo] = g.gps.split(', '); rows.push([r.id, r.name, r.state, opName(h.op), h.rname, h.risk, g.what, g.km, la, lo]); }
  }
  if (rows.length < 2) return toast('No crossings or buffer stretches to export');
  const url = URL.createObjectURL(new Blob([rows.map(x => x.map(q).join(',')).join('\r\n')], { type: 'text/csv' }));
  const el = document.createElement('a'); el.href = url; el.download = `conflict-gps-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(el); el.click(); el.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
}
function copy(txt) { navigator.clipboard?.writeText(txt).then(() => toast('Copied')).catch(() => toast('Copy was blocked. Select the text instead.')); }
async function act(fn) { if (busy) return; busy = true; try { await fn(); } catch (e) { toast(e.message); } finally { busy = false; } }

/* ---------- events ---------- */
map.on('click', e => {
  const ll = [+e.latlng.lat.toFixed(6), +e.latlng.lng.toFixed(6)];
  if (D.mode === 'draw') { D.pts.push(ll); const ta = $('#' + D.field); if (ta) ta.value = D.pts.map(p => p.join(', ')).join('\n'); drawDraft(); }
  else if (D.mode === 'pick') { D.loc = ll; const s = $('#in-site'); if (s) s.value = ''; D.mode = null; $('#map').classList.remove('drawing'); showLoc(); }
});
document.addEventListener('submit', e => {
  e.preventDefault();
  if (e.target.id !== 'login') return;
  act(async () => {
    try { await api('POST', '/api/auth/login', { email: val('li-email'), password: $('#li-pw').value, portal }); }
    catch (err) { $('#li-res').innerHTML = `<p class="err">${esc(err.message)}</p>`; return; }
    await load(); await go(DEF[U.role]);
  });
});
document.addEventListener('click', e => {
  const b = e.target.closest('[data-act]'); if (!b) return;
  const a = b.dataset.act, id = b.dataset.id;
  if (a === 'portal' && PORTAL[id]) {
    portal = id;
    document.querySelectorAll('.ptab').forEach(t => { const on = t.dataset.id === id; t.classList.toggle('on', on); t.setAttribute('aria-selected', on); });
    document.querySelectorAll('.ppane').forEach(p => { p.hidden = p.dataset.portal !== id; });
    $('#li-go').textContent = PORTAL[id].button; $('#li-res').innerHTML = ''; return;
  }
  if (a === 'tosignin') { $('#li-email')?.focus(); $('#login')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }
  else if (a === 'logout') act(async () => { await api('POST', '/api/auth/logout'); U = null; ADM = null; await go(null); });
  else if (a === 'tab') go(id);
  else if (a === 'road') go(TABS.conflicts.r.includes(U.role) ? 'conflicts' : 'roadworks', id);
  else if (a === 'back') go(tab);
  else if (a === 'route') { sel = id; render(); }
  else if (a === 'zoom') { const r = roadById(id); if (r) fit(r.pts); }
  else if (a === 'copy') { const r = roadById(id); if (r) copy(noticeText(r, C[r.id])); }
  else if (a === 'gpscsv') gpsCsv();
  else if (a === 'copyapi') copy($('#panel').querySelectorAll('pre.api')[+id]?.textContent || '');
  else if (a === 'copykey') copy(newKey || '');
  else if (a === 'ack') act(async () => { await api('POST', `/api/alerts/${id}/ack`); await load(); await render(); toast('Acknowledged. The ministry sees this on their side.'); });
  else if (a === 'survey') act(async () => { const d = b.parentElement.querySelector('input[type=date]')?.value; await api('POST', `/api/alerts/${id}/survey`, { date: d }); await load(); await render(); toast(`Joint site survey booked for ${nice(d)}`); });
  else if (a === 'draw') { D.mode = 'draw'; D.field = id; D.pts = parsePts($('#' + id)?.value || ''); drawDraft(); $('#map').classList.add('drawing'); toast('Tap the map to add points along the route, then press Finish drawing.'); if (innerWidth <= 900) scrollTo({ top: 0, behavior: 'smooth' }); }
  else if (a === 'finish') { D.mode = null; $('#map').classList.remove('drawing'); }
  else if (a === 'clear') { D.pts = []; const ta = $('#' + id); if (ta) ta.value = ''; tmp.clearLayers(); }
  else if (a === 'check' || a === 'saveRoad') act(async () => {
    const x = readRoad(); if (x.err) { $('#nr-res').innerHTML = `<p class="err">${esc(x.err)}</p>`; return; }
    D.mode = null; $('#map').classList.remove('drawing');
    if (a === 'check') { const c = await api('POST', '/api/roads/check', { pts: x.road.pts }); showCheck(x.road, c); return; }
    try { const out = await api('POST', '/api/roads', x.road); await load(); await go('conflicts', out.id); toast(out.alerts_created ? `Saved. ${out.alerts_created} fibre owner${out.alerts_created > 1 ? 's' : ''} alerted.` : 'Saved. No fibre owner needs to be alerted.'); }
    catch (err) { $('#nr-res').innerHTML = `<p class="err">${esc(err.message)}</p>`; }
  });
  else if (a === 'saveRoute') act(async () => {
    const pts = parsePts(val('fr-pts')), res = $('#fr-res');
    if (pts.length < 2) { res.innerHTML = '<p class="err">Add at least two GPS points.</p>'; return; }
    try {
      const out = await api('POST', '/api/routes', { op: U.role === 'admin' ? val('fr-op') : U.org, code: val('fr-code'), name: val('fr-name'), type: val('fr-type'), depth: +val('fr-depth') || 0, pts });
      await load(); D.mode = null; D.pts = []; tmp.clearLayers(); sel = out.id; await render();
      $('#fr-res').innerHTML = `<p class="ok-msg">Saved ${esc(out.id)}. ${out.roads_hit ? `It meets ${out.roads_hit} awarded road${out.roads_hit > 1 ? 's' : ''}${out.alerts_created ? `, and ${out.alerts_created} new alert${out.alerts_created > 1 ? 's were' : ' was'} raised` : ''}.` : 'No awarded road comes near it.'}</p>`;
    } catch (err) { res.innerHTML = `<p class="err">${esc(err.message)}</p>`; }
  });
  else if (a === 'pick') { D.mode = 'pick'; $('#map').classList.add('drawing'); showLoc(); toast('Tap the map where the incident happened.'); if (innerWidth <= 900) scrollTo({ top: 0, behavior: 'smooth' }); }
  else if (a === 'saveInc') act(async () => {
    const site = val('in-site'), res = $('#in-res');
    if (!site && !D.loc) { res.innerHTML = '<p class="err">Pick a site, or a point on the map.</p>'; return; }
    const t = val('in-time');
    try {
      const out = await api('POST', '/api/incidents', { site, lat: D.loc?.[0], lon: D.loc?.[1], type: val('in-type'), sev: val('in-sev'), status: val('in-status'), time: t ? new Date(t).toISOString() : undefined, notes: val('in-notes') });
      D.loc = null; await load(); await render(); $('#in-res').innerHTML = `<p class="ok-msg">Logged ${esc(out.id)}. It now counts in the hotspot map.</p>`;
    } catch (err) { res.innerHTML = `<p class="err">${esc(err.message)}</p>`; }
  });
  else if (a === 'saveCut') act(async () => {
    const res = $('#ct-res');
    if (!D.loc) { res.innerHTML = '<p class="err">Pick the cut location on the map first.</p>'; return; }
    const t = val('ct-time');
    try {
      const out = await api('POST', '/api/incidents', { lat: D.loc[0], lon: D.loc[1], route: val('ct-route'), type: val('ct-type'), sev: val('ct-sev'), status: val('ct-status'), time: t ? new Date(t).toISOString() : undefined, notes: val('ct-notes') });
      D.loc = null; await load(); await render();
      const rr = out.related_road;
      $('#ct-res').innerHTML = `<p class="ok-msg">Sent ${esc(out.id)} to the task force.${rr ? ` It is ${esc(rr.distance_m)} m from road works: ${esc(rr.name)} (${esc(rr.status)}), contractor ${esc(rr.contractor)}, ${esc(rr.phone)}.` : ' No road works within 1 km.'}</p>`;
    } catch (err) { res.innerHTML = `<p class="err">${esc(err.message)}</p>`; }
  });
  else if (a === 'resolve') act(async () => { await api('PATCH', `/api/incidents/${encodeURIComponent(id)}`, { status: 'Resolved' }); await load(); await render(); toast(`${id} marked resolved`); });
  else if (a === 'addUser') act(async () => { try { await api('POST', '/api/admin/users', { name: val('pu-name'), email: val('pu-email'), org: val('pu-org'), password: $('#pu-pw').value }); await load(); await render(); toast('Person added. Give them their first password by a safe route.'); } catch (err) { $('#pu-res').innerHTML = `<p class="err">${esc(err.message)}</p>`; } });
  else if (a === 'uactive') act(async () => { await api('POST', `/api/admin/users/${id}/active`, { active: b.dataset.on === '1' }); await load(); await render(); });
  else if (a === 'addKey') act(async () => { const out = await api('POST', '/api/admin/keys', { org: val('pk-org'), label: val('pk-label') }); newKey = out.key; await load(); await render(); });
  else if (a === 'revoke') act(async () => { await api('POST', `/api/admin/keys/${id}/revoke`); await load(); await render(); toast('Key revoked'); });
  else if (a === 'hook') act(async () => { try { const out = await api('POST', `/api/admin/orgs/${encodeURIComponent(val('wh-org'))}/webhook`, { url: val('wh-url') }); await load(); await render(); $('#wh-res').innerHTML = out.secret ? `<p class="keybox">Signing secret: ${esc(out.secret)}</p><p class="fine">Give this to the operator so they can check the X-Row-Signature header. It is shown only once.</p>` : '<p class="ok-msg">Webhook removed.</p>'; } catch (err) { $('#wh-res').innerHTML = `<p class="err">${esc(err.message)}</p>`; } });
  else if (a === 'addOrg') act(async () => { try { await api('POST', '/api/admin/orgs', { id: val('po-id'), kind: val('po-kind'), name: val('po-name'), state: val('po-state'), code_prefix: val('po-prefix'), desk: val('po-desk'), phone: val('po-phone'), noc: val('po-noc'), email: val('po-email'), color: val('po-color') }); await load(); await render(); toast('Organisation added'); } catch (err) { $('#po-res').innerHTML = `<p class="err">${esc(err.message)}</p>`; } });
});
document.addEventListener('change', e => {
  const t = e.target;
  if (t.id === 'buf') act(async () => { const out = await api('PUT', '/api/settings', { buffer_m: +t.value }); await load(); await render(); if (out.alerts_created) toast(`${out.alerts_created} new alerts raised at the wider buffer`); });
  else if (t.id === 'zoomstate') zoomState(t.value);
  else if (t.id === 'f-wmine') { F.wmine = t.checked ? '1' : '0'; render(); }
  else if (t.id === 'f-dots') { F.dots = t.checked ? '1' : '0'; render(); }
  else if (t.id && t.id.startsWith('f-')) { F[t.id.slice(2)] = t.value; render(); }
  else if (t.id === 'in-site') { const s = S.sites.find(x => x.code === t.value); D.loc = s ? [s.lat, s.lon] : null; showLoc(); if (s) map.setView(D.loc, 13); }
  else if (t.id === 'fr-file') importFile(t, 'form').catch(err => toast(err.message));
  else if (t.id === 'imp-file') act(() => importFile(t, 'sync'));
});
document.addEventListener('input', e => {
  const t = e.target;
  if (t.id === 'buf') $('#bufv').textContent = t.value + ' m';
  else if (t.id === 'nr-pts' || t.id === 'fr-pts') { D.pts = parsePts(t.value); drawDraft(); }
});
addEventListener('resize', () => { renderTop(); map.invalidateSize(); });

(async () => {
  try { await load(); } catch (e) { toast(e.message); }
  const h = location.hash.slice(1);
  await go(U ? (TABS[h]?.r.includes(U.role) ? h : DEF[U.role]) : null);
})();
}
