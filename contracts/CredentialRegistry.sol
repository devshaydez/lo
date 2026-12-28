// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint8, externalEbool, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {LoBase} from "./lib/LoBase.sol";

/// @title C2 CredentialRegistry
/// @notice An issuer stores an encrypted approved flag and an encrypted
/// tier against a subject. Lo contracts read the handles and combine the
/// flag with the amount in one encrypted expression, so an unapproved
/// payment clamps to zero with the same on-chain shape as an approved one.
/// @dev Readers: the subject and the issuing issuer only. Other Lo
/// contracts receive transient access for same-transaction computation
/// through approvedHandleFor and tierHandleFor, which only the wired
/// router may call. Transient access is computation access: a caller who
/// could obtain it freely could derive a fresh handle from the flag and
/// grant themselves decryption of the derived value, so these functions
/// are router only and grant transient access to the router and the
/// policy contract it names, never to an arbitrary caller. Revocation replaces the stored handles with
/// encrypted false and tier zero. A handle that was already granted
/// cannot be un-granted in the ACL, so a subject who saved the old handle
/// can still decrypt that old value. New payments always read the new
/// handle. That limit is stated in the docs, not hidden.
contract CredentialRegistry is LoBase {
    struct Credential {
        ebool approved;
        euint8 tier;
        address issuer;
        bool exists;
    }

    address public router;
    mapping(address => bool) public isIssuer;
    mapping(address => Credential) private _credentials;

    ebool private _falseHandle;
    euint8 private _zeroTierHandle;

    event IssuerSet(address indexed issuer);
    event RouterSet(address indexed router);
    event CredentialIssued(address indexed subject, address indexed issuer);
    event CredentialRevoked(address indexed subject, address indexed issuer);

    error NotIssuer();
    error NotRouter();
    error CredentialOwnedByAnotherIssuer();
    error NoCredential();
    error NotCredentialIssuer();

    constructor() {
        _falseHandle = FHE.asEbool(false);
        FHE.allowThis(_falseHandle);
        _zeroTierHandle = FHE.asEuint8(0);
        FHE.allowThis(_zeroTierHandle);
    }

    function setRouter(address newRouter) external onlyOwner {
        if (newRouter == address(0)) revert ZeroAddress();
        router = newRouter;
        emit RouterSet(newRouter);
    }

    function setIssuer(address issuer, bool allowed) external onlyOwner {
        if (issuer == address(0)) revert ZeroAddress();
        isIssuer[issuer] = allowed;
        emit IssuerSet(issuer);
    }

    /// @notice Issue or replace a credential. The issuer is msg.sender so
    /// the encrypted inputs are bound to the issuer and this contract.
    /// One input proof covers both the flag and the tier.
    function issue(address subject, externalEbool approvedInput, externalEuint8 tierInput, bytes calldata inputProof)
        external

    {
        if (!isIssuer[msg.sender]) revert NotIssuer();
        if (subject == address(0)) revert ZeroAddress();
        Credential storage existing = _credentials[subject];
        if (existing.exists && existing.issuer != msg.sender && msg.sender != owner) {
            revert CredentialOwnedByAnotherIssuer();
        }
        ebool approved = FHE.fromExternal(approvedInput, inputProof);
        euint8 tier = FHE.fromExternal(tierInput, inputProof);
        _credentials[subject] = Credential({approved: approved, tier: tier, issuer: msg.sender, exists: true});
        _grantBool(approved, subject, msg.sender);
        _grant8(tier, subject, msg.sender);
        emit CredentialIssued(subject, msg.sender);
    }

    /// @notice Revoke by replacing the handles with encrypted false and
    /// zero tier. Only the issuing issuer or the registry owner.
    function revoke(address subject) external {
        Credential storage credential = _credentials[subject];
        if (!credential.exists) revert NoCredential();
        if (msg.sender != credential.issuer && msg.sender != owner) revert NotCredentialIssuer();
        ebool approved = FHE.asEbool(false);
        euint8 tier = FHE.asEuint8(0);
        credential.approved = approved;
        credential.tier = tier;
        _grantBool(approved, subject, credential.issuer);
        _grant8(tier, subject, credential.issuer);
        emit CredentialRevoked(subject, msg.sender);
    }

    function credentialIssuer(address subject) external view returns (address) {
        return _credentials[subject].issuer;
    }

    function hasCredential(address subject) external view returns (bool) {
        return _credentials[subject].exists;
    }

    /// @notice Handle for decryption by the subject or issuer. Subjects
    /// with no credential get a shared encrypted false handle.
    function approvedHandle(address subject) public view returns (ebool) {
        Credential storage credential = _credentials[subject];
        if (!credential.exists) return _falseHandle;
        return credential.approved;
    }

    function tierHandle(address subject) public view returns (euint8) {
        Credential storage credential = _credentials[subject];
        if (!credential.exists) return _zeroTierHandle;
        return credential.tier;
    }

    /// @notice Handle with transient access for the wired router and the
    /// policy contract it names, for same-transaction computation only.
    /// Router only: free transient access would be a decryption oracle
    /// through derived handles. The policy grant is made here directly
    /// rather than re-granted by the router, so no transient re-delegation
    /// chain is relied on.
    function approvedHandleFor(address subject, address alsoAllow) external returns (ebool handle) {
        if (msg.sender != router) revert NotRouter();
        handle = approvedHandle(subject);
        FHE.allowTransient(handle, msg.sender);
        if (alsoAllow != address(0) && alsoAllow != msg.sender) FHE.allowTransient(handle, alsoAllow);
    }

    function tierHandleFor(address subject, address alsoAllow) external returns (euint8 handle) {
        if (msg.sender != router) revert NotRouter();
        handle = tierHandle(subject);
        FHE.allowTransient(handle, msg.sender);
        if (alsoAllow != address(0) && alsoAllow != msg.sender) FHE.allowTransient(handle, alsoAllow);
    }
}
