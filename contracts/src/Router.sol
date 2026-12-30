// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Token} from "./Token.sol";

interface IShieldedPool {
    function shield(address token, uint256 amount, uint256 inner, bytes calldata sealedNote) external payable returns (uint256);
}

interface IDex {
    function buy(address token, uint256 minOut, uint256 deadline) external payable returns (uint256);
    function sell(address token, uint256 amountIn, uint256 minOut, uint256 deadline) external returns (uint256);
}

interface ILaunchpad {
    function dex() external view returns (IDex);
    function reserved(address token) external view returns (bool);
    function buy(address token, uint256 minTokensOut, uint256 deadline) external payable returns (uint256, uint256);
    function sell(address token, uint256 amount, uint256 minOkbOut, uint256 deadline) external returns (uint256);
    function launch(string calldata name, string calldata symbol, string calldata about, uint256 creator, uint256 minTokensOut, uint256 deadline)
        external
        payable
        returns (address, uint256, uint256);
}

/// @title Router
/// @notice Trades and launches paid from private notes. The pool sends the value here with a spend proof; the router
/// trades on the launchpad curve or the DEX and shields what comes back into the trader's next note, all in one
/// transaction. The chain sees a trade and its size, made by this contract, and nothing that says for whom.
/// Holds nothing between transactions; no owner.
contract Router {
    using Token for address;

    struct Swap {
        address tokenOut; // 0 for OKB
        uint256 minOut;
        uint256 okbFee; // to `relayer`, taken from the OKB side of the trade
        address relayer;
        uint256 inner; // who gets the result
        uint64 deadline;
    }

    struct Launch {
        string name;
        string symbol;
        string about;
        uint256 creator; // `inner` that will collect the creator's fees
        uint256 minOut;
        uint256 inner; // who gets the tokens bought at launch
        uint64 deadline;
    }

    IShieldedPool public immutable pool;
    ILaunchpad public immutable launchpad;
    IDex public immutable dex;

    error OnlyPool();
    error Slippage();
    error BadOrder();

    constructor(IShieldedPool pool_, ILaunchpad launchpad_) {
        pool = pool_;
        launchpad = launchpad_;
        dex = launchpad_.dex();
    }

    receive() external payable {}

    function onSpend(address token, uint256 amount, bytes calldata data) external payable {
        if (msg.sender != address(pool)) revert OnlyPool();
        if (data[0] == 0x01) _swap(token, amount, abi.decode(data[1:], (Swap)));
        else if (data[0] == 0x02 && token == address(0)) _launch(amount, abi.decode(data[1:], (Launch)));
        else revert BadOrder();
    }

    function _swap(address token, uint256 amount, Swap memory s) private {
        if (token == s.tokenOut) revert BadOrder();
        uint256 okb = amount;
        if (token != address(0)) {
            bool curve = launchpad.reserved(token);
            token.allow(curve ? address(launchpad) : address(dex), amount);
            okb = curve ? launchpad.sell(token, amount, 0, s.deadline) : dex.sell(token, amount, 0, s.deadline);
        }
        if (s.okbFee != 0) {
            if (s.okbFee >= okb) revert Slippage();
            okb -= s.okbFee;
            address(0).pay(s.relayer, s.okbFee);
        }
        if (s.tokenOut == address(0)) {
            if (okb < s.minOut) revert Slippage();
            pool.shield{value: okb}(address(0), okb, s.inner, "");
            return;
        }
        uint256 out;
        uint256 refund;
        if (launchpad.reserved(s.tokenOut)) (out, refund) = launchpad.buy{value: okb}(s.tokenOut, s.minOut, s.deadline);
        else out = dex.buy{value: okb}(s.tokenOut, s.minOut, s.deadline);
        _back(s.tokenOut, out, refund, s.inner);
    }

    function _launch(uint256 amount, Launch memory l) private {
        (address token, uint256 out, uint256 refund) =
            launchpad.launch{value: amount}(l.name, l.symbol, l.about, l.creator, l.minOut, l.deadline);
        _back(token, out, refund, l.inner);
    }

    /// @dev Both notes can share `inner`: they differ in asset, so they are different notes with different nullifiers.
    function _back(address token, uint256 out, uint256 refund, uint256 inner) private {
        if (out != 0) {
            token.allow(address(pool), out);
            pool.shield(token, out, inner, "");
        }
        if (refund != 0) pool.shield{value: refund}(address(0), refund, inner, "");
    }
}
