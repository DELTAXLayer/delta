// Builds the execution trace a proof is made from: two input notes (28+1 hash blocks each), two padding blocks, two outputs.
import { P, randField } from './field.js';
import { RC, p5, mix, hash } from './poseidon.js';
import { ROWS, BLOCK, USED, DEPTH, TAG } from './params.js';
export const noteKey = (sk) => hash(TAG.KEY, sk, 0n);
export const inner = (key, rho) => hash(TAG.INNER, key, rho);
export const pack = (asset, amount) => (BigInt(asset) << 128n) + BigInt(amount);
export const commit = (inn, asset, amount) => hash(TAG.NOTE, inn, pack(asset, amount));
export const nullifier = (cm, sk) => hash(TAG.NULL, cm, sk);
export const node = (l, r) => hash(TAG.NODE, l, r);

function block(cols, b, tag, l, r) {
  const [c0, c1, c2, , , , , t1, t2] = cols; let s = [tag, l, r]; const at = b * BLOCK;
  const put = (i) => { c0[at + i] = s[0]; c1[at + i] = s[1]; c2[at + i] = s[2]; };
  const full = (k) => { s = mix(p5(s[0] + RC[3 * k]), p5(s[1] + RC[3 * k + 1]), p5(s[2] + RC[3 * k + 2])); };
  for (let i = 0; i < 27; i++) {
    put(i);
    if (i < 4) full(i); else if (i >= 23) full(i + 38);
    else {
      const k = 12 + 9 * (i - 4);
      let v = mix(p5(s[0] + RC[k]), s[1] + RC[k + 1], s[2] + RC[k + 2]);
      const a = (v[0] + RC[k + 3]) % P; t1[at + i] = a; v = mix(p5(a), v[1] + RC[k + 4], v[2] + RC[k + 5]);
      const d = (v[0] + RC[k + 6]) % P; t2[at + i] = d; s = mix(p5(d), v[1] + RC[k + 7], v[2] + RC[k + 8]);
    }
  }
  for (let i = 27; i < 32; i++) put(i);
  return s[0];
}
/**
 * w: { asset, ins: [{ sk, rho, amount, path: [25 siblings], bits: [25 sides, 1 = we are the right child] } x2], outs: [{ inner, amount } x2], out }
 * ins[0] may be a dummy (amount 0); ins[1] may be a dummy only if both are.
 */
export function buildTrace(w) {
  const cols = Array.from({ length: 9 }, () => Array.from({ length: ROWS }, () => 0n)); const [, , , K, R, S, A, t1, t2] = cols;
  for (let i = 0; i < ROWS; i++) { t1[i] = randField(); t2[i] = randField(); }
  const nfs = [], roots = [];
  w.ins.forEach((n, i) => {
    let b = 29 * i; const key = block(cols, b, TAG.KEY, n.sk, 0n); const inn = block(cols, b + 1, TAG.INNER, key, n.rho);
    const cm = block(cols, b + 2, TAG.NOTE, inn, n.pack ?? pack(w.asset, n.amount)); nfs.push(block(cols, b + 3, TAG.NULL, cm, n.sk));
    let cur = cm; for (let d = 0; d < DEPTH; d++) cur = n.bits[d] ? block(cols, b + 4 + d, TAG.NODE, n.path[d], cur) : block(cols, b + 4 + d, TAG.NODE, cur, n.path[d]);
    roots.push(cur);
    for (let r = b * BLOCK; r < (b + 3) * BLOCK + 1; r++) K[r] = n.sk;
    for (let r = (b + 3) * BLOCK + 1; r < (i ? USED + 1 : 928); r++) K[r] = cm;
  });
  const pads = [randField(), randField(), randField(), randField()];
  const cms = [block(cols, 58, TAG.NOTE, w.outs[0].inner, w.outs[0].pack ?? pack(w.asset, w.outs[0].amount))];
  block(cols, 59, 0n, pads[0], pads[1]); block(cols, 60, 0n, pads[2], pads[3]);
  cms.push(block(cols, 61, TAG.NOTE, w.outs[1].inner, w.outs[1].pack ?? pack(w.asset, w.outs[1].amount)));
  const run = (from, to, v, digits) => { let x = 0n; for (let r = from, i = 0; r < to; r++, i++) { R[r] = x; x = (4n * x + (i < digits ? (v >> BigInt(2 * (digits - 1 - i))) & 3n : 0n)) % P; } };
  const [a0, a1] = w.ins.map((n) => n.amount), [o0, o1] = w.outs.map((n) => n.amount);
  run(0, 928, a0, 64); run(928, 1088, a1, 64); run(1088, 1792, BigInt(w.asset), 16); run(1792, 1888, o0, 64); run(1888, USED + 1, o1, 64);
  let s = 0n; for (let r = 0; r <= USED; r++) { S[r] = s; A[r] = BigInt(w.asset) % P; if (r === 64) s += a0; if (r === 992) s += a1; if (r === 1856) s -= o0; if (r === 1952) s -= o1; s = ((s % P) + P) % P; }
  for (let r = USED; r < ROWS; r++) for (let c = 0; c < 9; c++) if (r > USED || c < 3 || c > 6) cols[c][r] = randField();
  return { cols, nfs, roots, cms };
}
