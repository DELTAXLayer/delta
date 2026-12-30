import { world, actor, ethers, E18, Z } from './actor.mjs'; import { ok, done, rejects, art } from './chain.mjs';
const w = await world(8611);
try {
  const A = await actor(w), B = await actor(w), rel = ethers.Wallet.createRandom().address, R = w.addr.router;
  for (const [x, v] of [[A, 20n], [B, 10n]]) { await (await w.pool.shield(Z, v * E18, await x.next(), '0x', { value: v * E18 })).wait(); }
  let r = await A.go(1, { out: { amount: E18 / 10n, to: R, data: await A.launch({}) } }); const token = await w.pad.tokens(0); const t = new ethers.Contract(token, art('MockToken').abi, w.w[0]);
  ok(await t.symbol() === 'TEST' && A.bal(2) > 0n, 'launched from a private note, tokens shielded'); console.log('  private launch gas', r.gasUsed); const info = (await w.pad.page(0, 5))[0]; ok(info.creator >> 160n > 0n, 'creator is a hash, not an address');
  ok(!r.logs.some((l) => JSON.stringify(l).toLowerCase().includes((w.w[0].signer?.address || 'none').toLowerCase())), 'no wallet of the creator in the logs');
  await B.go(1, { out: { amount: E18 / 5n, to: R, data: await B.swap({ tokenOut: token, okbFee: 10n ** 15n, relayer: rel }) } }); const got = B.bal(2); ok(got > 0n && await w.rpc.getBalance(rel) === 10n ** 15n, 'private buy on the curve, relayer paid');
  await rejects(B.go(1, { out: { amount: E18 / 5n, to: R, data: await B.swap({ tokenOut: token, minOut: 1n << 120n }) } }), 'slippage limit', /Slippage/); ok(B.bal(1) === 10n * E18 - E18 / 5n, 'a failed trade costs nothing private');
  const before = B.bal(1); await B.go(2, { out: { amount: got / 2n, to: R, data: await B.swap({ tokenOut: Z, okbFee: 10n ** 14n, relayer: rel }) } }); ok(B.bal(1) > before && B.bal(2) === got - got / 2n, 'private sell on the curve');
  const inner = info.creator, due = await w.pad.owed(inner); const a0 = A.bal(1); await (await w.pad.connect(w.w[3]).claim(inner)).wait(); await A.sync(); ok(due > 0n && A.bal(1) === a0 + due, 'creator fees land in the creator\'s private balance'); await rejects(w.pad.claim.staticCall(inner), 'nothing left to claim');
  // graduate with a private buy that overshoots: the rest comes back
  const cost = await w.pad.costToGraduate(token), a1 = A.bal(1); await A.go(1, { out: { amount: cost + E18, to: R, data: await A.swap({ tokenOut: token }) } }); ok((await w.pad.curves(token)).graduated && a1 - A.bal(1) === cost, 'graduated, overpayment returned privately');
  const p = await w.dex.pools(token); ok(p.okb > 0n && await w.dex.sharesOf(token, Z) === p.shares, 'pool open, liquidity locked');
  const b2 = B.bal(2); await B.go(1, { out: { amount: E18, to: R, data: await B.swap({ tokenOut: token }) } }); ok(B.bal(2) > b2, 'private buy on the DEX');
  await A.go(1, { out: { amount: E18 / 10n, to: R, data: await A.launch({ symbol: 'TWO' }) } }); const two = await w.pad.tokens(1); await B.go(2, { out: { amount: B.bal(2) / 4n, to: R, data: await B.swap({ tokenOut: two }) } }); ok(B.bal(3) > 0n, 'token to token in one private trade');
  await rejects(w.router.onSpend.staticCall(Z, 0n, '0x01'), 'only the pool calls the router'); ok(await w.rpc.getBalance(R) === 0n && await t.balanceOf(R) === 0n, 'router keeps nothing');
  await A.sync(); await B.sync(); ok(await w.rpc.getBalance(w.addr.pool) === A.bal(1) + B.bal(1) && await t.balanceOf(w.addr.pool) === A.bal(2) + B.bal(2), 'pool holds exactly what notes are worth');
  const owed = await w.pad.owed(BigInt(w.treasury)) + await w.pad.owed(info.creator) + await w.pad.owed((await w.pad.page(1, 1))[0].creator); ok(await w.rpc.getBalance(await w.pad.getAddress()) === owed + (await w.pad.curves(two)).okb, 'launchpad holds exactly curves plus fees');
} finally { w.stop(); }
done('market');
