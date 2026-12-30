// ---- the hero: noise that hides a triangle. Outside, dots drift down; inside, they drift up. Any single frame is pure noise.
const cv = document.getElementById('noise'), cx = cv.getContext('2d', { alpha: false }), still = matchMedia('(prefers-reduced-motion: reduce)').matches;
let W = 0, H = 0, A, B, mask, img, frozen = false, px = 4, t = 0;
const rnd = (n) => { const a = new Uint8Array(n); for (let i = 0; i < n; i++) a[i] = Math.random() < 0.5 ? 1 : 0; return a; };
function size() {
  const r = cv.getBoundingClientRect(); px = r.width < 700 ? 3 : 4; W = cv.width = Math.ceil(r.width / px); H = cv.height = Math.ceil(r.height / px); A = rnd(W * H); B = rnd(W * H); img = cx.createImageData(W, H); mask = new Uint8Array(W * H);
  const plate = document.querySelector('.plate').getBoundingClientRect(), narrow = r.width < 820; const pw = narrow ? 0 : plate.width / px, ph = narrow ? H - plate.height / px : H, h = narrow ? Math.min(ph * 0.72, W * 0.75) : Math.min(H * 0.78, ((W - pw) * 0.94) / 1.16), hw = h * 0.58, mx = pw + (W - pw) / 2, top = narrow ? 48 / px + (ph - 48 / px - h) / 2 : (H - h) / 2 + 16 / px;
  for (let y = 0; y < H; y++) { const k = (y - top) / h; if (k < 0 || k > 1) continue; for (let x = 0; x < W; x++) { const dx = x - mx, e = k * hw; if (dx <= 0 ? dx > -e : dx < e && (dx > e - h * 0.075 || (k > 0.93 && dx < e))) mask[y * W + x] = 1; } } // left half solid, right half outline: the mark
  paint();
}
function paint() { const d = new Uint32Array(img.data.buffer), a = Math.floor(t), n = W * H; for (let y = 0, i = 0; y < H; y++) { const down = ((y - a) % H + H) % H * W, up = ((y + a) % H) * W; for (let x = 0; x < W; x++, i++) d[i] = (still ? mask[i] || A[i] : mask[i] ? B[up + x] : A[down + x]) ? 0xff000000 : 0xffffffff; } void n; cx.putImageData(img, 0, 0); }
let last = 0, seen = true; new IntersectionObserver((e) => (seen = e[0].isIntersecting)).observe(cv);
function loop(now) { if (now - last > 40) { last = now; if (!frozen && !still && seen && !document.hidden) { t += 1; paint(); } } requestAnimationFrame(loop); }
size(); let rs; addEventListener('resize', () => { clearTimeout(rs); rs = setTimeout(size, 120); }); requestAnimationFrame(loop);
const fz = document.getElementById('freeze'); if (still) fz.hidden = true; fz.onclick = () => { frozen = !frozen; fz.setAttribute('aria-pressed', frozen); fz.lastElementChild.textContent = frozen ? 'Set it moving again' : 'Freeze it and the Δ is gone'; };

// ---- what the chain sees
const X = '\u0000', D = {
  Pay: [[['Transaction', 'spend(proof)'], ['From', X + 34], ['To', X + 34], ['Asset and amount', X + 22], ['Memo', X + 46], ['Left on chain', 'two spent marks, two new note hashes']], [['To', 'dxl1kQ3…v8w'], ['Asset and amount', '250.00 USDC'], ['Memo', 'march invoice'], ['Change', '749.50 USDC, back in your balance']]],
  Trade: [[['Transaction', 'spend(proof), then a swap'], ['Trader', X + 34], ['Pair', 'OKB to PUDGE'], ['Size', '2.0 OKB'], ['Tokens go to', X + 40]], [['Paid', '2.0 OKB from your private balance'], ['Received', '41,302,118 PUDGE, private'], ['Left', '7.4995 OKB']]],
  Launch: [[['Transaction', 'spend(proof), then a launch'], ['Creator', X + 34], ['Coin', 'PUDGE, supply 1,000,000,000'], ['First buy', '1.0 OKB'], ['Creator fees go to', X + 40]], [['Your coin', 'PUDGE'], ['Your tokens', '20,871,560 PUDGE, private'], ['Fees collected', '0.84 OKB, private']]],
  Bridge: [[['Order', 'claim(secret)'], ['Asset and amount', '1.0 xETH'], ['Receiver', X + 34], ['On the other chain', 'the wallet that sent 1.0 ETH']], [['Sent', '1.002 ETH from Base'], ['Received', '1.0 xETH, private'], ['If nobody answers', 'the ETH returns to your wallet']]],
  Shield: [[['Transaction', 'shield(token, amount)'], ['From', '0x4c1f…09ab'], ['Asset and amount', '1,000 USDC'], ['New owner', X + 34]], [['Private balance', '1,000 USDC'], ['From here on', 'nothing ties it to 0x4c1f…09ab when you spend']]],
};
const cell = (v) => (v[0] === X ? `<span class="hid" style="--w1:${+v.slice(1) * 2}%" role="img" aria-label="hidden"></span>` : v); const dl = (l) => l.map(([k, v]) => `<dt>${k}</dt><dd>${cell(v)}</dd>`).join('');
const acts = document.getElementById('acts'); const show = (k) => { for (const b of acts.children) b.setAttribute('aria-selected', b.textContent === k); document.getElementById('pub').innerHTML = dl(D[k][0]); document.getElementById('own').innerHTML = dl(D[k][1]); };
for (const k of Object.keys(D)) { const b = document.createElement('button'); b.textContent = k; b.role = 'tab'; b.onclick = () => show(k); acts.append(b); } show('Pay');

// ---- a real trace: the first blocks of a spend made from random notes
const { buildTrace } = await import('/lib/trace.js'); const { randField } = await import('/lib/field.js');
{ const mk = (amount) => ({ sk: randField(), rho: randField(), amount, path: Array.from({ length: 25 }, randField), bits: Array(25).fill(0) }); const { cols } = buildTrace({ asset: 1, ins: [mk(0n), mk(1000n)], outs: [{ inner: 5n, amount: 300n }, { inner: 6n, amount: 700n }], out: 0n });
  const c = document.getElementById('trace').getContext('2d'), im = c.createImageData(256, 176), d = new Uint32Array(im.data.buffer); for (let y = 0; y < 176; y++) for (let x = 0; x < 256; x++) { const v = cols[x >> 5 < 7 ? x >> 5 : 7][y]; d[y * 256 + x] = (v >> BigInt(31 - (x & 31))) & 1n ? 0xff000000 : 0xffffffff; } c.putImageData(im, 0, 0); }

const f = (n, k = 0) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: k });
const tick = async () => { try { const s = await (await fetch('/api/stats')).json(); nN.textContent = f(s.notes); nS.textContent = f(s.spends); nC.textContent = f(s.coins); nO.textContent = f(s.okbInMarkets, 2); } catch {} };
tick(); setInterval(tick, 15000);
fetch('/api/config').then((r) => r.json()).then((c) => { const add = (h, t) => { const a = document.createElement('a'); a.href = h; a.textContent = t; links.append(a); }; if (c.links.github) add(c.links.github, 'GitHub'); if (c.links.x) add(c.links.x, 'X'); if (c.pool) add(c.explorer + '/address/' + c.pool, 'Pool contract'); }).catch(() => {});
