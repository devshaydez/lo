// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {
    FHE,
    ebool,
    euint8,
    euint64,
    externalEbool,
    externalEuint8,
    externalEuint64
} from "@fhevm/solidity/lib/FHE.sol";
import {LoBase} from "./lib/LoBase.sol";

/// @title C4 SpendPolicy
/// @notice Per payer encrypted spend limits: per-payment cap, rolling
/// window cap, reserve floor and an optional credential requirement with
/// a minimum tier. Agent sub-accounts get their own daily and per
/// transaction caps. Evaluation never reverts on an encrypted condition.
/// It returns one encrypted ok flag and the router clamps with select.
/// @dev Reserve floor note. The payer token balance handle belongs to the
/// token contract and its future handles cannot be granted to this
/// contract in advance, so the floor is checked against an encrypted
/// treasury snapshot the payer refreshes when funding, minus what was
/// spent in the current window. It is a budget guard, not a live balance
/// read. That limit is documented rather than faked.
/// Window and agent day boundaries are plaintext time. Caps, spent
/// totals, the snapshot and the floor stay encrypted and are granted to
/// the payer and, if the payer registered one, their AuditorAccess
/// contract. Only the router may evaluate or record spend.
contract SpendPolicy is LoBase {
    struct Policy {
        euint64 perPaymentCap;
        euint64 windowCap;
        euint64 spentInWindow;
        euint64 reserveFloor;
        euint64 treasurySnapshot;
        ebool requireCredential;
        euint8 requiredTier;
        uint64 windowLength;
        uint64 windowStart;
        bool exists;
    }

    struct AgentAccount {
        euint64 dailyCap;
        euint64 perTxCap;
        euint64 spentToday;
        uint64 dayIndex;
        bool exists;
    }

    address public router;
    mapping(address => Policy) private _policies;
    mapping(address => mapping(address => AgentAccount)) private _agents;
    mapping(address => address) public auditorAccessOf;

    event RouterSet(address indexed router);
    event PolicySet(address indexed payer);
    event TreasurySnapshotSet(address indexed payer);
    event AgentRegistered(address indexed payer, address indexed agent);
    event AgentRevoked(address indexed payer, address indexed agent);
    event AuditorAccessSet(address indexed payer, address indexed auditorAccess);

    error NotRouter();
    error NoPolicy();
    error InvalidAgent();
    error InvalidWindow();

    modifier onlyRouter() {
        if (msg.sender != router) revert NotRouter();
        _;
    }

    function setRouter(address newRouter) external onlyOwner {
        if (newRouter == address(0)) revert ZeroAddress();
        router = newRouter;
        emit RouterSet(newRouter);
    }

    /// @notice The payer registers their own AuditorAccess contract so
    /// policy handles are granted to it for delegated accountant reads.
    function setAuditorAccess(address auditorAccess) external {
        auditorAccessOf[msg.sender] = auditorAccess;
        emit AuditorAccessSet(msg.sender, auditorAccess);
    }

    /// @notice Set or replace the payer policy. One input proof covers all
    /// six encrypted inputs. Spent-in-window and the window start are
    /// preserved across updates so a policy edit cannot reset the window.
    function setPolicy(
        externalEuint64 perPaymentCapInput,
        externalEuint64 windowCapInput,
        externalEuint64 reserveFloorInput,
        externalEuint64 treasurySnapshotInput,
        externalEbool requireCredentialInput,
        externalEuint8 requiredTierInput,
        uint64 windowLength,
        bytes calldata inputProof
    ) external {
        if (windowLength == 0) revert InvalidWindow();
        Policy storage policy = _policies[msg.sender];
        policy.perPaymentCap = FHE.fromExternal(perPaymentCapInput, inputProof);
        policy.windowCap = FHE.fromExternal(windowCapInput, inputProof);
        policy.reserveFloor = FHE.fromExternal(reserveFloorInput, inputProof);
        policy.treasurySnapshot = FHE.fromExternal(treasurySnapshotInput, inputProof);
        policy.requireCredential = FHE.fromExternal(requireCredentialInput, inputProof);
        policy.requiredTier = FHE.fromExternal(requiredTierInput, inputProof);
        policy.windowLength = windowLength;
        if (!policy.exists) {
            policy.spentInWindow = _zero64();
            policy.windowStart = uint64(block.timestamp);
            policy.exists = true;
            _initSelfAccount(msg.sender);
        }
        _grantPolicy(msg.sender);
        emit PolicySet(msg.sender);
    }

    function setTreasurySnapshot(externalEuint64 snapshotInput, bytes calldata inputProof) external {
        Policy storage policy = _policies[msg.sender];
        if (!policy.exists) revert NoPolicy();
        policy.treasurySnapshot = FHE.fromExternal(snapshotInput, inputProof);
        _grant64(policy.treasurySnapshot, msg.sender, auditorAccessOf[msg.sender]);
        emit TreasurySnapshotSet(msg.sender);
    }

    /// @notice Register an agent sub-account with encrypted caps. The
    /// agent can spend from the payer treasury through the router, bounded
    /// by these caps and by the payer policy. Re-registering preserves
    /// spent-today so caps cannot be reset by re-registering.
    function registerAgent(
        address agent,
        externalEuint64 dailyCapInput,
        externalEuint64 perTxCapInput,
        bytes calldata inputProof
    ) external {
        if (agent == address(0) || agent == msg.sender) revert InvalidAgent();
        AgentAccount storage account = _agents[msg.sender][agent];
        account.dailyCap = FHE.fromExternal(dailyCapInput, inputProof);
        account.perTxCap = FHE.fromExternal(perTxCapInput, inputProof);
        if (!account.exists) {
            account.spentToday = _zero64();
            account.dayIndex = uint64(block.timestamp / 1 days);
            account.exists = true;
        }
        _grant64(account.dailyCap, msg.sender, agent);
        _grant64(account.perTxCap, msg.sender, agent);
        _grant64(account.spentToday, msg.sender, agent);
        emit AgentRegistered(msg.sender, agent);
    }

    function revokeAgent(address agent) external {
        AgentAccount storage account = _agents[msg.sender][agent];
        account.dailyCap = _zero64();
        account.perTxCap = _zero64();
        account.exists = false;
        _grant64(account.dailyCap, msg.sender, agent);
        _grant64(account.perTxCap, msg.sender, agent);
        emit AgentRevoked(msg.sender, agent);
    }

    function isAgent(address payer, address spender) external view returns (bool) {
        return spender != payer && _agents[payer][spender].exists;
    }

    function policyExists(address payer) external view returns (bool) {
        return _policies[payer].exists;
    }

    function windowInfo(address payer) external view returns (uint64 windowStart, uint64 windowLength) {
        Policy storage policy = _policies[payer];
        return (policy.windowStart, policy.windowLength);
    }

    function policyHandles(address payer)
        external
        view
        returns (
            euint64 perPaymentCap,
            euint64 windowCap,
            euint64 spentInWindow,
            euint64 reserveFloor,
            euint64 treasurySnapshot,
            ebool requireCredential,
            euint8 requiredTier
        )
    {
        Policy storage policy = _policies[payer];
        return (
            policy.perPaymentCap,
            policy.windowCap,
            policy.spentInWindow,
            policy.reserveFloor,
            policy.treasurySnapshot,
            policy.requireCredential,
            policy.requiredTier
        );
    }

    function agentHandles(address payer, address spender)
        external
        view
        returns (euint64 dailyCap, euint64 perTxCap, euint64 spentToday)
    {
        AgentAccount storage account = _agents[payer][spender];
        return (account.dailyCap, account.perTxCap, account.spentToday);
    }

    /// @notice Re-grant current policy handles to the payer and their
    /// registered AuditorAccess. Useful when the auditor contract was
    /// registered after the policy was set. Grants go only to addresses
    /// the payer configured, so anyone may call it.
    function refreshGrants(address payer) external {
        if (_policies[payer].exists) _grantPolicy(payer);
    }

    /// @notice Evaluate one payment against every limit in one encrypted
    /// expression. Caller is the router, which grants transient access to
    /// the amount, credential flag and tier before calling. Returns an
    /// encrypted ok flag with transient access for the router. A payer
    /// with no policy has zero caps, so any positive amount clamps.
    function evaluate(address payer, address spender, euint64 amount, ebool approved, euint8 tier)
        external
        onlyRouter

        returns (ebool ok)
    {
        _rollWindow(payer);
        _rollAgentDay(payer, spender);
        ok = FHE.and(_cumulativeOk(payer, spender, amount), _itemOk(payer, spender, amount, approved, tier));
        FHE.allowTransient(ok, msg.sender);
    }

    /// @notice Cumulative limits for a batch total: window cap, reserve
    /// floor and agent daily cap, evaluated once for the whole batch so
    /// batch depth does not grow with sequential spent updates. A batch
    /// is evaluated as a whole: if the batch total breaches a cumulative
    /// limit, every item clamps.
    function evaluateCumulative(address payer, address spender, euint64 totalAmount)
        external
        onlyRouter

        returns (ebool ok)
    {
        _rollWindow(payer);
        _rollAgentDay(payer, spender);
        ok = _cumulativeOk(payer, spender, totalAmount);
        FHE.allowTransient(ok, msg.sender);
    }

    /// @notice Per-item limits for one batch item: per-payment cap,
    /// credential and agent per-transaction cap.
    function evaluateItem(address payer, address spender, euint64 amount, ebool approved, euint8 tier)
        external
        onlyRouter

        returns (ebool ok)
    {
        ok = _itemOk(payer, spender, amount, approved, tier);
        FHE.allowTransient(ok, msg.sender);
    }

    function _cumulativeOk(address payer, address spender, euint64 amount) internal returns (ebool) {
        Policy storage policy = _policies[payer];
        euint64 spent = _ensure64(policy.spentInWindow);
        (euint64 candidate, ebool addOk) = _addChecked(spent, amount);
        // addOk is the wraparound guard: candidate >= spent exactly when
        // the addition did not wrap modulo 2^64.
        ebool windowOk = FHE.le(candidate, _ensure64(policy.windowCap));
        (euint64 candidatePlusFloor, ebool floorAddOk) =
            _addChecked(candidate, _ensure64(policy.reserveFloor));
        ebool reserveOk = FHE.and(floorAddOk, FHE.le(candidatePlusFloor, _ensure64(policy.treasurySnapshot)));
        ebool ok = FHE.and(addOk, FHE.and(windowOk, reserveOk));
        if (spender != payer) {
            AgentAccount storage account = _agents[payer][spender];
            euint64 agentSpent = _ensure64(account.spentToday);
            (euint64 agentCandidate, ebool agentAddOk) = _addChecked(agentSpent, amount);
            ok = FHE.and(
                ok,
                FHE.and(FHE.le(agentCandidate, _ensure64(account.dailyCap)), agentAddOk)
            );
        }
        return ok;
    }

    function _itemOk(address payer, address spender, euint64 amount, ebool approved, euint8 tier)
        internal
        returns (ebool)
    {
        Policy storage policy = _policies[payer];
        ebool perPaymentOk = FHE.le(amount, _ensure64(policy.perPaymentCap));
        ebool tierOk = FHE.ge(tier, _ensure8(policy.requiredTier));
        ebool credentialOk =
            FHE.or(FHE.not(_ensureBool(policy.requireCredential)), FHE.and(approved, tierOk));
        ebool ok = FHE.and(perPaymentOk, credentialOk);
        if (spender != payer) {
            AgentAccount storage account = _agents[payer][spender];
            ok = FHE.and(ok, FHE.le(amount, _ensure64(account.perTxCap)));
        }
        return ok;
    }

    /// @notice Record what actually moved after the token transfer. The
    /// router passes the transferred total, so an underfunded payment that
    /// clamped at the token does not consume window or agent budget.
    function recordSpend(address payer, address spender, euint64 actual) external onlyRouter {
        Policy storage policy = _policies[payer];
        if (policy.exists) {
            policy.spentInWindow = _clampAdd(_ensure64(policy.spentInWindow), actual);
            _grant64(policy.spentInWindow, payer, auditorAccessOf[payer]);
        }
        AgentAccount storage account = _agents[payer][spender];
        if (spender != payer && account.exists) {
            account.spentToday = _clampAdd(_ensure64(account.spentToday), actual);
            _grant64(account.spentToday, payer, spender);
        }
    }

    function _initSelfAccount(address payer) internal {
        AgentAccount storage account = _agents[payer][payer];
        if (!account.exists) {
            account.dailyCap = FHE.asEuint64(type(uint64).max);
            account.perTxCap = FHE.asEuint64(type(uint64).max);
            account.spentToday = _zero64();
            account.dayIndex = uint64(block.timestamp / 1 days);
            account.exists = true;
            _grant64(account.dailyCap, payer, address(0));
            _grant64(account.perTxCap, payer, address(0));
            _grant64(account.spentToday, payer, address(0));
        }
    }

    function _grantPolicy(address payer) internal {
        Policy storage policy = _policies[payer];
        address auditor = auditorAccessOf[payer];
        _grant64(policy.perPaymentCap, payer, auditor);
        _grant64(policy.windowCap, payer, auditor);
        _grant64(policy.spentInWindow, payer, auditor);
        _grant64(policy.reserveFloor, payer, auditor);
        _grant64(policy.treasurySnapshot, payer, auditor);
        _grantBool(policy.requireCredential, payer, auditor);
        _grant8(policy.requiredTier, payer, auditor);
    }

    function _rollWindow(address payer) internal {
        Policy storage policy = _policies[payer];
        if (!policy.exists) return;
        if (block.timestamp >= uint256(policy.windowStart) + uint256(policy.windowLength)) {
            policy.spentInWindow = _zero64();
            policy.windowStart = uint64(block.timestamp);
            _grant64(policy.spentInWindow, payer, auditorAccessOf[payer]);
        }
    }

    function _rollAgentDay(address payer, address spender) internal {
        AgentAccount storage account = _agents[payer][spender];
        if (!account.exists) return;
        uint64 today = uint64(block.timestamp / 1 days);
        if (today != account.dayIndex) {
            account.spentToday = _zero64();
            account.dayIndex = today;
            _grant64(account.spentToday, payer, spender);
        }
    }
}
