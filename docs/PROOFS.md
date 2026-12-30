# The spend proof

A spend is a STARK over the BN254 scalar field (used only as a large prime field, never as a curve). `lib/trace.js` builds the trace,
`prover/` (Rust, compiled to `client/prover.wasm`) proves it in the browser, `contracts/src/StarkVerifier.sol` checks it.

## Shape
- 2,048 rows, 9 witness columns plus one random masking column. Rows 1,984 to 2,047 are random and carry no rules, so any 64 openings of a column reveal nothing.
- Evaluated on 65,536 points (rate 1/32). Commitments are keccak-256 Merkle trees with a 32-node cap.
- DEEP-ALI with six masked quotient chunks, then FRI folding by 8 three times to a cubic.
- 36 queries and 16 bits of grinding. Under the list-decoding (Johnson) estimate that is 36 x 2.5 + 16 = 106 bits, before the small losses in the full proof bound. Fiat-Shamir is keccak-256.
- 91,232 bytes. The verifier uses about 1.1M gas; a whole private payment is about 4.1M, most of it calldata.

## Columns
`s0 s1 s2` Poseidon state, `K` carried key then note, `R` base-4 range accumulator, `S` running balance, `A` hidden asset id, `t1 t2` partial-round helpers.

## What it proves
62 blocks of 32 rows, one Poseidon permutation each (8 full + 57 partial rounds, the circomlib constants).

| Blocks | Work |
|---|---|
| 0-28 | note 1: key = H1(sk, 0), inner = H2(key, rho), note = H3(inner, asset·2^128 + amount), nullifier = H4(note, sk), 25 Merkle levels |
| 29-57 | note 2, the same |
| 58, 61 | the two new notes |
| 59, 60 | padding |

Rules: the hashes are right; keys, notes and nullifiers are wired together; each path ends at the public root; every amount is below 2^128 and the
asset id below 2^32 (without the second check a note could be reopened as a different asset with a larger amount); amounts in = amounts out + public
amount; the public asset matches when anything leaves.

A note may skip its root check only when the running balance is zero at that point, which is how a single-note spend uses a zero-value dummy.

## Public values
root, two nullifiers, two new notes, asset, amount, plus a digest of chain id, pool, recipient, fee, relayer, deadline, call data and sealed notes.

## What is not post-quantum
X Layer's own transactions and sequencer, the ordinary wallet used to shield or bridge, and the relay's gas key. None of them can spend a note.
