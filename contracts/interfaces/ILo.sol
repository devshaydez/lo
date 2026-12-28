// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {euint64} from "@fhevm/solidity/lib/FHE.sol";

/// @notice Cross-contract interfaces for Lo. Wiring is by constructor or
/// owner-only setter addresses. Trust: each Lo contract trusts the wired
/// Lo contracts to call hooks honestly and to grant transient access to
/// handles they pass. The owner who sets the addresses is trusted to wire
/// the real Lo contracts. Users trust the operator grants they sign:
/// an operator can move any amount while valid, so only Lo contracts
/// should ever be operators.
interface IPayrollRouterView {
    function runningTotalHandle(address payer, address contractor) external view returns (euint64);
}

interface IAdvancePool {
    function quoteRepay(address payer, address contractor, euint64 gross)
        external
        returns (euint64 repay, euint64 net);
    function confirmRepay(address payer, address contractor, euint64 repayActual) external;
}

interface IInvoiceFactoring {
    function invoiceInfo(uint256 invoiceId)
        external
        view
        returns (address contractor, address payer, uint64 dueDate, uint8 status);
    function settle(uint256 invoiceId, euint64 paid) external returns (euint64 kept, euint64 residualActual);
}

interface IPeriodTotals {
    function record(address payer, euint64 actual) external;
}
