// Can a dishonest prover get anything past the verifier? PART=0..3 runs a quarter of the list.
import { chain, prover, ok, done, ethers } from './chain.mjs'; import * as T from '../lib/trace.js'; import { randField, P, inv } from '../lib/field.js'; import { hash } from '../lib/poseidon.js';
const part = process.env.PART ? +process.env.PART : -1; let turn = 0; const mine = () => part < 0 || turn++ % 4 === part;
const c = await chain(8600 + Math.max(0, part)); const v = await c.deploy('StarkVerifier'), pr = await prover(); const hb = ethers.randomBytes(32);
const mk = (amount, x = {}) => ({ sk: randField(), rho: randField(), amount, path: Array.from({ length: 25 }, randField), bits: Array.from({ length: 25 }, () => (Math.random() < 0.5 ? 1 : 0)), ...x });
const share = (a, b) => { a.bits = Array(25).fill(0); b.bits = Array(25).fill(0); const cm = (n, as) => n.cm ?? T.commit(T.inner(T.noteKey(n.sk), n.rho), as, n.amount); return (as) => { b.bits[0] = 1; a.path[0] = cm(b, as); b.path[0] = cm(a, as); for (let i = 1; i < 25; i++) b.path[i] = a.path[i]; }; };
const world = (as = 7, a0 = 500n, a1 = 1000n, o0 = 300n, o1 = 1100n, out = 100n) => { const a = mk(a0), b = mk(a1); share(a, b)(as); return { asset: as, ins: [a, b], outs: [{ inner: 5n, amount: o0 }, { inner: 6n, amount: o1 }], out }; };
const pubsOf = (w, t, root = t.roots[1]) => [root, ...t.nfs, ...t.cms, w.out ? BigInt(w.asset) : 0n, w.out];
const check = (h, pubs, p) => v.verify(h, pubs, p);
const refused = async (name, cols, pubs) => { // the honest prover must stop, and a forced proof must fail on chain
  let stopped = false; try { pr(cols, pubs, hb); } catch { stopped = true; } ok(stopped, 'rule broken: ' + name); ok(!(await check(hb, pubs, pr(cols, pubs, hb, true))), 'chain refuses: ' + name);
};
try {
  if (mine()) { const w = world(), t = T.buildTrace(w); ok(t.roots[0] === t.roots[1], 'two notes, one root'); const pubs = pubsOf(w, t), p = pr(t.cols, pubs, hb); ok(await check(hb, pubs, p), 'honest: two notes');
    for (let i = 0; i < 7; i++) { const q = [...pubs]; q[i] = (q[i] + 1n) % P; ok(!(await check(hb, q, p)), 'public value ' + i + ' is bound'); }
    ok(!(await check(ethers.randomBytes(32), pubs, p)), 'digest is bound');
    const spots = [0, 40, 64, 72, 80, 86, 120, 160, 182, 185, 186, 187, 196, 197, 203, 214, 225, 232, 240, 247, 252, 258, 187 + 74 * 35 + 73, 187 + 74 * 17 + 3];
    for (const s of spots) { const q = p.slice(); q[32 * s + 31] ^= 1; ok(!(await check(hb, pubs, q)), 'flipped bit in word ' + s); }
    ok(!(await check(hb, pubs, p.slice(0, -32))), 'short proof'); ok(!(await check(hb, pubs, new Uint8Array(p.length))), 'all-zero proof'); }
  if (mine()) { const w = world(7, 0n, 1000n, 0n, 1000n, 0n); w.ins[0] = mk(0n); const t = T.buildTrace(w), pubs = pubsOf(w, t); ok(await check(hb, pubs, pr(t.cols, pubs, hb)), 'honest: one note, fully private');
    const m = (1n << 128n) - 1n, w2 = world(4294967295, 0n, m, 0n, m, 0n), t2 = T.buildTrace(w2), p2 = pubsOf(w2, t2); ok(await check(hb, p2, pr(t2.cols, p2, hb)), 'honest: largest amount and asset id'); }
  if (mine()) { const w = world(7, 500n, 1000n, 300n, 1101n, 100n), t = T.buildTrace(w); await refused('one unit from nowhere', t.cols, pubsOf(w, t)); }
  if (mine()) { const w = world(7, 0n, 1000n, 1000n, 0n, 100n); w.outs[1].amount = P - 100n; const t = T.buildTrace(w); await refused('negative change', t.cols, pubsOf(w, t)); }
  if (mine()) { const w = world(), t = T.buildTrace(w), f = mk(500n); w.ins[0] = f; const t2 = T.buildTrace(w); await refused('first note not in the tree', t2.cols, pubsOf(w, t2)); }
  if (mine()) { const w = world(7, 0n, 1000n, 0n, 900n, 100n); w.ins[0] = mk(0n); const t = T.buildTrace(w); await refused('second note not in the tree', t.cols, pubsOf(w, t, randField())); }
  if (mine()) { // open a note of 1 unit of asset 7 as if it held 2^100, by picking a field "asset id" that packs to the same number
    const w = world(7, 0n, 1n, 0n, 1n << 100n, 0n); w.ins[0] = mk(0n); const packed = T.pack(7, 1n); const fake = ((packed - (1n << 100n) + P) * inv(1n << 128n)) % P; w.asset = fake; w.ins[1].amount = 1n << 100n; w.ins[1].pack = packed; w.ins[0].pack = 0n; w.outs.forEach((o) => { o.pack = (fake * (1n << 128n) + o.amount) % P; }); w.ins[0].pack = (fake * (1n << 128n)) % P;
    const t = T.buildTrace(w); await refused('asset id chosen to inflate an amount', t.cols, pubsOf({ ...w, out: 0n }, t)); }
  if (mine()) { const w = world(), t = T.buildTrace(w), pubs = pubsOf(w, t); pubs[5] = 8n; await refused('withdraw as another asset', t.cols, pubs); }
  if (mine()) { const w = world(), t = T.buildTrace(w), pubs = pubsOf(w, t); pubs[1] = randField(); await refused('made-up nullifier', t.cols, pubs); }
  if (mine()) { // spend with a different key for the nullifier than the one that owns the note
    const w = world(), t = T.buildTrace(w), k = randField(); const other = { ...w, ins: [w.ins[0], { ...w.ins[1], sk: k }] }, t2 = T.buildTrace(other); const cols = t.cols.map((x) => x.slice()); for (let c1 = 0; c1 < 9; c1++) if (c1 < 3 || c1 > 6) for (let r = 1024; r < 1056; r++) cols[c1][r] = t2.cols[c1][r];
    const cm = t.cols[2][1024] && t.cols[1][1024]; const s = [4n, cm, k]; cols[0][1024] = s[0]; cols[1][1024] = s[1]; cols[2][1024] = s[2]; const pubs = pubsOf(w, t); pubs[2] = hash(4n, cm, k); await refused('second nullifier for the same note', cols, pubs); }
  if (mine()) { const w = world(), t = T.buildTrace(w), pubs = pubsOf(w, t); t.cols[0][500] = (t.cols[0][500] + 1n) % P; await refused('one wrong hash step', t.cols, pubs); }
  if (mine()) { const w = world(), t = T.buildTrace(w), pubs = pubsOf(w, t); for (let r = 1000; r <= 1984; r++) t.cols[5][r] = (t.cols[5][r] + 50n) % P; pubs[6] += 50n; await refused('balance bumped half way', t.cols, pubs); }
  if (mine()) { const w = world(), t = T.buildTrace(w), pubs = pubsOf(w, t); pubs[3] = randField(); await refused('output note swapped', t.cols, pubs); }
  if (mine()) { const w = world(), t = T.buildTrace(w); const n = w.ins[1]; n.path = [...n.path]; n.path[12] = randField(); const t2 = T.buildTrace(w); await refused('wrong Merkle path', t2.cols, pubsOf(w, t2, t.roots[0])); }
  if (mine()) { // zero-knowledge smoke test: same witness, two proofs, nothing in common after the fixed part
    const w = world(), t = T.buildTrace(w), pubs = pubsOf(w, t); const a = pr(t.cols, pubs, hb), t2 = T.buildTrace(w), b = pr(t2.cols, pubs, hb); let same = 0; for (let i = 0; i < a.length; i += 32) if (ethers.hexlify(a.slice(i, i + 32)) === ethers.hexlify(b.slice(i, i + 32))) same++; ok(same === 0, 'proofs of one spend share no words (' + same + ')'); }
} finally { c.stop(); }
done('proofs' + (part < 0 ? '' : ' ' + (part + 1) + '/4'));
