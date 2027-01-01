// Staking: the public list of stakes, the price of DELTA from its own pool, and the gas for claiming and unstaking.
import { ethers, provider } from './chain.js'; import { HOME } from './config.js'; import * as rl from './relay.js'; import { STAKING } from '../lib/staking.js';
const I = new ethers.Interface(STAKING), PM = '0x360e68faccca8ca495c1b759fd9eee466db9fb32', XI = new ethers.Interface(['function extsload(bytes32) view returns (bytes32)']); export const have = () => !!(HOME.staking && HOME.delta);
const call = async (f, a = []) => I.decodeFunctionResult(f, await provider(HOME).call({ to: HOME.staking, data: I.encodeFunctionData(f, a) }));
let v = null, at = 0, low = 1, busy = false; export let okb = 0; // OKB per DELTA
const PAGE = 300;
export async function tick() {
  if (!have() || busy) return; busy = true;
  try {
    const s = await call('summary'), now = Math.floor(Date.now() / 1000), next = Number(s[5]); const from = []; for (let i = low; i < next; i += PAGE) from.push(i);
    const rows = (await Promise.all(from.map((i) => call('list', [i, PAGE])))).flatMap((r) => [...r[0]]).map((r) => ({ id: Number(r[0]), inner: r[1], amount: r[2], owed: r[3], since: Number(r[4]) })); low = rows.length ? rows[0].id : next;
    v = { total: s[0], left: s[1], finish: Number(s[2]), funded: s[3], paid: s[4], stakes: rows, now };
    if (Date.now() - at > 20000) { if (process.env.DELTA_OKB) okb = +process.env.DELTA_OKB; else if (HOME.deltaPool) { const slot = ethers.keccak256(ethers.concat([HOME.deltaPool, ethers.zeroPadValue('0x06', 32)])); const r = XI.decodeFunctionResult('extsload', await provider(HOME).call({ to: PM, data: XI.encodeFunctionData('extsload', [slot]) }))[0], q = Number(BigInt(r) & ((1n << 160n) - 1n)) / 2 ** 96; if (q) okb = 1 / (q * q); } at = Date.now(); }
  } catch (e) { console.error('staking:', e.shortMessage || e.message); } finally { busy = false; }
}
export const view = () => ({ on: have() && !!v, address: HOME.staking ?? null, token: HOME.delta ?? null, okb, ...v });
/** What an amount of DELTA is worth in OKB, for the relay's fee. */
export const worth = (n) => (okb ? (n * BigInt(Math.round(okb * 1e18))) / 10n ** 18n : 0n);
const SAY = { Gone: 'That stake has already ended.', NotAllowed: 'That stake is not yours to end.', TooSmall: 'Rewards can be collected once they reach 0.01 OKB. Unstaking pays whatever is there.' };
async function send(f, a) { if (!have() || !rl.me) throw new Error('The relay is off. Send it from your own wallet instead.'); const tx = { to: HOME.staking, data: I.encodeFunctionData(f, a) }; let gas; try { gas = await provider(HOME).estimateGas({ ...tx, from: rl.me.address }); } catch (e) { let n; try { n = I.parseError(e.data || e.info?.error?.data)?.name; } catch {} throw new Error(SAY[n] || 'X Layer refused that. Nothing moved.'); } const t = await rl.me.send({ ...tx, gasLimit: (gas * 13n) / 10n }); return { hash: t.hash }; }
export const claim = (id) => send('claim', [Number(id)]), unstake = (id, secret) => send('unstake', [Number(id), secret]);
