// Compiles every contract with solc 0.8.24, each with its own settings, in parallel. Output: contracts/out/<Name>.json
import fs from 'node:fs'; import path from 'node:path'; import os from 'node:os'; import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const dir = fileURLToPath(new URL('../contracts/', import.meta.url)); const src = path.join(dir, 'src'), out = path.join(dir, 'out');
const solc = process.env.SOLC || [path.join(process.env.APPDATA || '', 'svm/0.8.24/solc-0.8.24'), path.join(os.homedir(), '.svm/0.8.24/solc-0.8.24')].flatMap((p) => [p, p + '.exe']).find((p) => fs.existsSync(p));
export const JOBS = [['Poseidon.sol', false, 200], ['StarkVerifier.sol', true, 2000], ['ShieldedPool.sol', false, 400], ['Dex.sol', false, 400], ['Launchpad.sol', true, 400], ['Router.sol', false, 400], ['HashLock.sol', false, 400], ['Perps.sol', true, 200], ['Staking.sol', true, 400], ['Mocks.sol', false, 200]];
export const standardJson = (file, viaIR, runs) => {
  const sources = {}; const add = (f) => { if (sources[f]) return; const content = fs.readFileSync(path.join(src, f), 'utf8').replace(/\r\n/g, '\n'); sources[f] = { content }; for (const m of content.matchAll(/from "\.\/([^"]+)"/g)) add(m[1]); }; add(file);
  return { language: 'Solidity', sources, settings: { evmVersion: 'cancun', viaIR, optimizer: { enabled: true, runs }, outputSelection: { '*': { '*': ['abi', 'evm.bytecode.object', 'evm.deployedBytecode.object'] } } } };
};
const run = ([file, ir, runs]) => new Promise((ok, no) => {
  const p = spawn(solc, ['--standard-json'], { stdio: ['pipe', 'pipe', 'inherit'] }); let o = ''; p.stdout.on('data', (d) => (o += d)); p.on('error', no);
  p.on('close', () => { const j = JSON.parse(o); const e = (j.errors || []).filter((x) => x.severity === 'error'); if (e.length) return no(new Error(e.map((x) => x.formattedMessage).join('\n')));
    for (const x of j.errors || []) if (!/SPDX|transient/.test(x.message)) console.log(x.formattedMessage);
    for (const [name, c] of Object.entries(j.contracts[file])) { const size = c.evm.deployedBytecode.object.length / 2; if (!size) continue; fs.writeFileSync(path.join(out, name + '.json'), JSON.stringify({ abi: c.abi, bytecode: '0x' + c.evm.bytecode.object })); console.log(name.padEnd(18), size, size > 24576 ? 'TOO BIG' : ''); } ok(); });
  p.stdin.end(JSON.stringify(standardJson(file, ir, runs)));
});
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  fs.mkdirSync(out, { recursive: true }); const only = process.argv.slice(2);
  const r = await Promise.allSettled(JOBS.filter((j) => fs.existsSync(path.join(src, j[0])) && (!only.length || only.includes(j[0].replace('.sol', '')))).map(run));
  for (const x of r) if (x.status === 'rejected') { console.error(x.reason.message.slice(0, 4000)); process.exitCode = 1; }
}
