// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {LoBase} from "./lib/LoBase.sol";
import {LoToken} from "./LoToken.sol";
import {IPayrollRouterView} from "./interfaces/ILo.sol";

/// @title C5 AdvancePool
/// @notice Lenders deposit confidential tokens. Contractors draw an
/// advance against their encrypted running total with one payer. The pool
/// never sees an amount in plaintext.
/// Limit: gross advance must fit in runningTotal times multiplier minus
/// outstanding, under a per-contractor ceiling, and the net payout must
/// fit in pool liquidity. Above any bound the advance clamps to zero with
/// the same writes and event. Fee is deducted upfront: the contractor
/// receives amount minus fee and owes the full amount, so the fee accrues
/// into pool liquidity immediately and outstanding never exceeds net
/// deposits. Fee distribution to lenders is pool level only in this
/// version: positions are principal claims and accrued fees stay in
/// liquidity. Pro-rata fee sharing is not implemented and is stated in
/// the limits doc.
/// Repayment waterfall: the router asks quoteRepay for the split, moves
/// the tokens, then calls confirmRepay with what actually moved, so an
/// underfunded payment cannot reduce outstanding without paying.
/// Epoch close marks total outstanding, total deposited and liquidity
/// publicly decryptable. Finalize verifies the KMS proof in a second
/// transaction and stores the plaintext totals plus lentWithinDeposits,
/// which measures only whether gross outstanding fits inside net
/// deposits. It cannot detect a default: a payer who stops paying
/// changes neither total. Liquidity is published alongside so pool
/// utilisation, the cash actually available, is visible. Individual
/// positions stay encrypted.
/// Trust limit, stated plainly: an advance is only safe if the payer
/// actually keeps paying through Lo.
contract AdvancePool is LoBase {
    address public token;
    address public router;
    address public keeper;

    uint64 public multiplier;
    uint64 public feeBps;

    euint64 private _liquidity;
    euint64 private _totalDeposited;
    euint64 private _totalOutstanding;
    euint64 private _accruedFees;
    euint64 private _ceiling;

    mapping(address => euint64) private _positions;
    mapping(address => mapping(address => euint64)) private _outstanding;
    mapping(address => euint64) private _outstandingByContractor;
    mapping(address => euint64) private _lastAdvanceNet;

    struct Epoch {
        euint64 outstandingHandle;
        euint64 depositedHandle;
        euint64 liquidityHandle;
        uint64 outstanding;
        uint64 deposited;
        uint64 liquidity;
        bool closed;
        bool finalized;
        bool lentWithinDeposits;
    }

    mapping(uint256 => Epoch) private _epochs;
    uint256 public currentEpoch;

    event RouterSet(address indexed router);
    event KeeperSet(address indexed keeper);
    event ParametersSet(address indexed owner);
    event CeilingSet(address indexed owner);
    event Deposited(address indexed lender);
    event Withdrawn(address indexed lender);
    event AdvanceRequested(address indexed payer, address indexed contractor);
    event RepaymentConfirmed(address indexed payer, address indexed contractor);
    event EpochClosed(uint256 indexed epochId);
    event EpochFinalized(uint256 indexed epochId);

    error NotRouter();
    error SelfAdvance();
    error NotKeeperOrOwner();
    error InvalidParameters();
    error EpochNotClosed();
    error EpochAlreadyFinalized();

    modifier onlyRouter() {
        if (msg.sender != router) revert NotRouter();
        _;
    }

    constructor(address token_, uint64 multiplier_, uint64 feeBps_) {
        if (token_ == address(0)) revert ZeroAddress();
        if (multiplier_ == 0 || multiplier_ > 10 || feeBps_ > 5000) revert InvalidParameters();
        token = token_;
        multiplier = multiplier_;
        feeBps = feeBps_;
        _liquidity = _zero64();
        _totalDeposited = _zero64();
        _totalOutstanding = _zero64();
        _accruedFees = _zero64();
        _ceiling = _zero64();
        _grantTotals();
        _grant64(_ceiling, owner);
    }

    function setRouter(address newRouter) external onlyOwner {
        if (newRouter == address(0)) revert ZeroAddress();
        router = newRouter;
        emit RouterSet(newRouter);
    }

    function setKeeper(address newKeeper) external onlyOwner {
        keeper = newKeeper;
        emit KeeperSet(newKeeper);
    }

    function setParameters(uint64 newMultiplier, uint64 newFeeBps) external onlyOwner {
        if (newMultiplier == 0 || newMultiplier > 10 || newFeeBps > 5000) revert InvalidParameters();
        multiplier = newMultiplier;
        feeBps = newFeeBps;
        emit ParametersSet(msg.sender);
    }

    /// @notice Encrypted per-contractor gross ceiling. Zero until set, so
    /// no advance can pass before the owner sets a ceiling.
    function setCeiling(externalEuint64 ceilingInput, bytes calldata inputProof) external onlyOwner {
        _ceiling = FHE.fromExternal(ceilingInput, inputProof);
        _grant64(_ceiling, owner);
        emit CeilingSet(msg.sender);
    }

    function deposit(externalEuint64 amountInput, bytes calldata inputProof) external nonReentrant {
        euint64 amount = FHE.fromExternal(amountInput, inputProof);
        euint64 actual = _zero64();
        if (LoToken.operatorActive(token, msg.sender, address(this))) {
            actual = LoToken.transferFrom(token, msg.sender, address(this), amount);
        }
        _liquidity = _clampAdd(_liquidity, actual);
        _totalDeposited = _clampAdd(_totalDeposited, actual);
        _positions[msg.sender] = _clampAdd(_ensure64(_positions[msg.sender]), actual);
        _grantTotals();
        _grant64(_positions[msg.sender], msg.sender);
        emit Deposited(msg.sender);
    }

    /// @notice Withdraw principal, clamped to the lender position and to
    /// pool liquidity. Money lent out cannot be withdrawn until repaid.
    function withdraw(externalEuint64 amountInput, bytes calldata inputProof) external nonReentrant {
        euint64 amount = FHE.fromExternal(amountInput, inputProof);
        ebool ok = FHE.and(
            FHE.le(amount, _ensure64(_positions[msg.sender])),
            FHE.le(amount, _liquidity)
        );
        euint64 granted = FHE.select(ok, amount, _zero64());
        euint64 actual = LoToken.transfer(token, msg.sender, granted);
        _liquidity = _subFloor(_liquidity, actual);
        _totalDeposited = _subFloor(_totalDeposited, actual);
        _positions[msg.sender] = _subFloor(_ensure64(_positions[msg.sender]), actual);
        _grantTotals();
        _grant64(_positions[msg.sender], msg.sender);
        emit Withdrawn(msg.sender);
    }

    /// @notice Request an advance against pay from one payer. The running
    /// total handle is read from the router, which grants this pool
    /// persistent access to running total handles when wired.
    function requestAdvance(address payer, externalEuint64 amountInput, bytes calldata inputProof)
        external
        nonReentrant
    {
        if (payer == address(0)) revert ZeroAddress();
        if (payer == msg.sender) revert SelfAdvance();
        euint64 amount = FHE.fromExternal(amountInput, inputProof);
        (ebool ok, euint64 net, euint64 fee) = _advanceQuote(payer, amount);
        euint64 grantedNet = FHE.select(ok, net, _zero64());
        euint64 actualNet = LoToken.transfer(token, msg.sender, grantedNet);
        // The token transfer is all or nothing, so equality with the
        // granted net proves the full advance landed. Only then is the
        // gross amount owed.
        ebool landed = FHE.and(ok, FHE.eq(actualNet, grantedNet));
        euint64 creditedGross = FHE.select(landed, amount, _zero64());
        euint64 creditedFee = FHE.select(landed, fee, _zero64());

        euint64 outstanding = _ensure64(_outstanding[payer][msg.sender]);
        _outstanding[payer][msg.sender] = _clampAdd(outstanding, creditedGross);
        _grant64(_outstanding[payer][msg.sender], msg.sender, payer);
        _outstandingByContractor[msg.sender] =
            _clampAdd(_ensure64(_outstandingByContractor[msg.sender]), creditedGross);
        _grant64(_outstandingByContractor[msg.sender], msg.sender);
        _totalOutstanding = _clampAdd(_totalOutstanding, creditedGross);
        _liquidity = _subFloor(_liquidity, actualNet);
        _accruedFees = _clampAdd(_accruedFees, creditedFee);
        _lastAdvanceNet[msg.sender] = actualNet;
        _grant64(_lastAdvanceNet[msg.sender], msg.sender);
        _grantTotals();
        emit AdvanceRequested(payer, msg.sender);
    }

    function _advanceQuote(address payer, euint64 amount)
        internal
        returns (ebool ok, euint64 net, euint64 fee)
    {
        euint64 runningTotal = _ensure64(IPayrollRouterView(router).runningTotalHandle(payer, msg.sender));
        euint64 outstanding = _ensure64(_outstanding[payer][msg.sender]);
        (euint64 limitProduct, ebool mulOk) = _mulPlainChecked(runningTotal, multiplier);
        // Saturate on multiplier overflow: a huge running total means a
        // huge limit, still bounded by ceiling and liquidity below.
        euint64 limitGross = FHE.select(mulOk, limitProduct, FHE.asEuint64(type(uint64).max));
        euint64 headroom = _subFloor(limitGross, outstanding);
        fee = _bpsOf(amount, feeBps);
        net = FHE.sub(amount, fee);
        ok = FHE.le(amount, headroom);
        // Ceiling is per contractor in aggregate across payers, not per
        // request: outstanding plus this amount must fit under it.
        euint64 contractorOutstanding = _ensure64(_outstandingByContractor[msg.sender]);
        (euint64 contractorCandidate, ebool ceilingAddOk) = _addChecked(contractorOutstanding, amount);
        ok = FHE.and(ok, FHE.and(ceilingAddOk, FHE.le(contractorCandidate, _ceiling)));
        ok = FHE.and(ok, FHE.le(net, _liquidity));
    }

    /// @notice Split a gross payment into repayment and net. Read-only
    /// computation: no state changes until confirmRepay.
    function quoteRepay(address payer, address contractor, euint64 gross)
        external
        onlyRouter
        returns (euint64 repay, euint64 net)
    {
        euint64 outstanding = _ensure64(_outstanding[payer][contractor]);
        repay = _min64(gross, outstanding);
        net = FHE.sub(gross, repay);
        FHE.allowThis(repay);
        FHE.allowTransient(repay, msg.sender);
        FHE.allowThis(net);
        FHE.allowTransient(net, msg.sender);
    }

    /// @notice Apply a repayment that actually moved. Capped at the
    /// outstanding balance. Liquidity grows by the full amount received.
    function confirmRepay(address payer, address contractor, euint64 repayActual)
        external
        onlyRouter
        nonReentrant
    {
        euint64 outstanding = _ensure64(_outstanding[payer][contractor]);
        euint64 applied = _min64(repayActual, outstanding);
        _outstanding[payer][contractor] = FHE.sub(outstanding, applied);
        _grant64(_outstanding[payer][contractor], contractor, payer);
        _outstandingByContractor[contractor] =
            _subFloor(_ensure64(_outstandingByContractor[contractor]), applied);
        _grant64(_outstandingByContractor[contractor], contractor);
        _totalOutstanding = _subFloor(_totalOutstanding, applied);
        _liquidity = _clampAdd(_liquidity, repayActual);
        _grantTotals();
        emit RepaymentConfirmed(payer, contractor);
    }

    function closeEpoch() external nonReentrant returns (uint256 epochId) {
        if (msg.sender != owner && msg.sender != keeper) revert NotKeeperOrOwner();
        epochId = currentEpoch++;
        Epoch storage epoch = _epochs[epochId];
        epoch.outstandingHandle = _totalOutstanding;
        epoch.depositedHandle = _totalDeposited;
        epoch.liquidityHandle = _liquidity;
        epoch.closed = true;
        FHE.makePubliclyDecryptable(epoch.outstandingHandle);
        FHE.makePubliclyDecryptable(epoch.depositedHandle);
        FHE.makePubliclyDecryptable(epoch.liquidityHandle);
        emit EpochClosed(epochId);
    }

    /// @notice Second step of public decryption. Anyone may finalize with
    /// a valid KMS proof over the three snapshot handles, in that order:
    /// outstanding, deposited, liquidity.
    function finalizeEpoch(uint256 epochId, bytes calldata abiEncodedCleartexts, bytes calldata decryptionProof)
        external
        nonReentrant
    {
        Epoch storage epoch = _epochs[epochId];
        if (!epoch.closed) revert EpochNotClosed();
        if (epoch.finalized) revert EpochAlreadyFinalized();
        bytes32[] memory handles = new bytes32[](3);
        handles[0] = euint64.unwrap(epoch.outstandingHandle);
        handles[1] = euint64.unwrap(epoch.depositedHandle);
        handles[2] = euint64.unwrap(epoch.liquidityHandle);
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);
        (uint64 outstandingClear, uint64 depositedClear, uint64 liquidityClear) =
            abi.decode(abiEncodedCleartexts, (uint64, uint64, uint64));
        epoch.outstanding = outstandingClear;
        epoch.deposited = depositedClear;
        epoch.liquidity = liquidityClear;
        epoch.lentWithinDeposits = outstandingClear <= depositedClear;
        epoch.finalized = true;
        emit EpochFinalized(epochId);
    }

    function epochInfo(uint256 epochId)
        external
        view
        returns (
            bool closed,
            bool finalized,
            bool lentWithinDeposits,
            uint64 outstanding,
            uint64 deposited,
            uint64 liquidity
        )
    {
        Epoch storage epoch = _epochs[epochId];
        return (
            epoch.closed,
            epoch.finalized,
            epoch.lentWithinDeposits,
            epoch.outstanding,
            epoch.deposited,
            epoch.liquidity
        );
    }

    function epochHandles(uint256 epochId)
        external
        view
        returns (euint64 outstanding, euint64 deposited, euint64 liquidity)
    {
        Epoch storage epoch = _epochs[epochId];
        return (epoch.outstandingHandle, epoch.depositedHandle, epoch.liquidityHandle);
    }

    function liquidityHandle() external view returns (euint64) {
        return _liquidity;
    }

    function totalDepositedHandle() external view returns (euint64) {
        return _totalDeposited;
    }

    function totalOutstandingHandle() external view returns (euint64) {
        return _totalOutstanding;
    }

    function accruedFeesHandle() external view returns (euint64) {
        return _accruedFees;
    }

    function ceilingHandle() external view returns (euint64) {
        return _ceiling;
    }

    function positionHandle(address lender) external view returns (euint64) {
        return _positions[lender];
    }

    function outstandingHandle(address payer, address contractor) external view returns (euint64) {
        return _outstanding[payer][contractor];
    }

    function outstandingByContractorHandle(address contractor) external view returns (euint64) {
        return _outstandingByContractor[contractor];
    }

    function lastAdvanceNetHandle(address contractor) external view returns (euint64) {
        return _lastAdvanceNet[contractor];
    }

    function _grantTotals() internal {
        _grant64(_liquidity, owner);
        _grant64(_totalDeposited, owner);
        _grant64(_totalOutstanding, owner);
        _grant64(_accruedFees, owner);
    }
}
