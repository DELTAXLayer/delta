// Pays the gas for private spends and is repaid from the spend itself. It cannot change one: the proof fixes every field.
import { ethers, provider, sender } from './chain.js'; import { HOME, RELAY_FEE, live } from './config.js'; import { POOL, SPEND, SWAP } from '../lib/abi.js'; import { S } from './indexer.js'; import * as pp from './perps.js'; import * as sk from './staking.js';
const I = new ethers.Interface(POOL), abi = ethers.AbiCoder.defaultAbiCoder(); const eq = (a, b) => a.toLowerCase() === b.toLowerCase();
const M = new ethers.Interface(['function reserved(address) view returns (bool)', 'function quoteSell(address,uint256) view returns (uint256,uint256)', 'function quote(address,bool,uint256) view returns (uint256)', 'error AlreadySpent()', 'error BadProof()', 'error Slippage()', 'error UnknownRoot()', 'error Expired()', 'error NoteExists()', 'error AlreadyGraduated()', 'error NoPool()', 'error BadName()', 'error BadTarget()', 'error Leverage()', 'error TooSmall()', 'error NotAllowed()']);
export let me = null; export const open = () => { if (live() && process.env.RELAYER_KEY) me = sender(HOME, process.env.RELAYER_KEY); return me; };
const SAY = { AlreadySpent: 'Those notes were already spent.', BadProof: 'The proof did not check out. Refresh and try again.', Slippage: 'The price moved past your limit. Nothing was spent.', UnknownRoot: 'The note tree moved. Refresh and try again.', Expired: 'That took too long and expired. Nothing was spent.', NoteExists: 'That note already exists. Try again.', AlreadyGraduated: 'That coin just moved to the DEX. Try again.', NoPool: 'There is no pool for that token.', Leverage: 'Leverage goes from 2x to 50x.', TooSmall: 'That is too small.', NotAllowed: 'New positions are closed.', BadName: 'That name or symbol is not allowed.' };
export const usd = { okb: 0, eth: 0 };
const known = (t) => { const e = Object.entries(HOME.assets).find(([, a]) => eq(a.token, t)); return e && { sym: e[0], dec: e[1].dec }; };
async function worth(token, amount) { // what a fee paid in a token is worth in OKB
  if (token === ethers.ZeroAddress) return amount; if (!amount) return 0n; if (HOME.perps && eq(token, HOME.perps)) return pp.shareWorth(amount); if (HOME.delta && eq(token, HOME.delta) && sk.okb) return sk.worth(amount); const k = known(token); if (k) { const per = k.sym === 'ETH' ? usd.eth : 1; if (!usd.okb || !per) return 0n; return (amount * BigInt(Math.round((per / usd.okb) * 1e9)) * 10n ** 18n) / 10n ** BigInt(k.dec) / 1000000000n; }
  const p = provider(HOME), call = async (to, f, a) => M.decodeFunctionResult(f, await p.call({ to, data: M.encodeFunctionData(f, a) }))[0];
  return (await call(HOME.launchpad, 'reserved', [token])) ? call(HOME.launchpad, 'quoteSell', [token, amount]) : call(HOME.dex, 'quote', [token, false, amount]);
}
/** Move a private creator's fees into their note. The contract only ever pays that note. */
export async function fees(inner) { const L = new ethers.Interface(['function owed(uint256) view returns (uint256)', 'function claim(uint256)']); const owed = L.decodeFunctionResult('owed', await provider(HOME).call({ to: HOME.launchpad, data: L.encodeFunctionData('owed', [inner]) }))[0]; if (owed < RELAY_FEE * 4n) throw new Error('Fees can be collected once they reach ' + ethers.formatEther(RELAY_FEE * 4n) + ' OKB.'); const tx = { to: HOME.launchpad, data: L.encodeFunctionData('claim', [inner]) }; await provider(HOME).estimateGas({ ...tx, from: me.address }); const t = await me.send(tx); return { hash: t.hash }; }
const seen = new Map(); export function limited(ip, max = 20) { const now = Date.now(), l = (seen.get(ip) || []).filter((t) => now - t < 600000); l.push(now); seen.set(ip, l); if (seen.size > 5000) seen.clear(); return l.length > max; }
export async function relay(body) {
  if (!me) throw new Error('The relay is off. Send it from your own wallet instead.');
  const s = abi.decode([SPEND], body.spend)[0], proof = ethers.getBytes(body.proof); if (proof.length !== 91232) throw new Error('That is not a proof.');
  let fee = eq(s.relayer, me.address) && s.fee ? await worth(S.assets[Number(s.asset)] ?? ethers.ZeroAddress, s.fee) : 0n;
  if (s.data !== '0x') { if (![HOME.router, HOME.lock, HOME.perps, HOME.staking].some((a) => a && eq(a, s.to))) throw new Error('The relay only carries DELTA trades, perps, stakes and bridge orders.'); if (eq(s.to, HOME.router) && s.data.startsWith('0x01')) { const w = abi.decode([SWAP], '0x' + s.data.slice(4))[0]; if (eq(w.relayer, me.address)) fee += w.okbFee; } }
  if (fee < (RELAY_FEE * 9n) / 10n) throw new Error('The relay fee is too low. Refresh and try again.');
  const tx = { to: HOME.pool, data: I.encodeFunctionData('spend', [s, proof]) }; let gas;
  try { gas = await provider(HOME).estimateGas({ ...tx, from: me.address }); } catch (e) { const d = e.data || e.info?.error?.data; let n; try { n = M.parseError(d)?.name; } catch {} throw new Error(SAY[n] || 'X Layer refused that transaction. Nothing was spent.'); }
  const t = await me.send({ ...tx, gasLimit: (gas * 12n) / 10n }); return { hash: t.hash };
}
