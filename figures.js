// Lays one figure drawing on the sky, away from the page so nothing freezes. Runs as a worker; the page can also call it directly if workers are unavailable.
function layFigure({ cam, W, H, D, anchors, iw, ih, px, gain }) {
  const vec = (ra, de) => { ra *= Math.PI / 180; de *= Math.PI / 180; return [Math.cos(de) * Math.cos(ra), Math.cos(de) * Math.sin(ra), Math.sin(de)]; };
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2], cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const inv = m => { const q = [cross(m[1], m[2]), cross(m[2], m[0]), cross(m[0], m[1])], d = dot(m[0], q[0]); return [0, 1, 2].map(i => q.map(r => r[i] / d)); };
  const bend = t => Math.tan(t) + cam.k1 * t ** 3 + cam.k2 * t ** 5, w = Math.ceil(W / D), h = Math.ceil(H / D);
  // three points of the drawing are pinned to real stars; M turns a direction in the sky into a place on the drawing
  const v = anchors.map(q => cam.R.map(r => dot(r, vec(q[2], q[3])))), B = inv([0, 1, 2].map(i => v.map(q => q[i])));
  const M = [0, 1].map(n => [0, 1, 2].map(k => B[0][k] * anchors[0][n] + B[1][k] * anchors[1][n] + B[2][k] * anchors[2][n])); M.push([0, 1, 2].map(k => B[0][k] + B[1][k] + B[2][k]));
  // only work on the part of the photo it lands on
  const back = inv(M); let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9, all = false;
  for (let i = 0; i <= 8; i++) for (const [a, b] of [[iw * i / 8, 0], [iw * i / 8, ih], [0, ih * i / 8], [iw, ih * i / 8]]) { const d = back.map(r => r[0] * a + r[1] * b + r[2]), r = Math.hypot(d[0], d[1]) + 1e-9, t = Math.atan2(r, d[2]); if (t > 1.15) { all = true; continue; } const s = cam.f * bend(t) / r, X = cam.cx + s * d[0], Y = cam.cy + s * d[1]; x0 = Math.min(x0, X); x1 = Math.max(x1, X); y0 = Math.min(y0, Y); y1 = Math.max(y1, Y); }
  if (all) { x0 = y0 = 0; x1 = W; y1 = H; }
  x0 = Math.max(0, Math.floor(x0 / D) - 3); y0 = Math.max(0, Math.floor(y0 / D) - 3); x1 = Math.min(w, Math.ceil(x1 / D) + 3); y1 = Math.min(h, Math.ceil(y1 / D) + 3); if (x1 <= x0 || y1 <= y0) return null;
  const R = Math.ceil(Math.hypot(W, H)) + 2, ang = new Float32Array(R + 1); let t = 0; for (let r = 0; r <= R; r++) { while (t < 1.5 && cam.f * bend(t) < r) t += .0005; ang[r] = t; }
  const nw = x1 - x0, nh = y1 - y0, out = new Uint8ClampedArray(nw * nh), [a0, a1, a2] = M;
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
    const dx = x * D - cam.cx, dy = y * D - cam.cy, r = Math.hypot(dx, dy) + 1e-6, q = r | 0, th = ang[q] + (ang[q + 1] - ang[q]) * (r - q), s = Math.sin(th) / r, X = dx * s, Y = dy * s, Z = Math.cos(th);
    const e = a2[0] * X + a2[1] * Y + a2[2] * Z; if (e <= 0) continue; const u = (a0[0] * X + a0[1] * Y + a0[2] * Z) / e, n = (a1[0] * X + a1[1] * Y + a1[2] * Z) / e; if (u < 0 || n < 0 || u >= iw - 1 || n >= ih - 1) continue;
    const i = u | 0, j = n | 0, fx = u - i, fy = n - j, k = j * iw + i; out[(y - y0) * nw + x - x0] = ((px[k] * (1 - fx) + px[k + 1] * fx) * (1 - fy) + (px[k + iw] * (1 - fx) + px[k + iw + 1] * fx) * fy) * gain;
  }
  return { x: x0, y: y0, w: nw, h: nh, a: out };
}
if (typeof document === 'undefined') onmessage = ({ data }) => { const r = layFigure(data); postMessage({ n: data.n, r }, r ? [r.a.buffer] : []); };
