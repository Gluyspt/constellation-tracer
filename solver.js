// Finds which part of the sky a photo shows. Runs as a web worker; also loads in Node for tests.
const MAXT = 1.15;
function detect(px, W, H) {
  // brightness = strongest channel; background = median of 16px blocks, interpolated
  const g = new Float32Array(W * H);
  for (let i = 0, j = 0; i < g.length; i++, j += 4) g[i] = Math.max(px[j], px[j + 1], px[j + 2]);
  const B = 16, bw = Math.ceil(W / B), bh = Math.ceil(H / B), med = new Float32Array(bw * bh), dev = new Float32Array(bw * bh);
  for (let by = 0; by < bh; by++) for (let bx = 0; bx < bw; bx++) {
    const v = [];
    for (let y = by * B; y < Math.min(H, by * B + B); y++) for (let x = bx * B; x < Math.min(W, bx * B + B); x++) v.push(g[y * W + x]);
    v.sort((a, b) => a - b); const m = v[v.length >> 1]; med[by * bw + bx] = m;
    dev[by * bw + bx] = Math.max(m - v[v.length * .16 | 0], 0);
  }
  const at = (a, x, y) => a[Math.min(bh - 1, Math.max(0, y)) * bw + Math.min(bw - 1, Math.max(0, x))];
  const d = new Float32Array(W * H), mask = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) {
    const fy = (y + .5) / B - .5, y0 = Math.floor(fy), ty = fy - y0;
    for (let x = 0; x < W; x++) {
      const fx = (x + .5) / B - .5, x0 = Math.floor(fx), tx = fx - x0;
      const m = (at(med, x0, y0) * (1 - tx) + at(med, x0 + 1, y0) * tx) * (1 - ty) + (at(med, x0, y0 + 1) * (1 - tx) + at(med, x0 + 1, y0 + 1) * tx) * ty;
      const i = y * W + x, e = g[i] - m; d[i] = e > 0 ? e : 0;
      if (e > Math.max(18, 7 * dev[(y / B | 0) * bw + (x / B | 0)])) mask[i] = 1;
    }
  }
  // join pixels up to 4px apart, so a shaky streak stays one star
  const seen = new Uint8Array(W * H), out = [], q = [];
  for (let s = 0; s < mask.length; s++) {
    if (!mask[s] || seen[s]) continue;
    q.length = 0; q.push(s); seen[s] = 1; let sx = 0, sy = 0, f = 0, x0 = W, x1 = 0, y0 = H, y1 = 0;
    for (let k = 0; k < q.length; k++) {
      const x = q[k] % W, y = q[k] / W | 0, v = d[q[k]]; f += v; sx += v * x; sy += v * y;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let yy = Math.max(0, y - 4); yy <= Math.min(H - 1, y + 4); yy++) for (let xx = Math.max(0, x - 4); xx <= Math.min(W - 1, x + 4); xx++) {
        const n = yy * W + xx; if (mask[n] && !seen[n]) { seen[n] = 1; q.push(n); }
      }
    }
    if (Math.max(x1 - x0, y1 - y0) < 45) out.push({ x: sx / f, y: sy / f, f });
  }
  return out.sort((a, b) => b.f - a.f).slice(0, 400);
}
const vec = (ra, de) => { ra *= Math.PI / 180; de *= Math.PI / 180; return [Math.cos(de) * Math.cos(ra), Math.cos(de) * Math.sin(ra), Math.sin(de)]; };
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = a => { const n = Math.hypot(...a); return a.map(v => v / n); };
const mul = (A, B) => A.map(r => [0, 1, 2].map(j => r[0] * B[0][j] + r[1] * B[1][j] + r[2] * B[2][j]));
function rot(p) { // rotation vector (first three values) to matrix
  const w = p.slice(0, 3);
  const t = Math.hypot(...w); if (t < 1e-12) return [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
  const [x, y, z] = w.map(v => v / t), c = Math.cos(t), s = Math.sin(t), C = 1 - c;
  return [[c + x * x * C, x * y * C - z * s, x * z * C + y * s], [y * x * C + z * s, c + y * y * C, y * z * C - x * s], [z * x * C - y * s, z * y * C + x * s, c + z * z * C]];
}
// camera: {R, f, k1, k2, cx, cy}; returns [x, y] in pixels, or null if far outside the view
function project(c, v) {
  const z = dot(c.R[2], v); if (z < Math.cos(MAXT)) return null;
  const x = dot(c.R[0], v), y = dot(c.R[1], v), r = Math.hypot(x, y) + 1e-12, t = Math.atan2(r, z), t3 = t * t * t;
  const s = c.f * (r / z + c.k1 * t3 + c.k2 * t3 * t * t) / r; return [c.cx + s * x, c.cy + s * y];
}
// how surprising is h hits out of n at chance p (natural-log units)
function surprise(h, n, p) { const q = h / n; if (!n || q <= p) return 0; return n * (q * Math.log(q / p) + (q < 1 ? (1 - q) * Math.log((1 - q) / (1 - p)) : 0)); }
function nearest(pts, x, y, lim) { let b = -1, m = lim * lim; for (let i = 0; i < pts.length; i++) { const dx = pts[i].x - x, dy = pts[i].y - y, e = dx * dx + dy * dy; if (e < m) { m = e; b = i; } } return b; }
function match(c, stars, pts, W, H, lim, tol) {
  let n = 0; const used = new Map();
  for (const s of stars) {
    if (s.mag > lim) break; const p = project(c, s.v); if (!p || p[0] < 0 || p[1] < 0 || p[0] > W || p[1] > H) continue; n++;
    const j = nearest(pts, p[0], p[1], tol); if (j < 0) continue;
    const e = Math.hypot(pts[j].x - p[0], pts[j].y - p[1]), o = used.get(j); if (!o || e < o.e) used.set(j, { s, e });
  }
  const pr = Math.min(.9, pts.length * Math.PI * tol * tol / (W * H));
  return { n, used, score: surprise(used.size, n, pr) };
}
function refine(c, pairs, f0, W, H) { // damped least squares on orientation, focal length, distortion, centre
  const base = [0, 0, 0, 0, 0, 0, 0, 0], sig = [9, 9, 9, .06, .08, .15, 10, 10];
  const make = p => ({ R: mul(rot(p), c.R), f: c.f * (1 + p[3]), k1: c.k1 + p[4], k2: c.k2 + p[5], cx: c.cx + p[6], cy: c.cy + p[7] });
  const prior = m => [0, 0, 0, Math.log(m.f / f0) / .06, m.k1 / .3, m.k2 / .5, (m.cx - W / 2) / 12, (m.cy - H / 2) / 12];
  const res = p => { const m = make(p), r = []; for (const [v, x, y] of pairs) { const q = project(m, v) || [x + 99, y + 99]; r.push(q[0] - x, q[1] - y); } return r.concat(prior(m)); };
  let p = base.slice(), r = res(p); const cost = r => r.reduce((a, v) => a + 9 * 2 * (Math.sqrt(1 + v * v / 9) - 1), 0); let C = cost(r), lam = 1e-3;
  for (let it = 0; it < 15; it++) {
    const J = p.map((_, i) => { const h = i < 3 ? 1e-5 : i < 6 ? 1e-4 : .01, q = p.slice(); q[i] += h; const s = res(q); return s.map((v, k) => (v - r[k]) / h); });
    const w = r.map(v => 1 / Math.sqrt(1 + v * v / 9)), A = J.map(a => J.map(b => a.reduce((s, v, k) => s + w[k] * v * b[k], 0))), g = J.map(a => -a.reduce((s, v, k) => s + w[k] * v * r[k], 0));
    let ok = false;
    for (let t = 0; t < 6; t++) {
      const M = A.map((a, i) => [...a.map((v, j) => i === j ? v * (1 + lam) + 1e-12 : v), g[i]]);
      for (let i = 0; i < 8; i++) { let b = i; for (let k = i + 1; k < 8; k++) if (Math.abs(M[k][i]) > Math.abs(M[b][i])) b = k;[M[i], M[b]] = [M[b], M[i]]; for (let k = 0; k < 8; k++) if (k !== i) { const u = M[k][i] / M[i][i]; for (let j = i; j < 9; j++) M[k][j] -= u * M[i][j]; } }
      const q = p.map((v, i) => v + M[i][8] / M[i][i]), s = res(q), D = cost(s);
      if (D < C) { ok = C - D > 1e-4 * C; p = q; r = s; C = D; lam /= 5; break; } lam *= 8;
    }
    if (!ok) break;
  }
  return make(p);
}
function polish(c, stars, pts, W, H) {
  const f0 = c.f; let m;
  for (const tol of [26, 22, 18, 14, 11, 9, 7, 6, 5, 5]) {
    m = null; for (const lim of [2.9, 3.6, 4.2, 5]) { const t = match(c, stars, pts, W, H, lim, tol); if (!m || t.score > m.score) m = t; }
    if (m.used.size < 5) return null;
    const use = new Map([...m.used].map(([j, u]) => [j, u.s]));
    // bright stars may sit further off near the corners, where the lens bends most
    for (const [j, u] of match(c, stars, pts.slice(0, 25), W, H, 2.5, Math.max(tol, 24)).used) if (!use.has(j)) use.set(j, u.s);
    c = refine(c, [...use].map(([j, s]) => [s.v, pts[j].x, pts[j].y]), f0, W, H);
  }
  m = null; for (const lim of [2.9, 3.6, 4.2, 5]) { const t = match(c, stars, pts, W, H, lim, 5); if (!m || t.score > m.score) m = t; }
  const er = [...m.used.values()].map(u => u.e).sort((a, b) => a - b);
  return { cam: c, score: m.score, hits: m.used.size, err: er[er.length >> 1] };
}
function solve(stars, pts, W, H, hint, tell) {
  stars = stars.slice().sort((a, b) => a.mag - b.mag);
  const L = Math.max(W, H), br = stars.filter(s => s.mag < 2.9), mid = stars.filter(s => s.mag < 3.6), pairs = [];
  for (let i = 0; i < br.length; i++) for (let j = i + 1; j < br.length; j++) { const a = Math.acos(dot(br[i].v, br[j].v)); if (a < 1.9 && a > .1) pairs.push([a, br[i].v, br[j].v]); }
  pairs.sort((a, b) => a[0] - b[0]);
  const low = a => { let l = 0, h = pairs.length; while (l < h) { const m = l + h >> 1; pairs[m][0] < a ? l = m + 1 : h = m; } return l; };
  // lens guesses as focal length / long side: the photo's own data, then common phone lenses, then a sweep
  const grid = []; for (let f = .36; f < 3; f *= 1.055) grid.push(f);
  grid.sort((a, b) => Math.abs(Math.log(a / .7)) - Math.abs(Math.log(b / .7)));
  const fs = [...(hint ? [hint, hint * 1.04, hint / 1.04] : []), .695, .36, ...grid];
  const top = pts.slice(0, 90), cs = 4, gw = Math.ceil(W / cs), gh = Math.ceil(H / cs), near = new Uint8Array(gw * gh), R = 5; let area = 0;
  for (const p of top) for (let y = -R; y <= R; y++) for (let x = -R; x <= R; x++) { const X = (p.x / cs | 0) + x, Y = (p.y / cs | 0) + y; if (x * x + y * y <= R * R + 2 && X >= 0 && Y >= 0 && X < gw && Y < gh && !near[Y * gw + X]) { near[Y * gw + X] = 1; area++; } }
  const pr = area / (gw * gh), m = Math.min(14, pts.length); let best = null;
  const order = []; for (let i = 0; i < m; i++) for (let j = i + 1; j < m; j++) order.push([i, j]); order.sort((a, b) => a[0] + a[1] - b[0] - b[1]);
  for (let n = 0; n < fs.length; n++) {
    const f = fs[n] * L; tell && tell(n / fs.length);
    const ray = pts.slice(0, m).map(p => unit([p.x - W / 2, p.y - H / 2, f])), cand = [];
    for (const [i, j] of order) {
      const th = Math.acos(dot(ray[i], ray[j])); if (th < .12) continue; const tol = .008 + .012 * th;
      const e3 = unit(cross(ray[i], ray[j])), e1 = unit(ray[i].map((v, k) => v + ray[j][k])), e2 = cross(e3, e1);
      for (let k = low(th - tol); k < pairs.length && pairs[k][0] < th + tol; k++) for (let o = 0; o < 2; o++) {
        const a = pairs[k][1 + o], b = pairs[k][2 - o], s3 = unit(cross(a, b)), s1 = unit([a[0] + b[0], a[1] + b[1], a[2] + b[2]]), s2 = cross(s3, s1);
        const Rm = [0, 1, 2].map(r => [0, 1, 2].map(c => e1[r] * s1[c] + e2[r] * s2[c] + e3[r] * s3[c])), [r0, r1, r2] = Rm;
        let N = 0, h = 0;
        for (let q = 0; q < mid.length; q++) {
          const v = mid[q].v, z = r2[0] * v[0] + r2[1] * v[1] + r2[2] * v[2]; if (z < .3) continue;
          const x = W / 2 + f * (r0[0] * v[0] + r0[1] * v[1] + r0[2] * v[2]) / z, y = H / 2 + f * (r1[0] * v[0] + r1[1] * v[1] + r1[2] * v[2]) / z;
          if (x < 0 || y < 0 || x >= W || y >= H) continue; N++; h += near[(y / cs | 0) * gw + (x / cs | 0)];
          if (N === 8 && h < 3) break;
        }
        if (h < 4) continue; const s = surprise(h, N, pr); if (s > 7) cand.push([s, Rm]);
      }
    }
    cand.sort((a, b) => b[0] - a[0]);
    for (const [, Rm] of cand.slice(0, 12)) {
      const r = polish({ R: Rm, f, k1: 0, k2: 0, cx: W / 2, cy: H / 2 }, stars, pts.slice(0, 200), W, H);
      if (r && (!best || r.score > best.score)) best = r;
    }
    if (best && best.score > 45 && best.hits >= 10) return best;
  }
  return best && best.hits >= 7 && best.score > 28 ? best : null;
}
if (typeof module !== 'undefined') module.exports = { detect, solve, vec, project, nearest };
else if (typeof document === 'undefined') onmessage = e => {
  const { px, W, H, stars, hint } = e.data, pts = detect(px, W, H);
  postMessage({ step: 'found', pts });
  const S = stars.map(s => ({ mag: s[3], v: vec(s[1], s[2]) }));
  const r = pts.length < 6 ? null : solve(S, pts, W, H, hint, p => postMessage({ step: 'search', p }));
  postMessage({ step: 'done', r, pts });
};
