// The contract surface the wallet and server use.
export const SPEND = 'tuple(uint256 root,uint256[2] nullifiers,uint256[2] notes,uint32 asset,uint256 amount,address to,uint256 fee,address relayer,uint64 deadline,bytes data,bytes[2] sealedNotes)';
export const POOL = [`function spend(${SPEND} s, bytes proof)`, `function digest(${SPEND} s) view returns (bytes32)`, 'function shield(address token,uint256 amount,uint256 inner,bytes sealedNote) payable returns (uint256)', 'function root() view returns (uint256)', 'function size() view returns (uint256)', 'function isRoot(uint256) view returns (bool)', 'function spent(uint256) view returns (bool)', 'function tokens(uint256) view returns (address)', 'function tokenCount() view returns (uint256)', 'function assetOf(address) view returns (uint32)',
  'event Asset(uint32 indexed id, address token)', 'event Note(uint256 indexed index, uint256 note, uint32 asset, uint256 amount, uint256 inner, bytes sealedNote)', 'event Spent(uint256 indexed nullifier0, uint256 indexed nullifier1, uint256 root)', 'event Out(uint32 indexed asset, uint256 amount, address indexed to, uint256 fee)'];
export const SWAP = 'tuple(address tokenOut,uint256 minOut,uint256 okbFee,address relayer,uint256 inner,uint64 deadline)';
export const LAUNCH = 'tuple(string name,string symbol,string about,uint256 creator,uint256 minOut,uint256 inner,uint64 deadline)';
export const LOCK = ['bytes32', 'uint64', 'uint256', 'uint256', 'bytes'];
export const TERMS = ['uint256', 'address', 'uint256', 'uint256']; // chain id, token, amount, destination
