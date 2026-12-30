// One place for the proof system's shape. scripts/gen.mjs writes the same numbers into the Rust prover and the contract.
export const LOGN = 11, ROWS = 1 << LOGN, LOGD = 16, DOMAIN = 1 << LOGD, QUERIES = 36, LOGCAP = 5, CAP = 1 << LOGCAP, GRIND = 16;
export const COLS = 10, CHUNKS = 6, CHUNK = 1984, NEXT = 7; // columns 0..6 are also opened one row ahead
export const DEPTH = 25, BLOCK = 32, USED = 62 * BLOCK; // rows from USED on are random and carry no rules
export const TAG = { NODE: 0n, KEY: 1n, INNER: 2n, NOTE: 3n, NULL: 4n };
const merkle = []; for (let b = 4; b < 28; b++) for (const o of [0, 29]) merkle.push((b + o) * BLOCK + 31);
export const SEL = { // rows where each rule applies
  add: [64, 992], take: [1856, 1952], reset: [927, 1791, 1887, 1087], zero: [0, 928, 1792, 1888, 1088], nfIn: [96, 1024], kFree: [927],
  key: [0, 928], m0: [128, 1056], chain: [31, 63, 95, 959, 991, 1023], merkle: merkle.sort((a, b) => a - b), root: [927, 1855],
  pack: [64, 992, 1856, 1952], nf0: [127], nf1: [1055], cm0: [1887], cm1: [1983], first: [0], assetEnd: [1104],
};
export const TAGROWS = [[0, 1n], [32, 2n], [64, 3n], [96, 4n], [928, 1n], [960, 2n], [992, 3n], [1024, 4n], [1856, 3n], [1952, 3n]];
