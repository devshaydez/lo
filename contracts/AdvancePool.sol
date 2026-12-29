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
/// into pool liquidity and the fee reserve immediately.
/// Pro-rata fee shares: fhevm division only takes a plaintext divisor,
/// so an encrypted position cannot be divided by encrypted total
/// deposits on chain. Distribution therefore uses a plaintext fee index
/// accumulator, the standard reward per share pattern adapted to FHE.
/// Lender positions are the encrypted share units. The index only moves
/// at epoch finalize, from the publicly decrypted epoch totals: the
/// increment is epoch fees times FEE_INDEX_SCALE divided by deposits at
/// epoch close, floored. A lender settles on deposit, withdraw and
/// claim: pending fees grow by position times index movement since
/// their snapshot, divided by the scale, floored, and the snapshot
/// advances. Amounts, positions and pending fees stay encrypted; only
/// epoch aggregate totals and the index are plaintext, which epoch
/// publication already reveals. The position held at epoch close is the
/// record position for that epoch fees: depositing during an epoch,
/// even just before close, shares that epoch, withdrawing before close
/// forfeits the unfinalized epoch share to remaining lenders, and
/// settled pending fees are preserved either way. Depositing after an
/// epoch is finalized cannot claim that epoch. Only deposit reverts
/// while a closed epoch is unfinalized: a new position created between
/// the close snapshot and the index update would settle against an
/// increment computed without it, so blocking deposit in that window is
/// the bound on fee share sniping after close. Withdraw and claim stay
/// open in the window, so a stalled finalization cannot freeze lender
/// principal or already finalized fees. Both settle first, and because
/// the index only moves at finalize, settlement in the window credits
/// finalized epochs only. Withdrawing in the window therefore forfeits
/// the unfinalized epoch share on the withdrawn part: the increment is
/// still divided by deposits at close, the later settlement base is
/// smaller, total entitlements never pass epoch fees, and the forfeited
/// share stays in the fee reserve as dust. Finalize is permissionless,
/// and closeEpoch reverts while a closed epoch is still unfinalized, so
/// at most one epoch is ever waiting. Claims pay the smaller of
/// pending fees, fee reserve and liquidity, so a claim while fee cash
/// is lent out pays partly and the rest stays pending for a later
/// claim. Floored index and
/// settlement math means total entitlements never pass epoch fees and
/// rounding dust stays in the fee reserve.
/// Repayment waterfall: the router asks quoteRepay for the split, moves
/// the tokens, then calls confirmRepay with what actually moved, so an
/// underfunded payment cannot reduce outstanding without paying.
/// Epoch close marks total outstanding, total deposited, liquidity and
/// cumulative accrued fees publicly decryptable. Finalize verifies the KMS proof in a second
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

    /// @notice True once the owner has set the encrypted ceiling. The
    /// deploy script read-back asserts this instead of trusting the
    /// recorded setCeiling transaction. The ceiling value itself stays
    /// encrypted; only the fact that one was set is public.
    bool public ceilingSet;

    /// @notice Fee index scale. Index movement of FEE_INDEX_SCALE means
    /// one unit of fees per unit of deposits.
    uint256 public constant FEE_INDEX_SCALE = 1e12;

    /// @notice Plaintext cumulative fees per unit of deposits, scaled by
    /// FEE_INDEX_SCALE. Moves only at epoch finalize.
    uint256 public feeIndex;

    euint64 private _liquidity;
    euint64 private _totalDeposited;
    euint64 private _totalOutstanding;
    euint64 private _accruedFees;
    euint64 private _feeReserve;
    euint64 private _ceiling;
    uint256 private _nextEpochToFinalize;
    uint64 private _lastFinalizedAccruedFees;

    mapping(address => euint64) private _positions;
    mapping(address => euint64) private _pendingFees;
    mapping(address => uint256) private _feeIndexSnapshot;
    mapping(address => mapping(address => euint64)) private _outstanding;
    mapping(address => euint64) private _outstandingByContractor;
    mapping(address => euint64) private _lastAdvanceNet;

    struct Epoch {
        euint64 outstandingHandle;
        euint64 depositedHandle;
        euint64 liquidityHandle;
        euint64 accruedFeesHandle;
        uint64 outstanding;
        uint64 deposited;
        uint64 liquidity;
        uint64 accruedFees;
        bool closed;
        bool finalized;
        bool lentWithinDeposits;
        // When this epoch opened: the previous close for epochs after 0.
        // Epoch 0 reads 0, opened at deployment. The keeper reads it to
        // decide a close from chain state, not its own state file.
        uint64 openedAt;
    }

    mapping(uint256 => Epoch) private _epochs;
    uint256 public currentEpoch;

    event RouterSet(address indexed router);
    event KeeperSet(address indexed keeper);
    event ParametersSet(address indexed owner);
    event CeilingSet(address indexed owner);
    event Deposited(address indexed lender);
    event Withdrawn(address indexed lender);
    event FeesClaimed(address indexed lender);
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
    error EpochOutOfOrder();
    error EpochFinalizationPending();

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
        _feeReserve = _zero64();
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
        ceilingSet = true;
        emit CeilingSet(msg.sender);
    }

    /// @notice Deposit principal. This is the only lender action blocked
    /// while a closed epoch is unfinalized, because a position created
    /// after the close snapshot must not settle against that epoch.
    function deposit(externalEuint64 amountInput, bytes calldata inputProof) external nonReentrant {
        _requireNoEpochFinalizationPending();
        // Settle on the old position first, so a new deposit earns only
        // index movement from now on and cannot claim earlier fees.
        _settleFees(msg.sender);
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
    /// Open while a closed epoch is unfinalized, so a stalled
    /// finalization cannot freeze principal. Settlement first credits
    /// finalized epochs only, because the fee index has not moved for
    /// the pending epoch yet, so withdrawing in that window forfeits
    /// the pending epoch share on the withdrawn part.
    function withdraw(externalEuint64 amountInput, bytes calldata inputProof) external nonReentrant {
        // Settle on the full position first. Settled pending fees stay
        // claimable after a full principal withdraw, exactly once.
        _settleFees(msg.sender);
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

    /// @notice Claim settled pro-rata fee shares. Pays the smaller of
    /// pending fees, fee reserve and liquidity, all encrypted, with the
    /// same event whether the claim pays in full, partly or zero. Any
    /// unpaid remainder stays pending. Principal position is untouched.
    /// Open while a closed epoch is unfinalized: settlement credits
    /// finalized epochs only, so a claim in that window pays fees that
    /// were already finalized and cannot touch the pending epoch.
    function claimFees() external nonReentrant {
        _settleFees(msg.sender);
        euint64 pending = _ensure64(_pendingFees[msg.sender]);
        euint64 granted = _min64(pending, _min64(_feeReserve, _liquidity));
        euint64 actual = LoToken.transfer(token, msg.sender, granted);
        _pendingFees[msg.sender] = _subFloor(pending, actual);
        _grant64(_pendingFees[msg.sender], msg.sender);
        _feeReserve = _subFloor(_feeReserve, actual);
        _liquidity = _subFloor(_liquidity, actual);
        _grantTotals();
        emit FeesClaimed(msg.sender);
    }

    /// @dev Credit pending fees for index movement since the lender
    /// snapshot, on the position held right now. Callers settle before
    /// changing that position. The snapshot advances by at most the
    /// uint64 range per settle, so an absurd cumulative index settles
    /// in chunks across calls instead of wrapping the multiplier.
    function _settleFees(address lender) internal {
        uint256 delta = feeIndex - _feeIndexSnapshot[lender];
        uint64 chunk = delta > type(uint64).max ? type(uint64).max : uint64(delta);
        euint64 earned = _zero64();
        if (chunk > 0) {
            earned = FHE.mulDiv(_ensure64(_positions[lender]), chunk, uint64(FEE_INDEX_SCALE));
        }
        _pendingFees[lender] = _clampAdd(_ensure64(_pendingFees[lender]), earned);
        _grant64(_pendingFees[lender], lender);
        _feeIndexSnapshot[lender] += chunk;
    }

    function _requireNoEpochFinalizationPending() internal view {
        if (currentEpoch != _nextEpochToFinalize) revert EpochFinalizationPending();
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
        _feeReserve = _clampAdd(_feeReserve, creditedFee);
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

    /// @notice Close the current epoch and mark its totals publicly
    /// decryptable. Reverts while a previously closed epoch is still
    /// unfinalized, so closes cannot be spammed ahead of finalization
    /// and at most one epoch is ever waiting. The keeper closes and
    /// then finalizes in the same pass when decryption is ready, and
    /// finalize is permissionless, so the guard only bites when
    /// finalization has genuinely stalled, which is exactly when
    /// another close must not pile up.
    function closeEpoch() external nonReentrant returns (uint256 epochId) {
        if (msg.sender != owner && msg.sender != keeper) revert NotKeeperOrOwner();
        _requireNoEpochFinalizationPending();
        epochId = currentEpoch++;
        Epoch storage epoch = _epochs[epochId];
        epoch.outstandingHandle = _totalOutstanding;
        epoch.depositedHandle = _totalDeposited;
        epoch.liquidityHandle = _liquidity;
        epoch.accruedFeesHandle = _accruedFees;
        epoch.closed = true;
        _epochs[epochId + 1].openedAt = uint64(block.timestamp);
        FHE.makePubliclyDecryptable(epoch.outstandingHandle);
        FHE.makePubliclyDecryptable(epoch.depositedHandle);
        FHE.makePubliclyDecryptable(epoch.liquidityHandle);
        FHE.makePubliclyDecryptable(epoch.accruedFeesHandle);
        emit EpochClosed(epochId);
    }

    /// @notice Second step of public decryption. Anyone may finalize with
    /// a valid KMS proof over the four snapshot handles, in that order:
    /// outstanding, deposited, liquidity, cumulative accrued fees.
    /// Epochs finalize in close order, because the fee index increment
    /// is the fee delta since the previous finalized epoch. Finalizing
    /// also moves the fee index. Until it runs, deposit and the next
    /// close wait, while withdraw and claim settle against finalized
    /// epochs only.
    function finalizeEpoch(uint256 epochId, bytes calldata abiEncodedCleartexts, bytes calldata decryptionProof)
        external
        nonReentrant
    {
        Epoch storage epoch = _epochs[epochId];
        if (!epoch.closed) revert EpochNotClosed();
        if (epoch.finalized) revert EpochAlreadyFinalized();
        if (epochId != _nextEpochToFinalize) revert EpochOutOfOrder();
        bytes32[] memory handles = new bytes32[](4);
        handles[0] = euint64.unwrap(epoch.outstandingHandle);
        handles[1] = euint64.unwrap(epoch.depositedHandle);
        handles[2] = euint64.unwrap(epoch.liquidityHandle);
        handles[3] = euint64.unwrap(epoch.accruedFeesHandle);
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);
        (uint64 outstandingClear, uint64 depositedClear, uint64 liquidityClear, uint64 accruedFeesClear) =
            abi.decode(abiEncodedCleartexts, (uint64, uint64, uint64, uint64));
        epoch.outstanding = outstandingClear;
        epoch.deposited = depositedClear;
        epoch.liquidity = liquidityClear;
        epoch.accruedFees = accruedFeesClear;
        epoch.lentWithinDeposits = outstandingClear <= depositedClear;
        epoch.finalized = true;
        // Cumulative accrued fees never decrease, so the delta is the
        // fees earned in this epoch. With no deposits at close there is
        // nobody to distribute to and the fees stay in the reserve.
        uint64 feeDelta = accruedFeesClear > _lastFinalizedAccruedFees
            ? accruedFeesClear - _lastFinalizedAccruedFees
            : 0;
        _lastFinalizedAccruedFees = accruedFeesClear;
        if (depositedClear > 0 && feeDelta > 0) {
            uint256 increment = (uint256(feeDelta) * FEE_INDEX_SCALE) / uint256(depositedClear);
            // Cap one epoch increment at the uint64 multiplier range, a
            // fee to deposits ratio of about 1.8e7. Fees past the cap
            // stay in the reserve instead of wrapping settlement math.
            if (increment > type(uint64).max) increment = type(uint64).max;
            feeIndex += increment;
        }
        _nextEpochToFinalize = epochId + 1;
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
            uint64 liquidity,
            uint64 accruedFees
        )
    {
        Epoch storage epoch = _epochs[epochId];
        return (
            epoch.closed,
            epoch.finalized,
            epoch.lentWithinDeposits,
            epoch.outstanding,
            epoch.deposited,
            epoch.liquidity,
            epoch.accruedFees
        );
    }

    function epochOpenedAt(uint256 epochId) external view returns (uint64) {
        return _epochs[epochId].openedAt;
    }

    function epochHandles(uint256 epochId)
        external
        view
        returns (euint64 outstanding, euint64 deposited, euint64 liquidity, euint64 accruedFees)
    {
        Epoch storage epoch = _epochs[epochId];
        return (epoch.outstandingHandle, epoch.depositedHandle, epoch.liquidityHandle, epoch.accruedFeesHandle);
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

    function feeReserveHandle() external view returns (euint64) {
        return _feeReserve;
    }

    /// @notice Settled pending fees only. Index movement since the last
    /// settle is credited by the next deposit, withdraw or claim.
    function pendingFeesHandle(address lender) external view returns (euint64) {
        return _pendingFees[lender];
    }

    function feeIndexSnapshotOf(address lender) external view returns (uint256) {
        return _feeIndexSnapshot[lender];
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
        _grant64(_feeReserve, owner);
    }
}
