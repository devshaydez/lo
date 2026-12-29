// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title LoProbe
/// @notice Probe only, not a Lo product contract, holds no funds.
/// Phase 0 used it to prove the toolchain compiles a confidential
/// contract and the FHE mock can encrypt, add and decrypt.
/// script/probe.ts also deploys it in the staged probe before the full
/// Lo deployment: an fhevm sdk encryptValues input must be accepted by
/// add, and the total handle must user decrypt back to the amount sent.
/// The mulDiv probe lives here rather than in LoOperatorProbe because
/// it is a pure FHE arithmetic check with no token and no operator
/// grant, the same kind of check as add. LoOperatorProbe stays single
/// purpose: the token transferred handle behaviour. AdvancePool fee
/// settlement depends on FHE.mulDiv with an encrypted position, a
/// plaintext index chunk and the 1e12 fee index scale as divisor, and
/// that exact shape has never run on the real coprocessor, so the
/// staged probe runs it here before the full deployment is spent.
contract LoProbe is ZamaBscConfig {
    /// @notice Same value as AdvancePool FEE_INDEX_SCALE, hardcoded so
    /// the probe cannot be run with a different divisor by mistake.
    uint64 public constant FEE_INDEX_SCALE = 1e12;

    address public owner;

    euint64 private _total;
    euint64 private _mulDivResult;

    event Added(address indexed sender);
    event MulDivProbed(address indexed sender);

    error NotOwner();

    constructor() {
        owner = msg.sender;
    }

    function total() external view returns (euint64) {
        return _total;
    }

    function add(externalEuint64 input, bytes calldata inputProof) external {
        euint64 amount = FHE.fromExternal(input, inputProof);
        _total = FHE.add(_total, amount);
        FHE.allowThis(_total);
        FHE.allow(_total, msg.sender);
        emit Added(msg.sender);
    }

    /// @notice Run FHE.mulDiv in exactly the AdvancePool _settleFees
    /// shape: encrypted position input, plaintext chunk, divisor
    /// 1e12. The result handle is stored and granted to the owner, the
    /// deployer, so script/probe.ts can user decrypt it and compare
    /// against the expected value it computes in plaintext. Owner only,
    /// mirroring LoOperatorProbe, so the decryptable result belongs to
    /// the probe deployer and nobody else can overwrite it mid probe.
    function mulDivProbe(externalEuint64 positionInput, bytes calldata inputProof, uint64 chunk)
        external
    {
        if (msg.sender != owner) revert NotOwner();
        euint64 position = FHE.fromExternal(positionInput, inputProof);
        _mulDivResult = FHE.mulDiv(position, chunk, FEE_INDEX_SCALE);
        FHE.allowThis(_mulDivResult);
        FHE.allow(_mulDivResult, owner);
        emit MulDivProbed(msg.sender);
    }

    function mulDivResultHandle() external view returns (euint64) {
        return _mulDivResult;
    }
}
