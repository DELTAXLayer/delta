// Zero-knowledge STARK prover for DELTA's shielded pool. Rules and layout: docs/PROOFS.md.
#[allow(dead_code)] mod consts; mod field; mod keccak;
use consts::*; use field::*; use keccak::keccak;
type H = [u8; 32];
const N: usize = 1 << LOGN; const D: usize = 1 << LOGD; const LOGE: usize = LOGN + 3; const E: usize = 1 << LOGE; const CAP: usize = 1 << LOGCAP;

struct Rng { seed: H, n: u64 }
impl Rng { fn field(&mut self) -> F { loop { let mut b = [0u8; 40]; b[..32].copy_from_slice(&self.seed); b[32..].copy_from_slice(&self.n.to_be_bytes()); self.n += 1; let mut h = keccak(&b); h[0] &= 0x3f; if h < pbe() { return F::from_be(&h); } } } }
fn pbe() -> H { let mut o = [0u8; 32]; for i in 0..8 { o[28 - 4 * i..32 - 4 * i].copy_from_slice(&P[i].to_be_bytes()); } o }

struct Tree { lv: Vec<Vec<H>> } // lv[0] = leaves, last = cap
impl Tree {
    fn new(leaves: Vec<H>) -> Tree { let mut lv = vec![leaves]; while lv.last().unwrap().len() > CAP { let p = lv.last().unwrap(); let nx = p.chunks_exact(2).map(|c| { let mut b = [0u8; 64]; b[..32].copy_from_slice(&c[0]); b[32..].copy_from_slice(&c[1]); keccak(&b) }).collect(); lv.push(nx); } Tree { lv } }
    fn cap(&self) -> Vec<u8> { self.lv.last().unwrap().concat() }
    fn path(&self, mut i: usize, out: &mut Vec<u8>) { for l in &self.lv[..self.lv.len() - 1] { out.extend_from_slice(&l[i ^ 1]); i >>= 1; } }
}
fn leaf(v: &[F]) -> H { let mut b = Vec::with_capacity(32 * v.len()); for x in v { b.extend_from_slice(&x.be()); } keccak(&b) }
fn step(t: &H, d: &[u8]) -> H { let mut b = t.to_vec(); b.extend_from_slice(d); keccak(&b) }

#[no_mangle] pub extern "C" fn alloc(n: usize) -> *mut u8 { let mut v = Vec::<u8>::with_capacity(n); let p = v.as_mut_ptr(); std::mem::forget(v); p }
#[no_mangle] pub extern "C" fn dealloc(p: *mut u8, n: usize) { unsafe { drop(Vec::from_raw_parts(p, 0, n)); } }

