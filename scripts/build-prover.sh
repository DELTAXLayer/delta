#!/bin/sh
# Rebuilds client/prover.wasm. The target folder stays outside the project.
cd "$(dirname "$0")/../prover" && CARGO_TARGET_DIR="${TMPDIR:-/tmp}/delta-prover" cargo build --release --target wasm32-unknown-unknown && cp "${TMPDIR:-/tmp}/delta-prover/wasm32-unknown-unknown/release/delta_prover.wasm" ../client/prover.wasm
