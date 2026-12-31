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

/// @dev A Chainlink feed whose price the tests set.
contract MockFeed {
    uint8 public constant decimals = 8;
    int256 public answer;
    uint256 public at;
    bool public dead;
    constructor(int256 a) { answer = a; at = block.timestamp; }
    function set(int256 a) external { answer = a; at = block.timestamp; }
    function setAt(uint256 t) external { at = t; }
    function kill() external { dead = true; }
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) { require(!dead); return (1, answer, at, at, 1); }
}

interface ITarget { function onSpend(address, uint256, bytes calldata) external payable; }
interface IT20 { function transfer(address, uint256) external returns (bool); function transferFrom(address, address, uint256) external returns (bool); }

/// @dev Stands in for the shielded pool where a test needs thousands of trades: same calls, no proofs.
contract MockNotes {
    mapping(uint256 => mapping(address => uint256)) public notes;
    bool public broken;
    function setBroken(bool b) external { broken = b; }
    function shield(address token, uint256 amount, uint256 inner, bytes calldata) external payable returns (uint256) {
        require(!broken, "broken");
        if (token == address(0)) require(msg.value == amount); else IT20(token).transferFrom(msg.sender, address(this), amount);
        notes[inner][token] += amount;
        return 0;
    }
    function spend(address to, address token, uint256 amount, bytes calldata data) external payable {
        if (token == address(0)) ITarget(to).onSpend{value: msg.value}(token, msg.value, data);
        else { IT20(token).transfer(to, amount); ITarget(to).onSpend(token, amount, data); }
    }
    receive() external payable {}
}
