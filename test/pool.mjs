import { world, actor, ethers, E18, Z, W } from './actor.mjs'; import { ok, done, rejects } from './chain.mjs';
const w = await world(8610);
try {
  const A = await actor(w), B = await actor(w), P = W.b32 && 21888242871839275222246405745257275088548364400416034343698204186575808495617n, pool = w.pool;
  await (await pool.shield(Z, 3n * E18, await A.next(), '0x', { value: 3n * E18 })).wait(); await A.sync(); ok(A.bal(1) === 3n * E18, 'shielded OKB'); ok(A.tree.root === await pool.root(), 'same tree as the chain');
  await rejects(pool.shield.staticCall(Z, 2n, 5n, '0x', { value: 1n }), 'OKB must match'); await rejects(pool.shield.staticCall(Z, 0n, 5n, '0x'), 'no empty notes'); await rejects(pool.shield.staticCall(Z, 1n, P, '0x', { value: 1n }), 'inner below the prime');
  // a private payment, with a memo
  const to = await W.decodeAddress(B.me.address); let s = await A.build(1, { send: { to, amount: E18, memo: 'rent, thanks' } }), p = await A.prove(s);
  for (const [k, x] of [['fee', { fee: 1n }], ['to', { to: w.addr.router }], ['relayer', { relayer: w.treasury }], ['deadline', { deadline: s.spend.deadline + 1n }], ['data', { data: '0x01' }], ['sealed', { sealedNotes: [s.spend.sealedNotes[1], s.spend.sealedNotes[0]] }]]) await rejects(A.submit({ spend: { ...s.spend, ...x } }, p), 'changed ' + k, k === 'fee' ? /Amount/ : /BadProof/);
  await rejects(A.submit({ spend: { ...s.spend, nullifiers: [s.spend.nullifiers[0], s.spend.nullifiers[1] + P] } }, p), 'nullifier + prime', /Field/);
  await rejects(A.submit({ spend: { ...s.spend, root: 5n } }, p), 'unknown root', /UnknownRoot/);
  const r = await A.submit(s, p); await A.sync(); await B.sync(); ok(A.bal(1) === 2n * E18 && B.bal(1) === E18, 'private payment arrives'); ok(B.notes[0].memo === 'rent, thanks' && B.notes[0].kind === 'private', 'memo'); console.log('  private payment gas', r.gasUsed);
  ok(!r.logs.some((l) => { const e = pool.interface.parseLog(l); return e.name === 'Out' || (e.name === 'Note' && (e.args.amount || e.args.asset || e.args.inner)); }), 'logs show no amount, asset or owner');
  await rejects(A.submit(s, p), 'replay', /AlreadySpent/); ok(!(await W.recognise(await W.openWallet(new Uint8Array(32).fill(99)), { ...{ index: 0n, note: s.spend.notes[0], asset: 0n, amount: 0n, inner: 0n }, sealed: ethers.getBytes(s.spend.sealedNotes[0]) })), 'strangers cannot read notes');
  // withdraw through a relayer who is paid from the note, from a wallet that never touched A
  const out = ethers.Wallet.createRandom().address, rel = ethers.Wallet.createRandom().address; await B.go(1, { out: { amount: E18 / 2n, to: out, fee: 10n ** 15n, relayer: rel } }, w.w[2]);
  ok(await w.rpc.getBalance(out) === E18 / 2n - 10n ** 15n && await w.rpc.getBalance(rel) === 10n ** 15n, 'withdrawal and relayer fee');
  await rejects(B.go(1, { out: { amount: 1n, to: w.addr.pool } }), 'not to the pool itself', /BadTarget/); await rejects(B.go(1, { out: { amount: 1n, to: out, data: '0x01' } }), 'no call to a plain address', /BadTarget/);
  await rejects(B.go(1, { out: { amount: 1n, to: out }, deadline: 5 }), 'expired', /Expired/);
  // ERC-20s: ordinary, fee-on-transfer without return values, re-entrant
  const T = await w.deploy('MockToken', ['USD']), ta = await T.getAddress(); await (await T.approve(w.addr.pool, 1n << 200n)).wait(); await (await pool.shield(ta, 700n, await A.next(), '0x')).wait(); await (await pool.shield(ta, 800n, await A.next(), '0x')).wait(); await A.sync(); ok(A.bal(2) === 1500n, 'token shielded, id 2');
  await rejects(pool.shield.staticCall(ta, 1n << 128n, 5n, '0x'), 'amount too large'); await A.go(2, { out: { amount: 1400n, to: out } }); ok(await T.balanceOf(out) === 1400n && A.bal(2) === 100n, 'two notes joined, change kept');
  const F = await w.deploy('FeeToken'), fa = await F.getAddress(); await (await F.approve(w.addr.pool, 1n << 200n)).wait(); await (await pool.shield(fa, 1000n, await A.next(), '0x')).wait(); await A.sync(); ok(A.bal(3) === 990n && await F.balanceOf(w.addr.pool) === 990n, 'only what arrived is credited');
  const X = await w.deploy('EvilToken'), xa = await X.getAddress(); await (await pool.shield(xa, 1000n, await A.next(), '0x')).wait(); await A.sync(); ok(await X.blocked() && A.bal(4) === 1000n, 're-entering shield is refused');
  await rejects(pool.shield.staticCall(out, 5n, 5n, '0x'), 'not a token');
  const held = await w.rpc.getBalance(w.addr.pool); await A.sync(); await B.sync(); ok(held === A.bal(1) + B.bal(1), 'pool holds exactly what notes are worth');
  const fresh = await W.openWallet(new Uint8Array(32).fill(1)); await fresh.innerAt(W.GAP); ok(fresh.address === A.me.address, 'same seed, same wallet');
  await rejects(W.decodeAddress(A.me.address.slice(0, 50) + (A.me.address[50] === 'a' ? 'b' : 'a') + A.me.address.slice(51)), 'typo in an address', /typo/);
} finally { w.stop(); }
done('pool');
