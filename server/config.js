// Where everything is. deployments/<chainId>.json is written by scripts/deploy.mjs; environment variables override.
import fs from 'node:fs'; import path from 'node:path'; import { fileURLToPath } from 'node:url';
export const ROOT = fileURLToPath(new URL('..', import.meta.url)); const env = process.env;
const dep = (id) => { try { return JSON.parse(fs.readFileSync(path.join(env.DEPLOYMENTS || path.join(ROOT, 'deployments'), id + '.json'), 'utf8')); } catch { return {}; } };
const NATIVE = '0x0000000000000000000000000000000000000000'; const list = (v, d) => (v ? v.split(',').map((s) => s.trim()) : d);
const chain = (id, name, coin, rpc, explorer, assets, extra = {}) => ({ id, name, coin, rpc: list(env['RPC_' + id], rpc), explorer, assets, blockSpan: 1000, confirm: 3, ...dep(id), ...extra });
// Bridge assets are only paired like for like: the same dollar or the same ether on both sides.
export const HOME = chain(196, 'X Layer', 'OKB', ['https://rpc.xlayer.tech', 'https://xlayerrpc.okx.com'], 'https://web3.okx.com/explorer/x-layer/evm', {
  ETH: { token: '0xE7B000003A45145decf8a28FC755aD5eC5EA025A', dec: 18, label: 'xETH' }, USDT: { token: '0x779Ded0c9e1022225f8E0630b35a9b54bE713736', dec: 6, label: 'USDT0' }, USDC: { token: '0xB6CEceAB302E2E4948951eE7843FC24E92933061', dec: 6, label: 'USDC' } }, { blockSpan: 100, confirm: 5 });
export const FAR = [
  chain(1, 'Ethereum', 'ETH', ['https://ethereum-rpc.publicnode.com'], 'https://etherscan.io', { ETH: { token: NATIVE, dec: 18, label: 'ETH' }, USDT: { token: '0xdAC17F958D2ee523a2206206994597C13D831ec7', dec: 6, label: 'USDT' }, USDC: { token: '0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48', dec: 6, label: 'USDC' } }, { confirm: 4 }),
  chain(8453, 'Base', 'ETH', ['https://base-rpc.publicnode.com', 'https://mainnet.base.org'], 'https://basescan.org', { ETH: { token: NATIVE, dec: 18, label: 'ETH' }, USDC: { token: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913', dec: 6, label: 'USDC' } }, { confirm: 10 }),
  chain(42161, 'Arbitrum', 'ETH', ['https://arbitrum-one-rpc.publicnode.com', 'https://arb1.arbitrum.io/rpc'], 'https://arbiscan.io', { ETH: { token: NATIVE, dec: 18, label: 'ETH' }, USDT: { token: '0xFd086bC7CD5C481DCC9C85ebE478A1C0b69FCbb9', dec: 6, label: 'USDT0' }, USDC: { token: '0xaf88d065e77c8cC2239327C5EDb3A432268e5831', dec: 6, label: 'USDC' } }, { confirm: 40 }),
];
if (env.BRIDGE_JSON) { const o = JSON.parse(env.BRIDGE_JSON); if (o.home) Object.assign(HOME.assets, o.home); if (o.far) FAR.splice(0, FAR.length, ...o.far.map((f) => ({ blockSpan: 1000, confirm: 0, ...f }))); if (o.confirm !== undefined) HOME.confirm = o.confirm; }
export const PORT = +(env.PORT || 8430), DATA = env.DATA_PATH || path.join(ROOT, 'data.json');
export const LINKS = { x: env.X_URL || 'https://x.com/DELTAXLayer', github: env.GH_URL || 'https://github.com/DELTAXLayer/delta', mint: env.DELTA_MINT || '', site: env.SITE_URL || 'https://deltaxlayer.xyz' };
export const RELAY_FEE = BigInt(env.RELAY_FEE || 500000000000000n); // 0.0005 OKB, a few times what a spend costs
export const live = () => !!(HOME.pool && HOME.router && HOME.launchpad && HOME.lock);
