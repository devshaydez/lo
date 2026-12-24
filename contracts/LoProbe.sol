// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";

/// @title LoProbe
/// @notice Phase 0 scaffold probe only. Proves the toolchain compiles a
/// confidential contract and the FHE mock can encrypt, add and decrypt.
/// This is not a Lo product contract and holds no funds.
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
