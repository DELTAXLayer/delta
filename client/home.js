import { config } from '/common.js';
const $ = (i) => document.getElementById(i), still = matchMedia('(prefers-reduced-motion: reduce)').matches;
const io = new IntersectionObserver((es) => es.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); if (e.target.id === 'bars') bars(); } }), { threshold: 0.12 }); document.querySelectorAll('.reveal').forEach((el) => io.observe(el));
const secs = ['see', 'proof', 'four']; addEventListener('scroll', () => { let cur = ''; for (const s of secs) if ($(s).getBoundingClientRect().top <= innerHeight * 0.35) cur = s; for (const a of $('nav').children) a.classList.toggle('on', a.getAttribute('href') === '/#' + cur); $('top').style.opacity = Math.max(0, 1 - scrollY / (innerHeight * 0.9)); }, { passive: true });

// hero: a drifting field of silver grain that gathers along a delta. The left half is dense, the right half is only an edge.
const cv = $('field'), g = cv.getContext('2d'); let W, H; const dpr = Math.min(2, devicePixelRatio || 1);
const fit = () => { W = cv.offsetWidth; H = cv.offsetHeight; cv.width = W * dpr; cv.height = H * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0); if (still) draw(0); };
const P = new Uint8Array(512); for (let i = 0; i < 256; i++) P[i] = i; for (let i = 255; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [P[i], P[j]] = [P[j], P[i]]; } for (let i = 0; i < 256; i++) P[i + 256] = P[i];
const fade = (t) => t * t * (3 - 2 * t), lerp = (a, b, t) => a + (b - a) * t, hv = (x, y) => P[P[x & 255] + (y & 255)] / 255;
const noise = (x, y) => { const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi; return lerp(lerp(hv(xi, yi), hv(xi + 1, yi), fade(xf)), lerp(hv(xi, yi + 1), hv(xi + 1, yi + 1), fade(xf)), fade(yf)); };
const seg = (px, py, ax, ay, bx, by) => { const dx = bx - ax, dy = by - ay, t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy))); return Math.hypot(px - ax - t * dx, py - ay - t * dy); };
const STEP = 5;
function draw(t) { g.clearRect(0, 0, W, H); const S = Math.min(H * 0.86, W * 0.9), ax = W / 2, ay = H / 2 - S * 0.46, by = H / 2 + S * 0.44, hw = S * 0.52, band = S * 0.035;
  for (let y = 0; y < H; y += STEP) for (let x = 0; x < W; x += STEP) {
    const e = Math.min(seg(x, y, ax, ay, ax - hw, by), seg(x, y, ax, ay, ax + hw, by), seg(x, y, ax - hw, by, ax + hw, by)), edge = Math.max(0, 1 - e / band);
    const inside = y > ay && y < by && Math.abs(x - ax) < (hw * (y - ay)) / (by - ay), left = inside && x < ax;
    const d = noise(x / 250 + t * 0.04, y / 250 - t * 0.025) * 0.75 + noise(x / 70 - t * 0.06, y / 70) * 0.25 - 0.62 + edge * 0.34 + (left ? 0.09 : 0) - (inside && !left ? 0.05 : 0), r = (((Math.sin(x * 12.9898 + y * 78.233) * 43758.5453) % 1) + 1) % 1;
    if (d > 0 && r < Math.min(0.92, d * 9)) { const v = 150 + Math.round(r * 105); g.fillStyle = `rgb(${v},${v + 3},${v + 8})`; g.globalAlpha = Math.min(1, 0.4 + r * 0.45 + edge * 0.15); g.fillRect(x + (r - 0.5) * 4, y + (((r * 7) % 1) - 0.5) * 4, 1.8, 1.8); } }
  g.globalAlpha = 1; }
fit(); addEventListener('resize', fit); if (!still) (function loop(now) { if (scrollY < innerHeight && !document.hidden) draw(now / 1000); requestAnimationFrame(loop); })(0);

