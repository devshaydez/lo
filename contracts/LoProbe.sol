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
contract LoProbe is ZamaBscConfig {
    euint64 private _total;

    event Added(address indexed sender);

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
}
