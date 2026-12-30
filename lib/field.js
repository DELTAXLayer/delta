// The BN254 scalar field, used here only as a large prime field for hashing and polynomials. No curve is involved.
export const P = 21888242871839275222246405745257275088548364400416034343698204186575808495617n;
export const mod = (a) => { a %= P; return a < 0n ? a + P : a; };
export const mul = (a, b) => (a * b) % P;
export const add = (a, b) => { const c = a + b; return c >= P ? c - P : c; };
export const sub = (a, b) => (a >= b ? a - b : a - b + P);
export function pow(a, e) { let r = 1n; a = mod(a); while (e > 0n) { if (e & 1n) r = (r * a) % P; a = (a * a) % P; e >>= 1n; } return r; }
export const inv = (a) => { // extended Euclid
  a = mod(a); if (a === 0n) throw new Error('inverse of zero');
  let [r0, r1, s0, s1] = [P, a, 0n, 1n];
  while (r1) { const q = r0 / r1; [r0, r1] = [r1, r0 - q * r1]; [s0, s1] = [s1, s0 - q * s1]; }
  return mod(s0);
};
export function batchInv(v) {
  const n = v.length, out = new Array(n); let a = 1n;
  for (let i = 0; i < n; i++) { out[i] = a; a = (a * v[i]) % P; }
  a = inv(a);
  for (let i = n - 1; i >= 0; i--) { out[i] = (out[i] * a) % P; a = (a * v[i]) % P; }
  return out;
}
export const GEN = 5n; // generates the whole multiplicative group
export const root = (logN) => pow(GEN, (P - 1n) >> BigInt(logN));
const tw = new Map();
function twiddles(logN, w) {
  const k = logN + ':' + w; let t = tw.get(k);
  if (!t) { const h = 1 << Math.max(0, logN - 1); t = new Array(h); let x = 1n; for (let i = 0; i < h; i++) { t[i] = x; x = (x * w) % P; } tw.set(k, t); }
  return t;
}
function transform(a, logN, w) { // in place, natural order in and out
  const n = 1 << logN, t = twiddles(logN, w);
  for (let i = 1, j = 0; i < n; i++) { let b = n >> 1; for (; j & b; b >>= 1) j ^= b; j ^= b; if (i < j) { const x = a[i]; a[i] = a[j]; a[j] = x; } }
  for (let len = 2; len <= n; len <<= 1) {
    const h = len >> 1, step = n / len;
    for (let i = 0; i < n; i += len) {
      const u0 = a[i], v0 = a[i + h]; let s = u0 + v0; a[i] = s >= P ? s - P : s; s = u0 - v0; a[i + h] = s < 0n ? s + P : s;
      for (let j = 1, k = step; j < h; j++, k += step) {
        const u = a[i + j], v = (a[i + j + h] * t[k]) % P; const p = u + v, m = u - v;
        a[i + j] = p >= P ? p - P : p; a[i + j + h] = m < 0n ? m + P : m;
      }
    }
  }
  return a;
}
export const ntt = (a, logN) => transform(a, logN, root(logN));
export function intt(a, logN) { transform(a, logN, inv(root(logN))); const s = inv(BigInt(1 << logN)); for (let i = 0; i < a.length; i++) a[i] = (a[i] * s) % P; return a; }
/** Evaluate coefficients on shift * <w_2^logN>. */
export function evalCoset(coef, logN, shift = GEN) {
  const a = new Array(1 << logN).fill(0n); let s = 1n;
  for (let i = 0; i < coef.length; i++) { a[i] = (coef[i] * s) % P; s = (s * shift) % P; }
  return ntt(a, logN);
}
export function interpCoset(ev, logN, shift = GEN) {
  const a = intt(ev.slice(), logN), si = inv(shift); let s = 1n;
  for (let i = 0; i < a.length; i++) { a[i] = (a[i] * s) % P; s = (s * si) % P; }
  return a;
}
export const horner = (c, x) => { let r = 0n; for (let i = c.length - 1; i >= 0; i--) r = (r * x + c[i]) % P; return r; };
export function randField() { const b = crypto.getRandomValues(new Uint8Array(48)); let r = 0n; for (const x of b) r = (r << 8n) | BigInt(x); return r % P; }
