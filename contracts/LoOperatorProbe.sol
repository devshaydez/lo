// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {FHE, euint64, externalEuint64} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaBscConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {IERC7984Wrapper} from "./LoToken.sol";

/// @title LoOperatorProbe
/// @notice Staged probe contract only. It is not a Lo product contract
/// and must never hold product funds. script/probe.ts deploys it before
/// the full Lo deployment to test the one token behaviour every Lo
/// payment depends on: as an operator, this contract calls
/// confidentialTransferFrom on the deployed cUSDCMock, then does FHE.add
/// on the transferred handle the token returns. That only works if the
/// token grants the calling operator transient access to the returned
/// handle, which is the assumption the local mock encodes and the real
/// wrapper has not yet been transaction tested for.
/// @dev The holder must first grant this contract operator rights with
/// setOperator on the token. The probe total and the last transferred
/// handle are granted to the deployer so script/probe.ts can user
/// decrypt the result and prove the handle was usable, not just that
/// the transaction landed.
contract LoOperatorProbe is ZamaBscConfig {
    address public owner;
    address public token;
    bool public hasResult;

    euint64 private _lastTransferred;
    euint64 private _probeTotal;

    event OperatorProbeRan(address indexed from, address indexed to);

    error NotOwner();
    error ZeroAddress();

    constructor(address token_) {
        if (token_ == address(0)) revert ZeroAddress();
        owner = msg.sender;
        token = token_;
        _probeTotal = FHE.asEuint64(0);
        FHE.allowThis(_probeTotal);
        FHE.allow(_probeTotal, owner);
    }

    /// @notice Move an encrypted amount from holder to recipient as the
    /// operator, then add the returned transferred handle into the probe
    /// total. Reverts if the token does not grant transient access to
    /// the returned handle, which is exactly the failure this probe
    /// exists to catch before the full deployment.
    function run(address from, address to, externalEuint64 amountInput, bytes calldata inputProof)
        external
    {
        if (msg.sender != owner) revert NotOwner();
        if (from == address(0) || to == address(0)) revert ZeroAddress();
        euint64 amount = FHE.fromExternal(amountInput, inputProof);
        FHE.allowTransient(amount, token);
        euint64 transferred = IERC7984Wrapper(token).confidentialTransferFrom(from, to, amount);
        _lastTransferred = transferred;
        _probeTotal = FHE.add(_probeTotal, transferred);
        hasResult = true;
        FHE.allowThis(_lastTransferred);
        FHE.allow(_lastTransferred, owner);
        FHE.allowThis(_probeTotal);
        FHE.allow(_probeTotal, owner);
        emit OperatorProbeRan(from, to);
    }

    function lastTransferredHandle() external view returns (euint64) {
        return _lastTransferred;
    }

    function probeTotalHandle() external view returns (euint64) {
        return _probeTotal;
    }
}
