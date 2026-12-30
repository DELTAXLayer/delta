// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {LaunchToken} from "./LaunchToken.sol";
import {Dex} from "./Dex.sol";

interface IPool {
    function shield(address token, uint256 amount, uint256 inner, bytes calldata sealedNote) external payable returns (uint256);
}

/// @title Launchpad
/// @notice Launch a token on a bonding curve priced in OKB; when the curve sells out, the token graduates to a Dex
/// pool whose liquidity is locked forever.
///
/// Every token has a fixed supply of 1,000,000,000, all created at launch and held here. 800,000,000 are sold on the
/// curve and 200,000,000 are kept for the pool. The curve is constant product over virtual reserves: it starts with
/// `virtualOkb` OKB against 1,066,666,666.67 tokens, a number chosen so that the pool opens at exactly the price the
/// curve ended on. Selling out the curve raises 3 x `virtualOkb` of OKB, and all of it goes into the pool.
///
/// Every curve trade pays a 1% fee in OKB, charged once: half to the token's creator and half to the DELTA treasury,
/// both collected with withdraw() (pull payments, so no transfer to them can block a trade). There is no other fee.
///
/// A creator can stay private. launch() takes a creator key: 0 means the caller's address; a number above 2^160 is the
/// `inner` of a private note, and claim() then shields that creator's fees into the pool. Anyone may call claim(), since
/// the money can only go to the note's owner.
///
/// There is no owner and no admin: no pause, no upgrade, and no way for anyone to withdraw the OKB or tokens backing a
/// curve. The treasury address and `virtualOkb` are fixed when this contract is deployed.
contract Launchpad {
    uint256 public constant SUPPLY = 1_000_000_000 ether;
    uint256 public constant SALE = 800_000_000 ether;
    uint256 public constant LIQUIDITY = 200_000_000 ether;
    /// @dev SALE^2 / (SALE - LIQUIDITY), rounded up: the virtual token reserve that makes the pool open at the curve's last price
    uint256 public constant VIRTUAL_TOKENS = 1_066_666_666_666_666_666_666_666_667;
    uint256 public constant FEE_BPS = 100;
    uint256 public constant BPS = 10_000;

    uint256 public immutable virtualOkb;
    uint256 public immutable k;
    address public immutable treasury;
    Dex public immutable dex;
    IPool public immutable pool;

    struct Curve {
        uint256 creator;
        uint64 created;
        bool graduated;
        uint256 sold;
        uint256 okb;
    }

    struct Info {
        address token;
        uint256 creator;
        uint64 created;
        bool graduated;
        uint256 sold;
        uint256 okb;
        string name;
        string symbol;
        string about;
    }

    mapping(address => Curve) public curves;
    /// @notice What the creator wrote about the token, at most 280 bytes.
    mapping(address => string) public about;
    /// @notice OKB from fees waiting for its owner to withdraw it.
    mapping(uint256 => uint256) public owed;
    address[] public tokens;

    event Launched(address indexed token, uint256 indexed creator, string name, string symbol);
    event Traded(address indexed token, address indexed trader, bool buy, uint256 okb, uint256 tokens, uint256 fee, uint256 sold, uint256 curveOkb);
    event Graduated(address indexed token, uint256 okb, uint256 tokens, uint256 shares);
    event Claimed(uint256 indexed inner, uint256 amount);
    event Withdrawn(address indexed owner, address indexed to, uint256 amount);

    error Expired();
    error UnknownToken();
    error AlreadyGraduated();
    error BadName();
    error Amount();
    error Slippage();
    error SendFailed();
    error Reentrancy();

    constructor(uint256 virtualOkb_, address treasury_, IPool pool_) {
        require(virtualOkb_ >= 0.01 ether && virtualOkb_ <= 10000 ether && treasury_ != address(0), "launchpad: config");
        virtualOkb = virtualOkb_;
        k = virtualOkb_ * VIRTUAL_TOKENS;
        treasury = treasury_;
        dex = new Dex();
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

    modifier live(uint256 deadline) {
        if (block.timestamp > deadline) revert Expired();
        _;
    }

    // ------------------------------------------------------------------ launch and trade

    /// @notice Make a token and, with any OKB sent, buy some of it first, in the same transaction.
    /// @param name_ 1 to 32 printable ASCII characters
    /// @param symbol_ 1 to 10 letters and digits
    /// @param about_ up to 280 bytes, shown as plain text
    /// @param creator 0 for the caller, or the `inner` of a private note
    function launch(string calldata name_, string calldata symbol_, string calldata about_, uint256 creator, uint256 minTokensOut, uint256 deadline)
        external
        payable
        nonReentrant
        live(deadline)
        returns (address token, uint256 tokensOut, uint256 refund)
    {
        _checkText(bytes(name_), 32, false);
        _checkText(bytes(symbol_), 10, true);
        if (bytes(about_).length > 280) revert BadName();
        if (creator == 0) creator = uint160(msg.sender);
        else if (creator >> 160 == 0) revert BadName();
        token = address(new LaunchToken(name_, symbol_, SUPPLY));
        curves[token] = Curve(creator, uint64(block.timestamp), false, 0, 0);
        if (bytes(about_).length != 0) about[token] = about_;
        tokens.push(token);
        emit Launched(token, creator, name_, symbol_);
        if (msg.value != 0) {
            (tokensOut, refund) = _buy(token, curves[token], msg.value, minTokensOut);
            if (refund != 0) _send(msg.sender, refund);
        }
    }

    /// @notice Buy with all the OKB sent. The buy that sells the curve out takes only the tokens left, pays only for
    /// those, gets the rest of its OKB back, and graduates the token in the same transaction.
    function buy(address token, uint256 minTokensOut, uint256 deadline)
        external
        payable
        nonReentrant
        live(deadline)
        returns (uint256 tokensOut, uint256 refund)
    {
        Curve storage c = _open(token);
        (tokensOut, refund) = _buy(token, c, msg.value, minTokensOut);
        if (refund != 0) _send(msg.sender, refund);
    }

    /// @notice Sell tokens back to the curve (approve this contract first).
    function sell(address token, uint256 amount, uint256 minOkbOut, uint256 deadline)
        external
        nonReentrant
        live(deadline)
        returns (uint256 okbOut)
    {
        Curve storage c = _open(token);
        uint256 fee;
        uint256 gross;
        (okbOut, fee, gross) = _quoteSell(c, amount);
        if (okbOut == 0 || okbOut < minOkbOut) revert Slippage();
        c.sold -= amount;
        c.okb -= gross;
        _fees(c.creator, fee);
        emit Traded(token, msg.sender, false, gross, amount, fee, c.sold, c.okb);
        if (!LaunchToken(token).transferFrom(msg.sender, address(this), amount)) revert Amount();
        _send(msg.sender, okbOut);
    }

    /// @notice Send the fee OKB owed to you to `to`.
    function withdraw(address to) external nonReentrant returns (uint256 amount) {
        amount = owed[uint160(msg.sender)];
        if (amount == 0) revert Amount();
        owed[uint160(msg.sender)] = 0;
        emit Withdrawn(msg.sender, to, amount);
        _send(to, amount);
    }

    /// @notice Shield the fees owed to a private creator into their own note.
    function claim(uint256 inner) external nonReentrant returns (uint256 amount) {
        amount = owed[inner];
        if (amount == 0 || inner >> 160 == 0) revert Amount();
        owed[inner] = 0;
        emit Claimed(inner, amount);
        pool.shield{value: amount}(address(0), amount, inner, "");
    }

    // ------------------------------------------------------------------ reads

    /// @notice True for a token made here that has not graduated yet. Dex lets nobody else open its pool until then.
    function reserved(address token) external view returns (bool) {
        Curve storage c = curves[token];
        return c.creator != 0 && !c.graduated;
    }

    /// @notice What a buy with `okbIn` would do now: tokens out, OKB used (fee included), the fee, and the refund.
    function quoteBuy(address token, uint256 okbIn) external view returns (uint256 tokensOut, uint256 okbUsed, uint256 fee, uint256 refund) {
        Curve storage c = curves[token];
        if (c.creator == 0 || c.graduated || okbIn == 0) return (0, 0, 0, 0);
        uint256 net;
        (tokensOut, okbUsed, fee, net) = _quoteBuy(c, okbIn);
        refund = okbIn - okbUsed;
    }

    /// @notice What selling `amount` would give now, after the fee, and the fee.
    function quoteSell(address token, uint256 amount) external view returns (uint256 okbOut, uint256 fee) {
        Curve storage c = curves[token];
        if (c.creator == 0 || c.graduated || amount == 0 || amount > c.sold) return (0, 0);
        (okbOut, fee,) = _quoteSell(c, amount);
    }

    /// @notice OKB a buyer would send, fee included, to buy out the rest of the curve and graduate the token.
    function costToGraduate(address token) external view returns (uint256) {
        Curve storage c = curves[token];
        if (c.creator == 0 || c.graduated) return 0;
        uint256 need = _divUp(k, VIRTUAL_TOKENS - SALE);
        uint256 x = virtualOkb + c.okb;
        uint256 net = need > x ? need - x : 0;
        return _divUp(net * BPS, BPS - FEE_BPS);
    }

    /// @notice The curve's price now, in wei per whole token (10^18 units). Zero once the token has graduated: its
    /// price is then the Dex pool's.
    function price(address token) external view returns (uint256) {
        Curve storage c = curves[token];
        if (c.creator == 0 || c.graduated) return 0;
        return ((virtualOkb + c.okb) * 1 ether) / (VIRTUAL_TOKENS - c.sold);
    }

    function tokenCount() external view returns (uint256) {
        return tokens.length;
    }

    /// @notice Tokens `start` to `start + count - 1`, oldest first, with everything a page needs to show them.
    function page(uint256 start, uint256 count) external view returns (Info[] memory out) {
        uint256 n = tokens.length;
        if (start > n) start = n;
        uint256 end = count > n - start ? n : start + count; // no overflow, whatever count is
        out = new Info[](end > start ? end - start : 0);
        for (uint256 i = start; i < end; i++) {
            address t = tokens[i];
            Curve storage c = curves[t];
            out[i - start] = Info(t, c.creator, c.created, c.graduated, c.sold, c.okb, LaunchToken(t).name(), LaunchToken(t).symbol(), about[t]);
        }
    }

    // ------------------------------------------------------------------ inside

    function _open(address token) private view returns (Curve storage c) {
        c = curves[token];
        if (c.creator == 0) revert UnknownToken();
        if (c.graduated) revert AlreadyGraduated();
    }

    /// @dev Tokens out (rounded down) and OKB used. When the buy would take the curve's last token, it takes exactly what
    /// is left and uses only the OKB that costs; `net` is what goes into the curve.
    function _quoteBuy(Curve storage c, uint256 gross) private view returns (uint256 out, uint256 used, uint256 fee, uint256 net) {
        used = gross;
        fee = (gross * FEE_BPS) / BPS;
        net = gross - fee;
        uint256 x = virtualOkb + c.okb;
        uint256 y = VIRTUAL_TOKENS - c.sold;
        out = y - _divUp(k, x + net);
        uint256 left = SALE - c.sold;
        if (out >= left) {
            out = left;
            uint256 need = _divUp(k, VIRTUAL_TOKENS - SALE);
            uint256 netNeeded = need > x ? need - x : 0;
            used = _divUp(netNeeded * BPS, BPS - FEE_BPS);
            if (used > gross) used = gross;
            fee = (used * FEE_BPS) / BPS;
            // used - floor(used * 1%) >= netNeeded, so the curve always gets at least what the last tokens cost
            net = used - fee;
        }
    }

    function _buy(address token, Curve storage c, uint256 gross, uint256 minOut) private returns (uint256 out, uint256 refund) {
        if (gross == 0) revert Amount();
        uint256 used;
        uint256 fee;
        uint256 net;
        (out, used, fee, net) = _quoteBuy(c, gross);
        if (out == 0 || out < minOut) revert Slippage();
        refund = gross - used;
        c.sold += out;
        c.okb += net;
        _fees(c.creator, fee);
        emit Traded(token, msg.sender, true, used, out, fee, c.sold, c.okb);
        if (!LaunchToken(token).transfer(msg.sender, out)) revert Amount();
        if (c.sold == SALE) _graduate(token, c);
    }

    /// @dev OKB out after the fee, the fee, and the OKB that leaves the curve. Never more than the curve holds: selling
    /// back at most what was sold cannot push the virtual OKB below virtualOkb, and rounding is in the curve's favour.
    function _quoteSell(Curve storage c, uint256 amount) private view returns (uint256 out, uint256 fee, uint256 gross) {
        if (amount == 0 || amount > c.sold) revert Amount();
        uint256 x = virtualOkb + c.okb;
        uint256 newX = _divUp(k, VIRTUAL_TOKENS - c.sold + amount);
        gross = x > newX ? x - newX : 0;
        fee = (gross * FEE_BPS) / BPS;
        out = gross - fee;
    }

    function _graduate(address token, Curve storage c) private {
        c.graduated = true;
        uint256 okb = c.okb;
        c.okb = 0;
        if (!LaunchToken(token).approve(address(dex), LIQUIDITY)) revert Amount();
        uint256 shares = dex.seed{value: okb}(token, LIQUIDITY);
        emit Graduated(token, okb, LIQUIDITY, shares);
    }

    function _fees(uint256 creator, uint256 fee) private {
        if (fee == 0) return;
        uint256 half = fee / 2;
        owed[creator] += half;
        owed[uint160(treasury)] += fee - half;
    }

    function _send(address to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert SendFailed();
    }

    function _divUp(uint256 a, uint256 b) private pure returns (uint256) {
        return a == 0 ? 0 : (a - 1) / b + 1;
    }

    /// @dev Printable ASCII only, so no name can hide control or look-alike characters; symbols are letters and digits.
    function _checkText(bytes calldata s, uint256 max, bool symbol) private pure {
        if (s.length == 0 || s.length > max) revert BadName();
        for (uint256 i; i < s.length; i++) {
            bytes1 ch = s[i];
            bool ok = symbol
                ? (ch >= "0" && ch <= "9") || (ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z")
                : ch >= 0x20 && ch <= 0x7e;
            if (!ok) revert BadName();
        }
    }
}
