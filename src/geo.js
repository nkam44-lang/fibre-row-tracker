'use strict';
// Conflict engine: compares a road route with fibre routes.
// Points are [lat, lon] in WGS84. Distances use a local equirectangular
// projection centred on each road's own mean latitude, accurate to well
// under 1% over the distances that matter here (metres to a few km).

const KY = 110574;
const proj = lat0 => { const kx = 111320 * Math.cos(lat0 * Math.PI / 180); return ([a, b]) => [b * kx, a * KY]; };
const meanLat = pts => pts.reduce((s, p) => s + p[0], 0) / pts.length;
const RANK = { High: 3, Medium: 2, Watch: 1, Clear: 0 };
const SAMPLE_STEP_M = 20;
const HIGH_PARALLEL_M = 500;

function dSeg(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], L = dx * dx + dy * dy;
  let t = L ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]);
}
function cross(a, b, c, d) {
  const r0 = b[0] - a[0], r1 = b[1] - a[1], s0 = d[0] - c[0], s1 = d[1] - c[1];
  const den = r0 * s1 - r1 * s0;
  if (!den) return null;
  const qx = c[0] - a[0], qy = c[1] - a[1];
  const t = (qx * s1 - qy * s0) / den, u = (qx * r1 - qy * r0) / den;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1 ? t : null;
}
function bbox(xy, pd) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of xy) { if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; }
  return [x0 - pd, y0 - pd, x1 + pd, y1 + pd];
}
const overlap = (a, b) => a[0] <= b[2] && b[0] <= a[2] && a[1] <= b[3] && b[1] <= a[3];
const lerp = (a, b, t) => [+(a[0] + t * (b[0] - a[0])).toFixed(6), +(a[1] + t * (b[1] - a[1])).toFixed(6)];

function lengthM(pts) {
  const P = proj(meanLat(pts));
  let s = 0;
  for (let i = 1; i < pts.length; i++) { const a = P(pts[i - 1]), b = P(pts[i]); s += Math.hypot(b[0] - a[0], b[1] - a[1]); }
  return s;
}

/**
 * @param {{pts:number[][]}} road
 * @param {{code:string,org_id:string,name:string,cable_type?:string,depth_m?:number,pts:number[][]}[]} routes
 * @param {number} B buffer in metres either side of the fibre
 */
function analyze(road, routes, B) {
  const P = proj(meanLat(road.pts));
  const rp = road.pts.map(P), cum = [0];
  for (let i = 1; i < rp.length; i++) cum.push(cum[i - 1] + Math.hypot(rp[i][0] - rp[i - 1][0], rp[i][1] - rp[i - 1][1]));
  const L = cum[cum.length - 1], sm = [];
  for (let i = 0; i < rp.length - 1; i++) {
    const sl = cum[i + 1] - cum[i], n = Math.max(1, Math.ceil(sl / SAMPLE_STEP_M));
    for (let k = 0; k < n; k++) {
      const t = k / n;
      sm.push({ xy: [rp[i][0] + t * (rp[i + 1][0] - rp[i][0]), rp[i][1] + t * (rp[i + 1][1] - rp[i][1])], ll: lerp(road.pts[i], road.pts[i + 1], t), m: cum[i] + t * sl });
    }
  }
  sm.push({ xy: rp[rp.length - 1], ll: road.pts[road.pts.length - 1], m: L });
  const rb = bbox(rp, 2 * B), hits = [];
  for (const f of routes) {
    if (!f.pts || f.pts.length < 2) continue;
    const fp = f.pts.map(P);
    if (!overlap(rb, bbox(fp, 0))) continue;
    const xs = [];
    for (let i = 0; i < rp.length - 1; i++) for (let j = 0; j < fp.length - 1; j++) {
      const t = cross(rp[i], rp[i + 1], fp[j], fp[j + 1]);
      if (t !== null) {
        const m = cum[i] + t * (cum[i + 1] - cum[i]);
        if (!xs.some(x => Math.abs(x.m - m) < 30)) xs.push({ m: Math.round(m), ll: lerp(road.pts[i], road.pts[i + 1], t) });
      }
    }
    let inB = 0, inW = 0, minD = Infinity, first = null, cur = null, curK = null;
    const st = [], sk = [];
    for (let k = 0; k < sm.length; k++) {
      const s = sm[k];
      let d = Infinity;
      for (let j = 0; j < fp.length - 1; j++) { const v = dSeg(s.xy, fp[j], fp[j + 1]); if (v < d) d = v; }
      if (d < minD) minD = d;
      const step = k < sm.length - 1 ? sm[k + 1].m - s.m : 0;
      if (d <= B) { inB += step; if (first === null) first = s.m; if (!cur) { cur = []; st.push(cur); curK = [Math.round(s.m), Math.round(s.m)]; sk.push(curK); } cur.push(s.ll); curK[1] = Math.round(s.m); }
      else { if (cur) { cur.push(s.ll); curK[1] = Math.round(s.m); } cur = null; if (d <= 2 * B) inW += step; }
    }
    if (xs.length && first === null) first = xs[0].m;
    const risk = xs.length || inB >= HIGH_PARALLEL_M ? 'High' : inB > 0 ? 'Medium' : inW > 0 ? 'Watch' : null;
    if (risk) hits.push({
      op: f.org_id, rid: f.code, rname: f.name, type: f.cable_type || '', depth: f.depth_m || 0,
      xs: xs.sort((a, b) => a.m - b.m), inB: Math.round(inB), inW: Math.round(inW), minD: Math.round(minD * 10) / 10,
      first: first === null ? null : Math.round(first), st, sk, risk
    });
  }
  hits.sort((a, b) => RANK[b.risk] - RANK[a.risk] || a.minD - b.minD);
  return { len: Math.round(L), hits, risk: hits.length ? hits[0].risk : 'Clear' };
}

/** Validate and normalise a list of [lat, lon] points. Returns null when unusable. */
function cleanPts(pts) {
  if (!Array.isArray(pts)) return null;
  const out = [];
  for (const p of pts) {
    if (!Array.isArray(p) || p.length < 2) return null;
    const a = Number(p[0]), b = Number(p[1]);
    if (!Number.isFinite(a) || !Number.isFinite(b) || a < -90 || a > 90 || b < -180 || b > 180) return null;
    out.push([+a.toFixed(6), +b.toFixed(6)]);
  }
  return out.length >= 2 && out.length <= 5000 ? out : null;
}

/** GeoJSON LineString / MultiLineString coordinates are [lon, lat]. */
function fromGeoJSON(geom) {
  if (!geom) return [];
  const lines = geom.type === 'LineString' ? [geom.coordinates] : geom.type === 'MultiLineString' ? geom.coordinates : [];
  return lines.map(l => cleanPts((l || []).map(c => [c?.[1], c?.[0]]))).filter(Boolean);
}

/** Shortest distance in metres from a [lat, lon] point to a polyline, and the km along the line where it is closest. */
function pointToLine(pt, pts) {
  const P = proj(pt[0]), p = P(pt), xy = pts.map(P);
  let best = Infinity, at = 0, run = 0;
  for (let i = 0; i < xy.length - 1; i++) {
    const a = xy[i], b = xy[i + 1], dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy, L = Math.sqrt(L2);
    let t = L2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / L2 : 0; t = Math.max(0, Math.min(1, t));
    const d = Math.hypot(a[0] + t * dx - p[0], a[1] + t * dy - p[1]);
    if (d < best) { best = d; at = run + t * L; }
    run += L;
  }
  return { d: best, m: at };
}

module.exports = { analyze, lengthM, cleanPts, fromGeoJSON, pointToLine, RANK };
