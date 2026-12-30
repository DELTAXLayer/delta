// Shared by the tests: an anvil node on its own port, deploy and call helpers, and one cached prover.
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import { spawn } from 'node:child_process'; import { createRequire } from 'node:module'; import { fileURLToPath } from 'node:url';
import { loadProver } from '../lib/prover.js';
export const root = fileURLToPath(new URL('..', import.meta.url)); const require = createRequire(import.meta.url);
export const ethers = require('../server/ethers.cjs');
export const art = (n) => JSON.parse(fs.readFileSync(path.join(root, 'contracts/out', n + '.json'), 'utf8'));
export const MN = 'test test test test test test test test test test test junk';
export async function chain(port, extra = [], id = 196) {
  const bin = path.join(os.homedir(), '.foundry/bin/anvil' + (process.platform === 'win32' ? '.exe' : ''));
  const p = spawn(bin, ['--port', String(port), '--chain-id', String(id), '--hardfork', 'prague', '--gas-limit', '210000000', '--base-fee', '20000000', '--silent', ...extra], { stdio: 'ignore' });
  const url = 'http://127.0.0.1:' + port; const rpc = new ethers.JsonRpcProvider(url, id, { staticNetwork: true, cacheTimeout: -1, pollingInterval: 50 });
  for (let i = 0; i < 100; i++) { try { await rpc.send('eth_chainId', []); break; } catch { await new Promise((r) => setTimeout(r, 100)); } }
  const w = [0, 1, 2, 3, 4].map((i) => new ethers.NonceManager(ethers.HDNodeWallet.fromPhrase(MN, '', "m/44'/60'/0'/0/" + i).connect(rpc)));
  const deploy = async (n, a = [], from = w[0]) => { const j = art(n); const c = await new ethers.ContractFactory(j.abi, j.bytecode, from).deploy(...a); await c.waitForDeployment(); return c; };
  return { url, rpc, w, deploy, stop: () => p.kill() };
}
let pr; export const prover = async () => (pr ??= await loadProver(fs.readFileSync(path.join(root, 'client/prover.wasm'))));
let n = 0, bad = 0; export const ok = (c, m) => { n++; if (!c) { bad++; console.log('  FAIL', m); } else if (process.env.V) console.log('  ok', m); };
export const done = (name) => { console.log(`${name}: ${n - bad}/${n} passed`); process.exitCode = bad ? 1 : 0; };
export const rejects = async (p, m, re) => { try { await p; ok(false, m + ' (went through)'); } catch (e) { const s = (e.reason || '') + (e.data || e.info?.error?.data || '') + (e.revert?.name || '') + e.message; ok(!re || re.test(s), m + ' (wrong error: ' + s.slice(0, 160) + ')'); } };
