// Poseidon over BN254 Fr, width 3, x^5, 8 full + 57 partial rounds: the circomlib parameters, regenerated from the
// Grain LFSR in the Poseidon paper. Slot 0 of the state carries a domain tag (tag 0 = plain circomlib poseidon([a, b])).
import { P, inv, mod } from './field.js';
export const RF = 8, RP = 57, T = 3;
function grain() {
  const bits = []; const put = (v, n) => { for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1); };
  put(1, 2); put(0, 4); put(254, 12); put(T, 12); put(RF, 10); put(RP, 10); for (let i = 0; i < 30; i++) bits.push(1);
  const next = () => { const b = bits[62] ^ bits[51] ^ bits[38] ^ bits[23] ^ bits[13] ^ bits[0]; bits.shift(); bits.push(b); return b; };
  for (let i = 0; i < 160; i++) next();
  const bit = () => { for (;;) { if (next()) return next(); next(); } };
  return () => { let v = 0n; for (let i = 0; i < 254; i++) v = (v << 1n) | BigInt(bit()); return v; };
}
const draw = grain();
export const RC = Array.from({ length: (RF + RP) * T }, () => { let v; do v = draw(); while (v >= P); return v; });
const xy = Array.from({ length: 2 * T }, () => draw() % P);
export const M = [0, 1, 2].map((i) => [0, 1, 2].map((j) => inv(mod(xy[i] + xy[T + j]))));
export const p5 = (x) => { const q = (x * x) % P; return (((q * q) % P) * x) % P; };
export const mix = (a, b, c) => [(M[0][0] * a + M[0][1] * b + M[0][2] * c) % P, (M[1][0] * a + M[1][1] * b + M[1][2] * c) % P, (M[2][0] * a + M[2][1] * b + M[2][2] * c) % P];
export function permute(a, b, c) {
  for (let r = 0; r < RF + RP; r++) {
    a = p5(a + RC[3 * r]); b += RC[3 * r + 1]; c += RC[3 * r + 2];
    if (r < RF / 2 || r >= RF / 2 + RP) { b = p5(b); c = p5(c); }
    [a, b, c] = mix(a, b, c);
  }
  return [a, b, c];
}
export const hash = (tag, a, b) => permute(tag, a, b)[0];
