// Runs every suite, four at a time.
import { spawn } from 'node:child_process'; import { fileURLToPath } from 'node:url';
const jobs = [['market'], ['pool'], ['bridge'], ['proofs', 0], ['proofs', 1], ['proofs', 2], ['proofs', 3], ['perps', 0], ['perps', 1], ['perps', 2], ['staking', 0], ['staking', 1]].filter((j) => !process.argv[2] || process.argv.slice(2).includes(j[0])); let failed = 0;
await Promise.all(Array.from({ length: 4 }, async () => { for (let j; (j = jobs.shift());) await new Promise((r) => { const t = Date.now(); const p = spawn(process.execPath, [fileURLToPath(new URL(j[0] + '.mjs', import.meta.url))], { env: { ...process.env, ...(j.length > 1 ? { PART: j[1] } : {}) } }); let o = ''; p.stdout.on('data', (d) => (o += d)); p.stderr.on('data', (d) => (o += d)); p.on('close', (c) => { if (c) failed++; process.stdout.write(o.trimEnd() + ` (${Math.round((Date.now() - t) / 1000)}s)\n`); r(); }); }); }));
process.exitCode = failed ? 1 : 0;
