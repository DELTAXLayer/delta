// Proving happens here, on this device, off the page's thread. The trace never leaves the browser.
import { loadProver } from '/lib/prover.js';
const ready = fetch('/prover.wasm').then((r) => r.arrayBuffer()).then(loadProver);
onmessage = async (e) => { const { id, cols, pubs, digest } = e.data; try { const p = (await ready)(cols, pubs, digest); postMessage({ id, proof: p }, [p.buffer]); } catch (x) { postMessage({ id, error: x.message }); } };
