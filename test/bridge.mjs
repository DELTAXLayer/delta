import { world, actor, ethers, E18, Z, abi } from './actor.mjs'; import { ok, done, rejects, chain } from './chain.mjs';
const w = await world(8612), far = await chain(8613, [], 1);
try {
  const A = await actor(w); const FL = await far.deploy('HashLock', [Z]), L = w.lock; const now = async (c) => (await c.rpc.getBlock('latest')).timestamp; const H = (s) => ethers.keccak256(abi.encode(['bytes32'], [s])); const id = async (c, r) => r.logs.map((l) => { try { return c.interface.parseLog(l); } catch {} }).find((e) => e?.name === 'Locked').args;
  const solver = w.w[2], solverAddr = BigInt(await solver.getAddress()), user = BigInt(await far.w[1].getAddress());
  // in: user locks on the far chain, solver locks into the user's private note, user opens it, solver collects
  const secret = ethers.hexlify(await A.me.bridgeSecret(0)), h = H(secret), inn = await A.next();
  const a = await id(FL, await (await FL.connect(far.w[1]).lock(Z, E18, h, await now(far) + 7200, solverAddr, user, abi.encode(['uint256', 'address', 'uint256', 'uint256'], [196, Z, E18 - 1000n, inn]), { value: E18 })).wait());
  const b = await id(L, await (await L.connect(solver).lock(Z, E18 - 1000n, h, await now(w) + 3600, inn, solverAddr, '0x', { value: E18 - 1000n })).wait());
  await rejects(L.claim.staticCall(b.id, ethers.ZeroHash), 'wrong secret'); await rejects(L.refund.staticCall(b.id), 'no early refund');
  await (await L.connect(w.w[4]).claim(b.id, secret)).wait(); await A.sync(); ok(A.bal(1) === E18 - 1000n, 'bridged straight into a private note, sent by a third party');
  const shown = (await L.queryFilter('Claimed', 0))[0].args.secret; const s0 = await far.rpc.getBalance(ethers.toBeHex(solverAddr, 20)); await (await FL.connect(far.w[3]).claim(a.id, shown)).wait(); ok(await far.rpc.getBalance(ethers.toBeHex(solverAddr, 20)) === s0 + E18, 'solver collects with the published secret'); await rejects(FL.claim.staticCall(a.id, shown), 'once only');
  // out: from a private note to the far chain
  const sec2 = ethers.hexlify(await A.me.bridgeSecret(1)), back = await A.next(), t = await now(w);
  const r = await A.go(1, { out: { amount: E18 / 4n, to: w.addr.lock, data: await A.lock(H(sec2), t + 7200, solverAddr, back, [1, Z, E18 / 4n - 1000n, user]) } }); const c = await id(L, r); ok(c.lock === H(sec2) && c.back === back, 'private order placed');
  const d = await id(FL, await (await FL.connect(far.w[2]).lock(Z, E18 / 4n - 1000n, H(sec2), await now(far) + 3600, user, solverAddr, '0x', { value: E18 / 4n - 1000n })).wait()); const u0 = await far.rpc.getBalance(ethers.toBeHex(user, 20)); await (await FL.claim(d.id, sec2)).wait(); ok(await far.rpc.getBalance(ethers.toBeHex(user, 20)) === u0 + E18 / 4n - 1000n, 'arrives on the other chain'); await (await L.claim(c.id, sec2)).wait();
  // nobody answers: the money comes back to a private note
  const back2 = await A.next(), have = A.bal(1); const e = await id(L, await A.go(1, { out: { amount: E18 / 8n, to: w.addr.lock, data: await A.lock(ethers.id('x'), await now(w) + 600, solverAddr, back2, [1, Z, 1n, user]) } }));
  await w.rpc.send('evm_increaseTime', [700]); await w.rpc.send('evm_mine', []); await rejects(L.claim.staticCall(e.id, ethers.ZeroHash), 'late claim'); await (await L.connect(w.w[4]).refund(e.id)).wait(); await A.sync(); ok(A.bal(1) === have, 'unanswered order refunded in private');
  await rejects(FL.lock.staticCall(Z, 1n, h, await now(far) + 60, 1n << 200n, user, '0x', { value: 1n }), 'no private destination on a chain without a pool'); await rejects(L.lock.staticCall(Z, 1n, h, await now(w) + 8 * 86400, user, user, '0x', { value: 1n }), 'at most a week'); await rejects(L.onSpend.staticCall(Z, 1n, '0x', { value: 1n }), 'only the pool');
  ok(await w.rpc.getBalance(w.addr.lock) === 0n && await far.rpc.getBalance(await FL.getAddress()) === 0n, 'locks are empty afterwards');
} finally { w.stop(); far.stop(); }
done('bridge');
