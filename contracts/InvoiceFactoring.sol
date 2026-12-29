// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {LoBase} from "./lib/LoBase.sol";
import {LoToken} from "./LoToken.sol";

/// @title C6 InvoiceFactoring
/// @notice A contractor issues an encrypted invoice against a payer and
/// can take an advance at a plaintext advance rate against the face
/// value, funded by lender deposits into this contract. Settlement runs
/// through the payroll router: the payer payment lands here, this
/// contract keeps up to the outstanding advance and forwards the residual
/// to the contractor. Face value is granted to the contractor and payer
/// only. Advance and outstanding are granted to the contractor and payer.
/// Lender positions are granted to each lender only.
/// A per-contractor encrypted ceiling bounds aggregate advance
/// outstanding across every invoice for that contractor, the same
/// pattern as AdvancePool. A colluding contractor and payer pair can
/// manufacture an accepted invoice with no real payment, so the ceiling
/// is the bound on what that pair can extract from lenders. Zero until
/// the owner sets it, so no advance can pass before then.
/// An advance that does not fit liquidity or the ceiling clamps to zero
/// and still marks the invoice advanced, with the same writes and event
/// as a landed advance, so status does not reveal the clamp. The invoice
/// stays retryable until an advance actually lands: a retry is gated in
/// encrypted form on advance outstanding still being zero, so a landed
/// advance can never be drawn twice and a clamped attempt can be
/// retried after the pool is funded or the ceiling is raised. Leak
/// tradeoff, stated plainly: the retry transaction itself is public, so
/// an observer may infer the contractor believes the first attempt
/// clamped, or is probing, and a successful retry timing may suggest
/// liquidity or the ceiling changed. The contract never confirms the
/// clamp, and amounts, ceiling and liquidity stay encrypted. Keeping
/// status at issued after a clamp would instead confirm the clamp to
/// every observer, which leaks more. The contractor can decrypt their
/// own advance to see what landed.
/// Status is plaintext because it is workflow state, not an amount.
contract InvoiceFactoring is LoBase {
    enum Status {
        Issued,
        Advanced,
        Settled,
        Cancelled
    }

    struct Invoice {
        address contractor;
        address payer;
        euint64 faceValue;
        euint64 advanceOutstanding;
        uint64 dueDate;
        Status status;
        bool exists;
        bool payerAccepted;
        bool settlementStarted;
        bool contractorCloseApproved;
        bool payerCloseApproved;
    }

    address public token;
    address public router;
    uint64 public advanceRateBps;

    /// @notice True once the owner has set the encrypted ceiling. The
    /// deploy script read-back asserts this instead of trusting the
    /// recorded setCeiling transaction. The ceiling value itself stays
    /// encrypted; only the fact that one was set is public.
    bool public ceilingSet;

    euint64 private _liquidity;
    euint64 private _totalDeposited;
    euint64 private _totalOutstanding;
    euint64 private _ceiling;
    mapping(address => euint64) private _positions;
    mapping(address => euint64) private _outstandingByContractor;
    mapping(uint256 => Invoice) private _invoices;
    uint256 public nextInvoiceId;

    event RouterSet(address indexed router);
    event CeilingSet(address indexed owner);
    event AdvanceRateSet(address indexed owner);
    event Deposited(address indexed lender);
    event Withdrawn(address indexed lender);
    event InvoiceIssued(uint256 indexed invoiceId, address indexed contractor, address indexed payer);
    event InvoiceAccepted(uint256 indexed invoiceId, address indexed payer);
    event InvoiceCloseApproved(uint256 indexed invoiceId, address indexed approver);
    event InvoiceAdvanced(uint256 indexed invoiceId, address indexed contractor);
    event InvoiceSettled(uint256 indexed invoiceId);
    event InvoiceClosed(uint256 indexed invoiceId);
    event InvoiceCancelled(uint256 indexed invoiceId);

    error NotRouter();
    error InvalidRate();
    error NoInvoice();
    error NotContractor();
    error InvoiceNotIssued();
    error InvoiceNotOpen();
    error NotPayer();
    error InvoiceNotAccepted();
    error InvoicePastDue();
    error SelfInvoice();

    modifier onlyRouter() {
        if (msg.sender != router) revert NotRouter();
        _;
    }

    constructor(address token_, uint64 advanceRateBps_) {
        if (token_ == address(0)) revert ZeroAddress();
        if (advanceRateBps_ == 0 || advanceRateBps_ > 10000) revert InvalidRate();
        token = token_;
        advanceRateBps = advanceRateBps_;
        _liquidity = _zero64();
        _totalDeposited = _zero64();
        _totalOutstanding = _zero64();
        _ceiling = _zero64();
        _grantTotals();
        _grant64(_ceiling, owner);
    }

    function setRouter(address newRouter) external onlyOwner {
        if (newRouter == address(0)) revert ZeroAddress();
        router = newRouter;
        emit RouterSet(newRouter);
    }

    /// @notice Encrypted per-contractor aggregate advance ceiling, the
    /// same owner set encrypted input pattern as AdvancePool.setCeiling.
    function setCeiling(externalEuint64 ceilingInput, bytes calldata inputProof) external onlyOwner {
        _ceiling = FHE.fromExternal(ceilingInput, inputProof);
        _grant64(_ceiling, owner);
        ceilingSet = true;
        emit CeilingSet(msg.sender);
    }

    function setAdvanceRateBps(uint64 newRateBps) external onlyOwner {
        if (newRateBps == 0 || newRateBps > 10000) revert InvalidRate();
        advanceRateBps = newRateBps;
        emit AdvanceRateSet(msg.sender);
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

    function withdraw(externalEuint64 amountInput, bytes calldata inputProof) external nonReentrant {
        euint64 amount = FHE.fromExternal(amountInput, inputProof);
        ebool ok = FHE.and(FHE.le(amount, _ensure64(_positions[msg.sender])), FHE.le(amount, _liquidity));
        euint64 granted = FHE.select(ok, amount, _zero64());
        euint64 actual = LoToken.transfer(token, msg.sender, granted);
        _liquidity = _subFloor(_liquidity, actual);
        _totalDeposited = _subFloor(_totalDeposited, actual);
        _positions[msg.sender] = _subFloor(_ensure64(_positions[msg.sender]), actual);
        _grantTotals();
        _grant64(_positions[msg.sender], msg.sender);
        emit Withdrawn(msg.sender);
    }

    function issueInvoice(address payer, externalEuint64 faceValueInput, uint64 dueDate, bytes calldata inputProof)
        external
        nonReentrant
        returns (uint256 invoiceId)
    {
        if (payer == address(0)) revert ZeroAddress();
        if (payer == msg.sender) revert SelfInvoice();
        euint64 faceValue = FHE.fromExternal(faceValueInput, inputProof);
        invoiceId = nextInvoiceId++;
        Invoice storage invoice = _invoices[invoiceId];
        invoice.contractor = msg.sender;
        invoice.payer = payer;
        invoice.faceValue = faceValue;
        invoice.advanceOutstanding = _zero64();
        invoice.dueDate = dueDate;
        invoice.status = Status.Issued;
        invoice.exists = true;
        _grant64(faceValue, msg.sender, payer);
        _grant64(invoice.advanceOutstanding, msg.sender, payer);
        emit InvoiceIssued(invoiceId, msg.sender, payer);
    }

    /// @notice The named payer accepts the invoice. Without acceptance
    /// anyone could invent an invoice against any payer and draw the
    /// advance from lender funds. Acceptance is plaintext workflow state:
    /// it reveals the payer acknowledges this invoice, not its amount,
    /// which the payer can already decrypt as a granted reader.
    function acceptInvoice(uint256 invoiceId) external nonReentrant {
        Invoice storage invoice = _invoices[invoiceId];
        if (!invoice.exists) revert NoInvoice();
        if (invoice.payer != msg.sender) revert NotPayer();
        if (invoice.status != Status.Issued || invoice.settlementStarted) revert InvoiceNotIssued();
        invoice.payerAccepted = true;
        emit InvoiceAccepted(invoiceId, msg.sender);
    }

    /// @notice Take the advance, or retry a clamped attempt. Only the
    /// contractor, while the invoice is issued or advanced but not yet
    /// landed, payer accepted, unsettled and not past due. Clamps to
    /// zero above liquidity or the ceiling, and to zero once an advance
    /// has landed, so the same call shape covers first attempt, retry
    /// and a repeat after landing.
    function advanceAgainstInvoice(uint256 invoiceId) external nonReentrant {
        Invoice storage invoice = _invoices[invoiceId];
        if (!invoice.exists) revert NoInvoice();
        if (invoice.contractor != msg.sender) revert NotContractor();
        if (
            (invoice.status != Status.Issued && invoice.status != Status.Advanced) || invoice.settlementStarted
        ) revert InvoiceNotIssued();
        if (!invoice.payerAccepted) revert InvoiceNotAccepted();
        if (block.timestamp > invoice.dueDate) revert InvoicePastDue();
        invoice.status = Status.Advanced;

        euint64 advance = _bpsOf(invoice.faceValue, advanceRateBps);
        ebool ok = FHE.le(advance, _liquidity);
        // Retry gate in encrypted form: only an invoice with no landed
        // advance outstanding can draw. A zero advance stays retryable
        // and keeps paying zero, so it cannot be used to drain either.
        euint64 alreadyOutstanding = _ensure64(invoice.advanceOutstanding);
        ok = FHE.and(ok, FHE.eq(alreadyOutstanding, _zero64()));
        // Ceiling is per contractor in aggregate across invoices, not per
        // invoice: outstanding plus this advance must fit under it, so
        // splitting a fake invoice into many cannot drain lenders.
        euint64 contractorOutstanding = _ensure64(_outstandingByContractor[msg.sender]);
        (euint64 contractorCandidate, ebool ceilingAddOk) = _addChecked(contractorOutstanding, advance);
        ok = FHE.and(ok, FHE.and(ceilingAddOk, FHE.le(contractorCandidate, _ceiling)));
        euint64 granted = FHE.select(ok, advance, _zero64());
        euint64 actual = LoToken.transfer(token, msg.sender, granted);
        ebool landed = FHE.and(ok, FHE.eq(actual, granted));
        euint64 credited = FHE.select(landed, advance, _zero64());

        invoice.advanceOutstanding = _clampAdd(alreadyOutstanding, credited);
        _grant64(invoice.advanceOutstanding, invoice.contractor, invoice.payer);
        _outstandingByContractor[msg.sender] = _clampAdd(contractorOutstanding, credited);
        _grant64(_outstandingByContractor[msg.sender], msg.sender);
        _totalOutstanding = _clampAdd(_totalOutstanding, credited);
        _liquidity = _subFloor(_liquidity, actual);
        _grantTotals();
        emit InvoiceAdvanced(invoiceId, msg.sender);
    }

    /// @notice Settlement hook called by the router after the payer
    /// payment landed in this contract. Keeps up to the outstanding
    /// advance, forwards the residual to the contractor, and returns both
    /// handles with transient access for the router.
    function settle(uint256 invoiceId, euint64 paid)
        external
        onlyRouter
        nonReentrant
        returns (euint64 kept, euint64 residualActual)
    {
        Invoice storage invoice = _invoices[invoiceId];
        if (!invoice.exists) revert NoInvoice();
        if (invoice.status == Status.Settled || invoice.status == Status.Cancelled) revert InvoiceNotOpen();
        // Any settlement payment consumes the advance right, so an invoice
        // paid without an advance cannot then be factored as well.
        invoice.settlementStarted = true;
        euint64 outstanding = _ensure64(invoice.advanceOutstanding);
        kept = _min64(paid, outstanding);
        euint64 residual = FHE.sub(paid, kept);
        residualActual = LoToken.transfer(token, invoice.contractor, residual);
        invoice.advanceOutstanding = FHE.sub(outstanding, kept);
        _grant64(invoice.advanceOutstanding, invoice.contractor, invoice.payer);
        // Settlement repayment frees ceiling headroom by what was kept.
        // Closing an invoice without settlement does not, so a colluding
        // pair cannot reset the ceiling by closing their own invoice.
        _outstandingByContractor[invoice.contractor] =
            _subFloor(_ensure64(_outstandingByContractor[invoice.contractor]), kept);
        _grant64(_outstandingByContractor[invoice.contractor], invoice.contractor);
        _totalOutstanding = _subFloor(_totalOutstanding, kept);
        // Liquidity grows by what stayed here: the kept share plus any
        // residual that could not move.
        _liquidity = _clampAdd(_liquidity, FHE.sub(paid, residualActual));
        _grantTotals();
        FHE.allowThis(kept);
        FHE.allowTransient(kept, msg.sender);
        FHE.allowTransient(residualActual, msg.sender);
        emit InvoiceSettled(invoiceId);
    }

    /// @notice Close once both parties approve. Outstanding is encrypted,
    /// so closing is a plaintext workflow step, not an amount check.
    /// Requiring both approvals stops either party closing unilaterally
    /// while an advance is still outstanding and blocking settlement.
    function closeInvoice(uint256 invoiceId) external nonReentrant {
        Invoice storage invoice = _invoices[invoiceId];
        if (!invoice.exists) revert NoInvoice();
        if (msg.sender != invoice.contractor && msg.sender != invoice.payer) revert NotContractor();
        if (invoice.status == Status.Settled || invoice.status == Status.Cancelled) revert InvoiceNotOpen();
        if (msg.sender == invoice.contractor) invoice.contractorCloseApproved = true;
        if (msg.sender == invoice.payer) invoice.payerCloseApproved = true;
        emit InvoiceCloseApproved(invoiceId, msg.sender);
        if (invoice.contractorCloseApproved && invoice.payerCloseApproved) {
            invoice.status = Status.Settled;
            emit InvoiceClosed(invoiceId);
        }
    }

    function cancelInvoice(uint256 invoiceId) external nonReentrant {
        Invoice storage invoice = _invoices[invoiceId];
        if (!invoice.exists) revert NoInvoice();
        if (invoice.contractor != msg.sender) revert NotContractor();
        if (invoice.status != Status.Issued) revert InvoiceNotIssued();
        invoice.status = Status.Cancelled;
        emit InvoiceCancelled(invoiceId);
    }

    function invoiceInfo(uint256 invoiceId)
        external
        view
        returns (address contractor, address payer, uint64 dueDate, uint8 status)
    {
        Invoice storage invoice = _invoices[invoiceId];
        if (!invoice.exists) revert NoInvoice();
        return (invoice.contractor, invoice.payer, invoice.dueDate, uint8(invoice.status));
    }

    function invoiceFlags(uint256 invoiceId)
        external
        view
        returns (bool payerAccepted, bool settlementStarted, bool contractorCloseApproved, bool payerCloseApproved)
    {
        Invoice storage invoice = _invoices[invoiceId];
        return (
            invoice.payerAccepted,
            invoice.settlementStarted,
            invoice.contractorCloseApproved,
            invoice.payerCloseApproved
        );
    }

    function faceValueHandle(uint256 invoiceId) external view returns (euint64) {
        return _invoices[invoiceId].faceValue;
    }

    function advanceOutstandingHandle(uint256 invoiceId) external view returns (euint64) {
        return _invoices[invoiceId].advanceOutstanding;
    }

    function liquidityHandle() external view returns (euint64) {
        return _liquidity;
    }

    function totalOutstandingHandle() external view returns (euint64) {
        return _totalOutstanding;
    }

    function positionHandle(address lender) external view returns (euint64) {
        return _positions[lender];
    }

    function ceilingHandle() external view returns (euint64) {
        return _ceiling;
    }

    function outstandingByContractorHandle(address contractor) external view returns (euint64) {
        return _outstandingByContractor[contractor];
    }

    function _grantTotals() internal {
        _grant64(_liquidity, owner);
        _grant64(_totalDeposited, owner);
        _grant64(_totalOutstanding, owner);
    }
}
