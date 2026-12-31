// Perps: live prices, and the keeper that fills, settles and liquidates. The contract checks every price against
// Chainlink, and anyone else can settle or liquidate there if this stops.
import fs from 'node:fs'; import { ethers, provider, sender, logs } from './chain.js'; import { HOME, DATA } from './config.js'; import * as rl from './relay.js'; import { PERPS, MARKETS, FILL_WINDOW, verdict } from '../lib/perps.js';
const I = new ethers.Interface(PERPS), FILE = DATA.replace(/(\.json)?$/, '-perps.json'), GAS = 4500000n; let me = null; export const have = () => !!HOME.perps;
const p = () => provider(HOME), call = async (f, a = []) => { const r = I.decodeFunctionResult(f, await p().call({ to: HOME.perps, data: I.encodeFunctionData(f, a) })); return r.length === 1 ? r[0] : r; };
export function open() { if (!have()) return; try { const j = JSON.parse(fs.readFileSync(FILE, 'utf8')); if (j.key === HOME.perps) Object.assign(st, j); } catch {} st.key = HOME.perps; if (process.env.KEEPER_KEY && process.env.KEEPER_KEY !== process.env.RELAYER_KEY) me = sender(HOME, process.env.KEEPER_KEY); else me = rl.me; }
const st = { key: '', low: 1, lowExit: 1, hist: [] }; let block = 0, saved = 0; export const save = () => { if (!have()) return; try { fs.writeFileSync(FILE + '.tmp', JSON.stringify(st)); fs.renameSync(FILE + '.tmp', FILE); saved = Date.now(); } catch (e) { console.error('perps save:', e.message); } };

// ---- prices: the same USDT pairs on three exchanges. Two must answer and agree, or nothing is filled.
const J = async (u) => (await fetch(u, { signal: AbortSignal.timeout(2500) })).json();
const SRC = [async (m) => +(await J(`https://www.okx.com/api/v5/market/ticker?instId=${m}-USDT`)).data[0].last, async (m) => +(await J(`https://api.gateio.ws/api/v4/spot/tickers?currency_pair=${m}_USDT`))[0].last, async (m) => (m === 'OKB' ? NaN : +(await J(`https://api.kucoin.com/api/v1/market/orderbook/level1?symbol=${m}-USDT`)).data.price)];
export const price = MARKETS.map(() => null);
export function median(v) { v = v.filter((x) => x > 0 && Number.isFinite(x)).sort((a, b) => a - b); if (v.length < 2 || v[v.length - 1] / v[0] > 1.004) return null; const m = v.length >> 1; return v.length & 1 ? v[m] : (v[m - 1] + v[m]) / 2; }
export async function prices() { await Promise.all(MARKETS.map(async (m, i) => { const ts = Math.floor(Date.now() / 1000); const x = median(await Promise.all(SRC.map((f) => f(m).catch(() => NaN)))); if (x && ts >= (price[i]?.ts ?? 0)) price[i] = { v: BigInt(Math.round(x * 1e8)), ts }; })); }
const fresh = (i) => { const x = price[i]; return x && Date.now() / 1000 - x.ts < 10 ? x : null; };
const cv = new Map(); export async function candles(m, bar) { const k = MARKETS[m], b = { '5m': '5m', '15m': '15m', '1H': '1H', '4H': '4H' }[bar]; if (!k || !b) throw new Error('Unknown market.'); const e = cv.get(k + b); if (e && Date.now() - e.t < 15000) return e.v; const r = await J(`https://www.okx.com/api/v5/market/candles?instId=${k}-USDT&bar=${b}&limit=120`); const v = r.data.map((x) => [Math.floor(x[0] / 1000), +x[1], +x[2], +x[3], +x[4]]).reverse(); cv.set(k + b, { t: Date.now(), v }); return v; }

