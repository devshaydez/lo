// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint8, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {LoBase} from "./lib/LoBase.sol";
import {LoToken} from "./LoToken.sol";
import {CredentialRegistry} from "./CredentialRegistry.sol";
import {SpendPolicy} from "./SpendPolicy.sol";
import {IAdvancePool, IInvoiceFactoring, IPeriodTotals} from "./interfaces/ILo.sol";

/// @title C3 PayrollRouter
/// @notice Payers pay contractors through the router. Single payments,
/// batch payments under one input proof, scheduled standing payments a
/// keeper executes, and invoice referenced payments.
/// Every payment amount passes the spend policy and the credential check
/// in one encrypted expression. A failing payment clamps to zero and
/// still writes the same state and emits the same event as a passing one.
/// Accounting always uses the transferred handle returned by the token,
/// so an underfunded payer balance cannot inflate a running total.
/// Repayment waterfall: when an advance pool is wired, the repayment
/// share of a payment goes from the payer to the pool and the rest to the
/// contractor, in two transfers. Invoice payments go to the factoring
/// contract, which keeps its advance share and forwards the residual.
/// The payer must grant this router operator rights on the token with an
/// expiry. Without a valid operator grant the payment clamps to zero
/// instead of reverting, which is how a keeper is stopped by expiry.
/// Operator status is plaintext, so that branch leaks no secret.
/// Running totals are granted to the payer, the contractor, the wired
/// pool and income proof contracts, and the payer registered
/// AuditorAccess contract when one is set.
contract PayrollRouter is LoBase {
    /// @notice Measured safe batch size in the local FHE mock with the
    /// advance pool wired. After the audit fixes (waterfall net gating,
    /// aggregate ceiling accounting, reentrancy guard) a batch of 3
    /// estimates above the mock transaction gas cap, so the safe maximum
    /// is 2. See docs/GAS.md and docs/gas-local.json. Batches above this
    /// revert in plaintext. Larger payrolls run as several batches.
    uint256 public constant MAX_BATCH = 2;

    address public token;
    CredentialRegistry public registry;
    SpendPolicy public policy;
    address public advancePool;
    address public invoiceFactoring;
    address public periodTotals;
    address public incomeProof;
    address public keeper;

    mapping(address => mapping(address => euint64)) private _runningTotals;
    mapping(address => mapping(address => euint64)) private _lastPayments;
    mapping(address => address) public auditorAccessOf;
    uint256 public nextPaymentId;

    struct Schedule {
        address payer;
        address contractor;
        euint64 amount;
        uint64 interval;
        uint64 nextDue;
        uint32 executionsLeft;
        bool cancelled;
        bool exists;
    }

    mapping(uint256 => Schedule) private _schedules;
    uint256 public nextScheduleId;

    event RegistrySet(address indexed registry);
    event PolicySet(address indexed policy);
    event AdvancePoolSet(address indexed advancePool);
    event InvoiceFactoringSet(address indexed invoiceFactoring);
    event PeriodTotalsSet(address indexed periodTotals);
    event IncomeProofSet(address indexed incomeProof);
    event KeeperSet(address indexed keeper);
    event AuditorAccessSet(address indexed payer, address indexed auditorAccess);
    event Payment(uint256 indexed paymentId, address indexed payer, address indexed contractor);
    event BatchPayment(uint256 indexed firstPaymentId, address indexed payer, uint256 count);
    event InvoicePayment(uint256 indexed paymentId, uint256 indexed invoiceId, address indexed payer);
    event ScheduleCreated(uint256 indexed scheduleId, address indexed payer, address indexed contractor);
    event ScheduleExecuted(uint256 indexed scheduleId, uint256 indexed paymentId);
    event ScheduleCancelled(uint256 indexed scheduleId);

    error NotAuthorizedSpender();
    error SelfPayment();
    error BatchTooLarge();
    error BatchLengthMismatch();
    error InvalidSchedule();
    error ScheduleNotDue();
    error ScheduleNotActive();
    error InvoiceMismatch();
    error InvoiceNotPayable();
    error NotPayerOrKeeper();

    constructor(address token_, address registry_, address policy_) {
        if (token_ == address(0) || registry_ == address(0) || policy_ == address(0)) revert ZeroAddress();
        token = token_;
        registry = CredentialRegistry(registry_);
        policy = SpendPolicy(policy_);
    }

    function setRegistry(address newRegistry) external onlyOwner {
        if (newRegistry == address(0)) revert ZeroAddress();
        registry = CredentialRegistry(newRegistry);
        emit RegistrySet(newRegistry);
    }

    function setPolicy(address newPolicy) external onlyOwner {
        if (newPolicy == address(0)) revert ZeroAddress();
        policy = SpendPolicy(newPolicy);
        emit PolicySet(newPolicy);
    }

    function setAdvancePool(address newPool) external onlyOwner {
        advancePool = newPool;
        emit AdvancePoolSet(newPool);
    }

    function setInvoiceFactoring(address newFactoring) external onlyOwner {
        invoiceFactoring = newFactoring;
        emit InvoiceFactoringSet(newFactoring);
    }

    function setPeriodTotals(address newPeriodTotals) external onlyOwner {
        periodTotals = newPeriodTotals;
        emit PeriodTotalsSet(newPeriodTotals);
    }

    function setIncomeProof(address newIncomeProof) external onlyOwner {
        incomeProof = newIncomeProof;
        emit IncomeProofSet(newIncomeProof);
    }

    /// @notice Register the keeper allowed to execute due schedules.
    /// Same owner set pattern as AdvancePool and PeriodTotals. Set the
    /// keeper before renouncing ownership: after renounce the keeper
    /// cannot rotate, and the payer can always execute their own
    /// schedule, so a renounced router with no keeper still works.
    /// Setting the zero address disables keeper execution.
    function setKeeper(address newKeeper) external onlyOwner {
        keeper = newKeeper;
        emit KeeperSet(newKeeper);
    }

    /// @notice A payer registers their own AuditorAccess contract so
    /// running total handles are granted to it for delegated reads.
    function setAuditorAccess(address auditorAccess) external {
        auditorAccessOf[msg.sender] = auditorAccess;
        emit AuditorAccessSet(msg.sender, auditorAccess);
    }

    function runningTotalHandle(address payer, address contractor) external view returns (euint64) {
        return _runningTotals[payer][contractor];
    }

    function lastPaymentHandle(address payer, address contractor) external view returns (euint64) {
        return _lastPayments[payer][contractor];
    }

    /// @notice Re-grant the current running total handle to the wired pool,
    /// income proof and payer auditor contracts. Needed when those were
    /// wired after payments already happened. Grants go only to wired or
    /// payer configured addresses, so anyone may call it.
    function refreshRunningTotalGrants(address payer, address contractor) external {
        euint64 total = _runningTotals[payer][contractor];
        if (FHE.isInitialized(total)) _grantRunningTotal(payer, contractor, total);
    }

    function pay(address contractor, externalEuint64 amountInput, bytes calldata inputProof)
        external
        nonReentrant
        returns (uint256 paymentId)
    {
        euint64 amount = FHE.fromExternal(amountInput, inputProof);
        paymentId = _pay(msg.sender, msg.sender, contractor, amount);
    }

    /// @notice Pay from a payer treasury as the payer or a registered
    /// agent sub-account. Agent caps are enforced inside the policy.
    function payFrom(address payer, address contractor, externalEuint64 amountInput, bytes calldata inputProof)
        external
        nonReentrant
        returns (uint256 paymentId)
    {
        if (msg.sender != payer && !policy.isAgent(payer, msg.sender)) revert NotAuthorizedSpender();
        euint64 amount = FHE.fromExternal(amountInput, inputProof);
        paymentId = _pay(payer, msg.sender, contractor, amount);
    }

    /// @notice Batch payment. One input proof covers every amount.
    /// Cumulative limits are evaluated once on the batch total and spend
    /// is recorded once, which keeps HCU depth from growing with
    /// sequential budget updates. Per-item caps and credentials are
    /// evaluated per item. If the batch total breaches a cumulative
    /// limit, every item clamps to zero.
    function payBatch(address[] calldata contractors, externalEuint64[] calldata amountInputs, bytes calldata inputProof)
        external
        nonReentrant
        returns (uint256 firstPaymentId)
    {
        if (contractors.length != amountInputs.length) revert BatchLengthMismatch();
        if (contractors.length == 0 || contractors.length > MAX_BATCH) revert BatchTooLarge();
        for (uint256 i = 0; i < contractors.length; i++) {
            if (contractors[i] == address(0)) revert ZeroAddress();
            if (contractors[i] == msg.sender) revert SelfPayment();
        }
        firstPaymentId = nextPaymentId;

        euint64[] memory amounts = new euint64[](contractors.length);
        euint64 total = _zero64();
        ebool totalOk = FHE.asEbool(true);
        for (uint256 i = 0; i < contractors.length; i++) {
            amounts[i] = FHE.fromExternal(amountInputs[i], inputProof);
            (euint64 sum, ebool addOk) = _addChecked(total, amounts[i]);
            total = sum;
            totalOk = FHE.and(totalOk, addOk);
        }
        FHE.allowTransient(total, address(policy));
        ebool cumulativeOk = FHE.and(totalOk, policy.evaluateCumulative(msg.sender, msg.sender, total));

        euint64 actualBatchTotal = _zero64();
        for (uint256 i = 0; i < contractors.length; i++) {
            euint64 gross = _clampedBatchItem(contractors[i], amounts[i], cumulativeOk);
            euint64 actual = _moveWithWaterfall(msg.sender, contractors[i], gross);
            _recordRunningTotal(msg.sender, contractors[i], actual);
            actualBatchTotal = _clampAdd(actualBatchTotal, actual);
        }
        FHE.allowThis(actualBatchTotal);
        FHE.allowTransient(actualBatchTotal, address(policy));
        policy.recordSpend(msg.sender, msg.sender, actualBatchTotal);
        if (periodTotals != address(0)) {
            FHE.allowTransient(actualBatchTotal, periodTotals);
            IPeriodTotals(periodTotals).record(msg.sender, actualBatchTotal);
        }
        emit BatchPayment(firstPaymentId, msg.sender, contractors.length);
    }

    function _clampedBatchItem(address contractor, euint64 amount, ebool cumulativeOk)
        internal
        returns (euint64 gross)
    {
        ebool approved = registry.approvedHandleFor(contractor, address(policy));
        euint8 tier = registry.tierHandleFor(contractor, address(policy));
        FHE.allowTransient(amount, address(policy));
        ebool itemOk = policy.evaluateItem(msg.sender, msg.sender, amount, approved, tier);
        gross = FHE.select(FHE.and(cumulativeOk, itemOk), amount, _zero64());
        FHE.allowThis(gross);
    }

    /// @notice Create a standing payment. The encrypted amount is stored
    /// once and reused each execution. The keeper needs no decryption
    /// rights and cannot change the amount, only trigger it when due.
    function schedule(
        address contractor,
        externalEuint64 amountInput,
        bytes calldata inputProof,
        uint64 interval,
        uint64 firstDue,
        uint32 executions
    ) external nonReentrant returns (uint256 scheduleId) {
        if (contractor == address(0) || contractor == msg.sender || interval == 0 || executions == 0) {
            revert InvalidSchedule();
        }
        euint64 amount = FHE.fromExternal(amountInput, inputProof);
        scheduleId = nextScheduleId++;
        _schedules[scheduleId] = Schedule({
            payer: msg.sender,
            contractor: contractor,
            amount: amount,
            interval: interval,
            nextDue: firstDue,
            executionsLeft: executions,
            cancelled: false,
            exists: true
        });
        _grant64(amount, msg.sender, contractor);
        emit ScheduleCreated(scheduleId, msg.sender, contractor);
    }

    /// @notice Execute a due standing payment. Only the payer or the
    /// registered keeper may execute, so a stranger cannot fire a
    /// schedule at the due second while the payer is underfunded and
    /// burn that period. Policy, credential and operator expiry are
    /// all rechecked at execution time and clamp to zero on failure. A
    /// clamped execution by the payer or keeper still consumes one
    /// execution, so a keeper cannot retry-spam a failing payment
    /// inside one period.
    function executeScheduled(uint256 scheduleId) external nonReentrant returns (uint256 paymentId) {
        Schedule storage standing = _schedules[scheduleId];
        if (!standing.exists || standing.cancelled || standing.executionsLeft == 0) revert ScheduleNotActive();
        if (msg.sender != standing.payer && msg.sender != keeper) revert NotPayerOrKeeper();
        if (block.timestamp < standing.nextDue) revert ScheduleNotDue();
        standing.executionsLeft -= 1;
        uint256 nextDue = uint256(standing.nextDue) + uint256(standing.interval);
        standing.nextDue = nextDue > type(uint64).max ? type(uint64).max : uint64(nextDue);
        paymentId = _pay(standing.payer, standing.payer, standing.contractor, standing.amount);
        emit ScheduleExecuted(scheduleId, paymentId);
    }

    function cancelSchedule(uint256 scheduleId) external {
        Schedule storage standing = _schedules[scheduleId];
        if (!standing.exists || standing.payer != msg.sender) revert ScheduleNotActive();
        standing.cancelled = true;
        emit ScheduleCancelled(scheduleId);
    }

    function scheduleInfo(uint256 scheduleId)
        external
        view
        returns (
            address payer,
            address contractor,
            uint64 interval,
            uint64 nextDue,
            uint32 executionsLeft,
            bool cancelled,
            bool exists
        )
    {
        Schedule storage standing = _schedules[scheduleId];
        return (
            standing.payer,
            standing.contractor,
            standing.interval,
            standing.nextDue,
            standing.executionsLeft,
            standing.cancelled,
            standing.exists
        );
    }

    /// @notice Pay against an invoice. The gross amount passes policy and
    /// credential checks, moves to the factoring contract, which keeps
    /// its advance share and forwards the residual to the contractor.
    function payInvoice(uint256 invoiceId, externalEuint64 amountInput, bytes calldata inputProof)
        external
        nonReentrant
        returns (uint256 paymentId)
    {
        if (invoiceFactoring == address(0)) revert InvoiceNotPayable();
        (address contractor, address invoicePayer,, uint8 status) =
            IInvoiceFactoring(invoiceFactoring).invoiceInfo(invoiceId);
        if (invoicePayer != msg.sender) revert InvoiceMismatch();
        // Status: 0 issued, 1 advanced, 2 settled, 3 cancelled.
        if (status > 1) revert InvoiceNotPayable();
        euint64 amount = FHE.fromExternal(amountInput, inputProof);
        euint64 gross = _clampedGross(msg.sender, msg.sender, contractor, amount);
        euint64 actual = _zero64();
        if (LoToken.operatorActive(token, msg.sender, address(this))) {
            actual = LoToken.transferFrom(token, msg.sender, invoiceFactoring, gross);
        }
        FHE.allowTransient(actual, invoiceFactoring);
        IInvoiceFactoring(invoiceFactoring).settle(invoiceId, actual);
        paymentId = _recordPayment(msg.sender, msg.sender, contractor, actual);
        emit InvoicePayment(paymentId, invoiceId, msg.sender);
    }

    function _pay(address payer, address spender, address contractor, euint64 amount)
        internal
        returns (uint256 paymentId)
    {
        if (contractor == address(0)) revert ZeroAddress();
        // Self payment would let one actor manufacture a running total and
        // draw advances against their own recycled money. Colluding payer
        // and contractor pairs remain the stated trust limit.
        if (contractor == payer) revert SelfPayment();
        euint64 gross = _clampedGross(payer, spender, contractor, amount);
        euint64 actualTotal = _moveWithWaterfall(payer, contractor, gross);
        paymentId = _recordPayment(payer, spender, contractor, actualTotal);
    }

    /// @notice Policy and credential in one encrypted expression, then
    /// select. This is the only place a payment amount is gated.
    function _clampedGross(address payer, address spender, address contractor, euint64 amount)
        internal
        returns (euint64 gross)
    {
        ebool approved = registry.approvedHandleFor(contractor, address(policy));
        euint8 tier = registry.tierHandleFor(contractor, address(policy));
        FHE.allowTransient(amount, address(policy));
        ebool ok = policy.evaluate(payer, spender, amount, approved, tier);
        gross = FHE.select(ok, amount, _zero64());
        FHE.allowThis(gross);
    }

    function _moveWithWaterfall(address payer, address contractor, euint64 gross)
        internal
        returns (euint64 actualTotal)
    {
        euint64 repay = _zero64();
        euint64 net = gross;
        address repayTarget = contractor;
        if (advancePool != address(0)) {
            FHE.allowTransient(gross, advancePool);
            (repay, net) = IAdvancePool(advancePool).quoteRepay(payer, contractor, gross);
            repayTarget = advancePool;
        }
        euint64 repayActual = _zero64();
        euint64 netActual = _zero64();
        if (LoToken.operatorActive(token, payer, address(this))) {
            repayActual = LoToken.transferFrom(token, payer, repayTarget, repay);
            // Waterfall order guard. Token transfers clamp all or nothing,
            // so if the repayment leg failed for low balance the net leg
            // must not land on its own. Net moves only when the repayment
            // leg moved in full (including the zero repayment case).
            euint64 netToMove = FHE.select(FHE.eq(repayActual, repay), net, _zero64());
            netActual = LoToken.transferFrom(token, payer, contractor, netToMove);
        }
        if (advancePool != address(0)) {
            FHE.allowTransient(repayActual, advancePool);
            IAdvancePool(advancePool).confirmRepay(payer, contractor, repayActual);
        }
        actualTotal = _clampAdd(repayActual, netActual);
        FHE.allowThis(actualTotal);
    }

    function _recordPayment(address payer, address spender, address contractor, euint64 actualTotal)
        internal
        returns (uint256 paymentId)
    {
        paymentId = _recordRunningTotal(payer, contractor, actualTotal);
        FHE.allowTransient(actualTotal, address(policy));
        policy.recordSpend(payer, spender, actualTotal);
        if (periodTotals != address(0)) {
            FHE.allowTransient(actualTotal, periodTotals);
            IPeriodTotals(periodTotals).record(payer, actualTotal);
        }
    }

    function _recordRunningTotal(address payer, address contractor, euint64 actualTotal)
        internal
        returns (uint256 paymentId)
    {
        euint64 total = _clampAdd(_ensure64(_runningTotals[payer][contractor]), actualTotal);
        _runningTotals[payer][contractor] = total;
        _grantRunningTotal(payer, contractor, total);
        _lastPayments[payer][contractor] = actualTotal;
        _grant64(actualTotal, payer, contractor);
        paymentId = nextPaymentId++;
        emit Payment(paymentId, payer, contractor);
    }

    function _grantRunningTotal(address payer, address contractor, euint64 total) internal {
        _grant64(total, payer, contractor, auditorAccessOf[payer]);
        if (advancePool != address(0)) FHE.allow(total, advancePool);
        if (incomeProof != address(0)) FHE.allow(total, incomeProof);
    }
}
