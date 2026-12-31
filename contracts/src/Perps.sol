// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface IPerpPool {
    function shield(address token, uint256 amount, uint256 inner, bytes calldata sealedNote) external payable returns (uint256);
}

interface IFeed {
    function decimals() external view returns (uint8);
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
}

/// @title Perps
/// @notice Leveraged longs and shorts opened from, and paid back to, private notes. A position belongs to a hash. The
/// chain shows its market, side and size, and nothing that says whose it is.
///
/// Money: everything is in OKB. Traders trade against one pool that anyone can fund from a private note. A position's
/// largest win is set aside in the pool when it opens, so a win can always be paid. This contract is also the ERC-20
/// that stands for shares of that pool, so shares can be held as private notes too.
///
/// Prices: the keeper fills at a live price seen after the request. The contract refuses any price more than 1% away
/// from Chainlink. If the keeper goes quiet for a minute after a close is asked for, anyone can settle it at Chainlink's
/// price less 0.5%, and anyone can liquidate at Chainlink's price.
///
/// Powers: there is no owner, no upgrade and no way for anyone to take money out except a trader's payout, a
/// depositor's shares, the treasury's fifth of opening fees and the small tips for carrying out orders. The keeper or
/// the treasury can call windDown(), once: no new positions after that, while closing and withdrawing go on as before.
contract Perps {
    // ---------------------------------------------------------------- constants
    uint256 public constant MIN_LEV = 2;
    uint256 public constant MAX_LEV = 50;
    uint256 public constant FEE_BPS = 8; // of size, once to open and once to close
    uint256 public constant TREASURY_BPS = 2000; // of the opening fee; the rest of every fee is the pool's
    uint256 public constant BORROW_PPM_HOUR = 100; // of size, 0.01% an hour, counted by the second
    uint256 public constant MAINT_BPS = 1000; // liquidated once a tenth of the margin is left
    uint256 public constant WIN_X = 9; // the most a position can win, in multiples of its collateral, and never more than its size
    uint256 public constant SIDE_BPS = 3000; // the part of the pool that one side of one market can set aside
    uint256 public constant BAND_BPS = 100; // how far a keeper price can be from Chainlink
    uint256 public constant FALLBACK_BPS = 50; // the cost of settling without the keeper
    uint256 public constant FILL_WINDOW = 60; // seconds
    uint256 public constant MAX_AGE = 15; // of a keeper price, seconds
    uint256 public constant FEED_AGE = 25 hours; // Chainlink writes at least once a day
    uint256 public constant DEAD_FEED = 3 days;
    uint256 public constant EXIT_DELAY = 1 days;
    uint256 public constant DAY_LOSS_BPS = 1500; // if a share loses this much in a day, no new positions until the next
    uint256 public constant TIP = 0.0005 ether; // to whoever fills, and again to whoever settles
    uint256 public constant MIN_COLLATERAL = 0.01 ether;
    uint256 public constant NOTE_GAS = 2_500_000;
    uint256 private constant VIRTUAL = 1e3;
    uint256 private constant P = 21888242871839275222246405745257275088548364400416034343698204186575808495617;

    // ---------------------------------------------------------------- types
    struct Order {
        uint256 inner; // the note that gets the money back
        bytes32 closeHash; // keccak256 of the secret that closes the position
        uint128 collateral;
        uint64 at;
        uint8 market;
        bool long;
        uint8 lev;
        uint128 bound; // worst entry accepted
        uint128 takeProfit; // 0 for none
        uint128 stopLoss; // 0 for none
    }

    struct Position {
        uint256 inner;
        bytes32 closeHash;
        uint128 margin;
        uint128 size;
        uint128 maxWin;
        uint128 entry;
        uint128 takeProfit;
        uint128 stopLoss;
        uint64 openedAt;
        uint64 closeAt; // when closing was asked for; 0 if it was not
        uint8 market;
        bool long;
    }

    struct Exit {
        uint256 inner;
        uint128 shares;
        uint64 readyAt;
    }

    // ---------------------------------------------------------------- state
    IPerpPool public immutable notes;
    address public immutable keeper;
    address public immutable treasury;
    IFeed[] public feeds;

    mapping(uint256 => Order) public orders;
    mapping(uint256 => Position) public positions; // same id as the order it came from
    mapping(uint256 => Exit) public exits;
    uint256 public nextId = 1;
    uint256 public nextExit = 1;

    uint256 public pool; // OKB that belongs to the shares
    uint256 public reserved; // the part of it set aside for open positions
    mapping(uint256 => mapping(bool => uint256)) public sideReserved;
    uint256 public held; // collateral of waiting orders, margin of positions, unpaid tips
    uint256 public treasuryFees;
    uint256 public owedTotal;
    mapping(uint256 => uint256) public owed; // by inner: payouts that could not be made into a note
    mapping(uint256 => uint256) public lastPrice;
    mapping(uint256 => uint256) public lastAt;
    bool public ended;
    uint256 public day;
    uint256 public dayStart; // value of a share when the day began

    // the shares
    string public constant name = "DELTA Perps Pool";
    string public constant symbol = "dPOOL";
    uint8 public constant decimals = 18;
    uint256 public totalSupply;
    mapping(address => uint256) public balanceOf;
    mapping(address => mapping(address => uint256)) public allowance;

    event Transfer(address indexed from, address indexed to, uint256 value);
    event Approval(address indexed owner, address indexed spender, uint256 value);
    event Asked(uint256 indexed id, uint256 indexed inner, uint8 market, bool long, uint256 lev, uint256 collateral, uint256 bound);
    event Dropped(uint256 indexed id, uint8 reason, uint256 back);
    event Opened(uint256 indexed id, uint8 indexed market, bool long, uint256 margin, uint256 size, uint256 entry, uint256 takeProfit, uint256 stopLoss);
    event Closing(uint256 indexed id);
    event Closed(uint256 indexed id, uint8 indexed market, uint8 how, uint256 price, uint256 margin, uint256 payout);
    event Funded(uint256 amount, uint256 shares);
    event ExitAsked(uint256 indexed id, uint256 indexed inner, uint256 shares, uint256 readyAt);
    event Exited(uint256 indexed id, uint256 shares, uint256 amount);
    event Owed(uint256 indexed inner, uint256 amount);
    event Ended();

    error OnlyPool();
    error OnlyKeeper();
    error BadOrder();
    error Leverage();
    error TooSmall();
    error Gone();
    error Wait();
    error Late();
    error PriceAge();
    error PriceBand();
    error Feed();
    error Healthy();
    error Busy();
    error NotAllowed();
    error Slippage();
    error Reentrancy();
    error PayFailed();
    error MoreGas();

    // why an order came back
    uint8 constant TIMED_OUT = 0;
    uint8 constant BOUND = 1;
    uint8 constant ROOM = 2;
    uint8 constant HALTED = 3;
    // how a position ended
    uint8 constant BY_TRADER = 0;
    uint8 constant LIQUIDATED = 1;
    uint8 constant TOOK_PROFIT = 2;
    uint8 constant STOPPED = 3;
    uint8 constant AT_MOST = 4;

    uint256 private _lock = 1;

    modifier guarded() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address notes_, address keeper_, address treasury_, address[] memory feeds_) {
        if (notes_ == address(0) || keeper_ == address(0) || treasury_ == address(0) || feeds_.length == 0 || feeds_.length > 255) revert BadOrder();
        notes = IPerpPool(notes_);
        keeper = keeper_;
        treasury = treasury_;
        for (uint256 i; i < feeds_.length; ++i) {
            if (IFeed(feeds_[i]).decimals() != 8) revert Feed();
            feeds.push(IFeed(feeds_[i]));
        }
        allowance[address(this)][notes_] = type(uint256).max;
        day = block.timestamp / 1 days;
        dayStart = shareValue();
    }

    // ---------------------------------------------------------------- in: only from private notes
    /// @notice The pool calls this with the money of a private spend.
    ///  0x01 opens a position, 0x02 funds the pool, 0x03 gives notice to take pool shares out.
    function onSpend(address token, uint256 amount, bytes calldata data) external payable guarded {
        if (msg.sender != address(notes)) revert OnlyPool();
        if (data[0] == 0x01 && token == address(0)) _ask(amount, data[1:]);
        else if (data[0] == 0x02 && token == address(0)) _fund(amount, data[1:]);
        else if (data[0] == 0x03 && token == address(this)) _askExit(amount, data[1:]);
        else revert BadOrder();
    }

    function _ask(uint256 amount, bytes calldata data) private {
        (uint8 market, bool long, uint8 lev, uint128 bound, uint128 tp, uint128 sl, uint256 inner, bytes32 closeHash) =
            abi.decode(data, (uint8, bool, uint8, uint128, uint128, uint128, uint256, bytes32));
        if (ended) revert NotAllowed();
        if (market >= feeds.length || bound == 0 || inner == 0 || inner >= P || closeHash == 0) revert BadOrder();
        if (lev < MIN_LEV || lev > MAX_LEV) revert Leverage();
        if (amount < MIN_COLLATERAL + 2 * TIP) revert TooSmall();
        if (amount >> 100 != 0) revert BadOrder();
        uint256 id = nextId++;
        uint256 collateral = amount - 2 * TIP;
        held += amount;
        orders[id] = Order(inner, closeHash, uint128(collateral), uint64(block.timestamp), market, long, lev, bound, tp, sl);
        emit Asked(id, inner, market, long, lev, collateral, bound);
    }

    // ---------------------------------------------------------------- filling
    /// @notice Open a position at a price seen after it was asked for, or send its money back.
    function fill(uint256 id, uint256 price, uint256 ts) external guarded {
        if (msg.sender != keeper) revert OnlyKeeper();
        Order memory o = orders[id];
        if (o.inner == 0) revert Gone();
        if (block.timestamp > o.at + FILL_WINDOW) revert Late();
        if (ts <= o.at) revert PriceAge();
        _see(o.market, price, ts);
        _newDay();
        if (ended || shareValue() * 1e4 < dayStart * (1e4 - DAY_LOSS_BPS)) return _drop(id, o, HALTED);
        if (o.long ? price > o.bound : price < o.bound) return _drop(id, o, BOUND);

        uint256 size = uint256(o.collateral) * o.lev;
        uint256 fee = (size * FEE_BPS) / 1e4;
        uint256 cut = (fee * TREASURY_BPS) / 1e4;
        uint256 margin = o.collateral - fee;
        uint256 maxWin = uint256(o.collateral) * WIN_X;
        if (maxWin > size) maxWin = size;
        uint256 newPool = pool + fee - cut;
        uint256 side = sideReserved[o.market][o.long] + maxWin;
        if (reserved + maxWin > newPool || side > (newPool * SIDE_BPS) / 1e4) return _drop(id, o, ROOM);

        delete orders[id];
        pool = newPool;
        treasuryFees += cut;
        reserved += maxWin;
        sideReserved[o.market][o.long] = side;
        held -= fee + TIP;
        positions[id] = Position(o.inner, o.closeHash, uint128(margin), uint128(size), uint128(maxWin), uint128(price), o.takeProfit, o.stopLoss, uint64(block.timestamp), 0, o.market, o.long);
        emit Opened(id, o.market, o.long, margin, size, price, o.takeProfit, o.stopLoss);
        _send(msg.sender, TIP);
    }

    /// @notice Nobody filled an order in time: anyone can send its money back to the trader's private balance.
    function cancel(uint256 id) external guarded {
        Order memory o = orders[id];
        if (o.inner == 0) revert Gone();
        if (block.timestamp <= o.at + FILL_WINDOW) revert Wait();
        _drop(id, o, TIMED_OUT);
    }

    function _drop(uint256 id, Order memory o, uint8 reason) private {
        delete orders[id];
        uint256 back = uint256(o.collateral) + TIP; // one tip pays for this, the other goes home
        held -= back + TIP;
        emit Dropped(id, reason, back);
        _give(o.inner, back);
        _send(msg.sender, TIP);
    }

    // ---------------------------------------------------------------- closing
    /// @notice Ask to close. Whoever knows the secret can send this; the payout can only go to the position's own note.
    ///  It closes at the next price and cannot be taken back.
    function close(uint256 id, bytes32 secret) external guarded {
        Position storage p = positions[id];
        if (p.inner == 0) revert Gone();
        if (keccak256(abi.encode(secret)) != p.closeHash) revert NotAllowed();
        if (p.closeAt != 0) revert Busy();
        p.closeAt = uint64(block.timestamp);
        emit Closing(id);
    }

    /// @notice The keeper ends a position whose close was asked for, or that reached a limit, at a live price.
    function settle(uint256 id, uint256 price, uint256 ts) external guarded {
        if (msg.sender != keeper) revert OnlyKeeper();
        Position memory p = positions[id];
        if (p.inner == 0) revert Gone();
        if (ts <= p.openedAt) revert PriceAge();
        _see(p.market, price, ts);
        int256 e = _equity(p, price);
        uint8 how;
        if (_under(p, e)) how = LIQUIDATED;
        else if (p.closeAt != 0 && ts > p.closeAt) how = BY_TRADER;
        else if (e >= int256(uint256(p.margin) + p.maxWin)) how = AT_MOST;
        else if (p.takeProfit != 0 && (p.long ? price >= p.takeProfit : price <= p.takeProfit)) how = TOOK_PROFIT;
        else if (p.stopLoss != 0 && (p.long ? price <= p.stopLoss : price >= p.stopLoss)) how = STOPPED;
        else revert Healthy();
        _finish(id, p, price, e, how);
    }

    /// @notice No keeper for a minute after a close was asked for: anyone can settle it at Chainlink's price less 0.5%.
    function settleByFeed(uint256 id) external guarded {
        Position memory p = positions[id];
        if (p.inner == 0) revert Gone();
        if (p.closeAt == 0 || block.timestamp <= p.closeAt + FILL_WINDOW) revert Wait();
        (uint256 price, bool fresh) = feedPrice(p.market);
        if (!fresh) {
            // a feed that has died must not trap anyone: after three days the last price known here is used
            if (block.timestamp <= p.closeAt + DEAD_FEED) revert Feed();
            if (price == 0) price = lastPrice[p.market];
        }
        price = p.long ? price - (price * FALLBACK_BPS) / 1e4 : price + (price * FALLBACK_BPS) / 1e4;
        int256 e = _equity(p, price);
        _finish(id, p, price, e, _under(p, e) ? LIQUIDATED : BY_TRADER);
    }

    /// @notice Anyone can liquidate at Chainlink's price, once the position is under even with 0.5% in its favour.
    function liquidate(uint256 id) external guarded {
        Position memory p = positions[id];
        if (p.inner == 0) revert Gone();
        (uint256 price, bool fresh) = feedPrice(p.market);
        if (!fresh) revert Feed();
        price = p.long ? price + (price * FALLBACK_BPS) / 1e4 : price - (price * FALLBACK_BPS) / 1e4;
        int256 e = _equity(p, price);
        if (!_under(p, e)) revert Healthy();
        _finish(id, p, price, e, LIQUIDATED);
    }

    function _finish(uint256 id, Position memory p, uint256 price, int256 e, uint8 how) private {
        _newDay();
        uint256 most = uint256(p.margin) + p.maxWin;
        uint256 payout;
        if (how != LIQUIDATED && e > 0) payout = uint256(e) > most ? most : uint256(e);
        delete positions[id];
        reserved -= p.maxWin;
        sideReserved[p.market][p.long] -= p.maxWin;
        held -= uint256(p.margin) + TIP;
        pool = pool + p.margin - payout; // payout is at most margin + maxWin, and maxWin was set aside
        emit Closed(id, p.market, how, price, p.margin, payout);
        if (payout != 0) _give(p.inner, payout);
        _send(msg.sender, TIP);
    }

    /// @dev Margin, plus or minus the move, less borrowing so far and the closing fee.
    function _equity(Position memory p, uint256 price) private view returns (int256) {
        int256 move = (int256(uint256(p.size)) * (int256(price) - int256(uint256(p.entry)))) / int256(uint256(p.entry));
        if (!p.long) move = -move;
        uint256 cost = (uint256(p.size) * BORROW_PPM_HOUR * (block.timestamp - p.openedAt)) / (1e6 * 1 hours) + (uint256(p.size) * FEE_BPS) / 1e4;
        return int256(uint256(p.margin)) + move - int256(cost);
    }

    function _under(Position memory p, int256 e) private pure returns (bool) {
        return e <= int256((uint256(p.margin) * MAINT_BPS) / 1e4);
    }

    // ---------------------------------------------------------------- prices
    /// @notice Chainlink's latest price and whether it is recent enough to use.
    function feedPrice(uint256 market) public view returns (uint256, bool) {
        try feeds[market].latestRoundData() returns (uint80, int256 answer, uint256, uint256 at, uint80) {
            if (answer <= 0 || answer > int256(uint256(type(uint96).max))) return (0, false);
            return (uint256(answer), at <= block.timestamp && block.timestamp - at <= FEED_AGE);
        } catch {
            return (0, false);
        }
    }

    function _see(uint256 market, uint256 price, uint256 ts) private {
        if (ts > block.timestamp + 2 || ts + MAX_AGE < block.timestamp || ts < lastAt[market]) revert PriceAge();
        (uint256 f, bool fresh) = feedPrice(market);
        if (!fresh) revert Feed();
        if ((price > f ? price - f : f - price) * 1e4 > f * BAND_BPS) revert PriceBand();
        lastPrice[market] = price;
        lastAt[market] = ts;
    }

    // ---------------------------------------------------------------- the pool behind the trades
    /// @notice What 1e18 shares are worth in OKB, scaled by 1e18.
    function shareValue() public view returns (uint256) {
        return ((pool + 1) * 1e36) / (totalSupply + VIRTUAL);
    }

    function _newDay() private {
        uint256 d = block.timestamp / 1 days;
        if (d != day) (day, dayStart) = (d, shareValue());
    }

    function _fund(uint256 amount, bytes calldata data) private {
        (uint256 inner, uint256 minShares) = abi.decode(data, (uint256, uint256));
        if (ended) revert NotAllowed();
        _newDay();
        uint256 s = (amount * (totalSupply + VIRTUAL)) / (pool + 1);
        if (s == 0 || s >> 128 != 0) revert TooSmall();
        if (s < minShares) revert Slippage();
        pool += amount;
        totalSupply += s;
        balanceOf[address(this)] += s;
        emit Transfer(address(0), address(this), s);
        emit Funded(amount, s);
        notes.shield(address(this), s, inner, "");
    }

    function _askExit(uint256 shares, bytes calldata data) private {
        uint256 inner = abi.decode(data, (uint256));
        if (shares == 0 || inner == 0 || inner >= P) revert BadOrder();
        uint256 id = nextExit++;
        exits[id] = Exit(inner, uint128(shares), uint64(block.timestamp + EXIT_DELAY));
        emit ExitAsked(id, inner, shares, block.timestamp + EXIT_DELAY);
    }

    /// @notice After a day's notice, anyone can pay a depositor out, at the shares' value now, from money not set aside.
    function finishExit(uint256 id) external guarded {
        Exit memory x = exits[id];
        if (x.inner == 0) revert Gone();
        if (block.timestamp < x.readyAt) revert Wait();
        _newDay();
        uint256 amount = (uint256(x.shares) * (pool + 1)) / (totalSupply + VIRTUAL);
        if (amount > pool - reserved) revert Busy();
        delete exits[id];
        balanceOf[address(this)] -= x.shares;
        totalSupply -= x.shares;
        pool -= amount;
        emit Transfer(address(this), address(0), x.shares);
        emit Exited(id, x.shares, amount);
        if (amount != 0) _give(x.inner, amount);
    }

    // ---------------------------------------------------------------- paying out
    /// @dev A payout that cannot become a note must not block a settlement: it waits in `owed`. The gas check stops a
    /// caller from causing that on purpose by sending too little; making a note takes about 1.2 million.
    function _give(uint256 inner, uint256 amount) private {
        if (gasleft() < NOTE_GAS) revert MoreGas();
        try notes.shield{value: amount}(address(0), amount, inner, "") {}
        catch {
            owed[inner] += amount;
            owedTotal += amount;
            emit Owed(inner, amount);
        }
    }

    /// @notice Retry a payout that is waiting, whole or in part. It can only go to the note it was meant for.
    function claim(uint256 inner, uint256 amount) external guarded {
        if (amount == 0 || amount > owed[inner]) revert Gone();
        owed[inner] -= amount;
        owedTotal -= amount;
        notes.shield{value: amount}(address(0), amount, inner, "");
    }

    function _send(address to, uint256 amount) private {
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert PayFailed();
    }

    /// @notice Anyone can move the treasury's part of the fees to the treasury.
    function sweep() external guarded {
        uint256 a = treasuryFees;
        treasuryFees = 0;
        _send(treasury, a);
    }

    /// @notice Stop new positions and new funding for good. Closing, payouts and withdrawals are unaffected.
    function windDown() external {
        if (msg.sender != keeper && msg.sender != treasury) revert NotAllowed();
        ended = true;
        emit Ended();
    }

    // ---------------------------------------------------------------- views
    function feedCount() external view returns (uint256) {
        return feeds.length;
    }

    /// @notice What a position would pay if it ended at `price` now, before any liquidation check.
    function equity(uint256 id, uint256 price) external view returns (int256) {
        return _equity(positions[id], price);
    }

    /// @notice Everything this contract owes. Its OKB is never less.
    function obligations() external view returns (uint256) {
        return pool + held + treasuryFees + owedTotal;
    }

    // ---------------------------------------------------------------- ERC-20
    function transfer(address to, uint256 value) external returns (bool) {
        _move(msg.sender, to, value);
        return true;
    }

    function approve(address spender, uint256 value) external returns (bool) {
        allowance[msg.sender][spender] = value;
        emit Approval(msg.sender, spender, value);
        return true;
    }

    function transferFrom(address from, address to, uint256 value) external returns (bool) {
        uint256 a = allowance[from][msg.sender];
        if (a != type(uint256).max) allowance[from][msg.sender] = a - value;
        _move(from, to, value);
        return true;
    }

    function _move(address from, address to, uint256 value) private {
        if (to == address(0) || (to == address(this) && msg.sender != address(notes))) revert NotAllowed();
        balanceOf[from] -= value;
        balanceOf[to] += value;
        emit Transfer(from, to, value);
    }
}
