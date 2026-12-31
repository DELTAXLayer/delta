// Deploys DELTA. X Layer: node scripts/deploy.mjs 196      Bridge side on another chain: node scripts/deploy.mjs 8453
// Perps on an existing X Layer deployment: node scripts/deploy.mjs perps, with KEEPER set to the relayer's address.
// Needs DEPLOYER_KEY and, for X Layer, TREASURY (gets half of the 1% launchpad fee; fixed forever). Dry run unless --yes.
import fs from 'node:fs'; import { HOME, FAR } from '../server/config.js'; import { ethers, provider } from '../server/chain.js';
const perps = process.argv[2] === 'perps', id = perps ? 196 : +process.argv[2], yes = process.argv.includes('--yes'), c = [HOME, ...FAR].find((x) => x.id === id); if (!c) throw new Error('chain: 196, 1, 8453 or 42161');
const out = process.env.DEPLOYMENTS || new URL('../deployments', import.meta.url).pathname.replace(/^\/(\w:)/, '$1').replace(/%20/g, ' '); const art = (n) => JSON.parse(fs.readFileSync(new URL('../contracts/out/' + n + '.json', import.meta.url), 'utf8'));
const p = provider(c), w = new ethers.Wallet(process.env.DEPLOYER_KEY, p); let nonce = await p.getTransactionCount(w.address), gas = 0n; const fromBlock = await p.getBlockNumber(); const price = (await p.getFeeData()).gasPrice;
const put = async (n, args = []) => { const a = art(n), f = new ethers.ContractFactory(a.abi, a.bytecode, w), addr = ethers.getCreateAddress({ from: w.address, nonce }); const tx = await f.getDeployTransaction(...args); let g = BigInt((a.bytecode.length / 2) * 230 + 600000); if (n === 'ShieldedPool') g += 2500000n; gas += g; if (yes) { const d = await f.deploy(...args, { nonce }); await d.waitForDeployment(); } nonce++; console.log((yes ? 'deployed ' : 'would be ') + n.padEnd(14), addr); return addr; };
const r = { fromBlock };
if (perps) {
  // Chainlink on X Layer, in the order of MARKETS in lib/perps.js
  const FEEDS = { BTC: '0x4D6f6488a2B3a5f7b088f276887f608a1e9805c4', ETH: '0x8b85b50535551F8E8cDAF78dA235b5Cf1005907b', SOL: '0xF959E1B5cA535C28aD24F7f672Bf1A93900810cF', OKB: '0x4Ff345b18a2bF894F8627F41501FBf30d5C5e7BE' };
  const FI = new ethers.Interface(['function description() view returns (string)', 'function latestRoundData() view returns (uint80,int256,uint256,uint256,uint80)']); for (const [m, a] of Object.entries(FEEDS)) { const d = FI.decodeFunctionResult('description', await p.call({ to: a, data: FI.encodeFunctionData('description') }))[0], x = FI.decodeFunctionResult('latestRoundData', await p.call({ to: a, data: FI.encodeFunctionData('latestRoundData') })); if (d !== m + ' / USD' || x[1] <= 0n) throw new Error('wrong feed for ' + m); console.log(d, Number(x[1]) / 1e8); }
  if (!ethers.isAddress(process.env.KEEPER || '') || !c.pool || !c.treasury) throw new Error('set KEEPER, and deploy the pool first'); const { MARKETS } = await import('../lib/perps.js'); const rest = JSON.parse(fs.readFileSync(out + '/196.json', 'utf8')); Object.assign(r, rest); if (r.perps && !process.argv.includes('--again')) throw new Error('perps are already deployed at ' + r.perps);
  r.perps = await put('Perps', [r.pool, process.env.KEEPER, r.treasury, MARKETS.map((m) => FEEDS[m])]);
} else if (id === 196) {
  if (!ethers.isAddress(process.env.TREASURY || '')) throw new Error('set TREASURY'); r.virtualOkb = (process.env.VIRTUAL_OKB ? ethers.parseEther(process.env.VIRTUAL_OKB) : ethers.parseEther('50')).toString();
  r.poseidon = await put('Poseidon'); r.verifier = await put('StarkVerifier'); r.pool = await put('ShieldedPool', [r.poseidon, r.verifier]); r.launchpad = await put('Launchpad', [r.virtualOkb, process.env.TREASURY, r.pool]); r.dex = ethers.getCreateAddress({ from: r.launchpad, nonce: 1 }); r.router = await put('Router', [r.pool, r.launchpad]); r.lock = await put('HashLock', [r.pool]); r.treasury = process.env.TREASURY;
} else r.lock = await put('HashLock', [ethers.ZeroAddress]);
console.log(`about ${ethers.formatEther(gas * price)} ${c.coin} of gas at the current price; the deployer has ${ethers.formatEther(await p.getBalance(w.address))}`);
if (yes) { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(out + '/' + id + '.json', JSON.stringify(r, null, 2)); console.log('saved', out + '/' + id + '.json'); }
