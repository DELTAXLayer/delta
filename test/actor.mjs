// A test user: a private wallet that syncs from events, proves, and submits.
import { chain, prover, ethers, art } from './chain.mjs'; import * as W from '../lib/wallet.js'; import { SWAP, LAUNCH, LOCK, TERMS } from '../lib/abi.js';
export const E18 = 10n ** 18n, Z = ethers.ZeroAddress, abi = ethers.AbiCoder.defaultAbiCoder();
export async function world(port, virtualOkb = E18) {
  const c = await chain(port); const at = async (x) => x.getAddress();
  const poseidon = await c.deploy('Poseidon'), verifier = await c.deploy('StarkVerifier'), pool = await c.deploy('ShieldedPool', [await at(poseidon), await at(verifier)]);
  const treasury = ethers.Wallet.createRandom().address; const pad = await c.deploy('Launchpad', [virtualOkb, treasury, await at(pool)]); const dex = new ethers.Contract(await pad.dex(), art('Dex').abi, c.w[0]);
  const router = await c.deploy('Router', [await at(pool), await at(pad)]), lock = await c.deploy('HashLock', [await at(pool)]);
  return { ...c, poseidon, verifier, pool, pad, dex, router, lock, treasury, addr: { pool: await at(pool), router: await at(router), lock: await at(lock) } };
}
let n = 1;
export async function actor(w) {
  const me = await W.openWallet(new Uint8Array(32).fill(n++)); await me.innerAt(W.GAP); const tree = new W.Tree(); let slot = 0; let notes = [];
  const a = { me, tree, get notes() { return notes; }, next: () => me.innerAt(slot++),
    async sync() {
      const spent = new Set((await w.pool.queryFilter('Spent', 0)).flatMap((l) => [l.args[0], l.args[1]])); notes = [];
      for (const x of await w.pool.queryFilter('Note', 0)) { const e = { index: x.args[0], note: x.args[1], asset: x.args[2], amount: x.args[3], inner: x.args[4], sealed: ethers.getBytes(x.args[5]) }; tree.set(Number(e.index), e.note); const r = await W.recognise(me, e); if (r && r.amount && !spent.has(r.nullifier)) notes.push(r); }
      return a;
    },
    bal: (asset) => notes.filter((x) => x.asset === BigInt(asset)).reduce((s, x) => s + x.amount, 0n),
    async build(asset, o) { await a.sync(); const need = (o.send?.amount ?? 0n) + (o.out?.amount ?? 0n); const p = W.pick(notes.filter((x) => x.asset === BigInt(asset)), need); if (!p) throw new Error('no notes'); const t = await w.rpc.getBlock('latest'); return W.buildSpend(me, tree, { asset, notes: p, deadline: t.timestamp + 3600, ...o }); },
    async prove(s) { return (await prover())(s.cols, s.pubs, ethers.getBytes(await w.pool.digest(s.spend))); },
    async submit(s, p, from = w.w[1]) { try { return await (await w.pool.connect(from).spend(s.spend, p, { gasLimit: 30000000 })).wait(); } catch (e) { throw await why(w, s, p, from, e); } },
    async go(asset, o, from) { const s = await a.build(asset, o); const p = await a.prove(s); const r = await a.submit(s, p, from); await a.sync(); return r; },
    swap: async (x) => '0x01' + abi.encode([SWAP], [{ minOut: 0n, okbFee: 0n, relayer: Z, inner: await a.next(), deadline: 1n << 60n, ...x }]).slice(2),
    launch: async (x) => '0x02' + abi.encode([LAUNCH], [{ name: 'Test Coin', symbol: 'TEST', about: 'hello', creator: await a.next(), minOut: 0n, inner: await a.next(), deadline: 1n << 60n, ...x }]).slice(2),
    lock: async (hash, expiry, to, back, terms) => abi.encode(LOCK, [hash, expiry, to, back, abi.encode(TERMS, terms)]),
  };
  return a;
}
const names = ['ShieldedPool', 'Router', 'Launchpad', 'Dex', 'HashLock'].map((x) => new ethers.Interface(art(x).abi));
async function why(w, s, p, from, e) { try { await w.pool.connect(from).spend.staticCall(s.spend, p, { gasLimit: 30000000 }); } catch (x) { const d = x.data || x.info?.error?.data; for (const i of names) { try { const r = i.parseError(d); if (r) return new Error(r.name); } catch {} } return x; } return e; }
export { ethers, W };