// ---- state, read from the contract
const O = new Map(), P = new Map(), X = new Map(); let sum = null, ready = false; const F = { o: ['inner', 'closeHash', 'collateral', 'at', 'market', 'long', 'lev', 'bound', 'takeProfit', 'stopLoss'], p: ['inner', 'closeHash', 'margin', 'size', 'maxWin', 'entry', 'takeProfit', 'stopLoss', 'openedAt', 'closeAt', 'market', 'long'] }, small = new Set(['at', 'market', 'lev', 'openedAt', 'closeAt']);
const row = (k, r) => Object.fromEntries(F[k].map((n, i) => [n, small.has(n) ? Number(r[i]) : r[i]]));
async function refresh(id) { const [o, q] = await Promise.all([call('orders', [id]), call('positions', [id])]); o[0] ? O.set(id, row('o', o)) : O.delete(id); q[0] ? P.set(id, row('p', q)) : P.delete(id); }
async function refreshExit(id) { const x = await call('exits', [id]); x[0] ? X.set(id, { inner: x[0], shares: x[1], readyAt: Number(x[2]) }) : X.delete(id); }
const each = async (l, f, n = 8) => { l = [...l]; await Promise.all(Array.from({ length: n }, async () => { while (l.length) await f(l.shift()); })); };
async function read() {
  const head = await p().getBlockNumber(); if (head <= block && ready) return;
  if (!ready || head - block > 600) { const [a, b] = await Promise.all([call('nextId'), call('nextExit')]); const r = (x, y) => Array.from({ length: Math.max(0, Number(y) - x) }, (_, i) => x + i); await each(r(st.low, a), refresh); await each(r(st.lowExit, b), refreshExit); st.low = Math.min(Number(a), ...O.keys(), ...P.keys()); st.lowExit = Math.min(Number(b), ...X.keys()); block = head; ready = true; }
  else {
    const ids = new Set(), xs = new Set(); for (const l of await logs(HOME, HOME.perps, null, block + 1, head)) { let e; try { e = I.parseLog(l); } catch {} if (!e) continue; const a = e.args; if (['Asked', 'Dropped', 'Opened', 'Closing', 'Closed'].includes(e.name)) ids.add(Number(a.id)); if (/^Exit/.test(e.name)) xs.add(Number(a.id));
      if (e.name === 'Closed') st.hist.push({ id: Number(a.id), inner: (P.get(Number(a.id))?.inner ?? 0n).toString(), market: Number(a.market), long: P.get(Number(a.id))?.long, how: Number(a.how), entry: (P.get(Number(a.id))?.entry ?? 0n).toString(), price: a.price.toString(), margin: a.margin.toString(), payout: a.payout.toString(), t: Math.floor(Date.now() / 1000), tx: l.transactionHash });
      if (e.name === 'Dropped') st.hist.push({ id: Number(a.id), inner: (O.get(Number(a.id))?.inner ?? 0n).toString(), market: O.get(Number(a.id))?.market ?? 0, reason: Number(a.reason), back: a.back.toString(), t: Math.floor(Date.now() / 1000), tx: l.transactionHash });
      if (e.name === 'Owed') owed(a.inner); }
    if (st.hist.length > 1000) st.hist.splice(0, 300); await each(ids, refresh); await each(xs, refreshExit); block = head; if (ids.size || Date.now() - saved > 60000) save();
  }
  const [pool, reserved, share, supply, ended, ...sides] = await Promise.all([call('pool'), call('reserved'), call('shareValue'), call('totalSupply'), call('ended'), ...MARKETS.flatMap((_, i) => [call('sideReserved', [i, true]), call('sideReserved', [i, false])])]); sum = { pool, reserved, share, supply, ended, sides };
}
export const view = () => ({ on: have() && ready, address: HOME.perps ?? null, keeper: me?.address ?? null, now: Math.floor(Date.now() / 1000), ...sum, markets: MARKETS.map((name, i) => ({ name, price: price[i]?.v ?? null, at: price[i]?.ts ?? 0, long: [...P.values()].filter((x) => x.market === i && x.long).reduce((a, x) => a + x.size, 0n), short: [...P.values()].filter((x) => x.market === i && !x.long).reduce((a, x) => a + x.size, 0n) })), orders: [...O].map(([id, x]) => ({ id, ...x })), positions: [...P].map(([id, x]) => ({ id, ...x })), exits: [...X].map(([id, x]) => ({ id, ...x })), history: st.hist.slice(-200) });
/** What pool shares are worth in OKB, for the relay's fee. */
export const shareWorth = (n) => (sum ? (n * sum.share) / 10n ** 36n : 0n);

// ---- the keeper
const busy = new Map(); const idle = (k) => !(busy.get(k) > Date.now());
async function act(k, f, a) { // one try at a time for each thing, and a pause after a refusal
  if (!me || !idle(k)) return; busy.set(k, Date.now() + 60000); const tx = { to: HOME.perps, data: I.encodeFunctionData(f, a), gasLimit: GAS };
  try { await p().call({ ...tx, from: me.address }); const t = await me.send(tx); const r = await t.wait(1, 45000); if (r?.status !== 1) throw new Error('reverted'); busy.set(k, Date.now() + 2500); } catch (e) { let n; try { n = I.parseError(e.data || e.info?.error?.data)?.name; } catch {} if (!['Gone', 'Healthy', 'PriceAge'].includes(n)) console.error('perps', k, f, n || e.shortMessage || e.message); busy.set(k, Date.now() + (n === 'Busy' || n === 'PriceBand' ? 5000 : 1500)); }
}
async function owed(inner) { try { const n = await call('owed', [inner]); if (n) { await act('w' + inner, 'claim', [inner, n]); if (await call('owed', [inner])) { busy.delete('w' + inner); await act('w' + inner, 'claim', [inner, n - 1n]); } } } catch (e) { console.error('perps owed', e.message); } }
let run = false; export async function tick() {
  if (!have() || run) return; run = true;
  try {
    await Promise.all([read(), prices()]); if (!me) return; const now = Math.floor(Date.now() / 1000);
    for (const [id, o] of O) { const x = fresh(o.market); if (now > o.at + FILL_WINDOW + 2) act('p' + id, 'cancel', [id]); else if (x && x.ts > o.at) act('p' + id, 'fill', [id, x.v, x.ts]); }
    for (const [id, q] of P) { const x = fresh(q.market); if (x && x.ts > q.openedAt && verdict(q, x.v, x.ts, now)) act('p' + id, 'settle', [id, x.v, x.ts]); else if (!x && q.closeAt && now > q.closeAt + FILL_WINDOW + 2) act('p' + id, 'settleByFeed', [id]); }
    for (const [id, x] of X) if (now > x.readyAt + 2) act('x' + id, 'finishExit', [id]);
  } catch (e) { console.error('perps:', e.shortMessage || e.message); } finally { run = false; }
}
/** Send a trader's close. The secret only proves it is theirs to close; the payout goes to the note fixed when it opened. */
export async function close(id, secret) { id = Number(id); const q = P.get(id); if (!me) throw new Error('The relay is off. Close it from your own wallet instead.'); if (!q) throw new Error('That position is already closed.'); if (ethers.keccak256(ethers.AbiCoder.defaultAbiCoder().encode(['bytes32'], [secret])) !== q.closeHash) throw new Error('That position is not yours to close.'); if (q.closeAt) throw new Error('It is already closing.'); const t = await me.send({ to: HOME.perps, data: I.encodeFunctionData('close', [id, secret]), gasLimit: 200000n }); return { hash: t.hash }; }
