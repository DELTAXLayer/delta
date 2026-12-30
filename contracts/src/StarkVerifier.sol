// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {K} from "./K.sol";

/// @title StarkVerifier
/// @notice Checks DELTA's spend proofs: a STARK over a 2,048-row trace, with keccak Merkle trees and FRI. The only
/// cryptography here is hashing (keccak-256 and Poseidon), so there is no discrete logarithm for a quantum computer to
/// solve, and no trusted setup. No storage, no owner. The rules checked in `_rules` are listed in docs/PROOFS.md.
contract StarkVerifier {
    uint256 private constant P = K.P;
    uint256 private constant QUERIES = 36;
    uint256 private constant HEAD = 187; // words before the first query
    uint256 private constant PER_QUERY = 74;
    uint256 public constant PROOF_BYTES = 32 * (HEAD + QUERIES * PER_QUERY);

    struct V {
        uint256 z;
        uint256 alpha;
        uint256 gamma;
        uint256 b0;
        uint256 b1;
        uint256 b2;
        bytes32 t;
    }

    /// @param h binds the proof to a chain, a pool and everything the transaction does
    /// @param pub root, nullifier 0, nullifier 1, note 0, note 1, asset, amount out: each must already be below the prime
    function verify(bytes32 h, uint256[7] calldata pub, bytes calldata pf) external pure returns (bool) {
        if (pf.length != PROOF_BYTES) return false;
        V memory v;
        bytes32 t = _step(h, pf, 0, 32);
        v.alpha = uint256(t) % P;
        t = _step(t, pf, 32, 32);
        v.z = uint256(t) % P;
        t = _step(t, pf, 64, 22);
        v.gamma = uint256(t) % P;
        t = _step(t, pf, 86, 32);
        v.b0 = uint256(t) % P;
        t = _step(t, pf, 118, 32);
        v.b1 = uint256(t) % P;
        t = _step(t, pf, 150, 32);
        v.b2 = uint256(t) % P;
        t = _step(t, pf, 182, 4);
        t = _step(t, pf, 186, 1);
        if (uint256(t) >> 240 != 0) return false; // 16 bits of work per attempt
        v.t = t;
        return _rules(v, pub, pf) && _queries(v, pf);
    }

    function _step(bytes32 t, bytes calldata pf, uint256 from, uint256 words) private pure returns (bytes32 r) {
        assembly ("memory-safe") {
            let m := mload(0x40)
            mstore(m, t)
            calldatacopy(add(m, 32), add(pf.offset, mul(from, 32)), mul(words, 32))
            r := keccak256(m, add(32, mul(words, 32)))
        }
    }

    function _inv(uint256 a) private pure returns (uint256 r) {
        // Fermat, by square and multiply: no precompile, so this contract depends on nothing but the EVM's arithmetic
        assembly ("memory-safe") {
            let p := 21888242871839275222246405745257275088548364400416034343698204186575808495617
            r := 1
            for { let e := sub(p, 2) } e { e := shr(1, e) } {
                if and(e, 1) { r := mulmod(r, a, p) }
                a := mulmod(a, a, p)
            }
        }
    }

    /// @dev Inverts n words at `at` in place. Any zero makes every result zero; callers rule that out.
    function _batchInv(uint256 at, uint256 n) private pure returns (bool ok) {
        uint256 acc = 1;
        uint256 tmp;
        assembly ("memory-safe") {
            let p := 21888242871839275222246405745257275088548364400416034343698204186575808495617
            tmp := mload(0x40)
            for { let i := 0 } lt(i, n) { i := add(i, 1) } {
                mstore(add(tmp, shl(5, i)), acc)
                acc := mulmod(acc, mload(add(at, shl(5, i))), p)
            }
        }
        ok = acc != 0;
        acc = _inv(acc);
        assembly ("memory-safe") {
            let p := 21888242871839275222246405745257275088548364400416034343698204186575808495617
            for { let i := n } i {} {
                i := sub(i, 1)
                let s := add(at, shl(5, i))
                let x := mload(s)
                mstore(s, mulmod(mload(add(tmp, shl(5, i))), acc, p))
                acc := mulmod(acc, x, p)
            }
        }
    }

    // ------------------------------------------------------------------ the rules, at the random point z

    function _mix(uint256 a, uint256 b, uint256 c) private pure returns (uint256, uint256, uint256) {
        unchecked {
            return (
                addmod(mulmod(a, K.M0, P) + mulmod(b, K.M1, P), mulmod(c, K.M2, P), P),
                addmod(mulmod(a, K.M3, P) + mulmod(b, K.M4, P), mulmod(c, K.M5, P), P),
                addmod(mulmod(a, K.M6, P) + mulmod(b, K.M7, P), mulmod(c, K.M8, P), P)
            );
        }
    }

    function _p5(uint256 a) private pure returns (uint256) {
        uint256 q = mulmod(a, a, P);
        return mulmod(mulmod(q, q, P), a, P);
    }

    function _sub(uint256 a, uint256 b) private pure returns (uint256) {
        unchecked {
            return addmod(a, P - (b % P), P);
        }
    }

    struct S {
        uint256[9] f; // the trace at z
        uint256[7] n; // the trace one row later
        uint256[9] k; // this row's round constants
        uint256 full;
        uint256 part;
        uint256 hold;
        uint256 row0;
        uint256 acc;
        uint256 pow;
        uint256 alpha;
        uint256 L; // where the selector values are
        uint256 zn; // z^2048 - 1
    }

    function _put(S memory s, uint256 x) private pure {
        s.acc = addmod(s.acc, mulmod(x, s.pow, P), P);
        s.pow = mulmod(s.pow, s.alpha, P);
    }


    /// @dev Values at z of the polynomials that are 1 on one row (or one row of every 32) and 0 on the others.
    function _lagrange(S memory s, uint256 z) private pure returns (bool) {
        bytes memory pts = K.PTS;
        uint256 L;
        assembly ("memory-safe") {
            L := add(pts, 32)
        }
        s.L = L;
        uint256 y = z;
        for (uint256 i; i < 6; ++i) y = mulmod(y, y, P); // z^64
        uint256 d = K.POINTS;
        uint256[] memory num = new uint256[](d);
        for (uint256 i; i < 5; ++i) z = i == 0 ? mulmod(y, y, P) : mulmod(z, z, P); // z^2048
        return _lagrange2(s, y, z, num);
    }

    function _lagrange2(S memory s, uint256 y, uint256 zn, uint256[] memory num) private pure returns (bool) {
        uint256 n = num.length;
        uint256 L = s.L;
        zn = addmod(zn, P - 1, P);
        s.zn = zn;
        uint256 a = mulmod(zn, K.INV32, P);
        uint256 b = mulmod(zn, K.N_INV, P);
        uint256 z = s.pow; // set by the caller
        assembly ("memory-safe") {
            let p := 21888242871839275222246405745257275088548364400416034343698204186575808495617
            for { let i := 0 } lt(i, n) { i := add(i, 1) } {
                let at := add(L, shl(5, i))
                let w := mload(at)
                let x := y
                let c := a
                if gt(i, 31) { x := z c := b }
                mstore(add(add(num, 32), shl(5, i)), mulmod(w, c, p))
                mstore(at, addmod(x, sub(p, w), p))
            }
        }
        if (!_batchInv(L, n)) return false;
        assembly ("memory-safe") {
            let p := 21888242871839275222246405745257275088548364400416034343698204186575808495617
            for { let i := 0 } lt(i, n) { i := add(i, 1) } {
                let at := add(L, shl(5, i))
                mstore(at, mulmod(mload(at), mload(add(add(num, 32), shl(5, i))), p))
            }
        }
        return true;
    }

    /// @dev Selectors and round constants that repeat every 32 rows.
    function _periodic(S memory s) private pure {
        bytes memory rcs = K.RCS;
        uint256 L = s.L;
        uint256[9] memory k = s.k;
        uint256 full;
        uint256 part;
        assembly ("memory-safe") {
            let p := 21888242871839275222246405745257275088548364400416034343698204186575808495617
            let c := add(rcs, 32)
            for { let r := 0 } lt(r, 27) { r := add(r, 1) } {
                // full rounds are rows 0-3 and 23-26 and come first in the table
                let isFull := or(lt(r, 4), gt(r, 22))
                let l := mload(add(L, shl(5, r)))
                switch isFull
                case 1 {
                    full := addmod(full, l, p)
                    let q := r
                    if gt(r, 22) { q := sub(r, 19) }
                    let src := add(c, mul(q, 96))
                    for { let j := 0 } lt(j, 96) { j := add(j, 32) } {
                        mstore(add(k, j), addmod(mload(add(k, j)), mulmod(l, mload(add(src, j)), p), p))
                    }
                }
                default {
                    part := addmod(part, l, p)
                    let src := add(add(c, 768), mul(sub(r, 4), 288))
                    for { let j := 0 } lt(j, 288) { j := add(j, 32) } {
                        mstore(add(k, j), addmod(mload(add(k, j)), mulmod(l, mload(add(src, j)), p), p))
                    }
                }
            }
        }
        s.full = full;
        s.part = part;
        s.hold = _sum(L, 27, 4);
        assembly ("memory-safe") {
            full := mload(L)
        }
        s.row0 = full;
    }

    function _sum(uint256 L, uint256 at, uint256 n) private pure returns (uint256 r) {
        assembly ("memory-safe") {
            let p := 21888242871839275222246405745257275088548364400416034343698204186575808495617
            for { let i := 0 } lt(i, n) { i := add(i, 1) } { r := addmod(r, mload(add(L, shl(5, add(at, i)))), p) }
        }
    }

    function _rules(V memory v, uint256[7] calldata pub, bytes calldata pf) private pure returns (bool) {
        S memory s;
        s.pow = v.z;
        if (!_lagrange(s, v.z)) return false;
        s.pow = 1;
        s.alpha = v.alpha;
        for (uint256 i; i < 9; ++i) s.f[i] = _word(pf, 64 + i) % P;
        for (uint256 i; i < 7; ++i) s.n[i] = _word(pf, 73 + i) % P;
        _periodic(s);
        _hashRules(s);
        _noteRules(s);
        _wireRules(s, pub);
        // acc * exempt(z) == q(z) * (z^2048 - 1)
        uint256 e = s.acc;
        uint256 w = K.EXEMPT0;
        for (uint256 i; i < 64; ++i) {
            e = mulmod(e, _sub(v.z, w), P);
            w = mulmod(w, K.G, P);
        }
        uint256 zc = v.z;
        // z^1984 = z^2048 / z^64 without dividing: 1984 = 0b11111000000
        for (uint256 i; i < 6; ++i) zc = mulmod(zc, zc, P);
        uint256 step = zc;
        for (uint256 i; i < 4; ++i) {
            zc = mulmod(zc, zc, P);
            step = mulmod(step, zc, P);
        }
        uint256 q;
        for (uint256 i = 6; i != 0; --i) q = addmod(mulmod(q, step, P), _word(pf, 79 + i), P);
        return e == mulmod(q, s.zn, P);
    }

    function _word(bytes calldata pf, uint256 i) private pure returns (uint256 r) {
        assembly ("memory-safe") {
            r := calldataload(add(pf.offset, shl(5, i)))
        }
    }

    /// @dev Every 32 rows are one Poseidon permutation: 4 full rounds, 57 partial rounds three to a row, 4 full rounds.
    function _hashRules(S memory s) private pure {
        uint256[9] memory f = s.f;
        uint256[9] memory k = s.k;
        uint256 a5 = _p5(addmod(f[0], k[0], P));
        uint256 u1 = addmod(f[1], k[1], P);
        uint256 u2 = addmod(f[2], k[2], P);
        uint256[3] memory full;
        (full[0], full[1], full[2]) = _mix(a5, _p5(u1), _p5(u2));
        uint256 c3;
        uint256 c4;
        {
            uint256 v0;
            (v0, u1, u2) = _mix(a5, u1, u2);
            c3 = mulmod(s.part, _sub(_sub(f[7], v0), k[3]), P);
            (v0, u1, u2) = _mix(_p5(f[7]), addmod(u1, k[4], P), addmod(u2, k[5], P));
            c4 = mulmod(s.part, _sub(_sub(f[8], v0), k[6]), P);
        }
        uint256[3] memory part;
        (part[0], part[1], part[2]) = _mix(_p5(f[8]), addmod(u1, k[7], P), addmod(u2, k[8], P));
        for (uint256 j; j < 3; ++j) {
            uint256 x = mulmod(s.full, _sub(s.n[j], full[j]), P);
            x = addmod(x, mulmod(s.part, _sub(s.n[j], part[j]), P), P);
            _put(s, addmod(x, mulmod(s.hold, _sub(s.n[j], f[j]), P), P));
        }
        _put(s, c3);
        _put(s, c4);
    }

    /// @dev Block tags, the hidden asset, the running balance, and base-4 range checks.
    function _noteRules(S memory s) private pure {
        uint256[9] memory f = s.f;
        uint256[7] memory n = s.n;
        uint256 L = s.L;
        uint256 tag = _sum(L, K.A_TAG1, K.N_TAG1);
        tag = addmod(tag, mulmod(2, _sum(L, K.A_TAG2, K.N_TAG2), P), P);
        tag = addmod(tag, mulmod(3, _sum(L, K.A_TAG3, K.N_TAG3), P), P);
        tag = addmod(tag, mulmod(4, _sum(L, K.A_TAG4, K.N_TAG4), P), P);
        _put(s, _sub(mulmod(s.row0, f[0], P), tag));
        _put(s, _sub(n[6], f[6]));
        {
            uint256 x = _sub(_sum(L, K.A_TAKE, K.N_TAKE), _sum(L, K.A_ADD, K.N_ADD));
            _put(s, addmod(_sub(n[5], f[5]), mulmod(x, f[4], P), P));
        }
        uint256 d = _sub(n[4], mulmod(4, f[4], P));
        uint256 y = mulmod(mulmod(d, _sub(d, 1), P), mulmod(_sub(d, 2), _sub(d, 3), P), P);
        _put(s, mulmod(_sub(1, _sum(L, K.A_RESET, K.N_RESET)), y, P));
        _put(s, mulmod(_sum(L, K.A_ZERO, K.N_ZERO), f[4], P));
    }

    /// @dev How blocks connect: keys, notes, nullifiers, the Merkle paths, and the public values.
    function _wireRules(S memory s, uint256[7] calldata pub) private pure {
        uint256[9] memory f = s.f;
        uint256[7] memory n = s.n;
        uint256 L = s.L;
        {
            uint256 nf = _sum(L, K.A_NFIN, K.N_NFIN);
            uint256 stay = _sub(_sub(1, nf), _sum(L, K.A_KFREE, K.N_KFREE));
            _put(s, addmod(mulmod(stay, _sub(n[3], f[3]), P), mulmod(nf, _sub(n[3], f[1]), P), P));
            uint256 key = _sum(L, K.A_KEY, K.N_KEY);
            _put(s, mulmod(key, _sub(f[1], f[3]), P));
            _put(s, mulmod(key, f[2], P));
            _put(s, mulmod(nf, _sub(f[2], f[3]), P));
        }
        _put(s, mulmod(_sum(L, K.A_M0, K.N_M0), mulmod(_sub(f[3], f[1]), _sub(f[3], f[2]), P), P));
        _put(s, mulmod(_sum(L, K.A_CHAIN, K.N_CHAIN), _sub(n[1], f[0]), P));
        _put(s, mulmod(_sum(L, K.A_MERKLE, K.N_MERKLE), mulmod(_sub(f[0], n[1]), _sub(f[0], n[2]), P), P));
        _put(s, mulmod(_sum(L, K.A_ROOT, K.N_ROOT), mulmod(_sub(f[0], pub[0]), f[5], P), P));
        _put(s, mulmod(_sum(L, K.A_PACK, K.N_PACK), _sub(_sub(f[2], mulmod(f[6], 1 << 128, P)), f[4]), P));
        _put(s, addmod(mulmod(_sum(L, K.A_NF0, 1), _sub(f[0], pub[1]), P), mulmod(_sum(L, K.A_NF1, 1), _sub(f[0], pub[2]), P), P));
        uint256 last = _sum(L, K.A_CM1, 1);
        _put(s, addmod(mulmod(_sum(L, K.A_CM0, 1), _sub(f[0], pub[3]), P), mulmod(last, _sub(f[0], pub[4]), P), P));
        uint256 first = _sum(L, K.A_FIRST, 1);
        _put(s, mulmod(first, f[5], P));
        _put(s, mulmod(last, _sub(f[5], pub[6]), P));
        _put(s, mulmod(mulmod(first, _sub(f[6], pub[5]), P), pub[6], P));
        _put(s, mulmod(_sum(L, K.A_ASSETEND, 1), _sub(f[4], f[6]), P));
    }

    // ------------------------------------------------------------------ the queries

    function _queries(V memory v, bytes calldata pf) private pure returns (bool) {
        (uint256[23] memory gp, uint256[8] memory c) = _constants(v, pf);
        uint256[] memory xs = new uint256[](QUERIES * 2); // index, x
        uint256[] memory iv = new uint256[](QUERIES * 3); // 1/x, 1/(x - z), 1/(x - z g)
        bytes memory wp = K.WP;
        _points(xs, iv, wp, v.z, v.t);
        uint256 at;
        assembly ("memory-safe") {
            at := add(iv, 32)
        }
        if (!_batchInv(at, QUERIES * 3)) return false;
        for (uint256 k; k < QUERIES; ++k) {
            if (!_query(c, gp, xs, iv, wp, pf, k)) return false;
        }
        return true;
    }

    function _constants(V memory v, bytes calldata pf) private pure returns (uint256[23] memory gp, uint256[8] memory c) {
        // powers of gamma, and the two constants they give with the values claimed at z and one row later
                gp[0] = 1;
        for (uint256 i = 1; i < 23; ++i) gp[i] = mulmod(gp[i - 1], v.gamma, P);
        uint256 cz;
        uint256 cg;
        for (uint256 i; i < 9; ++i) cz = addmod(cz, mulmod(gp[i + 1], _word(pf, 64 + i), P), P);
        for (uint256 i; i < 6; ++i) cz = addmod(cz, mulmod(gp[i + 10], _word(pf, 80 + i), P), P);
        for (uint256 i; i < 7; ++i) cg = addmod(cg, mulmod(gp[i + 16], _word(pf, 73 + i), P), P);
        (c[0], c[1], c[2], c[3], c[4]) = (cz, cg, v.b0, v.b1, v.b2);
    }

    /// @dev Where the 36 checks land: domain index, its point x, and the three values to invert for it.
    function _points(uint256[] memory xs, uint256[] memory iv, bytes memory wp, uint256 z, bytes32 t) private pure {
        uint256 gz = mulmod(z, K.G, P);
        assembly ("memory-safe") {
            let p := 21888242871839275222246405745257275088548364400416034343698204186575808495617
            let word
            for { let k := 0 } lt(k, 36) { k := add(k, 1) } {
                if iszero(and(k, 15)) {
                    mstore(0, t)
                    mstore(32, shr(4, k))
                    word := keccak256(0, 64)
                }
                let idx := and(word, 0xffff)
                word := shr(16, word)
                let x := 5
                let e := idx
                for { let w := add(wp, 32) } e { w := add(w, 32) } {
                    if and(e, 1) { x := mulmod(x, mload(w), p) }
                    e := shr(1, e)
                }
                let q := add(add(xs, 32), mul(k, 64))
                mstore(q, idx)
                mstore(add(q, 32), x)
                q := add(add(iv, 32), mul(k, 96))
                mstore(q, x)
                mstore(add(q, 32), addmod(x, sub(p, z), p))
                mstore(add(q, 64), addmod(x, sub(p, gz), p))
            }
        }
    }

    function _query(uint256[8] memory c, uint256[23] memory gp, uint256[] memory xs, uint256[] memory iv, bytes memory wp, bytes calldata pf, uint256 k)
        private
        pure
        returns (bool ok)
    {
        assembly ("memory-safe") {
            let p := 21888242871839275222246405745257275088548364400416034343698204186575808495617
            // climb from a leaf to the cap; returns the next unread calldata position, or 0 if the path is wrong
            function climb(leaf, i, levels, cap, cd) -> r {
                for {} levels { levels := sub(levels, 1) } {
                    let side := shl(5, and(i, 1))
                    mstore(side, leaf)
                    mstore(xor(side, 32), calldataload(cd))
                    leaf := keccak256(0, 64)
                    i := shr(1, i)
                    cd := add(cd, 32)
                }
                if eq(leaf, calldataload(add(cap, shl(5, i)))) { r := cd }
            }
            let base := pf.offset
            let cd := add(base, shl(5, add(187, mul(k, 74))))
            let idx := mload(add(add(xs, 32), mul(k, 64)))
            let x := mload(add(add(xs, 64), mul(k, 64)))
            let ivp := add(add(iv, 32), mul(k, 96))
            let m := mload(0x40)
            // the trace row and the quotient row at x
            calldatacopy(m, cd, 512)
            let a := 0
            let b := 0
            for { let i := 0 } lt(i, 288) { i := add(i, 32) } { a := addmod(a, mulmod(mload(add(gp, add(i, 32))), mload(add(m, i)), p), p) }
            for { let i := 0 } lt(i, 192) { i := add(i, 32) } { a := addmod(a, mulmod(mload(add(gp, add(i, 320))), mload(add(m, add(i, 320))), p), p) }
            for { let i := 0 } lt(i, 224) { i := add(i, 32) } { b := addmod(b, mulmod(mload(add(gp, add(i, 512))), mload(add(m, i)), p), p) }
            a := mulmod(addmod(a, sub(p, mload(c)), p), mload(add(ivp, 32)), p)
            b := mulmod(addmod(b, sub(p, mload(add(c, 32))), p), mload(add(ivp, 64)), p)
            let val := addmod(add(a, b), mload(add(m, 288)), p)
            a := keccak256(m, 320)
            b := keccak256(add(m, 320), 192)
            cd := climb(a, idx, 11, base, add(cd, 512))
            if cd { cd := climb(b, idx, 11, add(base, 1024), cd) }
            // three FRI layers, each folding eight values into one
            let xi := mload(ivp)
            let log := 13
            for { let l := 0 } and(lt(l, 3), gt(cd, 0)) { l := add(l, 1) } {
                let s := shr(log, idx)
                idx := and(idx, sub(shl(log, 1), 1))
                calldatacopy(m, cd, shl(5, s))
                mstore(add(m, shl(5, s)), val)
                calldatacopy(add(m, shl(5, add(s, 1))), add(cd, shl(5, s)), shl(5, sub(7, s)))
                cd := climb(keccak256(m, 256), idx, sub(log, 5), add(base, add(2752, shl(10, l))), add(cd, 224))
                let y0 := mulmod(xi, mload(add(add(wp, 544), shl(5, s))), p) // 1/x of the group's first point
                let bb := mload(add(c, add(64, shl(5, l))))
                let wx := mload(add(wp, 768)) // inverse 8th root of unity
                for { let h := 128 } h { h := shr(1, h) } {
                    let y := mulmod(y0, bb, p)
                    for { let j := m } lt(j, add(m, h)) { j := add(j, 32) } {
                        let q := mload(j)
                        let r := mload(add(j, h))
                        mstore(j, addmod(add(mod(q, p), mod(r, p)), mulmod(add(mod(q, p), sub(p, mod(r, p))), y, p), p))
                        y := mulmod(y, wx, p)
                    }
                    y0 := mulmod(y0, y0, p)
                    bb := mulmod(bb, bb, p)
                    wx := mulmod(wx, wx, p)
                    if eq(h, 32) { h := 0 }
                }
                val := mload(m)
                for { let j := 0 } lt(j, 3) { j := add(j, 1) } {
                    xi := mulmod(xi, xi, p)
                    x := mulmod(x, x, p)
                }
                log := sub(log, 3)
            }
            if cd {
                let f := add(base, 5824)
                let r := calldataload(add(f, 96))
                r := addmod(mulmod(r, x, p), calldataload(add(f, 64)), p)
                r := addmod(mulmod(r, x, p), calldataload(add(f, 32)), p)
                r := addmod(mulmod(r, x, p), calldataload(f), p)
                ok := eq(r, val)
            }
        }
    }
}
