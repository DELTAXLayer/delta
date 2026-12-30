export const hex = (b) => { let s = ''; for (const x of b) s += x.toString(16).padStart(2, '0'); return s; };
export const unhex = (s) => { s = s.replace(/^0x/, ''); const o = new Uint8Array(s.length / 2); for (let i = 0; i < o.length; i++) o[i] = parseInt(s.substr(2 * i, 2), 16); return o; };
export const word = (v) => unhex(BigInt(v).toString(16).padStart(64, '0'));
export const toBig = (b) => (b.length ? BigInt('0x' + hex(b)) : 0n);
export const concat = (...a) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };
export const b32 = (v) => '0x' + BigInt(v).toString(16).padStart(64, '0');
