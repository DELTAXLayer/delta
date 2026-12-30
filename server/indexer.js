// Follows the X Layer contracts and keeps every note, nullifier, launch and trade. It only stores what is public.
import fs from 'node:fs'; import { ethers, provider, logs } from './chain.js'; import { HOME, DATA, live } from './config.js'; import { POOL } from '../lib/abi.js';
const I = new ethers.Interface([...POOL, 'event Launched(address indexed token, uint256 indexed creator, string name, string symbol)', 'event Traded(address indexed token, address indexed trader, bool buy, uint256 okb, uint256 tokens, uint256 fee, uint256 sold, uint256 curveOkb)', 'event Graduated(address indexed token, uint256 okb, uint256 tokens, uint256 shares)', 'event PoolOpened(address indexed token, address indexed by, uint256 okb, uint256 tokens, uint256 shares, bool locked)', 'event Swapped(address indexed token, address indexed by, bool buy, uint256 amountIn, uint256 amountOut, uint256 okb, uint256 tokens)', 'event Added(address indexed token, address indexed by, uint256 okb, uint256 tokens, uint256 shares)', 'event Removed(address indexed token, address indexed by, uint256 okb, uint256 tokens, uint256 shares)']);
const VT = 1066666666.6666667;
export const S = { key: '', block: 0, notes: [], spent: [], assets: { 1: ethers.ZeroAddress }, coins: {}, trades: [], out: 0 };
export let head = 0, synced = false; let saved = 0; const pub = () => HOME.pool.toLowerCase() + ':' + HOME.fromBlock;
const num = (v) => Number(v) / 1e18;
export function load() { if (!live()) return; try { const j = JSON.parse(fs.readFileSync(DATA, 'utf8')); if (j.key === pub()) Object.assign(S, j); } catch {} S.key = pub(); S.block ||= HOME.fromBlock - 1; }
export function save() { if (!live()) return; try { fs.writeFileSync(DATA + '.tmp', JSON.stringify(S)); fs.renameSync(DATA + '.tmp', DATA); saved = Date.now(); } catch (e) { console.error('save failed:', e.message); } }
const coin = (t) => (S.coins[t.toLowerCase()] ??= { token: t, okb: 0, tokens: 0, sold: 0, price: 0 });
function price(c, p, ts) { c.price = p; const bucket = Math.floor(ts / 300) * 300, l = (c.line ??= []); if (l.length && l[l.length - 1][0] === bucket) l[l.length - 1][1] = p; else l.push([bucket, p]); if (l.length > 600) l.shift(); }
function apply(l, ts) {
  let e; try { e = I.parseLog(l); } catch { return; } if (!e) return; const a = e.args;
  switch (e.name) {
    case 'Note': S.notes[Number(a.index)] = [Number(a.index), ethers.toBeHex(a.note), Number(a.asset), a.amount.toString(), a.inner ? ethers.toBeHex(a.inner) : '0x0', a.sealedNote, l.blockNumber]; break;
    case 'Spent': S.spent.push(ethers.toBeHex(a.nullifier0), ethers.toBeHex(a.nullifier1)); break;
    case 'Asset': S.assets[Number(a.id)] = a.token; break;
    case 'Launched': { const c = coin(a.token); Object.assign(c, { name: a.name, symbol: a.symbol, creator: ethers.toBeHex(a.creator), created: ts, stage: 'curve' }); break; }
    case 'Traded': { const c = coin(a.token); c.okb = num(a.curveOkb); c.sold = num(a.sold); price(c, (num(HOME.virtualOkb) + c.okb) / (VT - c.sold), ts); trade(c, a.buy, num(a.okb), num(a.tokens), l, ts); break; }
    case 'Graduated': coin(a.token).stage = 'pool'; break;
    case 'PoolOpened': { const c = coin(a.token); c.stage = 'pool'; c.okb = num(a.okb); c.tokens = num(a.tokens); if (!c.created) { c.created = ts; c.outside = true; } price(c, c.okb / c.tokens, ts); break; }
    case 'Swapped': { const c = coin(a.token); c.okb = num(a.okb); c.tokens = num(a.tokens); price(c, c.okb / c.tokens, ts); trade(c, a.buy, num(a.buy ? a.amountIn : a.amountOut), num(a.buy ? a.amountOut : a.amountIn), l, ts); break; }
    case 'Added': case 'Removed': { const c = coin(a.token), k = e.name === 'Added' ? 1 : -1; if (l._opened !== true) { c.okb += k * num(a.okb); c.tokens += k * num(a.tokens); } break; }
  }
}
function trade(c, buy, okb, tokens, l, ts) { S.trades.push({ t: ts, token: c.token, symbol: c.symbol, buy, okb, tokens, tx: l.transactionHash }); if (S.trades.length > 3000) S.trades.splice(0, 500); }
let busy = false;
export async function tick() {
  if (!live() || busy) return; busy = true;
  try {
    head = await provider(HOME).getBlockNumber(); const addr = [HOME.pool, HOME.launchpad, HOME.dex]; let from = S.block + 1;
    while (from <= head) { // up to 6 windows of 100 blocks at a time, applied in order
      const w = []; for (let i = 0; i < 6 && from <= head; i++) { const to = Math.min(head, from + HOME.blockSpan - 1); w.push([from, to]); from = to + 1; }
      const got = await Promise.all(w.map(([a, b]) => logs(HOME, addr, null, a, b))); const ls = got.flat(); const ts = new Map(); await Promise.all([...new Set(ls.map((l) => l.blockNumber))].map(async (n) => ts.set(n, (await provider(HOME).getBlock(n)).timestamp)));
      const opened = new Set(ls.filter((l) => l.topics[0] === I.getEvent('PoolOpened').topicHash).map((l) => l.transactionHash + l.topics[1])); // the first Added in a pool's opening transaction is already counted
      for (const l of ls) apply(opened.has(l.transactionHash + l.topics[1]) && l.topics[0] === I.getEvent('Added').topicHash ? { ...l, topics: l.topics, data: l.data, _opened: true } : l, ts.get(l.blockNumber));
      S.block = w[w.length - 1][1]; if (Date.now() - saved > 30000) save();
    }
    synced = true;
  } catch (e) { console.error('index:', e.shortMessage || e.message); } finally { busy = false; }
}