// what the chain records, next to what you see
const X = '\u0000', D = {
  Pay: [[['transaction', 'spend(proof)'], ['from', X + 150], ['to', X + 150], ['asset and amount', X + 96], ['memo', X + 190]], [['to', 'dxl1kQ3…v8w'], ['asset and amount', '250.00 USDC'], ['memo', 'march invoice'], ['change', '749.50 USDC'], ['where it is now', 'back in your balance']]],
  Trade: [[['transaction', 'spend(proof), then a swap'], ['trader', X + 150], ['pair', 'OKB to PUDGE'], ['size', '2.0 OKB'], ['tokens go to', X + 170]], [['paid', '2.0 OKB'], ['received', '41,302,118 PUDGE'], ['who can see you hold it', 'only you'], ['left', '7.4995 OKB'], ['where it is now', 'back in your balance']]],
  Launch: [[['transaction', 'spend(proof), then a launch'], ['creator', X + 150], ['coin', 'PUDGE, 1,000,000,000'], ['first buy', '1.0 OKB'], ['creator fees go to', X + 170]], [['your coin', 'PUDGE'], ['your tokens', '20,871,560 PUDGE'], ['your fee', 'half of every 1%'], ['fees collected', '0.84 OKB, private'], ['name attached to it', 'none']]],
  Bridge: [[['transaction', 'claim(secret)'], ['asset and amount', '1.0 xETH'], ['receiver', X + 150], ['on the other chain', 'the wallet that sent ETH'], ['wrapped token', 'none']], [['sent', '1.002 ETH from Base'], ['received', '1.0 xETH, private'], ['if nobody answers', 'the ETH comes back'], ['who held it meanwhile', 'a contract, under a hash'], ['where it is now', 'in your balance']]],
  Shield: [[['transaction', 'shield(token, amount)'], ['from', '0x4c1f…09ab'], ['asset and amount', '1,000 USDC'], ['new owner', X + 150], ['spent later by', X + 150]], [['private balance', '1,000 USDC'], ['held as', 'one note'], ['who can spend it', 'your 24 words'], ['link to 0x4c1f…09ab', 'gone once you spend'], ['where it is now', 'in your balance']]],
};
const cell = (v) => (v[0] === X ? `<i class="hid" style="--w1:${+v.slice(1)}px" role="img" aria-label="hidden"></i>` : v), rows = (l, c) => l.map(([k, v]) => `<div class="lrow"><span>${k}</span><span class="${c}">${cell(v)}</span></div>`).join('');
const names = Object.keys(D); let li = 0; const show = () => { const k = names[li % names.length]; $('lsym').textContent = k; $('pub').innerHTML = rows(D[k][0], 'open'); $('own').innerHTML = rows(D[k][1], 'held'); $('lnext').textContent = 'see ' + names[(li + 1) % names.length].toLowerCase() + ' →'; }; $('lnext').onclick = () => { li++; show(); }; show();

// the launch curve: price against how much of it has sold, from the curve's own formula
function bars() { if ($('bars').childElementCount > 1) return; const V = 1066.6666667, l = [0, 25, 50, 75, 90, 100].map((p) => [p, (V / (V - 8 * p)) ** 2]); $('bars').insertAdjacentHTML('afterbegin', l.map(([p, m]) => `<div class="bar"><span>${p}% <i>${8 * p}M sold</i></span><div class="t" style="width:0" data-w="${(m / 16) * 100}"></div><span class="n">${m.toFixed(m < 9.95 ? 2 : 1)}x</span></div>`).join('')); requestAnimationFrame(() => requestAnimationFrame(() => { for (const t of $('bars').querySelectorAll('.t')) t.style.width = t.dataset.w + '%'; })); }

// rays behind the last call
const rc = $('rays'), rg = rc.getContext('2d'), rays = Array.from({ length: 22 }, (_, i) => ({ a: (i / 22) * Math.PI * 2 + Math.random() * 0.2, r0: 0.28 + Math.random() * 0.12, len: 0.18 + Math.random() * 0.25 }));
(function ray(now) { const w = (rc.width = rc.offsetWidth), h = (rc.height = rc.offsetHeight), x0 = w / 2, y0 = h / 2, R = Math.max(w, h), t = still ? 0 : now / 9000; rg.strokeStyle = 'rgba(210,214,220,.5)'; rg.lineWidth = 1.2; for (const r of rays) { const a = r.a + t * 0.15; rg.beginPath(); rg.moveTo(x0 + Math.cos(a) * R * r.r0, y0 + Math.sin(a) * R * r.r0 * 0.7); rg.lineTo(x0 + Math.cos(a) * R * (r.r0 + r.len), y0 + Math.sin(a) * R * (r.r0 + r.len) * 0.7); rg.stroke(); } if (!still) setTimeout(() => requestAnimationFrame(ray), 60); })(0);

// live numbers appear once the contracts are open; the token address appears once it exists
const f = (n, k = 0) => Number(n || 0).toLocaleString('en-US', { maximumFractionDigits: k });
const tick = async () => { try { const s = await (await fetch('/api/stats')).json(); $('nN').textContent = f(s.notes); $('nS').textContent = f(s.spends); $('nC').textContent = f(s.coins); $('nO').textContent = f(s.okbInMarkets, 2); } catch {} };
config.then((c) => { if (!c) return; if (c.live) { $('nums').hidden = false; tick(); setInterval(tick, 15000); } const m = c.links.mint; if (m) { const el = $('ca'); el.lastElementChild.textContent = m; el.disabled = false; el.onclick = () => navigator.clipboard.writeText(m).then(() => { el.lastElementChild.textContent = 'copied'; setTimeout(() => (el.lastElementChild.textContent = m), 1400); }); } });

// a real trace: the first blocks of a spend made from random notes
const { buildTrace } = await import('/lib/trace.js'), { randField } = await import('/lib/field.js');
{ const mk = (amount) => ({ sk: randField(), rho: randField(), amount, path: Array.from({ length: 25 }, randField), bits: Array(25).fill(0) }), { cols } = buildTrace({ asset: 1, ins: [mk(0n), mk(1000n)], outs: [{ inner: 5n, amount: 300n }, { inner: 6n, amount: 700n }], out: 0n });
  const c = $('trace').getContext('2d'), im = c.createImageData(256, 176), d = new Uint32Array(im.data.buffer); for (let y = 0; y < 176; y++) for (let x = 0; x < 256; x++) { const v = cols[x >> 5 < 7 ? x >> 5 : 7][y]; d[y * 256 + x] = (v >> BigInt(31 - (x & 31))) & 1n ? 0xffd2ccc8 : 0xff111111; } c.putImageData(im, 0, 0); }
