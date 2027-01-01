// The private wallet: keys from one 32-byte seed, addresses, sealed notes, the note tree, and spend building.
// No network and no storage in here. Every key is a hash or an ML-KEM-768 key; there is no elliptic curve.
import { ml_kem768 as kem } from './mlkem.js';
import { P, randField } from './field.js';
import { concat, word, toBig, hex, unhex, b32 } from './bytes.js';
import { buildTrace, noteKey, inner, commit, nullifier, node } from './trace.js';
import { DEPTH } from './params.js';

const enc = new TextEncoder(), dec = new TextDecoder();
const sha = async (...b) => new Uint8Array(await crypto.subtle.digest('SHA-512', concat(...b)));
const derive = (seed, label, i = 0) => sha(enc.encode('DELTA x layer v1/' + label + '/' + i + '/'), seed); // 64 bytes
export const SEALED = 1088 + 148, MEMO = 80;
const b64 = (b) => btoa(Array.from(b, (x) => String.fromCharCode(x)).join('')).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

export async function openWallet(seed) {
  const sk = toBig(await derive(seed, 'spend')) % P, key = noteKey(sk);
  const { publicKey, secretKey } = kem.keygen(await derive(seed, 'find'));
  const inners = new Map(), rhos = [];
  const w = {
    sk, key, kemPublic: publicKey, kemSecret: secretKey, address: await encodeAddress(key, publicKey), inners,
    /** The i-th single-use receiving hash, for value that arrives in the open (shielding, trades, bridges, fees). */
    async innerAt(i) { while (rhos.length <= i) { const n = rhos.length, rho = toBig(await derive(seed, 'inner', n)) % P; rhos.push(rho); inners.set(inner(key, rho), { rho, i: n }); } return inner(key, rhos[i]); },
    /** Closes the perps position that pays receiving hash i. */
    async closeSecret(i) { return (await derive(seed, 'perps close', i)).slice(0, 32); },
    /** Ends the stake that pays receiving hash i. */
    async stakeSecret(i) { return (await derive(seed, 'stake', i)).slice(0, 32); },
    /** A secret for the i-th bridge transfer, recoverable from the seed. */
    async bridgeSecret(i) { return (await derive(seed, 'bridge', i)).slice(0, 32); },
  };
  return w;
}

// ---- addresses: note key + ML-KEM key + checksum
export async function encodeAddress(key, kemPublic) { const body = concat(word(key), kemPublic); return 'dxl1' + b64(concat(body, (await sha(enc.encode('dxl1'), body)).slice(0, 4))); }
export async function decodeAddress(s) {
  s = String(s).trim(); let b; try { b = s.startsWith('dxl1') ? unb64(s.slice(4)) : null; } catch { b = null; }
  if (!b || b.length !== 32 + 1184 + 4) throw new Error('That is not a DELTA private address');
  const body = b.slice(0, 1216), sum = (await sha(enc.encode('dxl1'), body)).slice(0, 4);
  if (hex(sum) !== hex(b.slice(1216))) throw new Error('That private address has a typo in it');
  const key = toBig(body.slice(0, 32)); if (key >= P) throw new Error('That is not a DELTA private address');
  return { key, kemPublic: body.slice(32) };
}

// ---- sealed notes: ML-KEM-768 ciphertext, then AES-256-GCM of asset | amount | rho | memo
const aes = async (ss, use) => crypto.subtle.importKey('raw', (await sha(enc.encode('DELTA note'), ss)).slice(0, 32), 'AES-GCM', false, [use]);
export async function seal(kemPublic, n) {
  const memo = enc.encode(n.memo || ''); if (memo.length > MEMO) throw new Error('The memo is too long'); const pad = new Uint8Array(MEMO); pad.set(memo);
  const { cipherText, sharedSecret } = kem.encapsulate(kemPublic);
  const body = concat(word(n.asset).slice(28), word(n.amount).slice(16), word(n.rho), pad);
  return concat(cipherText, new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: new Uint8Array(12) }, await aes(sharedSecret, 'encrypt'), body))); // the key is used once
}
export async function unseal(w, sealed) {
  if (sealed.length !== SEALED) return null;
  try {
    const ss = kem.decapsulate(sealed.slice(0, 1088), w.kemSecret);
    const b = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(12) }, await aes(ss, 'decrypt'), sealed.slice(1088)));
    return { asset: toBig(b.slice(0, 4)), amount: toBig(b.slice(4, 20)), rho: toBig(b.slice(20, 52)), memo: dec.decode(b.slice(52)).replace(/\0+$/, '') };
  } catch { return null; }
}
export const GAP = 40;
/** Is this Note event ours? e: { index, note, asset, amount, inner, sealed } with bigints and bytes. */
export async function recognise(w, e) {
  let n = null, memo = '', kind = 'private';
  if (e.inner) {
    kind = 'open'; const mine = w.inners.get(e.inner);
    if (mine) { n = { rho: mine.rho, asset: e.asset, amount: e.amount, slot: mine.i }; await w.innerAt(mine.i + GAP); }
    else if (e.sealed.length) { const o = await unseal(w, e.sealed); if (o && inner(w.key, o.rho) === e.inner) { n = { rho: o.rho, asset: e.asset, amount: e.amount }; memo = o.memo; } }
  } else { const o = await unseal(w, e.sealed); if (o) { n = o; memo = o.memo; } }
  if (!n || commit(inner(w.key, n.rho), n.asset, n.amount) !== e.note) return null; // a sender cannot lie about what they sent
  return { ...n, memo, kind, note: e.note, index: Number(e.index), nullifier: nullifier(e.note, w.sk) };
}

