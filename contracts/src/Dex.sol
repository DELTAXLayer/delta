// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface ILaunchpad {
    function reserved(address token) external view returns (bool);
}

/// @title Dex
/// @notice Constant-product pools (x * y = k) of OKB against one token each, all held in this one contract. Swaps pay
/// 0.3%, which stays in the pool for its liquidity providers. There is no owner, no admin, no protocol fee, no pause and
/// no upgrade: nobody can take OKB or tokens out of a pool except by swapping into it or by burning their own shares.
///
/// Reserves are counted by the contract, not read from balances, so OKB or tokens sent here directly change nothing:
/// they cannot move a price, inflate a share, or block a pool. The first deposit into a pool locks 1000 shares forever,
/// so a pool can never be emptied and its share price never starts from a single share.
///
/// A token made by the DELTA launchpad is reserved until it graduates: only the launchpad can open its pool, at the
/// price its bonding curve ended on, and that first liquidity is locked forever. Nobody can open the pool first or set
/// its price before graduation.
contract Dex {
    uint256 public constant FEE_BPS = 30;
    uint256 public constant BPS = 10_000;
    uint256 public constant LOCKED_SHARES = 1000;
    /// @notice Where locked shares are kept. Nobody can sign for this address, so they can never be withdrawn.
    address public constant LOCKED = address(0);

    struct Pool {
        uint256 okb;
        uint256 tokens;
        uint256 shares;
    }

    struct PoolInfo {
        address token;
        uint256 okb;
        uint256 tokens;
        uint256 shares;
        uint256 locked;
    }

    address public immutable launchpad;
    mapping(address => Pool) public pools;
    mapping(address => mapping(address => uint256)) public sharesOf;
    address[] public tokens;

    event PoolOpened(address indexed token, address indexed by, uint256 okb, uint256 tokens, uint256 shares, bool locked);
    event Added(address indexed token, address indexed by, uint256 okb, uint256 tokens, uint256 shares);
    event Removed(address indexed token, address indexed by, uint256 okb, uint256 tokens, uint256 shares);
    event Swapped(address indexed token, address indexed by, bool buy, uint256 amountIn, uint256 amountOut, uint256 okb, uint256 tokens);

    error Expired();
    error NoPool();
    error PoolExists();
    error Reserved();
    error NotAToken();
    error Amount();
    error Slippage();
    error OnlyLaunchpad();
    error TransferFailed();
    error SendFailed();
    error Reentrancy();

    constructor() {
        launchpad = msg.sender;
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

    modifier live(uint256 deadline) {
        if (block.timestamp > deadline) revert Expired();
        _;
    }

    // ------------------------------------------------------------------ reads

    /// @notice Tokens out for `amountIn` in, after the 0.3% fee. Rounds down, in the pool's favour.
    function amountOut(uint256 amountIn, uint256 reserveIn, uint256 reserveOut) public pure returns (uint256) {
        if (amountIn == 0 || reserveIn == 0 || reserveOut == 0) return 0;
        uint256 inWithFee = amountIn * (BPS - FEE_BPS);
        return (inWithFee * reserveOut) / (reserveIn * BPS + inWithFee);
    }

    /// @notice What a swap would give now: OKB in for tokens if `okbIn`, tokens in for OKB if not.
    function quote(address token, bool okbIn, uint256 amountIn) external view returns (uint256) {
        Pool storage p = pools[token];
        return okbIn ? amountOut(amountIn, p.okb, p.tokens) : amountOut(amountIn, p.tokens, p.okb);
    }

    function poolCount() external view returns (uint256) {
        return tokens.length;
    }

    /// @notice Pools `start` to `start + count - 1`, oldest first.
    function page(uint256 start, uint256 count) external view returns (PoolInfo[] memory out) {
        uint256 n = tokens.length;
        if (start > n) start = n;
        uint256 end = count > n - start ? n : start + count; // no overflow, whatever count is
        out = new PoolInfo[](end > start ? end - start : 0);
        for (uint256 i = start; i < end; i++) {
            address t = tokens[i];
            Pool storage p = pools[t];
            out[i - start] = PoolInfo(t, p.okb, p.tokens, p.shares, sharesOf[t][LOCKED]);
        }
    }

    // ------------------------------------------------------------------ liquidity

    /// @notice Add liquidity. A new pool takes all the OKB sent and up to `tokenMax` tokens and sets the first price;
    /// an existing pool takes them at its current price, and any OKB it does not need is sent back.
    /// @param minShares the fewest shares you accept; this also guards against the price moving before you land
    function addLiquidity(address token, uint256 tokenMax, uint256 minShares, uint256 deadline)
        external
        payable
        nonReentrant
        live(deadline)
        returns (uint256 shares, uint256 okbUsed, uint256 tokensUsed)
    {
        if (msg.value == 0 || tokenMax == 0) revert Amount();
        Pool storage p = pools[token];
        uint256 refund;
        if (p.shares == 0) {
            if (token.code.length == 0) revert NotAToken();
            if (ILaunchpad(launchpad).reserved(token)) revert Reserved();
            tokensUsed = _pull(token, msg.sender, tokenMax);
            okbUsed = msg.value;
            uint256 total = _sqrt(okbUsed * tokensUsed);
            if (total <= LOCKED_SHARES) revert Amount();
            shares = total - LOCKED_SHARES;
            p.okb = okbUsed;
            p.tokens = tokensUsed;
            p.shares = total;
            sharesOf[token][LOCKED] = LOCKED_SHARES;
            tokens.push(token);
            emit PoolOpened(token, msg.sender, okbUsed, tokensUsed, total, false);
        } else {
            uint256 need = _divUp(msg.value * p.tokens, p.okb);
            if (need <= tokenMax) {
                okbUsed = msg.value;
                tokensUsed = _pull(token, msg.sender, need);
            } else {
                tokensUsed = _pull(token, msg.sender, tokenMax);
                okbUsed = (tokensUsed * p.okb) / p.tokens;
                refund = msg.value - okbUsed;
            }
            uint256 byOkb = (okbUsed * p.shares) / p.okb;
            uint256 byTokens = (tokensUsed * p.shares) / p.tokens;
            shares = byOkb < byTokens ? byOkb : byTokens;
            p.okb += okbUsed;
            p.tokens += tokensUsed;
            p.shares += shares;
        }
        if (shares == 0 || shares < minShares) revert Slippage();
        sharesOf[token][msg.sender] += shares;
        emit Added(token, msg.sender, okbUsed, tokensUsed, shares);
        if (refund != 0) _send(msg.sender, refund);
    }

    /// @notice Burn `shares` of your own for your part of the pool's OKB and tokens. Rounds down, in the pool's favour.
    function removeLiquidity(address token, uint256 shares, uint256 minOkb, uint256 minTokens, uint256 deadline)
        external
        nonReentrant
        live(deadline)
        returns (uint256 okbOut, uint256 tokensOut)
    {
        Pool storage p = pools[token];
        if (p.shares == 0) revert NoPool();
        if (shares == 0 || shares > sharesOf[token][msg.sender]) revert Amount();
        okbOut = (shares * p.okb) / p.shares;
        tokensOut = (shares * p.tokens) / p.shares;
        if (okbOut < minOkb || tokensOut < minTokens || (okbOut == 0 && tokensOut == 0)) revert Slippage();
        sharesOf[token][msg.sender] -= shares;
        p.shares -= shares;
        p.okb -= okbOut;
        p.tokens -= tokensOut;
        emit Removed(token, msg.sender, okbOut, tokensOut, shares);
        if (tokensOut != 0) _push(token, msg.sender, tokensOut);
        if (okbOut != 0) _send(msg.sender, okbOut);
    }

    /// @notice Open a graduating launchpad token's pool with the OKB and tokens its curve ended on. Every share is locked.
    function seed(address token, uint256 tokenAmount) external payable nonReentrant returns (uint256 shares) {
        if (msg.sender != launchpad) revert OnlyLaunchpad();
        Pool storage p = pools[token];
        if (p.shares != 0) revert PoolExists();
        uint256 got = _pull(token, msg.sender, tokenAmount);
        if (msg.value == 0 || got == 0) revert Amount();
        shares = _sqrt(msg.value * got);
        if (shares <= LOCKED_SHARES) revert Amount();
        p.okb = msg.value;
        p.tokens = got;
        p.shares = shares;
        sharesOf[token][LOCKED] = shares;
        tokens.push(token);
        emit PoolOpened(token, msg.sender, msg.value, got, shares, true);
    }

    // ------------------------------------------------------------------ swaps

    /// @notice Swap all the OKB sent for at least `minOut` tokens.
    function buy(address token, uint256 minOut, uint256 deadline) external payable nonReentrant live(deadline) returns (uint256 out) {
        Pool storage p = pools[token];
        if (p.shares == 0) revert NoPool();
        out = amountOut(msg.value, p.okb, p.tokens);
        if (out == 0 || out < minOut) revert Slippage();
        p.okb += msg.value;
        p.tokens -= out;
        emit Swapped(token, msg.sender, true, msg.value, out, p.okb, p.tokens);
        _push(token, msg.sender, out);
    }

    /// @notice Swap `amountIn` tokens (approve this contract first) for at least `minOut` OKB.
    function sell(address token, uint256 amountIn, uint256 minOut, uint256 deadline) external nonReentrant live(deadline) returns (uint256 out) {
        Pool storage p = pools[token];
        if (p.shares == 0) revert NoPool();
        if (amountIn == 0) revert Amount();
        uint256 got = _pull(token, msg.sender, amountIn);
        out = amountOut(got, p.tokens, p.okb);
        if (out == 0 || out < minOut) revert Slippage();
        p.tokens += got;
        p.okb -= out;
        emit Swapped(token, msg.sender, false, got, out, p.okb, p.tokens);
        _send(msg.sender, out);
    }

    // ------------------------------------------------------------------ helpers

    /// @dev Pull tokens and count what actually arrived, so a token that keeps a fee on transfer cannot overstate it.
    function _pull(address token, address from, uint256 amount) private returns (uint256) {
        uint256 before = _balance(token);
        (bool ok, bytes memory r) = token.call(abi.encodeWithSelector(0x23b872dd, from, address(this), amount));
        if (!ok || (r.length != 0 && (r.length < 32 || !abi.decode(r, (bool))))) revert TransferFailed();
        return _balance(token) - before;
    }

    function _push(address token, address to, uint256 amount) private {
        (bool ok, bytes memory r) = token.call(abi.encodeWithSelector(0xa9059cbb, to, amount));
        if (!ok || (r.length != 0 && (r.length < 32 || !abi.decode(r, (bool))))) revert TransferFailed();
    }

    function _balance(address token) private view returns (uint256) {
        (bool ok, bytes memory r) = token.staticcall(abi.encodeWithSelector(0x70a08231, address(this)));
        if (!ok || r.length < 32) revert TransferFailed();
        return abi.decode(r, (uint256));
    }

    function _send(address to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert SendFailed();
    }

    function _divUp(uint256 a, uint256 b) private pure returns (uint256) {
        return a == 0 ? 0 : (a - 1) / b + 1;
    }

    function _sqrt(uint256 y) private pure returns (uint256 z) {
        if (y > 3) {
            z = y;
            uint256 x = y / 2 + 1;
            while (x < z) {
                z = x;
                x = (y / x + x) / 2;
            }
        } else if (y != 0) {
            z = 1;
        }
    }
}
