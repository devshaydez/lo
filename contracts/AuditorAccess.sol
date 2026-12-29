// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE} from "@fhevm/solidity/lib/FHE.sol";
import {LoBase} from "./lib/LoBase.sol";

/// @notice The ACL surface an externally owned account calls directly for
/// its own delegation. An EOA delegator calls the ACL itself:
/// delegateForUserDecryption to grant and revokeDelegationForUserDecryption
/// to revoke. A contract delegator uses FHE.delegateUserDecryption and
/// FHE.revokeUserDecryptionDelegation instead, with the contract as
/// delegator. The two patterns are not interchangeable.
interface IACLDelegation {
    function delegateForUserDecryption(address delegate, address contractAddress, uint64 expirationDate) external;
    function revokeDelegationForUserDecryption(address delegate, address contractAddress) external;
    function getUserDecryptionDelegationExpirationDate(address delegator, address delegate, address contractAddress)
        external
        view
        returns (uint64);
}

/// @title C8 AuditorAccess
/// @notice One AuditorAccess contract per payer. Lo contracts grant this
/// contract persistent access to that payer bookkeeping handles (running
/// totals, policy, period totals) when the payer registers it. The payer
/// then delegates decryption to an accountant address with an expiry,
/// scoped to one Lo contract at a time, and can revoke early. Expiry and
/// revocation are enforced by the ACL, so after expiry or revocation the
/// accountant can no longer decrypt, including handles they already saw.
/// Scope limit, stated plainly: delegation is per contract address, not
/// per handle. Because this contract only ever receives grants for its
/// owner payer handles, one payer accountant cannot reach another payer
/// books through it. Deploying one shared AuditorAccess for many payers
/// would break that separation and must not be done.
/// ACL rules enforced by the protocol: expiry strictly in the future and
/// different from the current value, at most one delegate or revoke per
/// block per delegator, delegate and contract tuple, and the three
/// addresses must all be distinct. Delegation does not bypass the ACL:
/// this contract and the context contract still need persistent
/// permission on each handle, which Lo grants when handles are created.
contract AuditorAccess is LoBase {
    struct Grant {
        address accountant;
        address contractAddress;
        uint64 expiry;
        bool active;
    }

    Grant[] private _grants;
    mapping(address => mapping(address => uint256)) private _grantIndexPlusOne;

    event Delegated(address indexed accountant, address indexed contractAddress, uint64 expiry);
    event DelegationRevoked(address indexed accountant, address indexed contractAddress);

    error InvalidDelegation();
    error ExpiryNotInFuture();
    error RenounceNotAllowed();

    /// @param payer The payer who owns this auditor contract. Only they
    /// can delegate or revoke.
    constructor(address payer) {
        if (payer == address(0)) revert ZeroAddress();
        owner = payer;
    }

    /// @notice Renouncing would permanently freeze delegation management
    /// for this payer, so it is blocked outright, not just discouraged.
    /// System contracts renounce after wiring; AuditorAccess never does.
    function renounceOwnership() external pure override {
        revert RenounceNotAllowed();
    }

    /// @notice Delegate decryption of this contract handles in the context
    /// of one Lo contract to an accountant until expiry.
    function delegate(address accountant, address contractAddress, uint64 expiry) external onlyOwner {
        if (
            accountant == address(0) || contractAddress == address(0) || accountant == contractAddress
                || accountant == address(this) || contractAddress == address(this)
        ) revert InvalidDelegation();
        if (expiry <= block.timestamp) revert ExpiryNotInFuture();
        FHE.delegateUserDecryption(accountant, contractAddress, expiry);
        uint256 indexPlusOne = _grantIndexPlusOne[accountant][contractAddress];
        if (indexPlusOne == 0) {
            _grants.push(Grant({accountant: accountant, contractAddress: contractAddress, expiry: expiry, active: true}));
            _grantIndexPlusOne[accountant][contractAddress] = _grants.length;
        } else {
            Grant storage grant = _grants[indexPlusOne - 1];
            grant.expiry = expiry;
            grant.active = true;
        }
        emit Delegated(accountant, contractAddress, expiry);
    }

    function revoke(address accountant, address contractAddress) external onlyOwner {
        FHE.revokeUserDecryptionDelegation(accountant, contractAddress);
        uint256 indexPlusOne = _grantIndexPlusOne[accountant][contractAddress];
        if (indexPlusOne != 0) {
            _grants[indexPlusOne - 1].active = false;
        }
        emit DelegationRevoked(accountant, contractAddress);
    }

    /// @notice Live expiry from the ACL. Zero means no active delegation.
    function expiryOf(address accountant, address contractAddress) external view returns (uint64) {
        return FHE.getDelegatedUserDecryptionExpirationDate(address(this), accountant, contractAddress);
    }

    function grantCount() external view returns (uint256) {
        return _grants.length;
    }

    function grantAt(uint256 index)
        external
        view
        returns (address accountant, address contractAddress, uint64 expiry, bool active)
    {
        Grant storage grant = _grants[index];
        bool live = grant.active && grant.expiry > block.timestamp;
        return (grant.accountant, grant.contractAddress, grant.expiry, live);
    }
}
