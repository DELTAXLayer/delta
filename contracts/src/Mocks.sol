// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {LaunchToken} from "./LaunchToken.sol";
import {Token} from "./Token.sol";

/// Test helpers only: never deployed to X Layer.
contract MockToken is LaunchToken {
    constructor(string memory s) LaunchToken(s, s, 1e30) {}
}

/// Keeps 1% of every transfer, and returns nothing, like USDT.
contract FeeToken {
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;
    constructor() { balanceOf[msg.sender] = 1e30; }
    function approve(address s, uint256 v) external { allowance[msg.sender][s] = v; }
    function transfer(address to, uint256 v) external { _m(msg.sender, to, v); }
    function transferFrom(address f, address to, uint256 v) external { allowance[f][msg.sender] -= v; _m(f, to, v); }
    function _m(address f, address to, uint256 v) private { balanceOf[f] -= v; balanceOf[to] += v - v / 100; }
}

interface IP { function shield(address, uint256, uint256, bytes calldata) external payable returns (uint256); }

/// Calls shield() again from inside its own transferFrom, to try to be counted twice.
contract EvilToken {
    mapping(address => uint256) public balanceOf;
    bool public swallow;
    bool public blocked;
    constructor() { balanceOf[msg.sender] = 1e30; }
    function approve(address, uint256) external pure returns (bool) { return true; }
    function transfer(address to, uint256 v) external returns (bool) { balanceOf[msg.sender] -= v; balanceOf[to] += v; return true; }
    function transferFrom(address f, address to, uint256 v) external returns (bool) {
        balanceOf[f] -= v; balanceOf[to] += v;
        try IP(to).shield(address(this), v, 12345, "") {} catch { blocked = true; }
        return true;
    }
}
