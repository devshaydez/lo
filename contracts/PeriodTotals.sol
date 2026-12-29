// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {LoBase} from "./lib/LoBase.sol";

/// @title C10 PeriodTotals
/// @notice Per payer per period encrypted total paid, recorded by the
/// router from actual transferred amounts. Closing a period snapshots
/// the total handle, starts a fresh period, and marks the snapshot
/// publicly decryptable. Finalizing verifies the KMS proof in a second
/// transaction and stores the plaintext total anyone can read. Line items
/// stay encrypted forever. Only the aggregate the payer chose to close
/// becomes public, and it cannot be unpublished.
contract PeriodTotals is LoBase {
    struct Period {
        euint64 total;
        uint64 publicTotal;
        bool closed;
        bool finalized;
        // When this period opened: first recorded payment for period 0,
        // the previous close for later periods. 0 means nothing recorded
        // yet. The keeper reads it to decide a close from chain state,
        // not from its own possibly wiped state file.
        uint64 openedAt;
    }

    address public router;
    address public keeper;
    mapping(address => uint256) public currentPeriodOf;
    mapping(address => mapping(uint256 => Period)) private _periods;
    mapping(address => address) public auditorAccessOf;
    mapping(address => bool) public keeperCloseAllowed;

    event RouterSet(address indexed router);
    event KeeperSet(address indexed keeper);
    event AuditorAccessSet(address indexed payer, address indexed auditorAccess);
    event KeeperCloseAllowedSet(address indexed payer, bool allowed);
    event PeriodClosed(address indexed payer, uint256 indexed periodId);
    event PeriodFinalized(address indexed payer, uint256 indexed periodId);

    error NotRouter();
    error NotPayerOrKeeper();
    error PeriodNotClosed();
    error PeriodAlreadyFinalized();

    modifier onlyRouter() {
        if (msg.sender != router) revert NotRouter();
        _;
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

    function setAuditorAccess(address auditorAccess) external {
        auditorAccessOf[msg.sender] = auditorAccess;
        emit AuditorAccessSet(msg.sender, auditorAccess);
    }

    /// @notice Closing publishes the period total, so the keeper may only
    /// close for a payer who opted in. The payer can always close their
    /// own period and can revoke this at any time.
    function setKeeperCloseAllowed(bool allowed) external {
        keeperCloseAllowed[msg.sender] = allowed;
        emit KeeperCloseAllowedSet(msg.sender, allowed);
    }

    /// @notice Record an actual payment total. Router only. No event per
    /// payment here: the router payment event already marks existence,
    /// and a second event would add timing correlation for no benefit.
    function record(address payer, euint64 actual) external onlyRouter {
        uint256 periodId = currentPeriodOf[payer];
        Period storage period = _periods[payer][periodId];
        if (period.openedAt == 0) period.openedAt = uint64(block.timestamp);
        period.total = _clampAdd(_ensure64(period.total), actual);
        _grant64(period.total, payer, auditorAccessOf[payer]);
    }

    /// @notice Close the payer current period and open the next one. The
    /// payer or the wired keeper may close. The snapshot handle is the
    /// stored total handle itself: later payments write new handles into
    /// the next period and cannot change the snapshot value.
    function closePeriod(address payer) external returns (uint256 periodId) {
        if (msg.sender != payer && !(msg.sender == keeper && keeperCloseAllowed[payer])) {
            revert NotPayerOrKeeper();
        }
        periodId = currentPeriodOf[payer];
        Period storage period = _periods[payer][periodId];
        period.total = _ensure64(period.total);
        _grant64(period.total, payer, auditorAccessOf[payer]);
        period.closed = true;
        currentPeriodOf[payer] = periodId + 1;
        _periods[payer][periodId + 1].openedAt = uint64(block.timestamp);
        FHE.makePubliclyDecryptable(period.total);
        emit PeriodClosed(payer, periodId);
    }

    /// @notice Second step of public decryption. Anyone may finalize with
    /// a valid KMS proof over the snapshot handle.
    function finalizePeriod(
        address payer,
        uint256 periodId,
        bytes calldata abiEncodedCleartexts,
        bytes calldata decryptionProof
    ) external {
        Period storage period = _periods[payer][periodId];
        if (!period.closed) revert PeriodNotClosed();
        if (period.finalized) revert PeriodAlreadyFinalized();
        bytes32[] memory handles = new bytes32[](1);
        handles[0] = euint64.unwrap(period.total);
        FHE.checkSignatures(handles, abiEncodedCleartexts, decryptionProof);
        period.publicTotal = abi.decode(abiEncodedCleartexts, (uint64));
        period.finalized = true;
        emit PeriodFinalized(payer, periodId);
    }

    function periodInfo(address payer, uint256 periodId)
        external
        view
        returns (bool closed, bool finalized, uint64 publicTotal)
    {
        Period storage period = _periods[payer][periodId];
        return (period.closed, period.finalized, period.publicTotal);
    }

    function periodOpenedAt(address payer, uint256 periodId) external view returns (uint64) {
        return _periods[payer][periodId].openedAt;
    }

    function totalHandle(address payer, uint256 periodId) external view returns (euint64) {
        return _periods[payer][periodId].total;
    }
}
