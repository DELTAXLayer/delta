import { concat, word } from './bytes.js';
import { ROWS } from './params.js';
/** Load prover.wasm once; the returned function turns a trace into proof bytes. */
export async function loadProver(bytes) {
  const { instance } = await WebAssembly.instantiate(bytes, {}); const x = instance.exports;
  return (cols, pubs, pubHash, force = false) => {
    const seed = crypto.getRandomValues(new Uint8Array(32)); const n = 32 * (9 + 9 * ROWS), cap = 120000;
    const a = x.alloc(n), o = x.alloc(cap);
    const m = new Uint8Array(x.memory.buffer); m.set(concat(seed, pubHash, ...pubs.map(word)), a); let at = a + 288;
    for (const c of cols) for (const v of c) { m.set(word(v), at); at += 32; }
    const len = x.prove(a, o, force ? 1 : 0); const out = new Uint8Array(x.memory.buffer, o, len).slice();
    new Uint8Array(x.memory.buffer, a, n).fill(0); x.dealloc(a, n); x.dealloc(o, cap);
    if (!len) throw new Error('these notes do not balance');
    return out;
  };
}
