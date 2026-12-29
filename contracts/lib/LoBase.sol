// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, ebool, euint8, euint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title LoBase
/// @notice Shared base for every Lo contract. Holds ownership and the FHE
/// helpers that enforce the brief hard rules in one place:
/// overflow checked adds, clamp instead of revert, ACL grants after every
/// ciphertext update, and no require on an encrypted condition.
/// @dev All amounts are euint64 with at most 6 decimals. A trivially
/// encrypted zero is used wherever an uninitialized handle would otherwise
/// reach an FHE operation.
abstract contract LoBase is ZamaBscConfig {
    address public owner;
    bool private _entered;

    error ReentrantCall();

    /// @dev Defense in depth on fund-moving and hook entry points. Lo
    /// accounting must read the transferred handle a token call returns,
    /// so state updates follow external calls by design. The wired token
    /// is trusted and ERC-7984 has no recipient callbacks, and this guard
    /// stops a hostile or upgraded token re-entering the same contract
    /// mid-accounting. Cross-contract Lo calls are sequential and each
    /// contract holds its own guard, so legitimate wiring never nests.
    modifier nonReentrant() {
        if (_entered) revert ReentrantCall();
        _entered = true;
        _;
        _entered = false;
    }

    event OwnershipTransferred(address indexed previousOwner, address indexed newOwner);

    error NotOwner();
    error ZeroAddress();

    constructor() {
        owner = msg.sender;
    }

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    function transferOwnership(address newOwner) external onlyOwner {
        if (newOwner == address(0)) revert ZeroAddress();
        emit OwnershipTransferred(owner, newOwner);
        owner = newOwner;
    }

    /// @notice Give up ownership permanently. After this, wiring, issuer
    /// and parameter setters can never run again. The planned deploy
    /// sequence treats this as an optional final step after end to end
    /// verification, decided by Shay, because it also freezes keeper
    /// rotation and issuer changes, so keepers and ceilings are set
    /// before renouncing. AuditorAccess overrides this to revert: its
    /// owner must keep delegation management forever.
    function renounceOwnership() external virtual onlyOwner {
        emit OwnershipTransferred(owner, address(0));
        owner = address(0);
    }

    function _zero64() internal returns (euint64) {
        return FHE.asEuint64(0);
    }

    function _ensure64(euint64 value) internal returns (euint64) {
        if (FHE.isInitialized(value)) return value;
        return _zero64();
    }

    function _ensureBool(ebool value) internal returns (ebool) {
        if (FHE.isInitialized(value)) return value;
        return FHE.asEbool(false);
    }

    function _ensure8(euint8 value) internal returns (euint8) {
        if (FHE.isInitialized(value)) return value;
        return FHE.asEuint8(0);
    }

    /// @dev Grant this contract plus up to three readers. Zero addresses and
    /// this contract are skipped so callers can pass optional readers.
    function _grant64(euint64 value, address a) internal {
        FHE.allowThis(value);
        if (a != address(0) && a != address(this)) FHE.allow(value, a);
    }

    function _grant64(euint64 value, address a, address b) internal {
        _grant64(value, a);
        if (b != address(0) && b != address(this) && b != a) FHE.allow(value, b);
    }

    function _grant64(euint64 value, address a, address b, address c) internal {
        _grant64(value, a, b);
        if (c != address(0) && c != address(this) && c != a && c != b) FHE.allow(value, c);
    }

    function _grantBool(ebool value, address a, address b) internal {
        FHE.allowThis(value);
        if (a != address(0) && a != address(this)) FHE.allow(value, a);
        if (b != address(0) && b != address(this) && b != a) FHE.allow(value, b);
    }

    function _grant8(euint8 value, address a, address b) internal {
        FHE.allowThis(value);
        if (a != address(0) && a != address(this)) FHE.allow(value, a);
        if (b != address(0) && b != address(this) && b != a) FHE.allow(value, b);
    }

    /// @notice Overflow checked add. ok is false exactly when a + b wrapped
    /// modulo 2^64, detected by the candidate being smaller than an operand.
    function _addChecked(euint64 a, euint64 b) internal returns (euint64 sum, ebool ok) {
        sum = FHE.add(a, b);
        ok = FHE.ge(sum, a);
    }

    /// @notice Add that keeps the old value on overflow instead of wrapping.
    function _clampAdd(euint64 a, euint64 b) internal returns (euint64) {
        (euint64 sum, ebool ok) = _addChecked(a, b);
        return FHE.select(ok, sum, a);
    }

    /// @notice Subtract that floors at zero instead of wrapping.
    function _subFloor(euint64 a, euint64 b) internal returns (euint64) {
        ebool ok = FHE.le(b, a);
        euint64 diff = FHE.sub(a, b);
        return FHE.select(ok, diff, _zero64());
    }

    /// @notice Minimum via select, per the brief repayment waterfall rule.
    function _min64(euint64 a, euint64 b) internal returns (euint64) {
        return FHE.select(FHE.le(a, b), a, b);
    }

    /// @notice Basis points of an amount without overflow: split into
    /// whole 10000 chunks and a remainder so neither product can wrap for
    /// bps up to 10000. Result equals floor(amount * bps / 10000).
    function _bpsOf(euint64 amount, uint64 bps) internal returns (euint64) {
        euint64 whole = FHE.mul(FHE.div(amount, 10000), bps);
        euint64 remainder = FHE.div(FHE.mul(FHE.rem(amount, 10000), bps), 10000);
        return FHE.add(whole, remainder);
    }

    /// @notice Multiply by a plaintext factor with an overflow guard flag.
    function _mulPlainChecked(euint64 a, uint64 factor) internal returns (euint64 product, ebool ok) {
        product = FHE.mul(a, factor);
        if (factor == 0) {
            ok = FHE.asEbool(true);
        } else {
            ok = FHE.le(a, type(uint64).max / factor);
        }
    }
}
