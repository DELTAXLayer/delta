import { createRequire } from 'node:module'; const require = createRequire(import.meta.url);
export const { ethers } = require('./ethers.cjs');
/** One provider per chain that spaces its calls and moves to the next public RPC when one fails. */
export function provider(c) {
  if (c._p) return c._p; const list = c.rpc.map((u) => new ethers.JsonRpcProvider(u, c.id, { staticNetwork: true, batchMaxCount: 1, cacheTimeout: -1, pollingInterval: 1200 }));
  if (list.length === 1) return (c._p = list[0]); let at = 0; const first = list[0], send = list.map((p) => p.send.bind(p));
  first.send = async (m, a) => { for (let i = 0; ; i++) { try { return await send[at](m, a); } catch (e) { if (i >= list.length - 1 || e.code === 'CALL_EXCEPTION' || e.error?.code === 3 || /revert/i.test(e.error?.message || '')) throw e; at = (at + 1) % list.length; } } };
  return (c._p = first);
}
/** Sends one transaction at a time so nonces never clash. */
export function sender(c, key) {
  const w = new ethers.Wallet(key, provider(c)); let q = Promise.resolve();
  return { address: w.address, wallet: w, send: (tx) => { const r = q.then(async () => { const t = await w.sendTransaction(tx); return t; }); q = r.catch(() => {}); return r; } };
}
export async function logs(c, address, topics, from, to) { const p = provider(c), out = []; for (let a = from; a <= to; a += c.blockSpan) out.push(...(await p.getLogs({ address, topics, fromBlock: a, toBlock: Math.min(to, a + c.blockSpan - 1) }))); return out; }
