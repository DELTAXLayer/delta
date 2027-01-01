# DELTA on X Layer

https://deltaxlayer.xyz

A private, post-quantum wallet, DEX, perps, staking, launchpad and bridge that share one shielded balance. See [docs/PROOFS.md](docs/PROOFS.md).

- `contracts/src` StarkVerifier, ShieldedPool, Router, Launchpad, Dex, HashLock, Perps, Staking. No owner or upgrade in any of them. Perps can be closed to new positions for good; closing and withdrawing always work.
- `prover` Rust prover, built to `client/prover.wasm` with `scripts/build-prover.sh`
- `lib` notes, addresses (ML-KEM-768), note tree, trace builder: shared by the site and the tests
- `server` static site, public index, gas relay, bridge solver, perps keeper
- `client` the site

```
node scripts/build.mjs     # compile contracts (solc 0.8.24)
npm test                   # proofs, pool, market, bridge
node _dev/dev.mjs          # everything locally on :8430
node test/browser.mjs      # the site in Chrome, against the dev server (needs puppeteer-core, or PUPPETEER=path)
```

Not audited by an outside firm.

| Variable | For |
|---|---|
| `RELAYER_KEY` | gas relay and perps keeper, needs a little OKB |
| `SOLVER_KEY` | bridge solver, needs inventory on both sides |
| `DATA_PATH` | index file on a persistent volume, for example `/data/delta.json` |
| `X_URL` `GH_URL` `DELTA_MINT` | links |
