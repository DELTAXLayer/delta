// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// @dev ERC-20 calls that accept tokens which return nothing (USDT) and count what really arrived.
library Token {
    error TransferFailed();

    function _call(address token, bytes memory data) private {
        (bool ok, bytes memory r) = token.call(data);
        if (!ok || token.code.length == 0 || (r.length != 0 && (r.length < 32 || !abi.decode(r, (bool))))) revert TransferFailed();
    }

    function balance(address token) internal view returns (uint256) {
        (bool ok, bytes memory r) = token.staticcall(abi.encodeWithSelector(0x70a08231, address(this)));
        if (!ok || r.length < 32) revert TransferFailed();
        return abi.decode(r, (uint256));
    }

    function pull(address token, address from, uint256 amount) internal returns (uint256) {
        uint256 before = balance(token);
        _call(token, abi.encodeWithSelector(0x23b872dd, from, address(this), amount));
        return balance(token) - before;
    }

    function push(address token, address to, uint256 amount) internal {
        _call(token, abi.encodeWithSelector(0xa9059cbb, to, amount));
    }

    function allow(address token, address spender, uint256 amount) internal {
        _call(token, abi.encodeWithSelector(0x095ea7b3, spender, amount));
    }

    /// @dev Token address 0 is OKB.
    function pay(address token, address to, uint256 amount) internal {
        if (token == address(0)) {
            (bool ok,) = to.call{value: amount}("");
            if (!ok) revert TransferFailed();
        } else {
            push(token, to, amount);
        }
    }
}
