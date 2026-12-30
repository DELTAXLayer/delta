// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Token} from "./Token.sol";

interface IPoseidon {
    function hash(uint256 tag, uint256 left, uint256 right) external pure returns (uint256);
}

interface IVerifier {
    function verify(bytes32 h, uint256[7] calldata pub, bytes calldata proof) external pure returns (bool);
}

interface ISpendTarget {
    function onSpend(address token, uint256 amount, bytes calldata data) external payable;
}

/// @title ShieldedPool
/// @notice Holds OKB and any ERC-20 as private notes. A note is a hash of its owner's key, a random number, an asset and
/// an amount. Spending one means proving, without saying which, that you own a note in the tree; the proof is a STARK, so
/// neither ownership nor privacy rests on elliptic curves.
///
/// Who sees what: shielding shows the asset and amount going in. A private transfer shows nothing but two nullifiers and
/// two new notes. Taking value out (a withdrawal, a trade, a bridge order) shows the asset and amount going out, but not
/// whose note it came from.
///
/// There is no owner, no admin, no pause, no upgrade and no fee. Funds leave only with a valid proof. Tokens that change
/// balances by themselves (rebasing tokens) must not be shielded: their notes keep the old amounts.
contract ShieldedPool {
    using Token for address;

    uint256 public constant P = 21888242871839275222246405745257275088548364400416034343698204186575808495617;
    uint256 public constant DEPTH = 25;
    uint32 public constant OKB = 1;

    struct Spend {
        uint256 root;
        uint256[2] nullifiers;
        uint256[2] notes;
        uint32 asset; // 0 when nothing leaves the pool
        uint256 amount; // everything that leaves the pool, the relayer's fee included
        address to;
        uint256 fee;
        address relayer;
        uint64 deadline;
        bytes data; // if not empty, `to` is a contract and gets onSpend(token, amount - fee, data)
        bytes[2] sealedNotes; // the new notes, encrypted to their owners
    }

    IPoseidon public immutable poseidon;
    IVerifier public immutable verifier;

    address[] public tokens; // by asset id; id 1 is OKB (address 0), id 0 is unused
    mapping(address => uint32) public assetOf;
    mapping(uint256 => bool) public isRoot;
    mapping(uint256 => bool) public spent;
    mapping(uint256 => bool) public isNote;
    uint256 public root;
    uint256 public size; // leaves used, always even
    uint256[25] private zeros;
    uint256[25] private left;

    event Asset(uint32 indexed id, address token);
    /// @dev asset, amount and inner are zero for notes made inside a private spend
    event Note(uint256 indexed index, uint256 note, uint32 asset, uint256 amount, uint256 inner, bytes sealedNote);
    event Spent(uint256 indexed nullifier0, uint256 indexed nullifier1, uint256 root);
    event Out(uint32 indexed asset, uint256 amount, address indexed to, uint256 fee);

    error Reentrancy();
    error Expired();
    error Amount();
    error Field();
    error UnknownRoot();
    error AlreadySpent();
    error NoteExists();
    error BadProof();
    error BadTarget();
    error Full();

    constructor(IPoseidon poseidon_, IVerifier verifier_) {
        poseidon = poseidon_;
        verifier = verifier_;
        uint256 z;
        for (uint256 i; i < DEPTH; ++i) {
            zeros[i] = z;
            z = poseidon_.hash(0, z, z);
        }
        root = z;
        isRoot[z] = true;
        tokens.push(address(0));
        tokens.push(address(0));
        assetOf[address(0)] = OKB;
        emit Asset(OKB, address(0));
    }

    function _lock() private view returns (uint256 l) {
        assembly {
            l := tload(0)
        }
    }

    function _setLock(uint256 l) private {
        assembly {
            tstore(0, l)
        }
    }

    // ------------------------------------------------------------------ in

    /// @notice Put OKB (token 0, sent with the call) or an ERC-20 (approve first) into a new private note.
    /// @param inner hash of the new owner's key and a random number; only that owner can spend the note
    /// @param sealedNote optional: what the owner needs to find the note, encrypted to them
    function shield(address token, uint256 amount, uint256 inner, bytes calldata sealedNote) external payable returns (uint256 note) {
        // allowed while a spend is calling out (that is how trades come back), never inside another shield
        uint256 l = _lock();
        if (l == 2) revert Reentrancy();
        _setLock(2);
        if (inner == 0 || inner >= P) revert Field();
        uint32 id = assetOf[token];
        if (token == address(0)) {
            if (msg.value != amount) revert Amount();
        } else {
            if (msg.value != 0) revert Amount();
            amount = token.pull(msg.sender, amount);
            if (id == 0) {
                id = uint32(tokens.length);
                tokens.push(token);
                assetOf[token] = id;
                emit Asset(id, token);
            }
        }
        if (amount == 0 || amount >> 128 != 0) revert Amount();
        note = poseidon.hash(3, inner, (uint256(id) << 128) | amount);
        uint256 at = size;
        _insert(note, 0);
        emit Note(at, note, id, amount, inner, sealedNote);
        _setLock(l);
    }

    // ------------------------------------------------------------------ spend

    /// @notice What a proof commits to besides its seven public numbers.
    function digest(Spend calldata s) public view returns (bytes32) {
        return keccak256(
            abi.encode(
                block.chainid, address(this), s.root, s.nullifiers, s.notes, s.asset, s.amount,
                keccak256(abi.encode(s.to, s.fee, s.relayer, s.deadline, keccak256(s.data), keccak256(s.sealedNotes[0]), keccak256(s.sealedNotes[1])))
            )
        );
    }

    /// @notice Spend up to two notes into two new ones, and optionally send some of the value out. Anyone may submit it;
    /// the proof fixes every field, so whoever carries it can change nothing.
    function spend(Spend calldata s, bytes calldata proof) external {
        if (_lock() != 0) revert Reentrancy();
        _setLock(1);
        if (block.timestamp > s.deadline) revert Expired();
        if (s.fee > s.amount || s.amount >> 128 != 0) revert Amount();
        if (s.amount == 0 ? s.asset != 0 : (s.asset == 0 || s.asset >= tokens.length)) revert Amount();
        if (!isRoot[s.root]) revert UnknownRoot();
        (uint256 n0, uint256 n1) = (s.nullifiers[0], s.nullifiers[1]);
        if (n0 >= P || n1 >= P || s.notes[0] >= P || s.notes[1] >= P || s.notes[0] == 0 || s.notes[1] == 0) revert Field();
        if (n0 == n1 || spent[n0] || spent[n1]) revert AlreadySpent();
        if (!verifier.verify(digest(s), [s.root, n0, n1, s.notes[0], s.notes[1], s.asset, s.amount], proof)) revert BadProof();
        spent[n0] = true;
        spent[n1] = true;
        emit Spent(n0, n1, s.root);
        uint256 at = size;
        _insert(s.notes[0], s.notes[1]);
        emit Note(at, s.notes[0], 0, 0, 0, s.sealedNotes[0]);
        emit Note(at + 1, s.notes[1], 0, 0, 0, s.sealedNotes[1]);
        if (s.amount != 0) _out(s);
        _setLock(0);
    }

    function _out(Spend calldata s) private {
        address token = tokens[s.asset];
        uint256 net = s.amount - s.fee;
        emit Out(s.asset, net, s.to, s.fee);
        if (s.fee != 0) token.pay(s.relayer == address(0) ? msg.sender : s.relayer, s.fee);
        if (s.data.length != 0) {
            if (s.to.code.length == 0) revert BadTarget();
            if (token == address(0)) {
                ISpendTarget(s.to).onSpend{value: net}(token, net, s.data);
            } else {
                token.push(s.to, net);
                ISpendTarget(s.to).onSpend(token, net, s.data);
            }
        } else if (net != 0) {
            if (s.to == address(0) || s.to == address(this)) revert BadTarget();
            token.pay(s.to, net);
        }
    }

    // ------------------------------------------------------------------ the tree

    /// @dev Leaves go in two at a time. A lone note is paired with 0, which no key can open.
    function _insert(uint256 a, uint256 b) private {
        if (isNote[a] || (b != 0 && isNote[b]) || a == b) revert NoteExists();
        isNote[a] = true;
        if (b != 0) isNote[b] = true;
        uint256 at = size;
        if (at >= 1 << DEPTH) revert Full();
        size = at + 2;
        uint256 cur = poseidon.hash(0, a, b);
        at >>= 1;
        for (uint256 i = 1; i < DEPTH; ++i) {
            if (at & 1 == 0) {
                left[i] = cur;
                cur = poseidon.hash(0, cur, zeros[i]);
            } else {
                cur = poseidon.hash(0, left[i], cur);
            }
            at >>= 1;
        }
        root = cur;
        isRoot[cur] = true;
    }

    function tokenCount() external view returns (uint256) {
        return tokens.length;
    }
}
