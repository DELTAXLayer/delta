// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

interface INotes {
    function shield(address token, uint256 amount, uint256 inner, bytes calldata sealedNote) external payable returns (uint256);
}

interface IStakeToken {
    function approve(address spender, uint256 amount) external returns (bool);
}

/// @title Staking
/// @notice Stake DELTA from a private note and earn OKB. A stake belongs to a hash. The chain shows its size and when it
/// was made, and nothing that says whose it is.
///
/// Rewards: whoever sends OKB here gives it to the stakers. Each amount is paid out evenly over seven days, by size of
/// stake, second by second. While nobody is staking the clock stops, so nothing is lost.
///
/// Powers: none. There is no owner, no upgrade, no pause, no lock-up and no fee. OKB and DELTA can only leave to the
/// note a staker chose when they staked.
contract Staking {
    uint256 public constant PERIOD = 7 days;
    uint256 public constant MIN_STAKE = 1e18;
    uint256 public constant MIN_CLAIM = 0.01 ether; // anyone can send a claim, so a small one could be used to litter
    uint256 private constant SCALE = 1e27;
    uint256 private constant P = 21888242871839275222246405745257275088548364400416034343698204186575808495617;

    struct Stake {
        uint256 inner; // the only note this stake ever pays
        bytes32 closeHash; // keccak256 of the secret that ends it
        uint128 amount;
        uint256 acc; // `acc` when it was made or last paid
        uint64 since;
    }

    INotes public immutable notes;
    address public immutable token;

    mapping(uint256 => Stake) public stakes;
    uint256 public nextId = 1;
    uint256 public total; // DELTA staked
    uint256 public left; // OKB still to be paid out over time
    uint256 public finish; // when it will all have been
    uint256 public last;
    uint256 public acc; // OKB per unit staked so far, scaled
    uint256 public funded; // all OKB ever given
    uint256 public paid; // all OKB ever paid to stakers

    event Staked(uint256 indexed id, uint256 indexed inner, uint256 amount);
    event Claimed(uint256 indexed id, uint256 okb);
    event Unstaked(uint256 indexed id, uint256 amount, uint256 okb);
    event Funded(uint256 okb, uint256 finish);

    error OnlyPool();
    error BadOrder();
    error TooSmall();
    error Gone();
    error NotAllowed();
    error Reentrancy();

    uint256 private _lock = 1;

    modifier guarded() {
        if (_lock != 1) revert Reentrancy();
        _lock = 2;
        _;
        _lock = 1;
    }

    constructor(address notes_, address token_) {
        if (notes_.code.length == 0 || token_.code.length == 0) revert BadOrder();
        notes = INotes(notes_);
        token = token_;
        last = block.timestamp;
        finish = block.timestamp;
        if (!IStakeToken(token_).approve(notes_, type(uint256).max)) revert BadOrder();
    }

    // ---------------------------------------------------------------- in
    /// @notice Anyone can give OKB to the stakers by sending it here.
    receive() external payable guarded {
        _fund(msg.value);
    }

    /// @notice The pool calls this with the money of a private spend. 0x01 stakes DELTA, 0x02 gives OKB to the stakers.
    function onSpend(address asset, uint256 amount, bytes calldata data) external payable guarded {
        if (msg.sender != address(notes)) revert OnlyPool();
        if (data[0] == 0x01 && asset == token) _stake(amount, data[1:]);
        else if (data[0] == 0x02 && asset == address(0)) _fund(amount);
        else revert BadOrder();
    }

    function _stake(uint256 amount, bytes calldata data) private {
        (uint256 inner, bytes32 closeHash) = abi.decode(data, (uint256, bytes32));
        if (inner == 0 || inner >= P || closeHash == 0) revert BadOrder();
        if (amount < MIN_STAKE) revert TooSmall();
        _tick();
        uint256 id = nextId++;
        stakes[id] = Stake(inner, closeHash, uint128(amount), acc, uint64(block.timestamp));
        total += amount;
        emit Staked(id, inner, amount);
    }

    /// @dev New money gets seven days. What was already on its way keeps its own end: the two are averaged by size, so
    /// a tiny gift cannot be used to slow the rest down.
    function _fund(uint256 amount) private {
        if (amount == 0) revert TooSmall();
        _tick();
        uint256 remaining = finish > block.timestamp ? finish - block.timestamp : 0;
        uint256 time = (left * remaining + amount * PERIOD) / (left + amount);
        left += amount;
        funded += amount;
        finish = block.timestamp + (time == 0 ? 1 : time);
        emit Funded(amount, finish);
    }

    // ---------------------------------------------------------------- the clock
    function _now() private view returns (uint256 newAcc, uint256 newLeft, uint256 newFinish) {
        (newAcc, newLeft, newFinish) = (acc, left, finish);
        uint256 dt = block.timestamp - last;
        if (dt == 0 || newLeft == 0) return (newAcc, newLeft, newFinish);
        if (total == 0) return (newAcc, newLeft, newFinish + dt);
        uint256 out = block.timestamp >= newFinish ? newLeft : (newLeft * dt) / (newFinish - last);
        newAcc += (out * SCALE) / total;
        newLeft -= out;
    }

    function _tick() private {
        (acc, left, finish) = _now();
        last = block.timestamp;
    }

    // ---------------------------------------------------------------- out: only to the stake's own note
    /// @notice Pay a stake what it has earned. Anyone can send this; the OKB can only go to the stake's own note.
    function claim(uint256 id) external guarded {
        Stake storage s = stakes[id];
        if (s.inner == 0) revert Gone();
        _tick();
        uint256 okb = _owing(s, acc);
        if (okb < MIN_CLAIM) revert TooSmall();
        s.acc = acc;
        paid += okb;
        emit Claimed(id, okb);
        _give(address(0), okb, s.inner);
    }

    /// @notice End a stake. Whoever knows the secret can send this; the DELTA and OKB can only go to the stake's own note.
    function unstake(uint256 id, bytes32 secret) external guarded {
        Stake memory s = stakes[id];
        if (s.inner == 0) revert Gone();
        if (keccak256(abi.encode(secret)) != s.closeHash) revert NotAllowed();
        _tick();
        uint256 okb = _owing(s, acc);
        delete stakes[id];
        total -= s.amount;
        paid += okb;
        emit Unstaked(id, s.amount, okb);
        _give(token, s.amount, s.inner);
        if (okb != 0) _give(address(0), okb, s.inner);
    }

    function _owing(Stake memory s, uint256 acc_) private pure returns (uint256) {
        return (uint256(s.amount) * (acc_ - s.acc)) / SCALE;
    }

    /// @dev Two notes of the same size to the same receiver cannot both exist. Someone could make one first to get in
    /// the way, at the cost of giving the staker that much, so then it goes as two notes of sizes they could not guess.
    function _give(address asset, uint256 amount, uint256 inner) private {
        try notes.shield{value: asset == address(0) ? amount : 0}(asset, amount, inner, "") {}
        catch {
            uint256 a = amount < 4 ? 1 : 1 + uint256(keccak256(abi.encode(blockhash(block.number - 1), block.timestamp, inner))) % (amount / 2 - 1);
            notes.shield{value: asset == address(0) ? a : 0}(asset, a, inner, "");
            notes.shield{value: asset == address(0) ? amount - a : 0}(asset, amount - a, inner, "");
        }
    }

    // ---------------------------------------------------------------- views
    /// @notice What a stake would be paid now.
    function owing(uint256 id) external view returns (uint256) {
        (uint256 a,,) = _now();
        return stakes[id].inner == 0 ? 0 : _owing(stakes[id], a);
    }

    struct Row {
        uint256 id;
        uint256 inner;
        uint256 amount;
        uint256 owed;
        uint256 since;
    }

    /// @notice The stakes that are open, among the `n` ids from `from`.
    function list(uint256 from, uint256 n) external view returns (Row[] memory rows) {
        (uint256 a,,) = _now();
        uint256 end = from + n > nextId ? nextId : from + n;
        uint256 k;
        for (uint256 i = from; i < end; ++i) if (stakes[i].inner != 0) ++k;
        rows = new Row[](k);
        k = 0;
        for (uint256 i = from; i < end; ++i) {
            Stake memory s = stakes[i];
            if (s.inner != 0) rows[k++] = Row(i, s.inner, s.amount, _owing(s, a), s.since);
        }
    }

    /// @notice DELTA staked, OKB still to come, when that ends, all OKB given, all OKB paid, next id.
    function summary() external view returns (uint256, uint256, uint256, uint256, uint256, uint256) {
        (, uint256 l, uint256 f) = _now();
        return (total, l, f, funded, paid, nextId);
    }
}
