// The staking rules, shared by the page and the server. The numbers are the ones fixed in contracts/src/Staking.sol.
export const PERIOD = 604800, MIN_STAKE = 10n ** 18n, MIN_CLAIM = 10n ** 16n;
export const STAKING = ['function claim(uint256 id)', 'function unstake(uint256 id,bytes32 secret)', 'function owing(uint256 id) view returns (uint256)', 'function stakes(uint256) view returns (uint256 inner,bytes32 closeHash,uint128 amount,uint256 acc,uint64 since)', 'function list(uint256 from,uint256 n) view returns (tuple(uint256 id,uint256 inner,uint256 amount,uint256 owed,uint256 since)[])', 'function summary() view returns (uint256 total,uint256 left,uint256 finish,uint256 funded,uint256 paid,uint256 nextId)',
  'event Staked(uint256 indexed id,uint256 indexed inner,uint256 amount)', 'event Claimed(uint256 indexed id,uint256 okb)', 'event Unstaked(uint256 indexed id,uint256 amount,uint256 okb)', 'event Funded(uint256 okb,uint256 finish)', ...['OnlyPool', 'BadOrder', 'TooSmall', 'Gone', 'NotAllowed'].map((e) => `error ${e}()`)];
/** OKB the whole pool of stakers earns each second now, as a number of wei. */
export const perSecond = (v) => { const t = Number(v.finish) - Number(v.now); return t > 0 && BigInt(v.total) ? Number(v.left) / t : 0; };
/** Yearly rate at today's prices, as a fraction; null when it cannot be known. */
export const rate = (v, okbPerDelta) => { const worth = Number(v.total) * okbPerDelta, s = perSecond(v); return worth && s ? (s * 31536000) / worth : null; };