/// input: 32 seed | 32 publicHash | 7 publics (root nf0 nf1 cm0 cm1 asset out) | 9 columns of N words.
/// Returns the number of bytes written to `out`, or 0 if the trace breaks a rule (unless force != 0).
#[no_mangle] pub extern "C" fn prove(inp: *const u8, out: *mut u8, force: u32) -> usize {
    let inp = unsafe { std::slice::from_raw_parts(inp, 32 * (9 + 9 * N)) }; let w = |i: usize| F::from_be(&inp[32 * i..32 * i + 32]);
    let mut seed = [0u8; 32]; seed.copy_from_slice(&inp[..32]); let mut rng = Rng { seed, n: 0 };
    let pubs: Vec<F> = (2..9).map(w).collect(); let one = F::new(1);
    let (inn, de, dd) = (Dom::new(LOGN, true), Dom::new(LOGE, false), Dom::new(LOGD, false));
    // --- trace: 9 columns, masked by their random last rows, and one random polynomial that masks FRI
    let mut coef: Vec<Vec<F>> = (0..9).map(|c| { let mut v: Vec<F> = (0..N).map(|r| w(9 + c * N + r)).collect(); intt(&inn, &mut v); v }).collect();
    coef.push((0..N).map(|_| rng.field()).collect());
    let ev: Vec<Vec<F>> = coef.iter().map(|c| coset(&dd, c)).collect();
    let row = |ev: &Vec<Vec<F>>, i: usize| -> Vec<F> { ev.iter().map(|c| c[i]).collect() };
    let tt = Tree::new((0..D).map(|i| leaf(&row(&ev, i))).collect());
    let mut pr: Vec<u8> = tt.cap(); let mut t = step(inp[32..64].try_into().unwrap(), &tt.cap()); let alpha = F::from_be(&t);
    // --- quotient
    let sel = |rows: &[usize]| { let mut v = vec![ZERO; N]; for r in rows { v[*r] = one; } intt(&inn, &mut v); coset(&de, &v) };
    let per = |g: &dyn Fn(usize) -> F| { let mut v: Vec<F> = (0..N).map(|r| g(r % 32)).collect(); intt(&inn, &mut v); coset(&de, &v) };
    let on = |b: bool| if b { one } else { ZERO };
    let full = |r: usize| r < 4 || (23..27).contains(&r); let part = |r: usize| (4..23).contains(&r);
    let (sf, sp, sh, p0) = (per(&|r| on(full(r))), per(&|r| on(part(r))), per(&|r| on((27..31).contains(&r))), per(&|r| on(r == 0)));
    let kk: Vec<Vec<F>> = (0..9).map(|k| per(&|r| if full(r) { if k < 3 { F::raw(RC[3 * (if r < 4 { r } else { r + 38 }) + k]) } else { ZERO } } else if part(r) { F::raw(RC[12 + 9 * (r - 4) + k]) } else { ZERO })).collect();
    let tag = { let mut v = vec![ZERO; N]; for (r, x) in TAGROWS { v[r] = F::new(x as u64); } intt(&inn, &mut v); coset(&de, &v) };
    let (add, take, reset, zero, nfin, kfree, key, m0, chain, merk, rt, pack) = (sel(&S_ADD), sel(&S_TAKE), sel(&S_RESET), sel(&S_ZERO), sel(&S_NFIN), sel(&S_KFREE), sel(&S_KEY), sel(&S_M0), sel(&S_CHAIN), sel(&S_MERKLE), sel(&S_ROOT), sel(&S_PACK));
    let (nf0, nf1, cm0, cm1, first, aend) = (sel(&S_NF0), sel(&S_NF1), sel(&S_CM0), sel(&S_CM1), sel(&S_FIRST), sel(&S_ASSETEND));
    let m: Vec<F> = MDS.iter().map(|x| F::raw(*x)).collect(); let two128 = F::raw([0, 0, 0, 0, 1, 0, 0, 0]);
    let mix = |a: F, b: F, c: F| [m[0].mul(a).add(m[1].mul(b)).add(m[2].mul(c)), m[3].mul(a).add(m[4].mul(b)).add(m[5].mul(c)), m[6].mul(a).add(m[7].mul(b)).add(m[8].mul(c))];
    let g = root(LOGN); let ex = { let mut c = vec![one]; for i in USED..N { let r = g.powu(i as u64); let mut n = vec![ZERO; c.len() + 1]; for (j, v) in c.iter().enumerate() { n[j + 1] = n[j + 1].add(*v); n[j] = n[j].sub(v.mul(r)); } c = n; } coset(&de, &c) };
    let apow: Vec<F> = { let mut v = vec![one]; for i in 1..25 { v.push(v[i - 1].mul(alpha)); } v };
    let (st, we) = (D / E, root(LOGE)); let mut zi: Vec<F> = Vec::with_capacity(E); let mut x = F::new(5);
    for _ in 0..E { zi.push(x.powu(N as u64).sub(one)); x = x.mul(we); } batch_inv(&mut zi);
    let (n2, n3, four) = (F::new(2), F::new(3), F::new(4));
    let mut q: Vec<F> = (0..E).map(|i| {
        let c = |k: usize| ev[k][i * st]; let nx = |k: usize| ev[k][((i + E / N) % E) * st]; // one row ahead = N-th root step
        let (s, s_) = ([c(0), c(1), c(2)], [nx(0), nx(1), nx(2)]); let (k, r, sm, a, t1, t2) = (c(3), c(4), c(5), c(6), c(7), c(8)); let (k_, r_, sm_, a_) = (nx(3), nx(4), nx(5), nx(6));
        let u = [s[0].add(kk[0][i]), s[1].add(kk[1][i]), s[2].add(kk[2][i])]; let a5 = u[0].p5(); let fl = mix(a5, u[1].p5(), u[2].p5());
        let v = mix(a5, u[1], u[2]); let v2 = mix(t1.p5(), v[1].add(kk[4][i]), v[2].add(kk[5][i])); let v3 = mix(t2.p5(), v2[1].add(kk[7][i]), v2[2].add(kk[8][i]));
        let mut o = ZERO; let mut z = 0; let mut put = |x: F| { o = o.add(x.mul(apow[z])); z += 1; };
        for j in 0..3 { put(sf[i].mul(s_[j].sub(fl[j])).add(sp[i].mul(s_[j].sub(v3[j]))).add(sh[i].mul(s_[j].sub(s[j])))); }
        put(sp[i].mul(t1.sub(v[0]).sub(kk[3][i]))); put(sp[i].mul(t2.sub(v2[0]).sub(kk[6][i])));
        put(p0[i].mul(s[0]).sub(tag[i])); put(a_.sub(a)); put(sm_.sub(sm).sub(add[i].mul(r)).add(take[i].mul(r)));
        let d = r_.sub(four.mul(r)); put(one.sub(reset[i]).mul(d.mul(d.sub(one)).mul(d.sub(n2)).mul(d.sub(n3)))); put(zero[i].mul(r));
        put(one.sub(nfin[i]).sub(kfree[i]).mul(k_.sub(k)).add(nfin[i].mul(k_.sub(s[1])))); put(key[i].mul(s[1].sub(k))); put(key[i].mul(s[2])); put(nfin[i].mul(s[2].sub(k)));
        put(m0[i].mul(k.sub(s[1]).mul(k.sub(s[2])))); put(chain[i].mul(s_[1].sub(s[0]))); put(merk[i].mul(s[0].sub(s_[1]).mul(s[0].sub(s_[2]))));
        put(rt[i].mul(s[0].sub(pubs[0]).mul(sm))); put(pack[i].mul(s[2].sub(a.mul(two128)).sub(r)));
        put(nf0[i].mul(s[0].sub(pubs[1])).add(nf1[i].mul(s[0].sub(pubs[2])))); put(cm0[i].mul(s[0].sub(pubs[3])).add(cm1[i].mul(s[0].sub(pubs[4]))));
        put(first[i].mul(sm)); put(cm1[i].mul(sm.sub(pubs[6]))); put(first[i].mul(a.sub(pubs[5])).mul(pubs[6])); put(aend[i].mul(r.sub(a)));
        o.mul(zi[i].mul(ex[i]))
    }).collect();
    intt(&Dom::new(LOGE, true), &mut q); let gi = F::new(5).inv(); let mut s = one; for v in q.iter_mut() { *v = v.mul(s); s = s.mul(gi); }
    if q[CHUNKS * CHUNK..].iter().any(|v| *v != ZERO) && force == 0 { return 0; }
    let k = N - CHUNK; let rs: Vec<Vec<F>> = (0..CHUNKS).map(|j| (0..k).map(|_| if j + 1 < CHUNKS { rng.field() } else { ZERO }).collect()).collect();
    let qc: Vec<Vec<F>> = (0..CHUNKS).map(|j| { let mut v = q[j * CHUNK..(j + 1) * CHUNK].to_vec(); v.extend_from_slice(&rs[j]); if j > 0 { for i in 0..k { v[i] = v[i].sub(rs[j - 1][i]); } } v }).collect();
    let qe: Vec<Vec<F>> = qc.iter().map(|c| coset(&dd, c)).collect(); let qt = Tree::new((0..D).map(|i| leaf(&row(&qe, i))).collect());
    pr.extend(qt.cap()); t = step(&t, &qt.cap()); let z = F::from_be(&t); let gz = z.mul(g);
    // --- openings at z and gz, then one combined polynomial
    let oz: Vec<F> = (0..9).map(|c| horner(&coef[c], z)).chain(qc.iter().map(|c| horner(c, z))).collect(); let og: Vec<F> = (0..NEXT).map(|c| horner(&coef[c], gz)).collect();
    let mut ob = Vec::new(); for v in oz[..9].iter().chain(og.iter()).chain(oz[9..].iter()) { ob.extend_from_slice(&v.be()); }
    pr.extend_from_slice(&ob); t = step(&t, &ob); let gamma = F::from_be(&t);
    let gp: Vec<F> = { let mut v = vec![one]; for i in 1..23 { v.push(v[i - 1].mul(gamma)); } v };
    let wd = root(LOGD); let mut iv = Vec::with_capacity(2 * D); let mut x = F::new(5); for _ in 0..D { iv.push(x.sub(z)); iv.push(x.sub(gz)); x = x.mul(wd); } batch_inv(&mut iv);
    let mut f: Vec<F> = (0..D).map(|i| { let (mut a, mut b) = (ZERO, ZERO); for c in 0..9 { a = a.add(gp[c + 1].mul(ev[c][i].sub(oz[c]))); } for c in 0..CHUNKS { a = a.add(gp[10 + c].mul(qe[c][i].sub(oz[9 + c]))); } for c in 0..NEXT { b = b.add(gp[16 + c].mul(ev[c][i].sub(og[c]))); } ev[9][i].add(a.mul(iv[2 * i])).add(b.mul(iv[2 * i + 1])) }).collect();
    // --- FRI, folding by 8
    let mut lay: Vec<(Vec<F>, Tree)> = vec![]; let (mut log, mut shift) = (LOGD, F::new(5)); let w8i = root(3).inv();
    while log > LOGD - 9 {
        let l = 1usize << log >> 3; let tr = Tree::new((0..l).map(|i| { let v: Vec<F> = (0..8).map(|s| f[i + s * l]).collect(); leaf(&v) }).collect());
        pr.extend(tr.cap()); t = step(&t, &tr.cap()); let b = F::from_be(&t); let (b2, wi) = (b.mul(b), root(log).inv()); let b4 = b2.mul(b2); let mut xi = shift.inv();
        let nf = (0..l).map(|i| { let mut v: Vec<F> = (0..8).map(|s| f[i + s * l]).collect(); let mut h = 4; let (mut xx, mut wx, mut bb) = (xi, w8i, b); while h > 0 { let mut y = xx.mul(bb); for s in 0..h { let (p, q) = (v[s], v[s + h]); v[s] = p.add(q).add(p.sub(q).mul(y)); y = y.mul(wx); } xx = xx.mul(xx); wx = wx.mul(wx); bb = if h == 4 { b2 } else { b4 }; h /= 2; } xi = xi.mul(wi); v[0] }).collect();
        lay.push((f, tr)); f = nf; log -= 3; shift = shift.powu(8);
    }
    let mut fc = f; intt(&Dom::new(log, true), &mut fc); let si = shift.inv(); let mut s = one; for v in fc.iter_mut() { *v = v.mul(s); s = s.mul(si); }
    if fc[4..].iter().any(|v| *v != ZERO) && force == 0 { return 0; }
    let mut fb = Vec::new(); for v in &fc[..4] { fb.extend_from_slice(&v.be()); } pr.extend_from_slice(&fb); t = step(&t, &fb);
    let mut nonce = 0u64; let t = loop { let mut b = [0u8; 32]; b[24..].copy_from_slice(&nonce.to_be_bytes()); let h = step(&t, &b); if u32::from_be_bytes(h[..4].try_into().unwrap()) >> (32 - GRIND) == 0 { pr.extend_from_slice(&b); break h; } nonce += 1; };
    for k in 0..QUERIES {
        let mut b = [0u8; 32]; b[31] = (k / 16) as u8; let h = step(&t, &b); let o = 30 - 2 * (k % 16); let idx = u16::from_be_bytes([h[o], h[o + 1]]) as usize;
        for v in row(&ev, idx).iter().chain(row(&qe, idx).iter()) { pr.extend_from_slice(&v.be()); } tt.path(idx, &mut pr); qt.path(idx, &mut pr);
        let mut i = idx; for (v, tr) in &lay { let l = v.len() / 8; let (lo, s) = (i % l, i / l); for j in 0..8 { if j != s { pr.extend_from_slice(&v[lo + j * l].be()); } } tr.path(lo, &mut pr); i = lo; }
    }
    unsafe { std::ptr::copy_nonoverlapping(pr.as_ptr(), out, pr.len()); } pr.len()
}