// ---- the tree, kept in full by every wallet so that nobody is asked for one particular path
const Z = [0n]; for (let i = 0; i < DEPTH; i++) Z.push(node(Z[i], Z[i]));
export class Tree {
  constructor() { this.lv = Array.from({ length: DEPTH + 1 }, () => []); this.dirty = Infinity; }
  get size() { return this.lv[0].length; }
  set(i, v) { const l = this.lv[0]; while (l.length <= i) l.push(0n); if (l.length & 1) l.push(0n); l[i] = v; this.dirty = Math.min(this.dirty, i); }
  settle() {
    if (this.dirty === Infinity) return; let from = this.dirty;
    for (let d = 0; d < DEPTH; d++) { const a = this.lv[d], b = this.lv[d + 1]; from >>= 1; const n = Math.ceil(a.length / 2); for (let i = from; i < n; i++) b[i] = node(a[2 * i], a[2 * i + 1] ?? Z[d]); }
    this.dirty = Infinity;
  }
  get root() { this.settle(); return this.lv[DEPTH][0] ?? Z[DEPTH]; }
  path(i) { this.settle(); const path = [], bits = []; for (let d = 0; d < DEPTH; d++) { bits.push(i & 1); path.push(this.lv[d][i ^ 1] ?? Z[d]); i >>= 1; } return { path, bits }; }
}

/** Smallest set of one or two notes covering `need`; null if it would take more than two. */
export function pick(notes, need) {
  const s = [...notes].sort((a, b) => (a.amount < b.amount ? -1 : a.amount > b.amount ? 1 : 0));
  const one = s.find((n) => n.amount >= need); if (one) return [one];
  let best = null; for (let i = 0, j = s.length - 1; i < j;) { const t = s[i].amount + s[j].amount; if (t >= need) { if (!best || t < best[0].amount + best[1].amount) best = [s[i], s[j]]; j--; } else i++; }
  return best;
}
const dummy = () => ({ sk: randField(), rho: randField(), amount: 0n, path: Array.from({ length: DEPTH }, randField), bits: Array(DEPTH).fill(0) });

/**
 * Build a spend. o: { asset, notes (1 or 2 of ours), send?: { to: decoded address, amount, memo }, out?: { amount, to, fee, relayer, data }, deadline }
 * Whatever is left comes back to us as change. Returns everything the prover and the contract need.
 */
export async function buildSpend(w, tree, o) {
  const asset = BigInt(o.asset), have = o.notes.reduce((a, n) => a + n.amount, 0n), sent = o.send?.amount ?? 0n, out = o.out?.amount ?? 0n, change = have - sent - out;
  if (change < 0n || !o.notes.length) throw new Error('Not enough private balance');
  const ins = o.notes.map((n) => ({ sk: w.sk, rho: n.rho, amount: n.amount, ...tree.path(n.index) })); if (ins.length === 1) ins.unshift(dummy());
  let outs = [{ key: o.send ? o.send.to.key : w.key, kem: o.send ? o.send.to.kemPublic : w.kemPublic, amount: sent, memo: o.send?.memo }, { key: w.key, kem: w.kemPublic, amount: change }];
  if (crypto.getRandomValues(new Uint8Array(1))[0] & 1) outs.reverse(); // so position says nothing about which note is change
  for (const n of outs) { n.rho = randField(); n.inner = inner(n.key, n.rho); n.sealed = await seal(n.kem, { asset, amount: n.amount, rho: n.rho, memo: n.memo }); }
  const tr = buildTrace({ asset, ins, outs, out });
  const s = {
    root: tree.root, nullifiers: tr.nfs, notes: tr.cms, asset: out ? asset : 0n, amount: out, to: o.out?.to ?? '0x' + '0'.repeat(40), fee: o.out?.fee ?? 0n,
    relayer: o.out?.relayer ?? '0x' + '0'.repeat(40), deadline: BigInt(o.deadline), data: o.out?.data ?? '0x', sealedNotes: outs.map((n) => '0x' + hex(n.sealed)),
  };
  return { spend: s, cols: tr.cols, pubs: [s.root, ...s.nullifiers, ...s.notes, s.asset, s.amount] };
}
export { b32, unhex, hex };
