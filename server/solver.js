// A bridge solver: answers hash-locked orders with its own money. It never holds a user's: if it does nothing, the order
// refunds itself. Anyone can run one; this is the one behind the site.
import fs from 'node:fs'; import { ethers, provider, sender, logs } from './chain.js'; import { HOME, FAR, DATA, live } from './config.js';
const I = new ethers.Interface(['function lock(address token,uint256 amount,bytes32 hash,uint64 expiry,uint256 to,uint256 back,bytes terms) payable returns (bytes32)', 'function claim(bytes32 id, bytes32 secret)', 'function refund(bytes32 id)', 'function orders(bytes32) view returns (address token,uint256 amount,bytes32 lock,uint64 expiry,uint256 to,uint256 back)', 'event Locked(bytes32 indexed id, bytes32 indexed lock, address token, uint256 amount, uint64 expiry, uint256 to, uint256 back, bytes terms)', 'event Claimed(bytes32 indexed id, bytes32 indexed lock, bytes32 secret)', 'function balanceOf(address) view returns (uint256)', 'function allowance(address,address) view returns (uint256)', 'function approve(address,uint256)']);
const abi = ethers.AbiCoder.defaultAbiCoder(), eq = (a, b) => a.toLowerCase() === b.toLowerCase(), FILE = DATA.replace(/(\.json)?$/, '.solver.json');
const MIN_LEFT = +(process.env.SOLVER_MIN_LEFT || 5400), HOLD = +(process.env.SOLVER_HOLD || 2700); // an order needs 90 minutes left; our own lock lasts 45
const BPS = BigInt(process.env.SOLVER_BPS || 20), MAXUSD = +(process.env.SOLVER_MAX_USD || 2000);
export const chains = () => [HOME, ...FAR].filter((c) => c.lock); export let on = false; let st = { cursor: {}, jobs: {} }; const wal = {}, bal = {}; let eth = 0;
const save = () => { fs.writeFileSync(FILE + '.tmp', JSON.stringify(st)); fs.renameSync(FILE + '.tmp', FILE); };
export function open() { if (!live() || !process.env.SOLVER_KEY || chains().length < 2) return; try { st = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch {} for (const c of chains()) wal[c.id] = sender(c, process.env.SOLVER_KEY); on = true; }
const token = (c, t) => Object.entries(c.assets).find(([, a]) => eq(a.token, t))?.[0]; const byId = (id) => chains().find((c) => c.id === Number(id));
const usd = (sym) => (sym === 'ETH' ? eth : 1), scale = (v, a, b) => (a >= b ? v / 10n ** BigInt(a - b) : v * 10n ** BigInt(b - a));
async function price() { if (process.env.ETH_USD) return (eth = +process.env.ETH_USD); try { eth = +(await (await fetch('https://www.okx.com/api/v5/market/ticker?instId=ETH-USDT', { signal: AbortSignal.timeout(8000) })).json()).data[0].last; } catch {} }
/** What arrives for `amount` in: less 0.2% and the gas this costs on the far chain. */
export async function quote(from, to, sym, amount) {
  const a = byId(from), b = byId(to), x = a?.assets[sym], y = b?.assets[sym]; if (!on || !x || !y || a === b || (a !== HOME && b !== HOME)) throw new Error('No solver is online for that route.'); if (!eth) await price(); if (!eth && a) throw new Error('Prices are not loaded yet. Try again in a minute.');
  const far = a === HOME ? b : a, gp = (await provider(far).getFeeData()).gasPrice ?? 0n; const gasUsd = (Number(gp) * 330000 * 1.3 / 1e18) * eth; const flat = BigInt(Math.ceil((gasUsd / usd(sym)) * 1e6)) * 10n ** BigInt(y.dec) / 1000000n;
  const v = scale(amount, x.dec, y.dec), out = v - (v * BPS) / 10000n - flat, size = (Number(amount) / 10 ** x.dec) * usd(sym); if (out <= 0n) throw new Error('That amount is smaller than the cost of moving it.'); if (size > MAXUSD) throw new Error('The most this solver takes at once is $' + MAXUSD + '.');
  if ((bal[to]?.[sym] ?? 0n) < out) throw new Error('The solver does not have enough ' + y.label + ' on ' + b.name + ' right now.'); return { out, solver: wal[to].address, bps: Number(BPS), minLeft: MIN_LEFT, hold: HOLD };
}
export const routes = () => ({ on, solver: on ? wal[HOME.id].address : null, chains: chains().map((c) => ({ id: c.id, name: c.name, coin: c.coin, lock: c.lock, rpc: c.rpc, explorer: c.explorer, confirm: c.confirm, assets: Object.fromEntries(Object.entries(c.assets).map(([k, a]) => [k, { ...a, ready: on && (bal[c.id]?.[k] ?? 0n) > 0n }])) })) });
async function balances(c) { const p = provider(c), me = wal[c.id].address; bal[c.id] ??= {}; for (const [k, a] of Object.entries(c.assets)) try { bal[c.id][k] = a.token === ethers.ZeroAddress ? await p.getBalance(me).then((v) => (v > 10n ** 16n ? v - 10n ** 16n : 0n)) : I.decodeFunctionResult('balanceOf', await p.call({ to: a.token, data: I.encodeFunctionData('balanceOf', [me]) }))[0]; } catch { bal[c.id][k] = 0n; } }
async function fill(j) {
  const a = byId(j.from), b = byId(j.to), sym = j.sym, y = b.assets[sym], w = wal[b.id]; const now = Math.floor(Date.now() / 1000);
  const q = await quote(j.from, j.to, sym, BigInt(j.amount)).catch((e) => ((j.note = e.message), null)); if (!q || (BigInt(j.want) * 995n) / 1000n > q.out) return; // half a percent of room for gas moving since the quote
  if (j.expiry - now < MIN_LEFT) return void (j.state = 'late'); const native = y.token === ethers.ZeroAddress;
  if (!native) { const al = I.decodeFunctionResult('allowance', await provider(b).call({ to: y.token, data: I.encodeFunctionData('allowance', [w.address, b.lock]) }))[0]; if (al < BigInt(j.want)) { const t = await w.send({ to: y.token, data: I.encodeFunctionData('approve', [b.lock, ethers.MaxUint256]) }); await t.wait(); } }
  j.state = 'filling'; save(); // written down before the money moves, so a restart can never pay twice
  const t = await w.send({ to: b.lock, value: native ? BigInt(j.want) : 0n, data: I.encodeFunctionData('lock', [y.token, j.want, j.lock, now + HOLD, j.dest, BigInt(w.address), '0x']) }); j.fillTx = t.hash; save(); const r = await t.wait();
  const e = r.logs.filter((l) => eq(l.address, b.lock)).map((l) => I.parseLog(l)).find((x) => x?.name === 'Locked'); Object.assign(j, { state: 'filled', fillId: e.args.id, fillExpiry: now + HOLD }); save();
}
let busy = false;
export async function tick() {
  if (!on || busy) return; busy = true;
  try {
    await price();
    for (const c of chains()) {
      try {
        await balances(c); const p = provider(c), head = (await p.getBlockNumber()) - c.confirm; const from = Math.max(st.cursor[c.id] ?? head - 50, c.fromBlock ?? 0); if (head < from) continue;
        for (const l of await logs(c, c.lock, null, from, Math.min(head, from + c.blockSpan * 20))) {
          const e = I.parseLog(l); if (!e) continue; const x = e.args;
          if (e.name === 'Locked' && x.terms.length > 2 && BigInt(wal[c.id].address) === x.to && !st.jobs[x.lock]) { // the first order for a hash is the only one answered
            let t; try { t = abi.decode(['uint256', 'address', 'uint256', 'uint256'], x.terms); } catch { continue; } const b = byId(t[0]), sym = token(c, x.token); if (!b || b === c || (b !== HOME && c !== HOME) || !sym || !b.assets[sym] || !eq(b.assets[sym].token, t[1]) || !t[2] || !t[3] || (b !== HOME && t[3] >> 160n)) continue;
            st.jobs[x.lock] = { state: 'new', lock: x.lock, id: x.id, from: c.id, to: b.id, sym, amount: x.amount.toString(), want: t[2].toString(), dest: t[3].toString(), expiry: Number(x.expiry) };
          }
          if (e.name === 'Claimed' && st.jobs[x.lock]?.fillId === x.id) Object.assign(st.jobs[x.lock], { state: 'collect', secret: x.secret });
        }
        st.cursor[c.id] = Math.min(head, from + c.blockSpan * 20) + 1; save();
      } catch (e) { console.error('solver', c.name, e.shortMessage || e.message); }
    }
    for (const j of Object.values(st.jobs)) {
      try {
        if (j.state === 'new') await fill(j); const now = Math.floor(Date.now() / 1000);
        if (j.state === 'collect') { const a = byId(j.from); const t = await wal[a.id].send({ to: a.lock, data: I.encodeFunctionData('claim', [j.id, j.secret]) }); await t.wait(); j.state = 'done'; save(); }
        if (j.state === 'filled' && now > j.fillExpiry + 30) { const b = byId(j.to), o = I.decodeFunctionResult('orders', await provider(b).call({ to: b.lock, data: I.encodeFunctionData('orders', [j.fillId]) })); if (o.amount) { const t = await wal[b.id].send({ to: b.lock, data: I.encodeFunctionData('refund', [j.fillId]) }); await t.wait(); j.state = 'returned'; save(); } }
      } catch (e) { j.note = e.shortMessage || e.message; console.error('order', j.lock.slice(0, 10), j.state, j.note); }
    }
  } finally { busy = false; }
}
/** Send a user's claim for one of our own fills, so nobody needs gas on the arriving side. */
export async function claimFor(lock, secret) { const j = st.jobs[lock]; if (!j || j.state !== 'filled') throw new Error('There is nothing to collect for that order yet.'); if (ethers.keccak256(abi.encode(['bytes32'], [secret])) !== lock) throw new Error('Wrong secret.'); const b = byId(j.to); const t = await wal[b.id].send({ to: b.lock, data: I.encodeFunctionData('claim', [j.fillId, secret]) }); return { hash: t.hash, chain: b.id }; }
/** Send an expired order back to whoever placed it. Anyone may do this on chain; here we pay the gas. */
export async function refundFor(chain, id) { const c = byId(chain); if (!on || !c) throw new Error('Unknown chain.'); const o = I.decodeFunctionResult('orders', await provider(c).call({ to: c.lock, data: I.encodeFunctionData('orders', [id]) })); if (!o.amount) throw new Error('That order is already settled.'); const t = (await provider(c).getBlock('latest')).timestamp; if (BigInt(t) < o.expiry) throw new Error('That order has not expired yet.'); if (o.to !== BigInt(wal[c.id].address)) throw new Error('This relay only refunds its own orders.'); const x = await wal[c.id].send({ to: c.lock, data: I.encodeFunctionData('refund', [id]) }); return { hash: x.hash }; }
export const order = (lock) => { const j = st.jobs[lock]; return j ? { state: j.state, fillId: j.fillId, fillTx: j.fillTx, fillExpiry: j.fillExpiry, to: j.to, note: j.note } : { state: 'unseen' }; };
