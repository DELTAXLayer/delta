// BN254 scalar field, Montgomery form, 8 x 32-bit limbs (32-bit limbs because wasm has no 64x64->128 multiply).
#[derive(Clone, Copy, PartialEq, Eq)]
pub struct F(pub [u32; 8]);
pub const P: [u32; 8] = [0xf0000001, 0x43e1f593, 0x79b97091, 0x2833e848, 0x8181585d, 0xb85045b6, 0xe131a029, 0x30644e72];
const NP: u32 = 0xefffffff; // -P^-1 mod 2^32
const R2: [u32; 8] = [0xae216da7, 0x1bb8e645, 0xe35c59e3, 0x53fe3ab1, 0x53bb8085, 0x8c49833d, 0x7f4e44a5, 0x0216d0b1];
pub const ZERO: F = F([0; 8]);
#[inline(always)]
fn geq(a: &[u32; 8]) -> bool { let mut i = 8; while i > 0 { i -= 1; if a[i] != P[i] { return a[i] > P[i]; } } true }
#[inline(always)]
fn subp(a: &mut [u32; 8]) { let mut b = 0i64; for i in 0..8 { let t = a[i] as i64 - P[i] as i64 + b; a[i] = t as u32; b = t >> 32; } }
impl F {
    pub fn raw(v: [u32; 8]) -> F { F(v).mul(F(R2)) }
    pub fn new(v: u64) -> F { F::raw([v as u32, (v >> 32) as u32, 0, 0, 0, 0, 0, 0]) }
    pub fn out(self) -> [u32; 8] { self.mul(F([1, 0, 0, 0, 0, 0, 0, 0])).0 }
    pub fn from_be(b: &[u8]) -> F { let mut v = [0u32; 8]; for i in 0..8 { let o = 28 - 4 * i; v[i] = u32::from_be_bytes([b[o], b[o + 1], b[o + 2], b[o + 3]]); } while geq(&v) { subp(&mut v); } F::raw(v) }
    pub fn be(self) -> [u8; 32] { let v = self.out(); let mut o = [0u8; 32]; for i in 0..8 { o[28 - 4 * i..32 - 4 * i].copy_from_slice(&v[i].to_be_bytes()); } o }
    #[inline(always)]
    pub fn add(self, o: F) -> F { let mut r = [0u32; 8]; let mut c = 0u64; for i in 0..8 { c += self.0[i] as u64 + o.0[i] as u64; r[i] = c as u32; c >>= 32; } if geq(&r) { subp(&mut r); } F(r) }
    #[inline(always)]
    pub fn sub(self, o: F) -> F { let mut r = [0u32; 8]; let mut b = 0i64; for i in 0..8 { let t = self.0[i] as i64 - o.0[i] as i64 + b; r[i] = t as u32; b = t >> 32; }
        if b != 0 { let mut c = 0u64; for i in 0..8 { c += r[i] as u64 + P[i] as u64; r[i] = c as u32; c >>= 32; } } F(r) }
    #[inline(never)] // its own function, so wasm engines optimise it after a few calls
    pub fn mul(self, o: F) -> F {
        let (a, b) = (&self.0, &o.0); let mut t = [0u32; 9];
        for i in 0..8 {
            let ai = a[i] as u64; let mut c = 0u64;
            for j in 0..8 { let x = t[j] as u64 + ai * b[j] as u64 + c; t[j] = x as u32; c = x >> 32; }
            let hi = t[8] as u64 + c; 
            let m = t[0].wrapping_mul(NP) as u64; let mut c = (t[0] as u64 + m * P[0] as u64) >> 32;
            for j in 1..8 { let x = t[j] as u64 + m * P[j] as u64 + c; t[j - 1] = x as u32; c = x >> 32; }
            let x = hi + c; t[7] = x as u32; t[8] = (x >> 32) as u32;
        }
        let mut r = [t[0], t[1], t[2], t[3], t[4], t[5], t[6], t[7]]; if t[8] != 0 || geq(&r) { subp(&mut r); } F(r)
    }
    pub fn p5(self) -> F { let q = self.mul(self); q.mul(q).mul(self) }
    pub fn pow(self, e: &[u32]) -> F { let mut r = F::new(1); let mut b = self; for w in e { for i in 0..32 { if (w >> i) & 1 == 1 { r = r.mul(b); } b = b.mul(b); } } r }
    pub fn powu(self, e: u64) -> F { self.pow(&[e as u32, (e >> 32) as u32]) }
    pub fn inv(self) -> F { let mut e = P; e[0] -= 2; self.pow(&e) }
}
pub fn root(log: usize) -> F { // 5^((P-1)/2^log)
    let mut e = P; e[0] -= 1; for _ in 0..log { let mut c = 0; for i in (0..8).rev() { let n = e[i] & 1; e[i] = (e[i] >> 1) | (c << 31); c = n; } } F::new(5).pow(&e)
}
pub fn batch_inv(v: &mut [F]) {
    let mut pre = Vec::with_capacity(v.len()); let mut a = F::new(1); for x in v.iter() { pre.push(a); a = a.mul(*x); }
    a = a.inv(); for i in (0..v.len()).rev() { let x = v[i]; v[i] = pre[i].mul(a); a = a.mul(x); }
}
#[inline(never)]
fn butterfly(l: &mut F, r: &mut F, w: &F) { let v = r.mul(*w); let u = *l; *l = u.add(v); *r = u.sub(v); }
pub struct Dom { pub log: usize, tw: Vec<F> }
impl Dom {
    pub fn new(log: usize, inverse: bool) -> Dom { let mut w = root(log); if inverse { w = w.inv(); } let mut tw = Vec::with_capacity(1 << log >> 1); let mut x = F::new(1); for _ in 0..(1usize << log >> 1) { tw.push(x); x = x.mul(w); } Dom { log, tw } }
    pub fn run(&self, a: &mut [F]) {
        let n = 1usize << self.log; for i in 0..n { let j = i.reverse_bits() >> (usize::BITS as usize - self.log); if i < j { a.swap(i, j); } }
        let mut len = 2; while len <= n { let h = len / 2; let st = n / len; for c in a.chunks_exact_mut(len) { let (l, r) = c.split_at_mut(h); for j in 0..h { butterfly(&mut l[j], &mut r[j], &self.tw[j * st]); } } len *= 2; }
    }
}
pub fn intt(d: &Dom, a: &mut [F]) { d.run(a); let s = F::new(1u64 << d.log).inv(); for x in a.iter_mut() { *x = x.mul(s); } }
pub fn coset(d: &Dom, c: &[F]) -> Vec<F> { let g = F::new(5); let mut a = vec![ZERO; 1 << d.log]; let mut s = F::new(1); for i in 0..c.len() { a[i] = c[i].mul(s); s = s.mul(g); } d.run(&mut a); a }
pub fn horner(c: &[F], x: F) -> F { let mut r = ZERO; for v in c.iter().rev() { r = r.mul(x).add(*v); } r }
