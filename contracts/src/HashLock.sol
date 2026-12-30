// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Token} from "./Token.sol";

interface IShield {
    function shield(address token, uint256 amount, uint256 inner, bytes calldata sealedNote) external payable returns (uint256);
}

/// @title HashLock
/// @notice One side of a bridge transfer. The same contract runs on X Layer and on every connected chain. A sender locks
/// funds under the hash of a secret; a solver locks the matching funds on the other chain under the same hash; opening
/// one side publishes the secret that opens the other. If nothing happens, each side goes back after its deadline.
///
/// The bridge has no validators, no multisig, no wrapped tokens and no owner: nobody can move locked funds except to the
/// two destinations fixed when they were locked. The lock is a keccak-256 preimage, which quantum computers do not break
/// the way they break signatures.
///
/// A destination is an address, or, on X Layer, the `inner` of a private note (any number of 2^160 or more), which
/// shields the funds straight into the pool.
contract HashLock {
    using Token for address;

    struct Order {
        address token; // 0 for the chain's own coin
        uint256 amount; // what claiming pays, after any fee the token itself takes
        bytes32 lock; // keccak256(secret)
        uint64 expiry;
        uint256 to; // paid when the secret is shown before expiry
        uint256 back; // paid after expiry
    }

    IShield public immutable pool; // 0 on chains without a pool
    mapping(bytes32 => Order) public orders;
    uint256 public count;

    /// @param terms what the sender wants on the other chain: abi.encode(chainId, token, amount, to)
    event Locked(bytes32 indexed id, bytes32 indexed lock, address token, uint256 amount, uint64 expiry, uint256 to, uint256 back, bytes terms);
    event Claimed(bytes32 indexed id, bytes32 indexed lock, bytes32 secret);
    event Refunded(bytes32 indexed id, bytes32 indexed lock);

    error OnlyPool();
    error BadOrder();
    error WrongSecret();
    error Expired();
    error NotYet();
    error Reentrancy();

    constructor(IShield pool_) {
        pool = pool_;
    }

    modifier nonReentrant() {
        bool busy;
        assembly {
            busy := tload(0)
        }
        if (busy) revert Reentrancy();
        assembly {
            tstore(0, 1)
        }
        _;
        assembly {
            tstore(0, 0)
        }
    }

    /// @notice Lock from an ordinary wallet.
    function lock(address token, uint256 amount, bytes32 hash, uint64 expiry, uint256 to, uint256 back, bytes calldata terms)
        external
        payable
        nonReentrant
        returns (bytes32)
    {
        if (msg.value != (token == address(0) ? amount : 0)) revert BadOrder();
        if (token != address(0)) amount = token.pull(msg.sender, amount);
        return _lock(token, amount, hash, expiry, to, back, terms);
    }

    /// @notice Lock from private notes: the pool calls this with the value of a spend.
    function onSpend(address token, uint256 amount, bytes calldata data) external payable nonReentrant {
        if (msg.sender != address(pool)) revert OnlyPool();
        (bytes32 hash, uint64 expiry, uint256 to, uint256 back, bytes memory terms) = abi.decode(data, (bytes32, uint64, uint256, uint256, bytes));
        _lock(token, amount, hash, expiry, to, back, terms);
    }

    function _lock(address token, uint256 amount, bytes32 hash, uint64 expiry, uint256 to, uint256 back, bytes memory terms) private returns (bytes32 id) {
        if (amount == 0 || hash == 0 || expiry <= block.timestamp || expiry > block.timestamp + 7 days || to == 0 || back == 0) revert BadOrder();
        if ((to >> 160 != 0 || back >> 160 != 0) && address(pool) == address(0)) revert BadOrder();
        id = keccak256(abi.encode(block.chainid, address(this), ++count));
        orders[id] = Order(token, amount, hash, expiry, to, back);
        emit Locked(id, hash, token, amount, expiry, to, back, terms);
    }

    /// @notice Show the secret. Anyone can send this; the funds go where the order says.
    function claim(bytes32 id, bytes32 secret) external nonReentrant {
        Order memory o = orders[id];
        if (o.amount == 0) revert BadOrder();
        if (keccak256(abi.encode(secret)) != o.lock) revert WrongSecret();
        if (block.timestamp >= o.expiry) revert Expired();
        delete orders[id];
        emit Claimed(id, o.lock, secret);
        _pay(o.token, o.amount, o.to);
    }

    /// @notice After expiry, send the funds back. Anyone can send this too.
    function refund(bytes32 id) external nonReentrant {
        Order memory o = orders[id];
        if (o.amount == 0) revert BadOrder();
        if (block.timestamp < o.expiry) revert NotYet();
        delete orders[id];
        emit Refunded(id, o.lock);
        _pay(o.token, o.amount, o.back);
    }

    function _pay(address token, uint256 amount, uint256 to) private {
        if (to >> 160 == 0) {
            token.pay(address(uint160(to)), amount);
        } else if (token == address(0)) {
            pool.shield{value: amount}(token, amount, to, "");
        } else {
            token.allow(address(pool), amount);
            pool.shield(token, amount, to, "");
        }
    }
}
