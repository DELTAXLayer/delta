import http from 'node:http'; import fs from 'node:fs'; import path from 'node:path'; import zlib from 'node:zlib';
import { HOME, PORT, ROOT, LINKS, RELAY_FEE, live } from './config.js'; import * as ix from './indexer.js'; import * as rl from './relay.js'; import * as sv from './solver.js'; import * as pp from './perps.js'; import * as sk from './staking.js';
const S = ix.S, CL = path.join(ROOT, 'client'), LIB = path.join(ROOT, 'lib'); const TYPE = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2', '.wasm': 'application/wasm', '.json': 'application/json', '.mp4': 'video/mp4', '.txt': 'text/plain' };
const PAGES = { '/': 'index.html', '/app': 'app.html', '/wallet': 'app.html', '/trade': 'app.html', '/launch': 'app.html', '/bridge': 'app.html', '/perps': 'app.html', '/stake': 'app.html', '/docs': 'docs.html' };
let okbUsd = 0; const last = async (id) => +(await (await fetch('https://www.okx.com/api/v5/market/ticker?instId=' + id, { signal: AbortSignal.timeout(8000) })).json()).data[0].last;
const px = async () => { try { rl.usd.okb = okbUsd = (await last('OKB-USDT')) || okbUsd; rl.usd.eth = (await last('ETH-USDT')) || rl.usd.eth; } catch {} };
const coins = () => { const day = Date.now() / 1000 - 86400; return Object.values(S.coins).map((c) => { const tr = S.trades.filter((t) => t.token === c.token && t.t > day); return { ...c, line: (c.line || []).slice(-160), vol: tr.reduce((a, t) => a + t.okb, 0), trades: tr.length }; }); };
const api = {
  config: () => ({ live: live(), chainId: HOME.id, rpc: HOME.rpc, explorer: HOME.explorer, pool: HOME.pool, router: HOME.router, launchpad: HOME.launchpad, dex: HOME.dex, lock: HOME.lock, perps: HOME.perps ?? null, staking: HOME.staking ?? null, delta: HOME.delta ?? null, verifier: HOME.verifier, poseidon: HOME.poseidon, virtualOkb: HOME.virtualOkb, relayer: rl.me?.address ?? null, relayFee: RELAY_FEE.toString(), okbUsd, ethUsd: rl.usd.eth, links: LINKS, assets: HOME.assets }),
  stats: () => { let okb = 0; for (const c of Object.values(S.coins)) okb += c.okb; return { live: live(), synced: ix.synced, block: S.block, notes: S.notes.filter(Boolean).length, spends: S.spent.length / 2, coins: Object.values(S.coins).filter((c) => !c.outside).length, okbInMarkets: okb, trades: S.trades.length, okbUsd }; },
  notes: (q) => { const f = Math.max(0, +q.get('from') || 0); return { size: S.notes.length, spent: S.spent.length, notes: S.notes.slice(f, f + 400).filter(Boolean) }; },
  spent: (q) => { const f = Math.max(0, +q.get('from') || 0); return { size: S.spent.length, spent: S.spent.slice(f, f + 5000) }; },
  coins: () => ({ okbUsd, assets: S.assets, coins: coins() }), trades: (q) => S.trades.filter((t) => !q.get('token') || t.token.toLowerCase() === q.get('token').toLowerCase()).slice(-60).reverse(),
  stake: () => sk.view(), perps: () => pp.view(), candles: (q) => pp.candles(+q.get('m'), q.get('bar')),
  routes: () => sv.routes(), quote: async (q) => { const r = await sv.quote(q.get('from'), q.get('to'), q.get('asset'), BigInt(q.get('amount'))); return { ...r, out: r.out.toString() }; }, order: (q) => sv.order(q.get('lock')),
};
const post = { stakeclaim: (b) => sk.claim(b.id), unstake: (b) => sk.unstake(b.id, b.secret), perpclose: (b) => pp.close(b.id, b.secret), relay: (b) => rl.relay(b), claim: (b) => sv.claimFor(b.lock, b.secret), refund: (b) => sv.refundFor(b.chain, b.id), fees: (b) => rl.fees(BigInt(b.inner)) };
const cache = new Map();
function file(f, req, res) {
  let e = cache.get(f); const m = fs.statSync(f).mtimeMs; if (!e || e.m !== m) { const raw = fs.readFileSync(f); const t = TYPE[path.extname(f)] || 'application/octet-stream'; e = { m, raw, t, gz: /text|javascript|json|svg|wasm/.test(t) ? zlib.gzipSync(raw) : null, tag: '"' + m.toString(36) + '"' }; cache.set(f, e); }
  if (req.headers['if-none-match'] === e.tag) { res.writeHead(304); return res.end(); } const gz = e.gz && /gzip/.test(req.headers['accept-encoding'] || '');
  res.writeHead(200, { 'content-type': e.t, etag: e.tag, 'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'content-security-policy': "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self' https: http://127.0.0.1:* http://localhost:*; base-uri 'none'; frame-ancestors 'none'", ...(gz ? { 'content-encoding': 'gzip' } : {}) }); res.end(req.method === 'HEAD' ? undefined : gz ? e.gz : e.raw);
}
const json = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' }); res.end(JSON.stringify(o, (_, v) => (typeof v === 'bigint' ? v.toString() : v))); };
const inside = (base, p) => { const f = path.join(base, p); return f.startsWith(base + path.sep) && fs.existsSync(f) && fs.statSync(f).isFile() ? f : null; };
export const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x'), p = decodeURIComponent(u.pathname);
    if (p.startsWith('/api/')) {
      const k = p.slice(5);
      if (req.method === 'POST' && Object.hasOwn(post, k)) { const ip = String(req.headers['x-forwarded-for'] || req.socket.remoteAddress).split(',')[0]; if (k === 'perpclose' ? rl.limited('close ' + ip, 300) : rl.limited(ip, 60)) return json(res, 429, { error: 'Too many requests. Wait a few minutes.' }); let b = ''; for await (const c of req) { b += c; if (b.length > 400000) return json(res, 413, { error: 'Too large.' }); } return json(res, 200, await post[k](JSON.parse(b))); }
      if (req.method === 'GET' && Object.hasOwn(api, k)) return json(res, 200, await api[k](u.searchParams)); return json(res, 404, { error: 'Not found' });
    }
    if (PAGES[p]) return file(path.join(CL, PAGES[p]), req, res); const f = p.startsWith('/lib/') ? inside(LIB, p.slice(5)) : inside(CL, p.slice(1)); if (f && !f.endsWith('.html')) return file(f, req, res);
    res.writeHead(302, { location: '/' }); res.end();
  } catch (e) { json(res, 400, { error: (e.shortMessage || e.message || 'Something went wrong').slice(0, 200) }); }
});
ix.load(); rl.open(); sv.open(); pp.open(); px(); setInterval(px, 60000).unref();
const every = +(process.env.POLL_MS || 2500); const loop = async (f, ms) => { for (;;) { await f().catch((e) => console.error(e.message)); await new Promise((r) => setTimeout(r, ms)); } };
loop(ix.tick, every); loop(sv.tick, every * 4); if (pp.have()) loop(pp.tick, 1000); if (sk.have()) loop(sk.tick, 2500); process.on('SIGTERM', () => { ix.save(); pp.save(); process.exit(0); });
server.listen(PORT, () => console.log(`DELTA on :${PORT} · ${live() ? 'pool ' + HOME.pool : 'not deployed'} · relay ${rl.me ? 'on' : 'off'} · solver ${sv.on ? 'on' : 'off'}`));
