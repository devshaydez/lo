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
/// An advance that does not fit liquidity clamps to zero and still marks
/// the invoice advanced, so the on-chain shape does not reveal the clamp.
/// The contractor can decrypt their own advance to see what landed.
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
    }

    address public token;
    address public router;
    uint64 public advanceRateBps;

    euint64 private _liquidity;
    euint64 private _totalDeposited;
    euint64 private _totalOutstanding;
    mapping(address => euint64) private _positions;
    mapping(uint256 => Invoice) private _invoices;
    uint256 public nextInvoiceId;

    event RouterSet(address indexed router);
    event AdvanceRateSet(address indexed owner);
    event Deposited(address indexed lender);
    event Withdrawn(address indexed lender);
    event InvoiceIssued(uint256 indexed invoiceId, address indexed contractor, address indexed payer);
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
        _grantTotals();
    }

    function setRouter(address newRouter) external onlyOwner {
        if (newRouter == address(0)) revert ZeroAddress();
        router = newRouter;
        emit RouterSet(newRouter);
    }

    function setAdvanceRateBps(uint64 newRateBps) external onlyOwner {
        if (newRateBps == 0 || newRateBps > 10000) revert InvalidRate();
        advanceRateBps = newRateBps;
        emit AdvanceRateSet(msg.sender);
    }

    function deposit(externalEuint64 amountInput, bytes calldata inputProof) external {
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

    function withdraw(externalEuint64 amountInput, bytes calldata inputProof) external {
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
        returns (uint256 invoiceId)
    {
        if (payer == address(0)) revert ZeroAddress();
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

    /// @notice Take the advance. Only the contractor, only once, while
    /// the invoice is issued. Clamps to zero above liquidity.
    function advanceAgainstInvoice(uint256 invoiceId) external {
        Invoice storage invoice = _invoices[invoiceId];
        if (!invoice.exists) revert NoInvoice();
        if (invoice.contractor != msg.sender) revert NotContractor();
        if (invoice.status != Status.Issued) revert InvoiceNotIssued();
        invoice.status = Status.Advanced;

        (euint64 product, ebool mulOk) = _mulPlainChecked(invoice.faceValue, advanceRateBps);
        euint64 advance = FHE.div(product, 10000);
        ebool ok = FHE.and(mulOk, FHE.le(advance, _liquidity));
        euint64 granted = FHE.select(ok, advance, _zero64());
        euint64 actual = LoToken.transfer(token, msg.sender, granted);
        ebool landed = FHE.and(ok, FHE.eq(actual, granted));
        euint64 credited = FHE.select(landed, advance, _zero64());

        invoice.advanceOutstanding = credited;
        _grant64(credited, invoice.contractor, invoice.payer);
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
        returns (euint64 kept, euint64 residualActual)
    {
        Invoice storage invoice = _invoices[invoiceId];
        if (!invoice.exists) revert NoInvoice();
        euint64 outstanding = _ensure64(invoice.advanceOutstanding);
        kept = _min64(paid, outstanding);
        euint64 residual = FHE.sub(paid, kept);
        residualActual = LoToken.transfer(token, invoice.contractor, residual);
        invoice.advanceOutstanding = FHE.sub(outstanding, kept);
        _grant64(invoice.advanceOutstanding, invoice.contractor, invoice.payer);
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

    /// @notice Mark settled once the parties agree the invoice is done.
    /// Outstanding is encrypted, so closing is a plaintext workflow step
    /// by the contractor or payer, not an amount check.
    function closeInvoice(uint256 invoiceId) external {
        Invoice storage invoice = _invoices[invoiceId];
        if (!invoice.exists) revert NoInvoice();
        if (msg.sender != invoice.contractor && msg.sender != invoice.payer) revert NotContractor();
        if (invoice.status == Status.Settled || invoice.status == Status.Cancelled) revert InvoiceNotOpen();
        invoice.status = Status.Settled;
        emit InvoiceClosed(invoiceId);
    }

    function cancelInvoice(uint256 invoiceId) external {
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

    function _grantTotals() internal {
        _grant64(_liquidity, owner);
        _grant64(_totalDeposited, owner);
        _grant64(_totalOutstanding, owner);
    }
}
